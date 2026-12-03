/**
 * Motor do SDR com IA (R31).
 *
 * **Quando a IA assume** (`aoCriarConversa`, na transação da entrada): conversa
 * nova num canal com o SDR ligado (automático ou sugestão), de contato sem
 * negócio aberto no Comercial ou no CS (nem negócio ganho no Comercial: cliente),
 * sem responsável humano e sem opt-out; com a chave da Anthropic configurada. No
 * automático a conversa espera na fila **sem responsável** (a IA atende); na
 * sugestão ela é distribuída normalmente e a IA só sugere. Se um fluxo de
 * chatbot atende o canal, a IA só responde enquanto não houver fluxo em
 * andamento na conversa (assume ao fim do fluxo) ou quando o fluxo a chama
 * (passo `acao.passar_para_ia`).
 *
 * **Cada mensagem do lead** vira um job (`sdr.turno`) com a espera de
 * agrupamento; o job junta as mensagens ainda não atendidas, pega a trava da
 * conversa (uma execução por vez), chama o Claude com saída estruturada e aplica
 * o resultado: resposta (enviada ou sugerida), critérios com origem IA e
 * confiança, nota, temperatura e a ação (continuar, qualificar, desqualificar,
 * passar para uma pessoa). Uma pessoa que escreve ou assume (no automático)
 * para a IA; "Devolver para a IA" a retoma.
 *
 * **Follow-up** (R31.26, só no automático): cada mensagem da IA que deixa a
 * conversa `ATIVA` agenda a 1ª tentativa (`follow_up_proximo_em`); a varredura
 * (`sdr.follow_up.varredura`, todo minuto) reivindica as vencidas de forma
 * atômica e enfileira o `sdr.turno` com `followUp: { tentativa }`, que pega a
 * trava, relê o estado e só envia se nada mudou (tentativa esperada, lead sem
 * resposta, sem pessoa, sem novo envio da IA). Toda mudança de situação zera o
 * agendamento (gatilho no banco).
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { setTimeout as esperar } from 'node:timers/promises';
import {
  type GanchoDeConversaNova,
  GanchosDoAtendimento,
  type ConversaNova,
  type DecisaoDaConversaNova,
} from '../atendimento/ganchos-do-atendimento';
import { ConversasService } from '../atendimento/conversas.service';
import { FUSO_HORARIO_PADRAO } from '../atendimento/horario';
import { MotorDoAtendimento } from '../atendimento/motor-do-atendimento.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import {
  ChamadaClaudeService,
  FalhaDaChamada,
  type ObservadorDaChamada,
} from '../bi/analise/chamada-claude.service';
import type { TemplatePreparado } from '../canais/adaptador-canal';
import { RegistroCanais } from '../canais/registro-canais';
import { executarComoAtor } from '../comum/contexto/contexto-requisicao';
import { naoContatarPorWhatsapp } from '../contatos/nao-contatar-whatsapp';
import { AMBIENTE, type Ambiente } from '../config/ambiente';
import {
  type EventoPublicado,
  EventosDominioService,
} from '../eventos/eventos-dominio.service';
import { FilaService, type Trabalho } from '../fila/fila.service';
import {
  type Mensagem,
  type ModoSdr,
  Prisma,
  type SdrConversa,
} from '../generated/prisma/client';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { PrismaService, type Tx } from '../prisma/prisma.service';
import {
  type ConfiguracaoParaOMotor,
  ConfiguracaoSdrService,
} from './configuracao-sdr.service';
import { type ConversaDoSdr, EfeitosSdrService } from './efeitos-sdr.service';
import { conferirTurnoDoSdr, type TurnoDoSdr } from './esquema-sdr';
import {
  agendamentoDepoisDoEnvio,
  agendamentoInicialDoFollowUp,
  type ConfiguracaoDeFollowUp,
  type DadosDoTextoDoFollowUp,
  horarioDoFollowUp,
  instrucaoDoFollowUp,
  lerFollowUp,
  lerTemplateDeFollowUp,
  MENSAGEM_SINTETICA_DO_FOLLOW_UP,
  podeEnviarAgora,
  textoComVariaveis,
  textoSigilosoDoFollowUp,
  variacaoNaAbertura,
  vencimentoPelaConfiguracao,
} from './follow-up';
import { OPCOES_SDR, type OpcoesDoSdr } from './opcoes-sdr';
import { categoriaDaPassagem } from './categoria-passagem';
import {
  MENSAGEM_DE_SAIDA_DA_PROSPECCAO,
  MENSAGEM_SINTETICA_DA_PROSPECCAO,
  pedidoParaNaoReceber,
} from './prospeccao';
import {
  CHAVE_CONFIGURACAO_DISPAROS,
  lerConfiguracaoDisparos,
} from '../disparos/configuracao-disparos';
import {
  OrcamentoSdrService,
  totalDeTokens,
  type UsoDeTokensSdr,
} from './orcamento-sdr.service';
import {
  type ContextoDoTurno,
  type MensagemParaOModelo,
  mensagemDoLead,
  mensagensDaConversa,
  montarPedidoDoSdr,
  RESPOSTA_DE_VAZAMENTO_DO_SDR,
  textoSigilosoDaConfiguracao,
  vazaInstrucoesDoSdr,
} from './prompt-sdr';
import { interpretarTurno, type ValorDescoberto } from './qualificacao';
import { QualificacaoSdrService } from './qualificacao-sdr.service';
import {
  ESPERA_DA_TRAVA_SEGUNDOS,
  ESPERA_DO_FOLLOW_UP_COM_TRAVA_SEGUNDOS,
  ESPERA_ENTRE_TENTATIVAS_SEGUNDOS,
  FILA_TURNO_SDR,
  FILA_VARREDURA_FOLLOW_UP_SDR,
  LOTE_DA_VARREDURA_FOLLOW_UP,
  PRIORIDADE_DO_FOLLOW_UP,
  PRIORIDADE_DO_TURNO_DO_LEAD,
  MAX_ADIAMENTOS_DO_TURNO,
  MENSAGENS_NO_HISTORICO,
  TENTATIVAS_DO_TURNO,
  TIPOS_NOTIFICACAO_SDR,
  TRAVA_DO_TURNO_MS,
} from './sdr.constantes';
import {
  ATOR_DO_SDR,
  MOTIVO_DO_AVISO,
  TransicoesSdrService,
} from './transicoes-sdr.service';

/** O job do turno. */
export interface PedidoDoTurno {
  conversaId: string;
  /** Quantas vezes o job já esperou mais mensagens ou a trava. */
  adiamentos?: number;
  /** Turno sem mensagem nova do lead (o fluxo ou a devolução chamou a IA). */
  iniciar?: boolean;
  /**
   * Follow-up (R31.26): a tentativa reivindicada pela varredura (`total + 1` =
   * o "ao terminar") e o instante da reivindicação (no relógio do banco).
   */
  followUp?: {
    tentativa: number;
    reivindicadoEm: string;
    /** `situacao_desde` na reivindicação: o job não vale depois de uma troca de situação. */
    situacaoDesde?: string;
  };
}

interface DadosDeMensagemRecebida {
  mensagemId: string;
  conversaId: string;
}

interface DadosDeMensagemDaEquipe {
  conversaId: string;
  usuarioId: string;
}

interface DadosDeAtribuicao {
  conversaId: string;
  responsavelId?: string | null;
  motivo?: string;
}

const OBSERVADOR_NULO: ObservadorDaChamada = {
  aoIniciarTentativa: () => undefined,
  aoMudarDeFase: () => undefined,
  aoReceberTexto: () => undefined,
};

const PLACEHOLDER_DE_MIDIA: Readonly<Record<string, string>> = {
  IMAGEM: '[o lead enviou uma imagem]',
  AUDIO: '[o lead enviou um áudio]',
  VIDEO: '[o lead enviou um vídeo]',
  DOCUMENTO: '[o lead enviou um documento]',
  LOCALIZACAO: '[o lead enviou uma localização]',
  CONTATO: '[o lead enviou um contato]',
  FIGURINHA: '[o lead enviou uma figurinha]',
};

type ConversaDoTurno = ConversaDoSdr & {
  canal: ConversaDoSdr['canal'] & { sdr: { modo: ModoSdr } | null };
};

interface ContextoDeExecucao {
  estado: SdrConversa;
  conversa: ConversaDoTurno;
  modo: 'AUTOMATICO' | 'SUGESTAO' | 'DESLIGADO';
}

interface BloqueioDoTurno {
  titulo: string;
  motivo: string;
  /** Envia a mensagem de passagem ao lead (só no modo automático). */
  mensagem: boolean;
  /** O que bloqueou (o follow-up trata cada caso de um jeito). */
  codigo:
    | 'desligado'
    | 'sem_chave'
    | 'canal'
    | 'opt_out'
    | 'janela'
    | 'orcamento'
    | 'tokens'
    | 'mensagens';
}

/** Bloqueios que o follow-up trata como o turno: passa para a equipe sem mensagem. */
const BLOQUEIOS_QUE_PASSAM_SEM_MENSAGEM: ReadonlySet<
  BloqueioDoTurno['codigo']
> = new Set(['desligado', 'sem_chave', 'canal', 'opt_out']);

/** O que o follow-up envia: texto (fixo ou da IA) ou o template do WhatsApp oficial. */
interface EnvioDoFollowUp {
  tentativa: number;
  total: number;
  texto: string;
  template?: TemplatePreparado;
  turno?: TurnoDoSdr;
  motivo: string;
  uso: UsoDeTokensSdr;
  tentativasDaChamada: number;
  modelo: string | null;
  reivindicadoEm: Date;
}

const USO_ZERO: UsoDeTokensSdr = {
  entrada: 0,
  saida: 0,
  cacheLeitura: 0,
  cacheEscrita: 0,
};

/** Como a linha do tempo descreve o "ao terminar" aplicado. */
const DESFECHO_DO_AO_TERMINAR = {
  MANTER: 'a conversa fica com a IA',
  ENCERRAR: 'conversa resolvida',
  PASSAR_EQUIPE: 'passada para a equipe',
  DESQUALIFICAR: 'lead desqualificado',
} as const;

const MOTIVO_SEM_RESPOSTA = 'O lead não respondeu ao follow-up.';

@Injectable()
export class MotorSdr implements OnModuleInit, GanchoDeConversaNova {
  private readonly logger = new Logger('Sdr');

  constructor(
    private readonly prisma: PrismaService,
    private readonly ganchos: GanchosDoAtendimento,
    private readonly eventos: EventosDominioService,
    private readonly fila: FilaService,
    private readonly configuracao: ConfiguracaoSdrService,
    private readonly orcamento: OrcamentoSdrService,
    private readonly qualificacao: QualificacaoSdrService,
    private readonly efeitos: EfeitosSdrService,
    private readonly transicoes: TransicoesSdrService,
    private readonly chamada: ChamadaClaudeService,
    private readonly registro: RegistroCanais,
    private readonly notificacoes: NotificacoesService,
    private readonly auditoria: AuditoriaService,
    private readonly motorAtendimento: MotorDoAtendimento,
    private readonly conversasAtendimento: ConversasService,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
    @Inject(OPCOES_SDR) private readonly opcoes: OpcoesDoSdr,
  ) {}

  async onModuleInit(): Promise<void> {
    this.ganchos.registrarConversaNova(this);
    this.eventos.registrarManipulador<DadosDeMensagemRecebida>(
      'mensagem.recebida',
      (evento) => this.aoReceberMensagem(evento),
      'sdr:mensagem-recebida',
    );
    this.eventos.registrarManipulador<DadosDeMensagemDaEquipe>(
      'conversa.mensagem_da_equipe',
      (evento) => this.aoMensagemDaEquipe(evento),
      'sdr:mensagem-da-equipe',
    );
    this.eventos.registrarManipulador<DadosDeAtribuicao>(
      'conversa.atribuida',
      (evento) => this.aoAtribuir(evento),
      'sdr:conversa-atribuida',
    );
    this.eventos.registrarManipulador<DadosDeAtribuicao>(
      'conversa.transferida',
      (evento) => this.aoAtribuir(evento),
      'sdr:conversa-transferida',
    );
    this.eventos.registrarManipulador<DadosDeAtribuicao>(
      'conversa.resolvida',
      async (evento) => {
        await this.transicoes.encerrar(evento.dados.conversaId);
      },
      'sdr:conversa-resolvida',
    );
    await this.fila.trabalhar<PedidoDoTurno>(
      FILA_TURNO_SDR,
      (trabalho) => this.executarTurno(trabalho),
      {
        concorrencia: 4,
        intervaloDeConsultaSegundos: 1,
        tentativas: TENTATIVAS_DO_TURNO,
        intervaloEntreTentativasSegundos: ESPERA_ENTRE_TENTATIVAS_SEGUNDOS,
        esperaExponencial: true,
        prazoDeExecucaoSegundos: 300,
      },
    );
    await this.fila.trabalhar(
      FILA_VARREDURA_FOLLOW_UP_SDR,
      async () => {
        await this.varrerFollowUps();
      },
      { tentativas: 0 },
    );
    await this.fila.agendar(FILA_VARREDURA_FOLLOW_UP_SDR, '* * * * *');
  }

