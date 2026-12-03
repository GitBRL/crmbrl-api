import { Injectable, Logger } from '@nestjs/common';
import { executarComoAtor } from '../comum/contexto/contexto-requisicao';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { PrismaService, type Tx } from '../prisma/prisma.service';
import { travarChave } from '../prisma/travas';
import { TIPOS_NOTIFICACAO_LIGACAO } from '../ligacoes/ligacoes.constantes';
import { linkDaConversa } from './atendimento.constantes';
import { AtendimentoService } from './atendimento.service';
import type { RemetenteDaEntrada } from './entrada';
import { lideresParaAvisar } from './lideres';
import { MotorDoAtendimento } from './motor-do-atendimento.service';

/** Uma ligação recebida por um número do WhatsApp não oficial (R13.30). */
export interface LigacaoNaoOficial {
  canalId: string;
  /** Id da chamada no WhatsApp: a ligação é registrada uma vez por (canal, chamada). */
  idChamada: string;
  remetente: RemetenteDaEntrada;
  video: boolean;
  /** O gateway recusou a chamada. */
  rejeitada: boolean;
  /** Chamada reproduzida depois de uma queda: o número estava desconectado (sem recusa, sem texto). */
  offline?: boolean;
  /** O número está pausado: não manda a mensagem automática. */
  numeroPausado?: boolean;
  /** Texto enviado ao contato depois da recusa (vazio = só registra e recusa). */
  mensagemAoContato: string | null;
  ocorridaEm: Date;
}

const HORA_DE_SAO_PAULO = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** O id externo do aviso de sistema: garante uma ligação por (canal, chamada). */
export function idExternoDaLigacao(idChamada: string): string {
  return `ligacao:${idChamada}`;
}

/** O texto do aviso na conversa. */
export function textoDoAvisoDeLigacao(
  video: boolean,
  rejeitada: boolean,
  ocorridaEm: Date,
  offline = false,
): string {
  const hora = HORA_DE_SAO_PAULO.format(ocorridaEm);
  const tipo = video ? 'vídeo' : 'voz';
  if (offline) {
    return `Ligação de ${tipo} recebida pelo WhatsApp às ${hora}, enquanto o número estava desconectado.`;
  }
  return rejeitada
    ? `Ligação de ${tipo} recebida pelo WhatsApp às ${hora} e recusada automaticamente. O CRM não atende ligações neste canal.`
    : `Ligação de ${tipo} recebida pelo WhatsApp às ${hora}. O CRM não atende ligações neste canal.`;
}

/**
 * Registro das ligações do WhatsApp não oficial (R13.30): o canal não
 * transporta o áudio, então a ligação vira um aviso de sistema na conversa do
 * contato (criada e distribuída se não houver), sobe a conversa na lista,
 * avisa a equipe e, se o gateway a recusou, manda o texto de recusa. Não cria
 * `Ligacao` (o modelo é da API oficial e do 3C+), não dispara o SDR nem conta
 * como resposta do contato.
 */
/** No máximo uma mensagem automática de recusa por conversa nesta janela. */
export const JANELA_DA_MENSAGEM_DE_RECUSA_MS = 12 * 60 * 60 * 1000;
/** Passado este prazo, a mensagem de recusa não sai mais (o gateway a descarta). */
export const PRAZO_DA_MENSAGEM_DE_RECUSA_MS = 10 * 60 * 1000;

@Injectable()
export class LigacaoNaoOficialService {
  private readonly logger = new Logger('WhatsApp');

  constructor(
    private readonly prisma: PrismaService,
    private readonly atendimento: AtendimentoService,
    private readonly motor: MotorDoAtendimento,
    private readonly notificacoes: NotificacoesService,
  ) {}

  /** Devolve `false` quando a chamada já estava registrada (repetição). */
  async registrar(ligacao: LigacaoNaoOficial): Promise<boolean> {
    return executarComoAtor(
      { tipoAtor: 'SISTEMA', descricao: 'WhatsApp' },
      () =>
        this.prisma.$transaction((tx) =>
          this.registrarNaTransacao(tx, ligacao),
        ),
    );
  }