  // -------------------------------------------------------------------------
  // Quando a IA assume
  // -------------------------------------------------------------------------

  /** Gancho da entrada: a conversa nova é da IA? (Roda na transação da entrada.) */
  async aoCriarConversa(
    tx: Tx,
    { conversa, canal, contato }: ConversaNova,
  ): Promise<DecisaoDaConversaNova> {
    const naoAssume = { manterSemResponsavel: false };
    const modo = (
      await tx.sdrCanal.findUnique({
        where: { canalId: canal.id },
        select: { modo: true },
      })
    )?.modo;
    if (!modo || modo === 'DESLIGADO' || !canal.ativo) {
      return naoAssume;
    }
    if (!this.ambiente.anthropic.configurada) {
      return naoAssume;
    }
    if (await this.motivoDeInelegibilidade(tx, contato)) {
      return naoAssume;
    }
    await tx.sdrConversa.create({
      data: {
        conversaId: conversa.id,
        situacao: 'ATIVA',
        modo,
        origem: 'novo',
      },
    });
    await this.transicoes.registrarDecisao(tx, {
      conversaId: conversa.id,
      tipo: 'ASSUMIU',
      titulo:
        modo === 'AUTOMATICO'
          ? 'A IA assumiu o atendimento deste lead'
          : 'A IA vai sugerir as respostas deste lead',
      motivo: 'Conversa nova de um contato sem negócio no Comercial ou no CS.',
      modo,
      auditar: true,
    });
    return { manterSemResponsavel: modo === 'AUTOMATICO' };
  }

  /**
   * As condições da R31.1 para a IA atender um contato: sem opt-out, não
   * excluído, sem responsável humano e sem negócio aberto no Comercial ou no CS
   * (nem negócio ganho no Comercial: cliente). Devolve o motivo da recusa, ou
   * nulo se o contato pode ser atendido.
   */
  private async motivoDeInelegibilidade(
    db: Pick<Tx, 'negocio'>,
    contato: {
      id: string;
      optOutMarketing: boolean;
      excluidoEm: Date | null;
      responsavelId: string | null;
    },
  ): Promise<string | null> {
    if (contato.optOutMarketing) {
      return 'O contato pediu para não receber mensagens (opt-out).';
    }
    if (contato.excluidoEm) {
      return 'O contato foi excluído.';
    }
    if (contato.responsavelId) {
      return 'O contato já tem um responsável na equipe.';
    }
    const comVendedor = await db.negocio.findFirst({
      where: {
        contatoId: contato.id,
        excluidoEm: null,
        OR: [
          { status: 'ABERTO', funil: { area: { in: ['COMERCIAL', 'CS'] } } },
          { status: 'GANHO', funil: { area: 'COMERCIAL' } },
        ],
      },
      select: { id: true },
    });
    return comVendedor
      ? 'O contato já tem negócio no Comercial ou no CS (é atendido por uma pessoa).'
      : null;
  }

  /**
   * O fluxo do chatbot chama a IA (passo `acao.passar_para_ia`): ativa o SDR
   * na conversa, sem responder às mensagens que o fluxo já tratou.
   */
  async chamarPeloFluxo(
    conversaId: string,
  ): Promise<{ ativado: boolean; motivo: string | null }> {
    const conversa = await this.prisma.conversa.findUnique({
      where: { id: conversaId },
      include: { canal: { include: { sdr: true } }, contato: true },
    });
    if (!conversa || conversa.status === 'RESOLVIDA') {
      return { ativado: false, motivo: 'A conversa não está aberta.' };
    }
    const modo = conversa.canal.sdr?.modo ?? 'DESLIGADO';
    if (modo === 'DESLIGADO') {
      return {
        ativado: false,
        motivo: 'O SDR com IA está desligado neste canal.',
      };
    }
    if (!this.ambiente.anthropic.configurada) {
      return {
        ativado: false,
        motivo: 'A IA não está configurada neste servidor.',
      };
    }
    const inelegivel = await this.motivoDeInelegibilidade(
      this.prisma,
      conversa.contato,
    );
    if (inelegivel) {
      return { ativado: false, motivo: inelegivel };
    }
    if (modo === 'AUTOMATICO' && conversa.responsavelId) {
      return {
        ativado: false,
        motivo: 'A conversa já tem um responsável na equipe.',
      };
    }
    const recusa = await executarComoAtor(ATOR_DO_SDR, () =>
      this.prisma.$transaction(async (tx): Promise<string | null> => {
        const atual = await this.transicoes.travarEstado(tx, conversaId);
        if (
          atual &&
          ['QUALIFICADA', 'DESQUALIFICADA'].includes(atual.situacao)
        ) {
          return 'O lead já foi qualificado ou desqualificado pela IA.';
        }
        // O fluxo já tratou o que o lead escreveu até agora: a IA não responde a isso de novo.
        const ultima = await tx.mensagem.findFirst({
          where: { conversaId, direcao: 'ENTRADA', excluidaEm: null },
          orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
          select: { criadoEm: true },
        });
        const dados = {
          situacao: 'ATIVA' as const,
          modo,
          origem: 'fluxo',
          mensagensSemAvanco: 0,
          processadoAte: ultima?.criadoEm ?? new Date(),
          situacaoDesde: new Date(),
          humanoId: null,
          execucaoDesde: null,
        };
        if (atual) {
          await tx.sdrConversa.update({ where: { id: atual.id }, data: dados });
        } else {
          await tx.sdrConversa.create({ data: { conversaId, ...dados } });
        }
        await this.transicoes.registrarDecisao(tx, {
          conversaId,
          tipo: 'ASSUMIU',
          titulo: 'O fluxo do chatbot passou a conversa para a IA',
          modo,
        });
        await this.transicoes.emitir(tx, conversaId, MOTIVO_DO_AVISO.ASSUMIU);
        return null;
      }),
    );
    if (recusa) {
      return { ativado: false, motivo: recusa };
    }
    await this.enfileirar({ conversaId, iniciar: true }, 1);
    return { ativado: true, motivo: null };
  }

  // -------------------------------------------------------------------------
  // Eventos do Atendimento
  // -------------------------------------------------------------------------

  private async aoReceberMensagem(
    evento: EventoPublicado<DadosDeMensagemRecebida>,
  ): Promise<void> {
    const estado = await this.prisma.sdrConversa.findUnique({
      where: { conversaId: evento.dados.conversaId },
      select: { situacao: true },
    });
    if (estado?.situacao !== 'ATIVA') {
      return;
    }
    const config = await this.configuracao.garantir();
    await this.enfileirar(
      { conversaId: evento.dados.conversaId },
      config.esperaAgrupamentoSegundos,
    );
  }

  private async modoAtual(conversaId: string): Promise<{
    estado: SdrConversa;
    modo: ModoSdr;
  } | null> {
    const estado = await this.prisma.sdrConversa.findUnique({
      where: { conversaId },
    });
    if (!estado || estado.situacao !== 'ATIVA') {
      return null;
    }
    const conversa = await this.prisma.conversa.findUnique({
      where: { id: conversaId },
      select: { canal: { select: { sdr: { select: { modo: true } } } } },
    });
    return { estado, modo: conversa?.canal.sdr?.modo ?? 'DESLIGADO' };
  }