  private async registrarNaTransacao(
    tx: Tx,
    ligacao: LigacaoNaoOficial,
  ): Promise<boolean> {
    const idExterno = idExternoDaLigacao(ligacao.idChamada);
    await travarChave(tx, 'whatsapp-ligacao', ligacao.canalId, idExterno);
    const repetida = await tx.mensagem.findUnique({
      where: { canalId_idExterno: { canalId: ligacao.canalId, idExterno } },
      select: { id: true },
    });
    if (repetida) {
      return false;
    }
    const { contato, conversa, nova } =
      await this.atendimento.conversaDaLigacao(
        tx,
        ligacao.canalId,
        ligacao.remetente,
        ligacao.ocorridaEm,
        { comGanchoDeConversaNova: true },
      );
    const completa = await tx.conversa.findUniqueOrThrow({
      where: { id: conversa.id },
      select: {
        id: true,
        canalId: true,
        responsavelId: true,
        fila: { select: { area: true } },
        ultimaMensagemEm: true,
      },
    });
    const aviso = await this.motor.avisoDeSistema(
      tx,
      completa,
      textoDoAvisoDeLigacao(
        ligacao.video,
        ligacao.rejeitada,
        ligacao.ocorridaEm,
        ligacao.offline === true,
      ),
      {
        ligacaoWhatsapp: {
          idChamada: ligacao.idChamada,
          video: ligacao.video,
          rejeitada: ligacao.rejeitada,
          ...(ligacao.offline ? { offline: true } : {}),
        },
      },
      { idExterno, ocorridaEm: ligacao.ocorridaEm },
    );
    // A conversa sobe na lista: a equipe vê que o contato tentou falar.
    if (
      !completa.ultimaMensagemEm ||
      ligacao.ocorridaEm >= completa.ultimaMensagemEm
    ) {
      await tx.conversa.update({
        where: { id: conversa.id },
        data: {
          ultimaMensagemId: aviso.id,
          ultimaMensagemEm: ligacao.ocorridaEm,
        },
      });
    }
    await this.avisarEquipe(tx, completa, contato.nome, ligacao);
    const texto = ligacao.mensagemAoContato?.trim();
    if (
      ligacao.rejeitada &&
      !ligacao.offline &&
      texto &&
      !contato.optOutMarketing
    ) {
      if (ligacao.numeroPausado) {
        this.logger.warn(
          `Mensagem de ligação recusada não enviada (${ligacao.idChamada}): número pausado.`,
        );
      } else if (await this.jaRespondeuRecentemente(tx, conversa.id)) {
        this.logger.debug?.(
          `Mensagem de ligação recusada não enviada (${ligacao.idChamada}): já houve uma nas últimas 12 h.`,
        );
      } else {
        const canal = await tx.canal.findUniqueOrThrow({
          where: { id: ligacao.canalId },
          select: { id: true, tipo: true },
        });
        await this.motor.criarSaida(tx, conversa, canal, {
          texto,
          autorId: null,
          metadados: {
            ligacaoRecusada: ligacao.idChamada,
            // O texto da recusa substitui as boas-vindas da conversa aberta pela ligação.
            ...(nova ? { substituiBoasVindas: true } : {}),
            naoEnviarDepoisDe: new Date(
              Date.now() + PRAZO_DA_MENSAGEM_DE_RECUSA_MS,
            ).toISOString(),
          },
        });
      }
    }
    await this.motor.emitirConversa(tx, conversa.id);
    return true;
  }

  /** Já saiu uma mensagem de recusa nesta conversa na janela de 12 h? */
  private async jaRespondeuRecentemente(
    tx: Tx,
    conversaId: string,
  ): Promise<boolean> {
    const recentes = await tx.mensagem.findMany({
      where: {
        conversaId,
        direcao: 'SAIDA',
        criadoEm: {
          gte: new Date(Date.now() - JANELA_DA_MENSAGEM_DE_RECUSA_MS),
        },
      },
      select: { metadados: true },
    });
    return recentes.some((mensagem) => {
      const metadados = mensagem.metadados;
      return (
        typeof metadados === 'object' &&
        metadados !== null &&
        !Array.isArray(metadados) &&
        'ligacaoRecusada' in metadados
      );
    });
  }

  /** Responsável da conversa; sem ele, os líderes do setor da fila; sem líder, os Admins. */
  private async avisarEquipe(
    tx: Tx,
    conversa: {
      id: string;
      responsavelId: string | null;
      fila: { area: Parameters<typeof lideresParaAvisar>[2] } | null;
    },
    nomeDoContato: string,
    ligacao: LigacaoNaoOficial,
  ): Promise<void> {
    const notificacao = {
      tipo: TIPOS_NOTIFICACAO_LIGACAO.PERDIDA,
      titulo: `Ligação ${ligacao.video ? 'de vídeo ' : ''}de ${nomeDoContato} pelo WhatsApp`,
      texto: ligacao.rejeitada
        ? 'O CRM não atende ligações neste canal: ela foi recusada automaticamente. Responda por mensagem.'
        : 'O CRM não atende ligações neste canal: o celular do número tocou. Responda por mensagem.',
      link: linkDaConversa(conversa.id),
      dados: {
        conversaId: conversa.id,
        idChamada: ligacao.idChamada,
        origem: 'whatsapp_nao_oficial',
      },
    };
    if (conversa.responsavelId) {
      const responsavel = await tx.usuario.findFirst({
        where: { id: conversa.responsavelId, ativo: true },
        select: { id: true },
      });
      if (responsavel) {
        await this.notificacoes.notificar(tx, responsavel.id, notificacao);
        return;
      }
    }
    const lideres = await lideresParaAvisar(
      tx,
      null,
      conversa.fila?.area ?? null,
    );
    if (lideres.length > 0) {
      await this.notificacoes.notificarVarios(tx, lideres, notificacao);
      return;
    }
    await this.notificacoes.notificarAdmins(tx, notificacao);
  }
}