  /**
   * Uma pessoa da equipe escreveu ao contato. Automático: a IA para. Sugestão:
   * as sugestões pendentes perdem a vez (a pessoa respondeu por conta própria).
   */
  private async aoMensagemDaEquipe(
    evento: EventoPublicado<DadosDeMensagemDaEquipe>,
  ): Promise<void> {
    const { conversaId, usuarioId } = evento.dados;
    const atual = await this.modoAtual(conversaId);
    if (!atual) {
      return;
    }
    if (atual.modo === 'SUGESTAO') {
      await executarComoAtor(ATOR_DO_SDR, () =>
        this.prisma.$transaction(async (tx) => {
          if (
            (await this.transicoes.marcarSugestoesObsoletas(tx, conversaId)) > 0
          ) {
            await this.transicoes.emitir(
              tx,
              conversaId,
              MOTIVO_DO_AVISO.SUGESTAO_RESOLVIDA,
            );
          }
        }),
      );
      return;
    }
    const pessoa = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { id: true, nome: true },
    });
    await this.transicoes.humanoAssumiu(
      conversaId,
      pessoa,
      'Uma pessoa da equipe escreveu ao lead.',
    );
  }

  /** Atribuição ou transferência da conversa por alguém que não é a própria IA. */
  private async aoAtribuir(
    evento: EventoPublicado<DadosDeAtribuicao>,
  ): Promise<void> {
    if (evento.tipoAtor === 'IA') {
      return;
    }
    const { conversaId, motivo } = evento.dados;
    if (
      evento.tipo === 'conversa.atribuida' &&
      motivo !== 'ASSUMIDA' &&
      motivo !== 'MANUAL'
    ) {
      return;
    }
    const atual = await this.modoAtual(conversaId);
    if (!atual || atual.modo !== 'AUTOMATICO') {
      return;
    }
    if (evento.tipoAtor === 'USUARIO' && evento.usuarioId) {
      const pessoa = await this.prisma.usuario.findUnique({
        where: { id: evento.usuarioId },
        select: { id: true, nome: true },
      });
      await this.transicoes.humanoAssumiu(
        conversaId,
        pessoa,
        evento.tipo === 'conversa.transferida'
          ? 'Uma pessoa transferiu a conversa.'
          : 'Uma pessoa assumiu a conversa.',
      );
      return;
    }
    // Chatbot ou automação passou a conversa para a equipe.
    await executarComoAtor(ATOR_DO_SDR, () =>
      this.prisma.$transaction(async (tx) => {
        const estado = await this.transicoes.travarEstado(tx, conversaId);
        if (!estado || estado.situacao !== 'ATIVA') {
          return;
        }
        await tx.sdrConversa.update({
          where: { id: estado.id },
          data: {
            situacao: 'PASSADA_HUMANO',
            motivo: 'Um fluxo automático passou a conversa para a equipe.',
            situacaoDesde: new Date(),
            execucaoDesde: null,
          },
        });
        await this.transicoes.registrarDecisao(tx, {
          conversaId,
          tipo: 'PASSOU_HUMANO',
          categoria: 'fluxo',
          titulo:
            'Um fluxo automático passou a conversa para a equipe: a IA parou',
          modo: estado.modo,
        });
        await this.transicoes.emitir(
          tx,
          conversaId,
          MOTIVO_DO_AVISO.PASSOU_HUMANO,
        );
      }),
    );
  }

  // -------------------------------------------------------------------------
  // O job do turno
  // -------------------------------------------------------------------------

  /** O turno do lead (ou de apresentação): prioridade maior que a do follow-up na mesma fila. */
  async enfileirar(
    pedido: PedidoDoTurno,
    atrasoSegundos: number,
  ): Promise<void> {
    await this.fila.enviar<PedidoDoTurno>(FILA_TURNO_SDR, pedido, {
      atrasoSegundos: Math.max(0, Math.ceil(atrasoSegundos)),
      prioridade: PRIORIDADE_DO_TURNO_DO_LEAD,
      tentativas: TENTATIVAS_DO_TURNO,
      intervaloEntreTentativasSegundos: ESPERA_ENTRE_TENTATIVAS_SEGUNDOS,
      esperaExponencial: true,
    });
  }

  /** O manipulador do job (público para os testes). */
  executarTurno(trabalho: Trabalho<PedidoDoTurno>): Promise<void> {
    return executarComoAtor(ATOR_DO_SDR, () =>
      this.turno(trabalho.dados, trabalho.tentativa > TENTATIVAS_DO_TURNO),
    );
  }

  private async carregar(
    conversaId: string,
  ): Promise<ContextoDeExecucao | null> {
    const estado = await this.prisma.sdrConversa.findUnique({
      where: { conversaId },
    });
    if (!estado || estado.situacao !== 'ATIVA') {
      return null;
    }
    const conversa = await this.prisma.conversa.findUnique({
      where: { id: conversaId },
      include: {
        canal: { include: { sdr: { select: { modo: true } } } },
        contato: true,
        fila: { select: { area: true } },
      },
    });
    if (!conversa) {
      return null;
    }
    return {
      estado,
      conversa,
      modo: conversa.canal.sdr?.modo ?? 'DESLIGADO',
    };
  }

  private mensagensNovas(
    conversaId: string,
    desde: Date | null,
  ): Promise<Mensagem[]> {
    return this.prisma.mensagem.findMany({
      where: {
        conversaId,
        direcao: 'ENTRADA',
        excluidaEm: null,
        tipo: { not: 'REACAO' },
        ...(desde ? { criadoEm: { gt: desde } } : {}),
      },
      orderBy: [{ criadoEm: 'asc' }, { id: 'asc' }],
    });
  }

  private async turno(
    pedido: PedidoDoTurno,
    ultimaTentativa: boolean,
  ): Promise<void> {
    if (pedido.followUp) {
      await this.turnoDeFollowUp(pedido, pedido.followUp, ultimaTentativa);
      return;
    }
    const ctx = await this.carregar(pedido.conversaId);
    if (!ctx) {
      return;
    }
    const { estado, conversa } = ctx;
    if (conversa.status === 'RESOLVIDA') {
      await this.transicoes.encerrar(conversa.id);
      return;
    }
    if (ctx.modo === 'AUTOMATICO') {
      // Uma pessoa já escreveu ao lead desde que a IA assumiu (o evento dela pode estar na fila).
      const humano = await this.humanoEscreveuDesde(
        conversa.id,
        estado.situacaoDesde,
      );
      if (humano !== undefined) {
        await this.transicoes.humanoAssumiu(
          conversa.id,
          humano,
          'Uma pessoa da equipe escreveu ao lead.',
        );
        return;
      }
    }
    const adiamentos = pedido.adiamentos ?? 0;
    const novas = await this.mensagensNovas(conversa.id, estado.processadoAte);
    const ultimaDoLead = novas.at(-1) ?? null;
    if (await this.fluxoDeChatbotAtivo(conversa.id)) {
      // O fluxo tem a conversa: as mensagens dele não são da IA (ela assume ao fim do fluxo).
      if (ultimaDoLead) {
        await this.prisma.sdrConversa.update({
          where: { id: estado.id },
          data: { processadoAte: ultimaDoLead.criadoEm },
        });
      }
      return;
    }
    if (novas.length === 0 && !pedido.iniciar) {
      return;
    }
    const cfg = await this.configuracao.paraOMotor();
    // Agrupamento: o lead ainda está escrevendo? Espera a janela fechar.
    if (ultimaDoLead && adiamentos < MAX_ADIAMENTOS_DO_TURNO) {
      const janelaMs = cfg.config.esperaAgrupamentoSegundos * 1000;
      const idade = Date.now() - ultimaDoLead.criadoEm.getTime();
      if (idade < janelaMs) {
        await this.enfileirar(
          { ...pedido, adiamentos: adiamentos + 1 },
          (janelaMs - idade) / 1000 + 0.2,
        );
        return;
      }
    }
    const dono = await this.pegarTrava(estado.id);
    if (!dono) {
      if (adiamentos < MAX_ADIAMENTOS_DO_TURNO) {
        await this.enfileirar(
          { ...pedido, adiamentos: adiamentos + 1 },
          ESPERA_DA_TRAVA_SEGUNDOS,
        );
      }
      return;
    }
    try {
      // O estado e as mensagens foram lidos antes da trava: outro turno pode
      // ter terminado nesse intervalo. Relê com a trava na mão.
      const atual = await this.carregar(conversa.id);
      if (!atual) {
        return;
      }
      const novasAgora = await this.mensagensNovas(
        conversa.id,
        atual.estado.processadoAte,
      );
      if (!(await this.turnoPendente(atual.estado, novasAgora, pedido))) {
        return;
      }
      await this.rodarTurno(
        atual,
        cfg,
        novasAgora,
        pedido.iniciar === true,
        ultimaTentativa,
      );
    } finally {
      await this.soltarTrava(estado.id, dono);
    }
    await this.turnoParaOQueChegou(
      conversa.id,
      cfg.config.esperaAgrupamentoSegundos,
    );
  }

  /** Chegou mensagem do lead durante o turno (ou o follow-up): outro turno. */
  private async turnoParaOQueChegou(
    conversaId: string,
    esperaSegundos: number,
  ): Promise<void> {
    const depois = await this.prisma.sdrConversa.findUnique({
      where: { conversaId },
      select: { situacao: true, processadoAte: true },
    });
    if (depois?.situacao === 'ATIVA') {
      const pendentes = await this.mensagensNovas(
        conversaId,
        depois.processadoAte,
      );
      if (pendentes.length > 0) {
        await this.enfileirar({ conversaId }, esperaSegundos);
      }
    }
  }

  /** Quem da equipe escreveu ao lead depois de `desde` (nulo = ninguém). */
  private async humanoEscreveuDesde(
    conversaId: string,
    desde: Date,
  ): Promise<{ id: string; nome: string } | null | undefined> {
    const mensagem = await this.prisma.mensagem.findFirst({
      where: {
        conversaId,
        direcao: 'SAIDA',
        autorTipo: 'USUARIO',
        criadoEm: { gte: desde },
      },
      select: { autor: { select: { id: true, nome: true } } },
    });
    return mensagem ? (mensagem.autor ?? null) : undefined;
  }

  private async fluxoDeChatbotAtivo(conversaId: string): Promise<boolean> {
    const ativos = await this.prisma.execucao.count({
      where: {
        tipo: 'CHATBOT',
        conversaId,
        teste: false,
        status: { in: ['EM_ANDAMENTO', 'AGUARDANDO'] },
      },
    });
    return ativos > 0;
  }

  /**
   * Há o que responder? Mensagens do lead ainda não atendidas ou, no turno de
   * apresentação (`iniciar`), nenhum turno da IA desde que ela assumiu.
   */
  private async turnoPendente(
    estado: SdrConversa,
    novas: Mensagem[],
    pedido: PedidoDoTurno,
  ): Promise<boolean> {
    if (novas.length > 0) {
      return true;
    }
    if (!pedido.iniciar) {
      return false;
    }
    return !(await this.jaTemTurnoDaIa(this.prisma, estado));
  }

  private async jaTemTurnoDaIa(
    db: Pick<Tx, 'sdrDecisao'>,
    estado: SdrConversa,
  ): Promise<boolean> {
    const turno = await db.sdrDecisao.findFirst({
      where: {
        conversaId: estado.conversaId,
        tipo: 'TURNO',
        criadoEm: { gte: estado.situacaoDesde },
      },
      select: { id: true },
    });
    return turno !== null;
  }

  /**
   * Uma execução por conversa por vez: a trava vive no estado e vence em
   * minutos. Devolve o instante que identifica o dono da trava (ou nulo).
   */
  private async pegarTrava(estadoId: string): Promise<Date | null> {
    const vencida = new Date(Date.now() - TRAVA_DO_TURNO_MS);
    const dono = new Date();
    const r = await this.prisma.sdrConversa.updateMany({
      where: {
        id: estadoId,
        situacao: 'ATIVA',
        OR: [{ execucaoDesde: null }, { execucaoDesde: { lt: vencida } }],
      },
      data: { execucaoDesde: dono },
    });
    return r.count > 0 ? dono : null;
  }

  /** Solta a trava só se ela ainda é deste turno (uma troca de situação pode tê-la zerado e outro turno pegado). */
  private async soltarTrava(estadoId: string, dono: Date): Promise<void> {
    await this.prisma.sdrConversa.updateMany({
      where: { id: estadoId, execucaoDesde: dono },
      data: { execucaoDesde: null },
    });
  }

  // -------------------------------------------------------------------------
  // Um turno
  // -------------------------------------------------------------------------

  private async bloqueioDoTurno(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    opcoes: { semJanela?: boolean } = {},
  ): Promise<BloqueioDoTurno | null> {
    const { estado, conversa, modo } = ctx;
    const { config } = cfg;
    if (modo === 'DESLIGADO') {
      return {
        titulo: 'O SDR com IA foi desligado neste canal',
        motivo: 'O SDR com IA foi desligado neste canal.',
        mensagem: false,
        codigo: 'desligado',
      };
    }
    if (!this.ambiente.anthropic.configurada) {
      return {
        titulo: 'A IA não está configurada neste servidor',
        motivo: 'A chave da Anthropic não está configurada neste servidor.',
        mensagem: false,
        codigo: 'sem_chave',
      };
    }
    if (!conversa.canal.ativo || conversa.canal.excluidoEm) {
      return {
        titulo: 'O canal está desativado',
        motivo: 'O canal desta conversa está desativado.',
        mensagem: false,
        codigo: 'canal',
      };
    }
    if (conversa.contato.excluidoEm || conversa.contato.optOutMarketing) {
      return {
        titulo: 'O contato pediu para não receber mensagens (opt-out)',
        motivo: 'O contato está com opt-out: a IA não envia mensagens.',
        mensagem: false,
        codigo: 'opt_out',
      };
    }
    // A janela do canal vem antes dos bloqueios que enviam a mensagem de passagem: fora dela a IA não contata.
    if (modo === 'AUTOMATICO' && !opcoes.semJanela) {
      const adaptador = this.registro.buscar(conversa.canal.tipo);
      const permissao = adaptador?.podeResponder?.(conversa, conversa.canal);
      if (permissao && !permissao.pode) {
        return {
          titulo: 'Fora da janela de resposta do canal (24 h)',
          motivo:
            permissao.motivo ??
            'O canal não aceita resposta agora (janela de 24 h fechada).',
          mensagem: false,
          codigo: 'janela',
        };
      }
    }
    if (await this.orcamento.esgotado()) {
      return {
        titulo: 'Orçamento mensal de tokens esgotado',
        motivo: 'O orçamento mensal de tokens do SDR acabou.',
        mensagem: true,
        codigo: 'orcamento',
      };
    }
    if (
      totalDeTokens({
        entrada: estado.tokensEntrada,
        saida: estado.tokensSaida,
        cacheLeitura: estado.tokensCacheLeitura,
        cacheEscrita: estado.tokensCacheEscrita,
      }) >= config.maxTokensPorConversa
    ) {
      return {
        titulo: 'Limite de tokens da conversa atingido',
        motivo: `A conversa chegou ao limite de ${config.maxTokensPorConversa.toLocaleString('pt-BR')} tokens.`,
        mensagem: true,
        codigo: 'tokens',
      };
    }
    if (estado.mensagensIa >= config.maxMensagensPorConversa) {
      return {
        titulo: 'Limite de mensagens da IA nesta conversa',
        motivo: `A IA já enviou ${estado.mensagensIa} mensagens (limite da conversa).`,
        mensagem: true,
        codigo: 'mensagens',
      };
    }
    return null;
  }

  private async rodarTurno(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    novas: Mensagem[],
    iniciar: boolean,
    ultimaTentativa: boolean,
  ): Promise<void> {
    const { estado, conversa, modo } = ctx;
    const ultimaDoLead = novas.at(-1) ?? null;
    const processadoAte = ultimaDoLead?.criadoEm ?? estado.processadoAte;

    // R31.27: na conversa que a IA começou, o pedido para não receber mais vale na
    // hora (palavra de saída ou frase), sem chamar a IA.
    if (
      estado.origem === 'prospeccao' &&
      modo === 'AUTOMATICO' &&
      novas.length > 0
    ) {
      const palavras = await this.palavrasDeSaida();
      if (novas.some((m) => pedidoParaNaoReceber(m.texto, palavras))) {
        await this.saidaDaProspeccao(ctx, processadoAte);
        return;
      }
    }

    const bloqueio = await this.bloqueioDoTurno(ctx, cfg);
    if (bloqueio) {
      await this.passarParaHumanoSemIa(ctx, cfg, {
        bloqueio,
        processadoAte,
        tipo: 'BLOQUEIO',
      });
      return;
    }

    const adaptador = this.registro.buscar(conversa.canal.tipo);
    if (modo === 'AUTOMATICO') {
      void adaptador
        ?.digitar?.(conversa, conversa.canal, true, cfg.config.nomeAssistente)
        ?.catch(() => undefined);
    }

    const entrada = await this.montarEntrada(ctx, cfg, iniciar);
    let valor: TurnoDoSdr;
    let uso: UsoDeTokensSdr;
    let tentativas: number;
    try {
      const resultado = await this.chamada.executar(
        montarPedidoDoSdr(entrada.dados, entrada.mensagens),
        OBSERVADOR_NULO,
        conferirTurnoDoSdr,
        new AbortController().signal,
      );
      valor = resultado.valor;
      uso = resultado.uso;
      tentativas = resultado.tentativas;
    } catch (erro) {
      await this.pararDigitando(ctx, cfg);
      if (!(erro instanceof FalhaDaChamada)) {
        throw erro;
      }
      await this.tratarFalha(ctx, cfg, erro, processadoAte, ultimaTentativa);
      return;
    }

    try {
      if (modo === 'AUTOMATICO' && this.opcoes.simularDigitacao) {
        const pausa = Math.min(
          this.opcoes.digitandoMaximoMs,
          Math.max(
            this.opcoes.digitandoMinimoMs,
            valor.resposta.length * this.opcoes.digitandoPorCaractereMs,
          ),
        );
        await esperar(pausa);
      }
      try {
        await this.aplicarTurno({
          ctx,
          cfg,
          turno: valor,
          uso,
          tentativas,
          ultimaDoLead,
        });
      } catch (erro) {
        // A transação desfez tudo, inclusive o registro dos tokens já gastos: não repete
        // a chamada ao Claude (o erro é da aplicação, não da IA) e passa para a equipe.
        const detalhe = erro instanceof Error ? erro.message : String(erro);
        this.logger.error(
          `Turno do SDR na conversa ${conversa.id}: erro ao aplicar a resposta: ${detalhe}`,
        );
        await this.passarParaHumanoSemIa(ctx, cfg, {
          bloqueio: {
            titulo:
              'Não foi possível aplicar a resposta da IA: passou para a equipe',
            motivo: `Erro ao aplicar a resposta da IA: ${detalhe}`,
            mensagem: true,
          },
          processadoAte,
          tipo: 'FALHA',
          uso,
          tentativas,
          avisoAoAdmin: {
            titulo: 'O SDR com IA não conseguiu aplicar uma resposta',
            texto: `A resposta da IA não pôde ser aplicada e a conversa passou para a equipe: ${detalhe.slice(0, 300)}`,
          },
        });
      }
    } finally {
      await this.pararDigitando(ctx, cfg);
    }
  }

  /** As palavras de saída dos Disparos (configuráveis; sem configuração, as padrão). */
  private async palavrasDeSaida(): Promise<readonly string[]> {
    const linha = await this.prisma.configuracao.findUnique({
      where: { chave: CHAVE_CONFIGURACAO_DISPAROS },
    });
    return lerConfiguracaoDisparos(linha?.valor).palavrasDeSaida;
  }

  /**
   * O contato da prospecção pediu para não receber mais (R31.27, R4.6): opt-out
   * no contato (auditado), a despedida da IA e a passagem para a equipe (categoria
   * `opt_out`, sem distribuir de novo se já tem responsável). A IA para.
   */
  private async saidaDaProspeccao(
    ctx: ContextoDeExecucao,
    processadoAte: Date | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      if (!estado || estado.situacao !== 'ATIVA') {
        return;
      }
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      if (!conversa) {
        return;
      }
      await this.efeitos.aplicarOptOutDaProspeccao(tx, conversa.contatoId, {
        prospeccaoId: estado.prospeccaoId,
        conversaId: conversa.id,
      });
      const podeResponder =
        conversa.status !== 'RESOLVIDA' &&
        this.registro
          .buscar(conversa.canal.tipo)
          ?.podeResponder?.(conversa, conversa.canal).pode !== false;
      if (podeResponder) {
        // Resposta a quem escreveu: o opt-out não bloqueia (R4.6).
        await this.efeitos.enviarComoIa(
          tx,
          conversa,
          MENSAGEM_DE_SAIDA_DA_PROSPECCAO,
          { sdrDecisao: 'opt_out' },
        );
      }
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          processadoAte:
            processadoAte &&
            (!estado.processadoAte || processadoAte > estado.processadoAte)
              ? processadoAte
              : undefined,
          mensagensIa: { increment: podeResponder ? 1 : 0 },
        },
      });
      const atualizado = await tx.sdrConversa.findUniqueOrThrow({
        where: { id: estado.id },
      });
      await this.efeitos.passarParaHumano(
        tx,
        atualizado,
        conversa,
        {
          motivo: 'O contato pediu para não receber mais mensagens (opt-out).',
          resumo: estado.resumo ?? '',
          nota: estado.nota,
          temperatura: estado.temperatura,
          categoria: 'opt_out',
        },
        'PASSOU_HUMANO',
        'O contato pediu para não receber mais mensagens: opt-out aplicado e a IA parou',
      );
    });
  }

  private async pararDigitando(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<void> {
    if (ctx.modo !== 'AUTOMATICO') {
      return;
    }
    const adaptador = this.registro.buscar(ctx.conversa.canal.tipo);
    await adaptador
      ?.digitar?.(
        ctx.conversa,
        ctx.conversa.canal,
        false,
        cfg.config.nomeAssistente,
      )
      ?.catch(() => undefined);
  }

  /** O histórico, os dados do contato e a qualificação parcial (só deste contato). */
  private async montarEntrada(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    iniciar: boolean,
    followUp?: string,
  ) {
    const { estado, conversa } = ctx;
    const mensagens = await this.prisma.mensagem.findMany({
      where: {
        conversaId: conversa.id,
        direcao: { in: ['ENTRADA', 'SAIDA'] },
        excluidaEm: null,
        tipo: { not: 'REACAO' },
        OR: [{ status: null }, { status: { not: 'FALHOU' } }],
      },
      orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
      take: MENSAGENS_NO_HISTORICO,
      select: { direcao: true, tipo: true, texto: true, autorTipo: true },
    });
    mensagens.reverse();
    const historico: MensagemParaOModelo[] = mensagens.map((m) => ({
      papel: m.direcao === 'ENTRADA' ? 'lead' : 'equipe',
      texto: m.texto?.trim() || PLACEHOLDER_DE_MIDIA[m.tipo] || '',
    }));
    const ultimoLead = historico.map((m) => m.papel).lastIndexOf('lead');
    const depoisDoLead = historico
      .slice(ultimoLead + 1)
      .map((m) => m.texto)
      .filter(Boolean);
    const valores = await this.valoresDoEstado(estado.id);
    const contexto: ContextoDoTurno = {
      canal: conversa.canal.tipo,
      nome: conversa.contato.nome.trim().split(/\s+/)[0] || null,
      primeiraRespostaDaIa: estado.mensagensIa === 0,
      mensagensDaIa: estado.mensagensIa,
      origem: estado.origem,
      valores,
      nota: estado.nota,
      temperatura: estado.temperatura,
      // No follow-up, o que a IA mandou depois do lead está no histórico (é o que ficou sem resposta).
      depoisDoLead: followUp ? [] : depoisDoLead,
      ...(followUp ? { followUp } : {}),
    };
    return {
      dados: {
        config: cfg.config,
        regras: cfg.regras,
        criterios: cfg.criterios,
        artigos: cfg.artigos,
        contexto,
      },
      mensagens: mensagensDaConversa(
        historico,
        iniciar
          ? '<mensagem_do_lead>\n[a conversa acabou de ser passada para você: apresente-se e continue a partir do que já foi dito]\n</mensagem_do_lead>'
          : undefined,
        followUp ? mensagemDoLead(MENSAGEM_SINTETICA_DO_FOLLOW_UP) : undefined,
        // R31.27: a IA começou a conversa — a abertura fica no histórico.
        estado.origem === 'prospeccao'
          ? mensagemDoLead(MENSAGEM_SINTETICA_DA_PROSPECCAO)
          : undefined,
      ),
    };
  }

  private async valoresDoEstado(
    estadoId: string,
  ): Promise<Map<string, ValorDescoberto>> {
    return this.prisma.$transaction((tx) =>
      this.qualificacao.valoresDoEstado(tx, estadoId),
    );
  }

  // -------------------------------------------------------------------------
  // Falhas e bloqueios
  // -------------------------------------------------------------------------

  private async tratarFalha(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    erro: FalhaDaChamada,
    processadoAte: Date | null,
    ultimaTentativa: boolean,
    followUp = false,
  ): Promise<void> {
    const uso: UsoDeTokensSdr = erro.uso;
    // Só o que pode dar certo na próxima vez refaz o job; 'erro' (4xx da API, como
    // pedido longo demais) e 'resposta_incompleta' (max_tokens) repetem sempre o mesmo resultado.
    const transitoria = [
      'tempo_esgotado',
      'indisponivel',
      'resposta_invalida',
    ].includes(erro.codigo);
    const deterministica =
      erro.codigo === 'erro' || erro.codigo === 'resposta_incompleta';
    this.logger.warn(
      `Turno do SDR na conversa ${ctx.conversa.id} falhou: ${erro.codigo} (${erro.tentativas} tentativa(s))`,
    );
    if (transitoria && !ultimaTentativa) {
      await this.prisma.$transaction(async (tx) => {
        await this.transicoes.registrarDecisao(tx, {
          conversaId: ctx.conversa.id,
          tipo: 'FALHA',
          titulo: followUp
            ? 'A IA não conseguiu escrever o follow-up agora: nova tentativa em instantes'
            : 'A IA não conseguiu responder agora: nova tentativa em instantes',
          motivo: erro.message,
          modo: ctx.modo === 'DESLIGADO' ? null : ctx.modo,
          modelo: cfg.config.modelo,
          uso,
          tentativas: erro.tentativas,
          auditar: false,
        });
        await this.orcamento.avisarSeNecessario(tx);
      });
      // O pg-boss tenta o job de novo (com espera crescente).
      throw erro;
    }
    const chaveRecusada = erro.codigo === 'chave_recusada';
    const titulo = chaveRecusada
      ? 'A chave da Anthropic foi recusada: a IA não consegue responder'
      : transitoria
        ? 'A IA ficou indisponível: passou para a equipe'
        : deterministica
          ? 'A IA não conseguiu montar a resposta: passou para a equipe'
          : 'A IA recusou responder: passou para a equipe';
    await this.passarParaHumanoSemIa(ctx, cfg, {
      bloqueio: {
        // No follow-up o lead está calado: passa para a equipe sem a mensagem de passagem.
        titulo: followUp
          ? `Follow-up não enviado: ${minuscula(titulo)}`
          : titulo,
        motivo: erro.message,
        mensagem: !followUp,
      },
      processadoAte,
      tipo: 'FALHA',
      uso,
      tentativas: erro.tentativas,
      avisoAoAdmin: chaveRecusada
        ? {
            titulo: 'O SDR com IA não consegue responder',
            texto:
              'A Anthropic recusou a chave configurada no servidor (ANTHROPIC_API_KEY). As conversas estão sendo passadas para a equipe.',
          }
        : deterministica
          ? {
              titulo: 'O SDR com IA não consegue montar as respostas',
              texto:
                'O pedido à IA foi recusado ou a resposta passou do limite de saída (por exemplo, base de conhecimento grande demais). As conversas estão sendo passadas para a equipe: revise a base e a configuração.',
            }
          : undefined,
    });
  }

  /**
   * Passa para uma pessoa sem uma resposta da IA (bloqueio ou falha): no
   * automático, com a mensagem de passagem da configuração (se `mensagem`).
   */
  private async passarParaHumanoSemIa(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    p: {
      bloqueio: Omit<BloqueioDoTurno, 'codigo'>;
      processadoAte: Date | null;
      tipo: 'BLOQUEIO' | 'FALHA';
      uso?: UsoDeTokensSdr;
      tentativas?: number;
      avisoAoAdmin?: { titulo: string; texto: string };
    },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      if (!estado || estado.situacao !== 'ATIVA') {
        return;
      }
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      if (!conversa) {
        return;
      }
      const uso = p.uso ?? {
        entrada: 0,
        saida: 0,
        cacheLeitura: 0,
        cacheEscrita: 0,
      };
      let enviou = false;
      if (
        ctx.modo === 'AUTOMATICO' &&
        p.bloqueio.mensagem &&
        conversa.status !== 'RESOLVIDA'
      ) {
        await this.efeitos.enviarComoIa(
          tx,
          conversa,
          cfg.config.mensagemPassagem,
          {
            sdrDecisao: p.tipo.toLowerCase(),
          },
        );
        enviou = true;
      }
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          // Nunca volta no tempo: outro turno pode ter avançado enquanto este rodava.
          processadoAte:
            p.processadoAte &&
            (!estado.processadoAte || p.processadoAte > estado.processadoAte)
              ? p.processadoAte
              : undefined,
          mensagensIa: { increment: enviou ? 1 : 0 },
          ...usoNoEstado(uso),
        },
      });
      const atualizado = await tx.sdrConversa.findUniqueOrThrow({
        where: { id: estado.id },
      });
      await this.efeitos.passarParaHumano(
        tx,
        atualizado,
        conversa,
        {
          motivo: p.bloqueio.motivo,
          resumo: estado.resumo ?? '',
          nota: estado.nota,
          temperatura: estado.temperatura,
        },
        p.tipo,
        p.bloqueio.titulo,
      );
      if (totalDeTokens(uso) > 0) {
        await this.transicoes.registrarDecisao(tx, {
          conversaId: conversa.id,
          tipo: 'FALHA',
          titulo: 'Tokens gastos em tentativas que não deram resposta',
          modo: estado.modo,
          modelo: cfg.config.modelo,
          uso,
          tentativas: p.tentativas,
          auditar: false,
        });
      }
      if (p.avisoAoAdmin) {
        await this.notificacoes.notificarAdmins(tx, {
          tipo: TIPOS_NOTIFICACAO_SDR.FALHA,
          titulo: p.avisoAoAdmin.titulo,
          texto: p.avisoAoAdmin.texto,
          link: '/configuracoes/sdr',
        });
      }
      await this.orcamento.avisarSeNecessario(tx);
    });
  }

  private conversaDoTurno(
    tx: Tx,
    conversaId: string,
  ): Promise<ConversaDoTurno | null> {
    return tx.conversa.findUnique({
      where: { id: conversaId },
      include: {
        canal: { include: { sdr: { select: { modo: true } } } },
        contato: true,
        fila: { select: { area: true } },
      },
    });
  }

  // -------------------------------------------------------------------------
  // Aplicar o resultado
  // -------------------------------------------------------------------------

  private async aplicarTurno(a: {
    ctx: ContextoDeExecucao;
    cfg: ConfiguracaoParaOMotor;
    turno: TurnoDoSdr;
    uso: UsoDeTokensSdr;
    tentativas: number;
    ultimaDoLead: Mensagem | null;
  }): Promise<void> {
    const { ctx, cfg, turno, uso, tentativas, ultimaDoLead } = a;
    const { config, regras } = cfg;
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      const descartar = async (
        titulo: string,
        motivo: string,
      ): Promise<void> => {
        // O turno perdeu a vez, mas os tokens foram gastos: contam no registro.
        await this.transicoes.registrarDecisao(tx, {
          conversaId: ctx.conversa.id,
          tipo: 'BLOQUEIO',
          titulo,
          motivo,
          resposta: turno.resposta,
          modo: ctx.modo === 'DESLIGADO' ? null : ctx.modo,
          modelo: config.modelo,
          baseVersao: config.baseVersao,
          uso,
          tentativas,
          auditar: true,
        });
        if (estado) {
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: usoNoEstado(uso),
          });
        }
        await this.orcamento.avisarSeNecessario(tx);
      };
      if (!estado || !conversa || estado.situacao !== 'ATIVA') {
        await descartar(
          'Resposta da IA descartada: a conversa mudou enquanto ela respondia',
          'A situação do SDR na conversa mudou durante o turno.',
        );
        return;
      }
      if (conversa.status === 'RESOLVIDA') {
        await descartar(
          'Resposta da IA descartada: a conversa foi resolvida',
          'A conversa foi resolvida durante o turno.',
        );
        return;
      }
      if (
        estado.situacaoDesde.getTime() !== ctx.estado.situacaoDesde.getTime()
      ) {
        // Uma pessoa assumiu e devolveu (ou o fluxo chamou a IA) durante o turno: o turno novo responde.
        await descartar(
          'Resposta da IA descartada: a conversa mudou enquanto ela respondia',
          'A IA foi parada e retomada durante o turno.',
        );
        return;
      }
      const jaAtendido = ultimaDoLead
        ? estado.processadoAte !== null &&
          estado.processadoAte.getTime() >= ultimaDoLead.criadoEm.getTime()
        : await this.jaTemTurnoDaIa(tx, estado);
      if (jaAtendido) {
        await descartar(
          'Resposta da IA descartada: outro turno já respondeu a essas mensagens',
          'Outro turno da IA atendeu essas mensagens durante este turno.',
        );
        return;
      }
      const modo = conversa.canal.sdr?.modo ?? 'DESLIGADO';
      if (modo === 'AUTOMATICO') {
        const humano = await tx.mensagem.findFirst({
          where: {
            conversaId: conversa.id,
            direcao: 'SAIDA',
            autorTipo: 'USUARIO',
            criadoEm: { gte: estado.situacaoDesde },
          },
          select: { autorId: true },
        });
        if (humano) {
          await descartar(
            'Resposta da IA descartada: uma pessoa respondeu primeiro',
            'Uma pessoa da equipe escreveu ao lead enquanto a IA respondia.',
          );
          const pessoa = humano.autorId
            ? await tx.usuario.findUnique({
                where: { id: humano.autorId },
                select: { id: true, nome: true },
              })
            : null;
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: {
              situacao: 'HUMANO',
              humanoId: pessoa?.id ?? null,
              motivo: 'Uma pessoa da equipe escreveu ao lead.',
              situacaoDesde: new Date(),
            },
          });
          await this.transicoes.emitir(
            tx,
            conversa.id,
            MOTIVO_DO_AVISO.HUMANO_ASSUMIU,
          );
          return;
        }
      }
      const automatico = modo === 'AUTOMATICO';

      // Critérios, nota e temperatura.
      const anteriores = await this.qualificacao.valoresDoEstado(tx, estado.id);
      const interp = interpretarTurno({
        criterios: cfg.criterios,
        anteriores,
        daIa: turno.criterios,
        acao: turno.acao,
        parametros: {
          notaMinima: config.notaMinimaQualificado,
          faixas: { quente: config.faixaQuente, morno: config.faixaMorno },
          confiancaMinima: regras.confiancaMinima,
        },
      });
      await this.qualificacao.gravarValores(
        tx,
        estado,
        interp.aceitos,
        cfg.criterios,
        ultimaDoLead?.id ?? null,
      );
      const { nota, temperatura } = interp.avaliacao;

      // A ação efetiva e o que a IA diz.
      let acao = interp.acao;
      let motivo = turno.motivo || 'Sem motivo informado.';
      if (interp.motivoDaTroca) {
        motivo = `${motivo} (Não qualificou: ${interp.motivoDaTroca})`.trim();
      }
      let resposta = turno.resposta.trim();
      let usarPassagem = false;
      const semAvancoNovo =
        acao === 'CONTINUAR' && interp.semAvanco
          ? estado.mensagensSemAvanco + 1
          : 0;
      if (acao === 'CONTINUAR') {
        if (regras.semAvanco && semAvancoNovo >= config.maxMensagensSemAvanco) {
          acao = 'PASSAR_HUMANO';
          motivo = `Limite de ${config.maxMensagensSemAvanco} mensagens sem avanço na qualificação.`;
          usarPassagem = true;
        } else if (estado.mensagensIa + 1 >= config.maxMensagensPorConversa) {
          acao = 'PASSAR_HUMANO';
          motivo = `Limite de ${config.maxMensagensPorConversa} mensagens da IA nesta conversa.`;
          usarPassagem = true;
        }
      }
      if (!resposta || (acao === 'PASSAR_HUMANO' && usarPassagem)) {
        resposta = config.mensagemPassagem;
      }
      let vazou = false;
      if (vazaInstrucoesDoSdr(resposta, textoSigilosoDaConfiguracao(cfg))) {
        vazou = true;
        resposta = RESPOSTA_DE_VAZAMENTO_DO_SDR;
      }
      const resumo = turno.resumo || estado.resumo || '';

      // Estado: nota, temperatura, resumo, tokens, contadores.
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          nota,
          temperatura,
          modo: automatico ? 'AUTOMATICO' : 'SUGESTAO',
          resumo: resumo || null,
          motivo,
          mensagensSemAvanco: semAvancoNovo,
          processadoAte: ultimaDoLead?.criadoEm ?? estado.processadoAte,
          ...usoNoEstado(uso),
        },
      });
      const criteriosDaDecisao = turno.criterios.map((c) => ({
        chave: c.chave,
        valor: c.valor,
        confianca: c.confianca,
        aceito: interp.aceitos.some((x) => x.chave === c.chave),
      }));
      const descobertos = interp.aceitos
        .map(
          (v) =>
            cfg.criterios.find((c) => c.chave === v.chave)?.rotulo ?? v.chave,
        )
        .join(', ');
      const titulo = this.tituloDoTurno(automatico, acao, descobertos, nota);
      const decisaoId = await this.transicoes.registrarDecisao(tx, {
        conversaId: conversa.id,
        tipo: 'TURNO',
        acao,
        titulo,
        motivo,
        resumo: resumo || null,
        resposta,
        criterios: criteriosDaDecisao,
        nota,
        temperatura,
        modo,
        modelo: config.modelo,
        baseVersao: config.baseVersao,
        mensagemId: ultimaDoLead?.id ?? null,
        uso,
        tentativas,
      });
      if (vazou) {
        await this.transicoes.registrarDecisao(tx, {
          conversaId: conversa.id,
          tipo: 'BLOQUEIO',
          titulo:
            'A resposta da IA repetia as instruções internas e foi trocada',
          motivo: 'Proteção contra vazamento do prompt de sistema.',
          modo,
          auditar: true,
        });
      }
      const atualizado = await tx.sdrConversa.findUniqueOrThrow({
        where: { id: estado.id },
      });

      if (!automatico) {
        // Sugestão: a IA só propõe. Os campos e a ação esperam a aprovação.
        await this.transicoes.marcarSugestoesObsoletas(tx, conversa.id);
        await tx.sdrSugestao.create({
          data: {
            conversaId: conversa.id,
            decisaoId,
            texto: resposta,
            acao,
            motivo,
            resumo: resumo || null,
            criterios: criteriosDaDecisao,
          },
        });
        await this.orcamento.avisarSeNecessario(tx);
        await this.transicoes.emitir(tx, conversa.id, MOTIVO_DO_AVISO.SUGESTAO);
        return;
      }

      // Automático: escreve nos campos, responde e aplica a ação.
      await this.qualificacao.escreverNosCampos(
        tx,
        atualizado,
        conversa.contatoId,
        conversa.negocioId ? [conversa.negocioId] : [],
        cfg.criterios,
        regras.confiancaMinima,
      );
      await this.efeitos.enviarComoIa(tx, conversa, resposta, { decisaoId });
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          mensagensIa: { increment: 1 },
          ...(estado.primeiraRespostaEm
            ? {}
            : { primeiraRespostaEm: new Date() }),
          // R31.26: a IA falou e a conversa segue com ela: a sequência de follow-up recomeça.
          // (Nas outras ações a situação muda e o gatilho do banco zera o agendamento.)
          ...(acao === 'CONTINUAR'
            ? this.agendamentoInicial(cfg.followUp, conversa.canal)
            : {}),
        },
      });
      const comMensagem = await tx.sdrConversa.findUniqueOrThrow({
        where: { id: estado.id },
      });
      const dados = { motivo, resumo, nota, temperatura };
      if (acao === 'QUALIFICADO') {
        await this.efeitos.qualificar(tx, comMensagem, conversa, cfg, dados);
      } else if (acao === 'DESQUALIFICADO') {
        await this.efeitos.desqualificar(
          tx,
          comMensagem,
          conversa,
          dados,
          cfg.criterios,
        );
      } else if (acao === 'PASSAR_HUMANO') {
        // R31.27: na conversa que a IA começou, "pediu para parar" vira opt-out (R4.6);
        // a resposta da IA (a despedida) já saiu acima.
        const optOut =
          estado.origem === 'prospeccao' &&
          categoriaDaPassagem('PASSOU_HUMANO', 'PASSAR_HUMANO', motivo) ===
            'opt_out';
        if (optOut) {
          await this.efeitos.aplicarOptOutDaProspeccao(tx, conversa.contatoId, {
            prospeccaoId: estado.prospeccaoId,
            conversaId: conversa.id,
          });
        }
        await this.efeitos.passarParaHumano(
          tx,
          comMensagem,
          conversa,
          optOut ? { ...dados, categoria: 'opt_out' } : dados,
        );
      } else {
        await this.transicoes.emitir(tx, conversa.id, MOTIVO_DO_AVISO.TURNO);
      }
      await this.orcamento.avisarSeNecessario(tx);
    });
  }

  // -------------------------------------------------------------------------
  // Follow-up (R31.26)
  // -------------------------------------------------------------------------

  /**
   * O agendamento quando a IA envia no automático e a conversa segue com ela:
   * a 1ª tentativa, ajustada ao horário (desligado: nada agendado).
   */
  private agendamentoInicial(
    followUp: ConfiguracaoDeFollowUp,
    canal: { horarioAtendimento: unknown },
    agora: Date = new Date(),
  ): { followUpEnviados: number; followUpProximoEm: Date | null } {
    return agendamentoInicialDoFollowUp(
      followUp,
      canal.horarioAtendimento,
      agora,
    );
  }

  /**
   * Varredura (todo minuto): reivindica, num `UPDATE … RETURNING` atômico (com
   * `SKIP LOCKED`), até 50 conversas `ATIVA` no automático com o follow-up
   * vencido, zera o vencimento e enfileira o turno de cada uma **na mesma
   * transação**, com a tentativa, o instante da reivindicação e o
   * `situacao_desde` de então (o job não vale depois de uma troca de situação).
   * Duas varreduras ao mesmo tempo nunca pegam a mesma conversa. O job do
   * follow-up tem prioridade menor que o turno do lead. Público para os
   * testes; devolve quantas reivindicou.
   */
  async varrerFollowUps(agora: Date = new Date()): Promise<number> {
    return executarComoAtor(ATOR_DO_SDR, () =>
      this.prisma.$transaction(async (tx) => {
        const vencidos = await tx.$queryRaw<
          {
            conversa_id: string;
            follow_up_enviados: number;
            situacao_desde: Date;
            agora: Date;
          }[]
        >(Prisma.sql`
          UPDATE sdr_conversas s
             SET follow_up_proximo_em = NULL
           WHERE s.id IN (
                   SELECT id FROM sdr_conversas
                    WHERE situacao = 'ATIVA'::situacao_sdr
                      AND modo = 'AUTOMATICO'::modo_sdr
                      AND follow_up_proximo_em <= ${agora}
                    ORDER BY follow_up_proximo_em
                    LIMIT ${LOTE_DA_VARREDURA_FOLLOW_UP}
                    FOR UPDATE SKIP LOCKED)
             AND s.follow_up_proximo_em IS NOT NULL
             AND s.situacao = 'ATIVA'::situacao_sdr
          RETURNING s.conversa_id, s.follow_up_enviados, s.situacao_desde, now() AS agora`);
        for (const v of vencidos) {
          await this.fila.enviar<PedidoDoTurno>(
            FILA_TURNO_SDR,
            {
              conversaId: v.conversa_id,
              followUp: {
                tentativa: v.follow_up_enviados + 1,
                reivindicadoEm: new Date(v.agora).toISOString(),
                situacaoDesde: new Date(v.situacao_desde).toISOString(),
              },
            },
            {
              tx,
              prioridade: PRIORIDADE_DO_FOLLOW_UP,
              tentativas: TENTATIVAS_DO_TURNO,
              intervaloEntreTentativasSegundos:
                ESPERA_ENTRE_TENTATIVAS_SEGUNDOS,
              esperaExponencial: true,
            },
          );
        }
        return vencidos.length;
      }),
    );
  }

  /**
   * Devolve a tentativa ao agendamento (trava ocupada, fora do horário, espera
   * nova maior), se nada mudou desde a reivindicação: mesma situação desde o
   * mesmo instante, nada agendado e a mesma tentativa pendente.
   */
  private async reagendarFollowUp(
    estadoId: string,
    tentativa: number,
    situacaoDesde: Date,
    quando: Date,
  ): Promise<void> {
    await this.prisma.sdrConversa.updateMany({
      where: {
        id: estadoId,
        situacao: 'ATIVA',
        situacaoDesde,
        followUpProximoEm: null,
        followUpEnviados: tentativa - 1,
      },
      data: { followUpProximoEm: quando },
    });
  }

  /**
   * O job do follow-up. Em **todo** caminho de saída (inclusive a falha
   * passageira, que refaz o job), se o lead escreveu e a mensagem ainda não foi
   * atendida, enfileira o turno comum: a resposta dele nunca fica para trás.
   */
  private async turnoDeFollowUp(
    pedido: PedidoDoTurno,
    followUp: NonNullable<PedidoDoTurno['followUp']>,
    ultimaTentativa: boolean,
  ): Promise<void> {
    try {
      await this.executarFollowUp(pedido.conversaId, followUp, ultimaTentativa);
    } finally {
      try {
        await this.turnoParaOQueChegou(pedido.conversaId, 0);
      } catch (erro) {
        this.logger.warn(
          `Follow-up na conversa ${pedido.conversaId}: não foi possível conferir as mensagens do lead: ${erro instanceof Error ? erro.message : String(erro)}`,
        );
      }
    }
  }

  private async executarFollowUp(
    conversaId: string,
    followUp: NonNullable<PedidoDoTurno['followUp']>,
    ultimaTentativa: boolean,
  ): Promise<void> {
    const ctx = await this.carregar(conversaId);
    if (!ctx || ctx.estado.modo !== 'AUTOMATICO') {
      return;
    }
    const { estado, conversa } = ctx;
    if (!this.mesmaSituacao(estado, followUp)) {
      // Job de antes de uma troca de situação (por exemplo, "Devolver"): não vale mais.
      return;
    }
    if (conversa.status === 'RESOLVIDA') {
      await this.transicoes.encerrar(conversa.id);
      return;
    }
    const humano = await this.humanoEscreveuDesde(
      conversa.id,
      estado.situacaoDesde,
    );
    if (humano !== undefined) {
      await this.transicoes.humanoAssumiu(
        conversa.id,
        humano,
        'Uma pessoa da equipe escreveu ao lead.',
      );
      return;
    }
    const dono = await this.pegarTrava(estado.id);
    if (!dono) {
      // Um turno está rodando: a varredura tenta de novo daqui a pouco (se ele não reagendar antes).
      await this.reagendarFollowUp(
        estado.id,
        followUp.tentativa,
        estado.situacaoDesde,
        new Date(Date.now() + ESPERA_DO_FOLLOW_UP_COM_TRAVA_SEGUNDOS * 1000),
      );
      return;
    }
    try {
      // Com a trava na mão, relê tudo: só envia se nada mudou desde a reivindicação.
      const atual = await this.carregar(conversa.id);
      if (!atual) {
        return;
      }
      const cfg = await this.configuracao.paraOMotor();
      const reivindicadoEm = new Date(followUp.reivindicadoEm);
      if (
        !(await this.followUpContinua(atual, cfg, followUp, reivindicadoEm))
      ) {
        return;
      }
      await this.rodarFollowUp(
        atual,
        cfg,
        followUp.tentativa,
        reivindicadoEm,
        ultimaTentativa,
      );
    } finally {
      await this.soltarTrava(estado.id, dono);
    }
  }

  /** O estado ainda é o da reivindicação (mesma situação desde o mesmo instante)? */
  private mesmaSituacao(
    estado: SdrConversa,
    followUp: NonNullable<PedidoDoTurno['followUp']>,
  ): boolean {
    return (
      followUp.situacaoDesde !== undefined &&
      estado.situacaoDesde.getTime() ===
        new Date(followUp.situacaoDesde).getTime()
    );
  }

  /**
   * As condições para seguir com a tentativa (relidas com a trava): situação
   * `ATIVA` no automático e a mesma desde a reivindicação, nada reagendado
   * depois dela, a tentativa esperada (`enviados + 1`), o follow-up ligado,
   * nenhuma mensagem do lead sem resposta (nem depois da última da IA), nenhum
   * fluxo de chatbot, nenhuma mensagem da IA depois da reivindicação e nenhuma
   * mensagem de uma pessoa da equipe depois da última da IA.
   */
  private async followUpContinua(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    followUp: NonNullable<PedidoDoTurno['followUp']>,
    reivindicadoEm: Date,
  ): Promise<boolean> {
    const { estado, conversa } = ctx;
    if (
      estado.situacao !== 'ATIVA' ||
      estado.modo !== 'AUTOMATICO' ||
      ctx.modo === 'SUGESTAO' ||
      !this.mesmaSituacao(estado, followUp) ||
      estado.followUpProximoEm !== null ||
      estado.followUpEnviados + 1 !== followUp.tentativa ||
      !cfg.followUp.ativo
    ) {
      return false;
    }
    if (
      (await this.mensagensNovas(conversa.id, estado.processadoAte)).length > 0
    ) {
      return false;
    }
    if (await this.fluxoDeChatbotAtivo(conversa.id)) {
      return false;
    }
    const [ultimaDoLead, ultimaDaIa] = await Promise.all([
      this.prisma.mensagem.findFirst({
        where: {
          conversaId: conversa.id,
          direcao: 'ENTRADA',
          excluidaEm: null,
          tipo: { not: 'REACAO' },
        },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        select: { criadoEm: true },
      }),
      this.prisma.mensagem.findFirst({
        where: { conversaId: conversa.id, direcao: 'SAIDA', autorTipo: 'IA' },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        select: { criadoEm: true, status: true },
      }),
    ]);
    if (!ultimaDaIa || ultimaDaIa.criadoEm > reivindicadoEm) {
      return false;
    }
    // A última mensagem da IA não saiu (por exemplo, a abertura da prospecção, R31.27):
    // uma "retomada" falaria de algo que o lead nunca recebeu.
    if (ultimaDaIa.status === 'FALHOU') {
      return false;
    }
    if (ultimaDoLead && ultimaDoLead.criadoEm > ultimaDaIa.criadoEm) {
      return false;
    }
    const daEquipe = await this.prisma.mensagem.count({
      where: {
        conversaId: conversa.id,
        direcao: 'SAIDA',
        autorTipo: 'USUARIO',
        criadoEm: { gt: ultimaDaIa.criadoEm },
      },
    });
    return daEquipe === 0;
  }

  /**
   * O último passo da sequência: a última mensagem da IA ou, se for mais nova,
   * a última tentativa que não foi enviada (decisão "Follow-up n não enviado").
   * (Uma decisão antiga nunca passa da mensagem da IA que agendou a sequência atual.)
   */
  private async baseDaSequencia(conversaId: string): Promise<Date | null> {
    const [ultimaDaIa, pulada] = await Promise.all([
      this.prisma.mensagem.findFirst({
        where: { conversaId, direcao: 'SAIDA', autorTipo: 'IA' },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        select: { criadoEm: true },
      }),
      this.prisma.sdrDecisao.findFirst({
        where: {
          conversaId,
          tipo: 'BLOQUEIO',
          titulo: { startsWith: 'Follow-up ', contains: 'não enviado' },
        },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        select: { criadoEm: true },
      }),
    ]);
    const datas = [ultimaDaIa?.criadoEm, pulada?.criadoEm].filter(
      (d): d is Date => d instanceof Date,
    );
    return datas.length > 0
      ? new Date(Math.max(...datas.map((d) => d.getTime())))
      : null;
  }

  private async rodarFollowUp(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    tentativa: number,
    reivindicadoEm: Date,
    ultimaTentativa: boolean,
  ): Promise<void> {
    const { estado, conversa } = ctx;
    const config = cfg.followUp;
    const total = config.tentativas.length;
    const horario = horarioDoFollowUp(
      config,
      conversa.canal.horarioAtendimento,
    );
    // As esperas valem pela configuração atual: o Admin pode tê-las mudado depois do agendamento.
    const base = await this.baseDaSequencia(conversa.id);
    if (base) {
      const devido = vencimentoPelaConfiguracao(
        config,
        estado.followUpEnviados,
        base,
        horario,
      );
      if (devido.getTime() > Date.now() + 1000) {
        // Caiu na próxima abertura do horário: espalha (0 a 10 min), como no agendamento.
        const semHorario = vencimentoPelaConfiguracao(
          config,
          estado.followUpEnviados,
          base,
          null,
        );
        await this.reagendarFollowUp(
          estado.id,
          tentativa,
          estado.situacaoDesde,
          devido > semHorario
            ? new Date(devido.getTime() + variacaoNaAbertura())
            : devido,
        );
        return;
      }
    }
    if (tentativa > total) {
      // A última ficou sem resposta (ou o Admin reduziu a lista): o "ao terminar",
      // que não manda mensagem. SDR ou canal desligado, sem chave e opt-out: como no turno.
      const parada = await this.bloqueioDoTurno(ctx, cfg, { semJanela: true });
      if (parada && BLOQUEIOS_QUE_PASSAM_SEM_MENSAGEM.has(parada.codigo)) {
        await this.passarParaHumanoSemIa(ctx, cfg, {
          bloqueio: { ...parada, mensagem: false },
          processadoAte: estado.processadoAte,
          tipo: 'BLOQUEIO',
        });
        return;
      }
      await this.aplicarAoTerminar(ctx, cfg);
      return;
    }
    const agora = podeEnviarAgora(horario);
    if (!agora.pode) {
      await this.reagendarFollowUp(
        estado.id,
        tentativa,
        estado.situacaoDesde,
        new Date(
          (agora.proximaAbertura?.getTime() ?? Date.now() + 60 * 60_000) +
            variacaoNaAbertura(),
        ),
      );
      return;
    }
    let bloqueio = await this.bloqueioDoTurno(ctx, cfg);
    if (bloqueio?.codigo === 'janela') {
      // WhatsApp oficial com template: vai o template (a última tentativa), se nada mais impede.
      const template = await this.templateDoFollowUp(ctx, cfg);
      if (template) {
        bloqueio = await this.bloqueioDoTurno(ctx, cfg, { semJanela: true });
        if (!bloqueio) {
          await this.enviarFollowUp(ctx, cfg, {
            tentativa,
            total,
            texto: template.texto,
            template,
            motivo: 'A janela de 24 h fechou: o follow-up foi como template.',
            uso: USO_ZERO,
            tentativasDaChamada: 0,
            modelo: null,
            reivindicadoEm,
          });
          return;
        }
      }
    }
    if (bloqueio) {
      if (BLOQUEIOS_QUE_PASSAM_SEM_MENSAGEM.has(bloqueio.codigo)) {
        await this.passarParaHumanoSemIa(ctx, cfg, {
          bloqueio: {
            titulo: `Follow-up não enviado: ${minuscula(bloqueio.titulo)}`,
            motivo: bloqueio.motivo,
            mensagem: false,
          },
          processadoAte: estado.processadoAte,
          tipo: 'BLOQUEIO',
        });
        return;
      }
      await this.aplicarAoTerminar(ctx, cfg, { bloqueio });
      return;
    }
    const passo = config.tentativas[tentativa - 1];
    if (passo.modo === 'TEXTO') {
      const texto = textoComVariaveis(
        passo.texto,
        await this.dadosDoTexto(ctx, cfg),
      );
      if (!texto) {
        // Só variáveis sem valor (por exemplo, a empresa de um contato sem empresa): não manda mensagem vazia.
        await this.aplicarAoTerminar(ctx, cfg, {
          bloqueio: {
            titulo: 'O texto ficou vazio depois das variáveis',
            motivo:
              'As variáveis do texto fixo não têm valor para este contato.',
          },
        });
        return;
      }
      await this.enviarFollowUp(ctx, cfg, {
        tentativa,
        total,
        texto,
        motivo: 'Texto fixo da configuração.',
        uso: USO_ZERO,
        tentativasDaChamada: 0,
        modelo: null,
        reivindicadoEm,
      });
      return;
    }
    await this.followUpDaIa(ctx, cfg, {
      tentativa,
      total,
      instrucao: passo.instrucao,
      reivindicadoEm,
      ultimaTentativa,
    });
  }

  /** Modo `IA`: o Claude escreve a retomada com o mesmo pedido `turno_sdr`. */
  private async followUpDaIa(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    f: {
      tentativa: number;
      total: number;
      instrucao: string;
      reivindicadoEm: Date;
      ultimaTentativa: boolean;
    },
  ): Promise<void> {
    const { estado, conversa } = ctx;
    const ultimaDaIa = await this.prisma.mensagem.findFirst({
      where: { conversaId: conversa.id, direcao: 'SAIDA', autorTipo: 'IA' },
      orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
      select: { criadoEm: true },
    });
    const horario = horarioDoFollowUp(
      cfg.followUp,
      conversa.canal.horarioAtendimento,
    );
    const pedido = instrucaoDoFollowUp({
      tentativa: f.tentativa,
      total: f.total,
      desde: ultimaDaIa?.criadoEm ?? estado.atualizadoEm,
      instrucao: f.instrucao,
      fuso: horario?.fusoHorario ?? FUSO_HORARIO_PADRAO,
    });
    const adaptador = this.registro.buscar(conversa.canal.tipo);
    void adaptador
      ?.digitar?.(conversa, conversa.canal, true, cfg.config.nomeAssistente)
      ?.catch(() => undefined);
    const entrada = await this.montarEntrada(ctx, cfg, false, pedido);
    let valor: TurnoDoSdr;
    let uso: UsoDeTokensSdr;
    let tentativas: number;
    try {
      const resultado = await this.chamada.executar(
        montarPedidoDoSdr(entrada.dados, entrada.mensagens),
        OBSERVADOR_NULO,
        conferirTurnoDoSdr,
        new AbortController().signal,
      );
      valor = resultado.valor;
      uso = resultado.uso;
      tentativas = resultado.tentativas;
    } catch (erro) {
      await this.pararDigitando(ctx, cfg);
      if (!(erro instanceof FalhaDaChamada)) {
        throw erro;
      }
      await this.tratarFalha(
        ctx,
        cfg,
        erro,
        estado.processadoAte,
        f.ultimaTentativa,
        true,
      );
      return;
    }
    try {
      const resposta = valor.resposta.trim();
      // Resposta vazia, outra ação (o texto foi escrito para passar à equipe ou
      // desqualificar) ou vazamento (R31.9, inclusive do pedido de follow-up):
      // a tentativa não sai, conta como usada e a próxima é agendada.
      const naoEnviada = !resposta
        ? {
            titulo: 'a IA não escreveu a mensagem',
            motivo: 'A resposta da IA veio vazia.',
          }
        : valor.acao !== 'CONTINUAR'
          ? {
              titulo: `a IA pediu outra ação (${valor.acao.toLowerCase()})`,
              motivo:
                valor.motivo ||
                'A IA pediu outra ação: um follow-up só retoma a conversa.',
            }
          : vazaInstrucoesDoSdr(
                resposta,
                `${textoSigilosoDaConfiguracao(cfg)}\n${textoSigilosoDoFollowUp(f.instrucao)}`,
              )
            ? {
                titulo: 'a resposta repetia as instruções internas',
                motivo: 'Proteção contra vazamento do prompt de sistema.',
              }
            : null;
      if (naoEnviada) {
        await this.pularTentativa(ctx, cfg, {
          tentativa: f.tentativa,
          titulo: `Follow-up ${f.tentativa} não enviado: ${naoEnviada.titulo}`,
          motivo: naoEnviada.motivo,
          resposta,
          uso,
          tentativasDaChamada: tentativas,
        });
        return;
      }
      // Um follow-up não descobre critérios: os devolvidos ficam de fora.
      const motivo = [
        valor.motivo || 'Retomada da conversa.',
        valor.criterios.length > 0
          ? '(Follow-up: os critérios devolvidos foram ignorados.)'
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      if (this.opcoes.simularDigitacao) {
        await esperar(
          Math.min(
            this.opcoes.digitandoMaximoMs,
            Math.max(
              this.opcoes.digitandoMinimoMs,
              resposta.length * this.opcoes.digitandoPorCaractereMs,
            ),
          ),
        );
      }
      await this.enviarFollowUp(ctx, cfg, {
        tentativa: f.tentativa,
        total: f.total,
        texto: resposta,
        turno: valor,
        motivo,
        uso,
        tentativasDaChamada: tentativas,
        modelo: cfg.config.modelo,
        reivindicadoEm: f.reivindicadoEm,
      });
    } finally {
      await this.pararDigitando(ctx, cfg);
    }
  }

  /**
   * A tentativa da IA que não serve (vazia, outra ação, vazamento): nada sai.
   * Registra o `BLOQUEIO` com os tokens, conta a tentativa como usada e agenda a
   * próxima (ou o "ao terminar", se era a última) — se nada mudou.
   */
  private async pularTentativa(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    p: {
      tentativa: number;
      titulo: string;
      motivo: string;
      resposta: string;
      uso: UsoDeTokensSdr;
      tentativasDaChamada: number;
    },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      await this.transicoes.registrarDecisao(tx, {
        conversaId: ctx.conversa.id,
        tipo: 'BLOQUEIO',
        titulo: p.titulo,
        motivo: p.motivo,
        resposta: p.resposta || null,
        modo: 'AUTOMATICO',
        modelo: cfg.config.modelo,
        baseVersao: cfg.config.baseVersao,
        uso: p.uso,
        tentativas: p.tentativasDaChamada,
        auditar: true,
      });
      if (estado) {
        await tx.sdrConversa.update({
          where: { id: estado.id },
          data: usoNoEstado(p.uso),
        });
      }
      await this.orcamento.avisarSeNecessario(tx);
      if (
        !estado ||
        !conversa ||
        estado.situacao !== 'ATIVA' ||
        conversa.status === 'RESOLVIDA' ||
        estado.situacaoDesde.getTime() !== ctx.estado.situacaoDesde.getTime() ||
        estado.followUpProximoEm !== null ||
        estado.followUpEnviados + 1 !== p.tentativa ||
        (await this.mensagensDoLeadSemResposta(tx, conversa.id, estado)) > 0
      ) {
        return;
      }
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          followUpEnviados: p.tentativa,
          followUpProximoEm: agendamentoDepoisDoEnvio(
            cfg.followUp,
            p.tentativa,
            new Date(),
            horarioDoFollowUp(cfg.followUp, conversa.canal.horarioAtendimento),
            variacaoNaAbertura(),
          ),
        },
      });
      await this.transicoes.emitir(tx, conversa.id, MOTIVO_DO_AVISO.FOLLOW_UP);
    });
  }

  /**
   * O contato não aceita template agora? A marcação "não contatar por WhatsApp"
   * (fora da janela, R4.6) ou, em template de marketing, o opt-out de marketing —
   * as mesmas que o adaptador do WhatsApp oficial confere no envio.
   */
  private async contatoRecusaTemplate(
    db: Pick<Tx, 'contato'>,
    contatoId: string,
    categoria: string | null,
  ): Promise<boolean> {
    const contato = await db.contato.findUnique({
      where: { id: contatoId },
      select: {
        etiquetas: true,
        camposPersonalizados: true,
        optOutMarketing: true,
      },
    });
    return (
      !contato ||
      naoContatarPorWhatsapp(contato) ||
      (categoria === 'MARKETING' && contato.optOutMarketing)
    );
  }

  /** Mensagens do lead depois de `processadoAte` (o turno comum cuida delas). */
  private mensagensDoLeadSemResposta(
    tx: Tx,
    conversaId: string,
    estado: Pick<SdrConversa, 'processadoAte'>,
  ): Promise<number> {
    return tx.mensagem.count({
      where: {
        conversaId,
        direcao: 'ENTRADA',
        excluidaEm: null,
        tipo: { not: 'REACAO' },
        ...(estado.processadoAte
          ? { criadoEm: { gt: estado.processadoAte } }
          : {}),
      },
    });
  }

  /** O contato, a assistente e o canal para as variáveis do texto fixo e do template. */
  private async dadosDoTexto(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<DadosDoTextoDoFollowUp> {
    const { conversa } = ctx;
    const empresa = conversa.contato.empresaId
      ? await this.prisma.empresa.findUnique({
          where: { id: conversa.contato.empresaId },
          select: { nome: true },
        })
      : null;
    return {
      contato: {
        nome: conversa.contato.nome,
        email: conversa.contato.email,
        telefone: conversa.contato.telefone,
        empresa: empresa?.nome ?? null,
      },
      nomeAssistente: cfg.config.nomeAssistente,
      canal: { nome: conversa.canal.nome },
      fusoHorario:
        horarioDoFollowUp(cfg.followUp, conversa.canal.horarioAtendimento)
          ?.fusoHorario ?? FUSO_HORARIO_PADRAO,
    };
  }

  /**
   * O template do follow-up do canal (WhatsApp oficial), preenchido e conferido
   * pelo adaptador. Nulo se não há, se deixou de estar aprovado, se pede mídia
   * ou se uma variável ficou vazia: então o follow-up não é enviado.
   */
  private async templateDoFollowUp(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<TemplatePreparado | null> {
    const { conversa } = ctx;
    if (conversa.canal.tipo !== 'WHATSAPP_OFICIAL') {
      return null;
    }
    const adaptador = this.registro.buscar(conversa.canal.tipo);
    if (!adaptador?.prepararTemplate) {
      return null;
    }
    const linha = await this.prisma.sdrCanal.findUnique({
      where: { canalId: conversa.canalId },
      select: { templateFollowUp: true },
    });
    const escolhido = lerTemplateDeFollowUp(linha?.templateFollowUp);
    if (!escolhido) {
      return null;
    }
    const modelo = await this.prisma.whatsappOficialTemplate.findFirst({
      where: {
        canalId: conversa.canalId,
        nome: escolhido.nome,
        idioma: escolhido.idioma,
        status: 'APPROVED',
      },
      select: { id: true, categoria: true },
    });
    if (!modelo) {
      return null;
    }
    // A mesma marcação que o adaptador oficial confere: sem ela, o envio falharia lá.
    if (
      await this.contatoRecusaTemplate(
        this.prisma,
        conversa.contatoId,
        modelo.categoria,
      )
    ) {
      return null;
    }
    const dados = await this.dadosDoTexto(ctx, cfg);
    const corpo = (escolhido.variaveis?.corpo ?? []).map((v) =>
      textoComVariaveis(v, dados),
    );
    if (corpo.some((v) => !v)) {
      return null;
    }
    try {
      const preparado = await adaptador.prepararTemplate(
        conversa.canal,
        { templateId: modelo.id, variaveis: { corpo } },
        { arquivoMime: null },
      );
      return preparado.tipo === 'TEXTO' ? preparado : null;
    } catch (erro) {
      this.logger.warn(
        `Follow-up na conversa ${conversa.id}: o template "${escolhido.nome}" não serviu: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
      return null;
    }
  }

  /**
   * Envia a tentativa (com o estado travado, conferindo tudo de novo): decisão
   * `FOLLOW_UP`, mensagem como `IA`, contadores, tokens e o próximo
   * agendamento. Se algo mudou enquanto a IA escrevia (o lead escreveu, uma
   * pessoa assumiu, outra mensagem da IA saiu), descarta com os tokens contados.
   */
  private async enviarFollowUp(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    e: EnvioDoFollowUp,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      const descartar = async (titulo: string, motivo: string) => {
        await this.transicoes.registrarDecisao(tx, {
          conversaId: ctx.conversa.id,
          tipo: 'BLOQUEIO',
          titulo,
          motivo,
          resposta: e.texto,
          modo: 'AUTOMATICO',
          modelo: e.modelo,
          baseVersao: e.modelo ? cfg.config.baseVersao : null,
          uso: e.uso,
          tentativas: e.tentativasDaChamada || 1,
          auditar: true,
        });
        if (estado) {
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: usoNoEstado(e.uso),
          });
        }
        await this.orcamento.avisarSeNecessario(tx);
      };
      if (
        !estado ||
        !conversa ||
        estado.situacao !== 'ATIVA' ||
        conversa.status === 'RESOLVIDA' ||
        estado.situacaoDesde.getTime() !== ctx.estado.situacaoDesde.getTime() ||
        estado.followUpProximoEm !== null ||
        estado.followUpEnviados + 1 !== e.tentativa ||
        conversa.canal.sdr?.modo !== 'AUTOMATICO'
      ) {
        await descartar(
          'Follow-up descartado: a conversa mudou enquanto a IA escrevia',
          'A situação do SDR na conversa mudou antes do envio do follow-up.',
        );
        return;
      }
      const [doLead, daEquipe, daIa] = await Promise.all([
        tx.mensagem.count({
          where: {
            conversaId: conversa.id,
            direcao: 'ENTRADA',
            excluidaEm: null,
            tipo: { not: 'REACAO' },
            ...(estado.processadoAte
              ? { criadoEm: { gt: estado.processadoAte } }
              : {}),
          },
        }),
        tx.mensagem.count({
          where: {
            conversaId: conversa.id,
            direcao: 'SAIDA',
            autorTipo: 'USUARIO',
            criadoEm: { gte: estado.situacaoDesde },
          },
        }),
        tx.mensagem.count({
          where: {
            conversaId: conversa.id,
            direcao: 'SAIDA',
            autorTipo: 'IA',
            criadoEm: { gt: e.reivindicadoEm },
          },
        }),
      ]);
      if (doLead > 0) {
        await descartar(
          'Follow-up descartado: o lead escreveu enquanto a IA escrevia',
          'O lead respondeu antes do envio do follow-up.',
        );
        return;
      }
      if (daEquipe > 0 || daIa > 0) {
        await descartar(
          'Follow-up descartado: outra mensagem saiu antes',
          'Uma pessoa da equipe ou a IA escreveu ao lead antes do envio do follow-up.',
        );
        return;
      }
      // O que foi conferido antes da chamada à IA pode ter mudado enquanto ela escrevia:
      // a configuração (ligado? horário?), a janela do canal e o que o contato aceita.
      const configAtual = lerFollowUp(
        (
          await tx.sdrConfiguracao.findUnique({
            where: { chave: 'padrao' },
            select: { followUp: true },
          })
        )?.followUp,
      );
      const reagendarNaTransacao = (quando: Date) =>
        tx.sdrConversa.update({
          where: { id: estado.id },
          data: { followUpProximoEm: quando },
        });
      if (!configAtual.ativo) {
        await descartar(
          'Follow-up descartado: o follow-up foi desligado',
          'O Admin desligou o follow-up enquanto a IA escrevia.',
        );
        return;
      }
      const horarioAtual = horarioDoFollowUp(
        configAtual,
        conversa.canal.horarioAtendimento,
      );
      const abertura = podeEnviarAgora(horarioAtual);
      if (!abertura.pode) {
        await descartar(
          'Follow-up descartado: fora do horário de envio',
          'O horário de envio do follow-up fechou enquanto a IA escrevia.',
        );
        await reagendarNaTransacao(
          new Date(
            (abertura.proximaAbertura?.getTime() ?? Date.now() + 60 * 60_000) +
              variacaoNaAbertura(),
          ),
        );
        return;
      }
      const recusa = e.template
        ? (await this.contatoRecusaTemplate(
            tx,
            conversa.contatoId,
            categoriaDoTemplate(e.template),
          ))
          ? 'O contato não aceita template agora (não contatar por WhatsApp ou opt-out).'
          : null
        : conversa.contato.optOutMarketing || conversa.contato.excluidoEm
          ? 'O contato ficou com opt-out enquanto a IA escrevia.'
          : this.registro
                .buscar(conversa.canal.tipo)
                ?.podeResponder?.(conversa, conversa.canal).pode === false
            ? 'A janela de resposta do canal fechou enquanto a IA escrevia.'
            : null;
      if (recusa) {
        await descartar(
          'Follow-up descartado: o canal ou o contato não aceita a mensagem agora',
          recusa,
        );
        // A varredura reavalia já: a regra decide (template, "ao terminar" ou passar sem mensagem).
        await reagendarNaTransacao(new Date());
        return;
      }
      const viaTemplate = e.template !== undefined;
      const enviados = viaTemplate
        ? Math.max(e.tentativa, e.total)
        : e.tentativa;
      const decisaoId = await this.transicoes.registrarDecisao(tx, {
        conversaId: conversa.id,
        tipo: 'FOLLOW_UP',
        acao: 'CONTINUAR',
        titulo: `Follow-up ${e.tentativa} de ${e.total} enviado${viaTemplate ? ' como template' : ''}`,
        motivo: e.motivo,
        resumo: e.turno?.resumo || null,
        resposta: e.texto,
        nota: estado.nota,
        temperatura: estado.temperatura,
        modo: 'AUTOMATICO',
        modelo: e.modelo,
        baseVersao: e.modelo ? cfg.config.baseVersao : null,
        uso: e.uso,
        tentativas: e.tentativasDaChamada || 1,
      });
      await this.efeitos.enviarComoIa(
        tx,
        conversa,
        e.texto,
        e.template
          ? {
              ...(e.template.metadados as Prisma.InputJsonObject),
              decisaoId,
              sdrDecisao: 'follow_up',
            }
          : { decisaoId, sdrDecisao: 'follow_up' },
      );
      const agora = new Date();
      await tx.sdrConversa.update({
        where: { id: estado.id },
        data: {
          mensagensIa: { increment: 1 },
          followUpEnviados: enviados,
          followUpProximoEm: agendamentoDepoisDoEnvio(
            configAtual,
            enviados,
            agora,
            horarioAtual,
            variacaoNaAbertura(),
          ),
          ...usoNoEstado(e.uso),
        },
      });
      await this.transicoes.emitir(tx, conversa.id, MOTIVO_DO_AVISO.FOLLOW_UP);
      await this.orcamento.avisarSeNecessario(tx);
    });
  }

  /**
   * O "ao terminar" (R31.26): a última tentativa ficou sem resposta, ou um
   * bloqueio (janela sem template, orçamento, limite) impediu o envio. Não manda
   * nada ao lead. `MANTER` deixa com a IA; `ENCERRAR` resolve a conversa como
   * sistema, sem pesquisa; `PASSAR_EQUIPE` passa sem mensagem (`sem_resposta`);
   * `DESQUALIFICAR` desqualifica com o evento.
   */
  private async aplicarAoTerminar(
    ctx: ContextoDeExecucao,
    cfg: ConfiguracaoParaOMotor,
    p: {
      bloqueio?: Pick<BloqueioDoTurno, 'titulo' | 'motivo'>;
      uso?: UsoDeTokensSdr;
      tentativas?: number;
      resposta?: string;
    } = {},
  ): Promise<void> {
    const acao = cfg.followUp.aoTerminar.acao;
    await this.prisma.$transaction(async (tx) => {
      const estado = await this.transicoes.travarEstado(tx, ctx.conversa.id);
      const conversa = await this.conversaDoTurno(tx, ctx.conversa.id);
      const uso = p.uso ?? USO_ZERO;
      if (p.bloqueio || totalDeTokens(uso) > 0) {
        await this.transicoes.registrarDecisao(tx, {
          conversaId: ctx.conversa.id,
          tipo: 'BLOQUEIO',
          titulo: `Follow-up não enviado: ${minuscula(p.bloqueio?.titulo ?? 'a conversa mudou')}`,
          motivo: p.bloqueio?.motivo ?? null,
          resposta: p.resposta || null,
          modo: 'AUTOMATICO',
          modelo: totalDeTokens(uso) > 0 ? cfg.config.modelo : null,
          uso,
          tentativas: p.tentativas,
          auditar: true,
        });
        if (estado) {
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: usoNoEstado(uso),
          });
        }
        await this.orcamento.avisarSeNecessario(tx);
      }
      if (
        !estado ||
        !conversa ||
        estado.situacao !== 'ATIVA' ||
        conversa.status === 'RESOLVIDA' ||
        estado.situacaoDesde.getTime() !== ctx.estado.situacaoDesde.getTime() ||
        estado.followUpProximoEm !== null
      ) {
        return;
      }
      const pendentes = await tx.mensagem.count({
        where: {
          conversaId: conversa.id,
          direcao: 'ENTRADA',
          excluidaEm: null,
          tipo: { not: 'REACAO' },
          ...(estado.processadoAte
            ? { criadoEm: { gt: estado.processadoAte } }
            : {}),
        },
      });
      if (pendentes > 0) {
        // O lead escreveu: o turno comum cuida dele.
        return;
      }
      const n = estado.followUpEnviados;
      const titulo =
        n > 0
          ? `Sem resposta depois de ${n} follow-up${n === 1 ? '' : 's'}: ${DESFECHO_DO_AO_TERMINAR[acao]}`
          : `Follow-up encerrado sem envio: ${DESFECHO_DO_AO_TERMINAR[acao]}`;
      const dados = {
        motivo: MOTIVO_SEM_RESPOSTA,
        resumo: estado.resumo ?? '',
        nota: estado.nota,
        temperatura: estado.temperatura,
      };
      switch (acao) {
        case 'MANTER':
          await this.transicoes.registrarDecisao(tx, {
            conversaId: conversa.id,
            tipo: 'FOLLOW_UP',
            titulo,
            motivo: MOTIVO_SEM_RESPOSTA,
            modo: 'AUTOMATICO',
          });
          // Zera a sequência: um job repetido deste "ao terminar" não passa mais na conferência.
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: { followUpEnviados: 0, followUpProximoEm: null },
          });
          await this.transicoes.emitir(
            tx,
            conversa.id,
            MOTIVO_DO_AVISO.FOLLOW_UP,
          );
          return;
        case 'ENCERRAR':
          await this.transicoes.registrarDecisao(tx, {
            conversaId: conversa.id,
            tipo: 'FOLLOW_UP',
            titulo,
            motivo: MOTIVO_SEM_RESPOSTA,
            modo: 'AUTOMATICO',
          });
          await tx.sdrConversa.update({
            where: { id: estado.id },
            data: {
              situacao: 'ENCERRADA',
              motivo: MOTIVO_SEM_RESPOSTA,
              situacaoDesde: new Date(),
              execucaoDesde: null,
            },
          });
          await this.transicoes.marcarSugestoesObsoletas(tx, conversa.id);
          await this.conversasAtendimento.resolverPeloSistema(tx, conversa.id, {
            aviso:
              'Conversa resolvida pela IA: o lead não respondeu ao follow-up.',
            resumoDaAuditoria: `Conversa com "${conversa.contato.nome}" resolvida pela IA: o lead não respondeu ao follow-up`,
          });
          await this.transicoes.emitir(
            tx,
            conversa.id,
            MOTIVO_DO_AVISO.ENCERRADA,
          );
          return;
        case 'PASSAR_EQUIPE':
          await this.efeitos.passarParaHumano(
            tx,
            estado,
            conversa,
            { ...dados, categoria: 'sem_resposta' },
            'PASSOU_HUMANO',
            titulo,
          );
          return;
        case 'DESQUALIFICAR':
          await this.efeitos.desqualificar(
            tx,
            estado,
            conversa,
            dados,
            cfg.criterios,
          );
          return;
      }
    });
  }

  private tituloDoTurno(
    automatico: boolean,
    acao: string,
    descobertos: string,
    nota: number,
  ): string {
    const verbo = automatico ? 'Respondeu' : 'Sugeriu uma resposta';
    const partes = [verbo];
    if (descobertos) {
      partes.push(`descobriu: ${descobertos}`);
    }
    partes.push(`nota ${nota}`);
    if (acao !== 'CONTINUAR') {
      partes.push(
        acao === 'QUALIFICADO'
          ? 'qualificado'
          : acao === 'DESQUALIFICADO'
            ? 'desqualificado'
            : 'passar para a equipe',
      );
    }
    return partes.join(' · ');
  }
}

function usoNoEstado(uso: UsoDeTokensSdr) {
  return {
    tokensEntrada: { increment: uso.entrada },
    tokensSaida: { increment: uso.saida },
    tokensCacheLeitura: { increment: uso.cacheLeitura },
    tokensCacheEscrita: { increment: uso.cacheEscrita },
  };
}

/** Primeira letra minúscula (para compor "Follow-up não enviado: …"). */
function minuscula(texto: string): string {
  return texto.charAt(0).toLocaleLowerCase('pt-BR') + texto.slice(1);
}

/** A categoria gravada em `metadados.template` do template preparado (`MARKETING`, `UTILITY`…). */
function categoriaDoTemplate(template: TemplatePreparado): string | null {
  const dados = template.metadados.template;
  const categoria =
    typeof dados === 'object' && dados !== null
      ? (dados as { categoria?: unknown }).categoria
      : null;
  return typeof categoria === 'string' ? categoria : null;
}
