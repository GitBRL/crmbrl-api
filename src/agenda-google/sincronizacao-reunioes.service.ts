import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { horarioDeTrabalhoDe } from '../atividades/agenda';
import {
  type DadosDaSincronizacaoGoogle,
  FILA_SINCRONIZAR_REUNIAO_GOOGLE,
  pedirSincronizacaoGoogle,
  PRIORIDADE_DO_LOTE,
  PRIORIDADE_INTERATIVA,
} from '../atividades/sincronizacao-google';
import {
  NaoEncontradoException,
  RegraVioladaException,
} from '../comum/erros/excecoes';
import { executarComoSistemaNoBanco } from '../comum/contexto/contexto-requisicao';
import { AMBIENTE, type Ambiente } from '../config/ambiente';
import { EventosDominioService } from '../eventos/eventos-dominio.service';
import { FilaService, type Trabalho } from '../fila/fila.service';
import type { Prisma } from '../generated/prisma/client';
import { LogsTecnicosService } from '../logs/logs-tecnicos.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  alterarEvento,
  apagarEvento,
  type EnvioDeAvisos,
  ErroDoGoogle,
  type EventoDoGoogle,
  inserirEvento,
  obterEvento,
} from './cliente-google';
import { ConexaoAgendaGoogleService } from './conexao-agenda-google.service';

/** Retentativas das falhas passageiras (429, 5xx, rede), com espera exponencial. */
export const TENTATIVAS_DA_SINCRONIZACAO = 5;
/** Enquanto o Google cria o Meet (`pending`), confere de novo a cada tanto, no máximo tantas vezes. */
const ESPERA_DO_MEET_SEGUNDOS = 5;
const CONFERENCIAS_DO_MEET = 6;

const SELECAO = {
  id: true,
  tipo: true,
  titulo: true,
  descricao: true,
  status: true,
  inicioEm: true,
  fimEm: true,
  responsavelId: true,
  gerarMeet: true,
  convidarContato: true,
  googleEventoId: true,
  googleUsuarioId: true,
  googleEventoLink: true,
  meetLink: true,
  googleVersao: true,
  googleConteudo: true,
  googleConvidado: true,
  contato: { select: { nome: true, email: true } },
  negocio: { select: { titulo: true } },
  responsavel: { select: { nome: true, horarioDeTrabalho: true } },
} satisfies Prisma.AtividadeSelect;

type ReuniaoLida = Prisma.AtividadeGetPayload<{ select: typeof SELECAO }>;

/** O id do evento criado pelo CRM: base32hex (a–v, 0–9), estável por atividade e versão (idempotente). */
export function idDoEvento(atividadeId: string, versao: number): string {
  return `${atividadeId.replace(/-/g, '').toLowerCase()}v${versao}`;
}

/** O que o CRM manda ao Google (sem o Meet), e o resumo que evita patch sem mudança. */
export function conteudoDoEvento(
  reuniao: ReuniaoLida,
  urlPublica: string,
): {
  corpo: Record<string, unknown>;
  resumo: string;
  avisos: EnvioDeAvisos;
  convidado: string | null;
} {
  const fuso = horarioDeTrabalhoDe(
    reuniao.responsavel.horarioDeTrabalho,
  ).fusoHorario;
  const link = `${urlPublica}/atividades?atividade=${reuniao.id}`;
  const linhas = [
    'Reunião agendada no BRL CRM.',
    reuniao.contato
      ? `Contato: ${reuniao.contato.nome}${reuniao.contato.email ? ` (${reuniao.contato.email})` : ''}`
      : null,
    reuniao.negocio ? `Negócio: ${reuniao.negocio.titulo}` : null,
    `Responsável: ${reuniao.responsavel.nome}`,
    `Abrir no CRM: ${link}`,
    reuniao.descricao ? `\n${reuniao.descricao}` : null,
  ].filter((linha): linha is string => linha !== null);
  const convidar =
    reuniao.convidarContato && reuniao.contato?.email
      ? reuniao.contato.email
      : null;
  const corpo: Record<string, unknown> = {
    summary: reuniao.titulo,
    // Apagado na agenda pela pessoa, o evento volta como `cancelled` (não 404): o patch o restaura.
    status: 'confirmed',
    description: linhas.join('\n').slice(0, 8000),
    start: {
      dateTime: (reuniao.inicioEm as Date).toISOString(),
      timeZone: fuso,
    },
    end: {
      dateTime: (reuniao.fimEm as Date).toISOString(),
      timeZone: fuso,
    },
    extendedProperties: { private: { crmAtividadeId: reuniao.id } },
    ...(/^https?:\/\//.test(urlPublica)
      ? { source: { title: 'BRL CRM', url: link } }
      : {}),
    // Só na criação; na alteração os convidados são mesclados com os do Google (mesclarConvidados).
    ...(convidar ? { attendees: [{ email: convidar }] } : {}),
  };
  const resumo = createHash('sha256')
    .update(JSON.stringify([corpo, reuniao.gerarMeet]))
    .digest('base64url')
    .slice(0, 32);
  return {
    corpo,
    resumo,
    avisos: convidar ? 'all' : 'none',
    convidado: convidar,
  };
}

const mesmoEmail = (a: unknown, b: string | null): boolean =>
  b !== null && typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * Os convidados do evento depois de trocar o contato convidado (R6.12): tira o convidado anterior,
 * põe o novo (mantendo a resposta dele, se já estava) e preserva quem a pessoa adicionou no Google.
 */
export function mesclarConvidados(
  atuais: readonly Record<string, unknown>[],
  antes: string | null,
  depois: string | null,
): Record<string, unknown>[] {
  const ficam = atuais.filter(
    (c) => !mesmoEmail(c.email, antes) && !mesmoEmail(c.email, depois),
  );
  if (depois) {
    ficam.push(
      atuais.find((c) => mesmoEmail(c.email, depois)) ?? { email: depois },
    );
  }
  return ficam;
}

/** O evento deve existir na agenda do responsável? */
function querEvento(
  reuniao: ReuniaoLida,
  responsavelConectado: boolean,
): boolean {
  if (
    reuniao.tipo !== 'REUNIAO' ||
    !reuniao.inicioEm ||
    !reuniao.fimEm ||
    !responsavelConectado
  ) {
    return false;
  }
  if (reuniao.status === 'PENDENTE') return true;
  // Concluída: o evento que já existe fica (a reunião aconteceu); não se cria evento novo.
  return (
    reuniao.status === 'CONCLUIDA' &&
    reuniao.googleEventoId !== null &&
    reuniao.googleUsuarioId === reuniao.responsavelId
  );
}

/**
 * Reunião → evento no Google Agenda do responsável (G11, R6.12). Um job por atividade (fila
 * `agenda-google.sincronizar-reuniao`) lê o estado ATUAL da atividade e reconcilia: cria o evento
 * (com id próprio e `requestId` do Meet estáveis — idempotente), atualiza o que mudou, move de
 * agenda quando o responsável muda e apaga quando a reunião é cancelada ou deixa de ser reunião.
 * Falhas passageiras (429, 5xx, rede) tentam de novo com espera; as demais ficam em ERRO com a
 * mensagem, e "Tentar de novo" pede outra vez.
 */
@Injectable()
export class SincronizacaoReunioesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly conexoes: ConexaoAgendaGoogleService,
    private readonly fila: FilaService,
    private readonly logs: LogsTecnicosService,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
    private readonly eventos?: EventosDominioService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.fila.trabalhar<DadosDaSincronizacaoGoogle>(
      FILA_SINCRONIZAR_REUNIAO_GOOGLE,
      (trabalho) => this.executar(trabalho),
      {
        tentativas: TENTATIVAS_DA_SINCRONIZACAO,
        intervaloEntreTentativasSegundos: 15,
        esperaExponencial: true,
        esperaMaximaSegundos: 600,
        prazoDeExecucaoSegundos: 120,
        // Duas ao mesmo tempo por réplica: o lote não trava tudo e a cota do Google (por
        // usuário e por projeto) fica longe do limite.
        concorrencia: 2,
      },
    );
    // O evento leva nome e e-mail do contato e o título do negócio (descrição, convite): mudou ou
    // foi anonimizado (LGPD, R4.6), as reuniões que já estão no Google são atualizadas.
    this.eventos?.registrarManipulador<{
      contatoId: string;
      camposAlterados?: string[];
      anonimizado?: boolean;
    }>(
      'contato.atualizado',
      async ({ dados }) => {
        const campos = dados.camposAlterados ?? [];
        if (
          dados.anonimizado ||
          campos.includes('nome') ||
          campos.includes('email')
        ) {
          await this.pedirDasReunioesNoGoogle({ contatoId: dados.contatoId });
        }
      },
      'agenda-google-contato',
    );
    this.eventos?.registrarManipulador<{
      negocioId: string;
      alteracoes?: Record<string, unknown>;
    }>(
      'negocio.atualizado',
      async ({ dados }) => {
        if (dados.alteracoes && 'titulo' in dados.alteracoes) {
          await this.pedirDasReunioesNoGoogle({ negocioId: dados.negocioId });
        }
      },
      'agenda-google-negocio',
    );
  }

  /** Re-sincroniza as atividades do contato ou do negócio que têm evento no Google. */
  private async pedirDasReunioesNoGoogle(
    filtro: { contatoId: string } | { negocioId: string },
  ): Promise<void> {
    const atividades = await executarComoSistemaNoBanco(() =>
      this.prisma.atividade.findMany({
        where: { ...filtro, googleEventoId: { not: null } },
        select: { id: true },
      }),
    );
    if (atividades.length === 0) return;
    await this.prisma.$transaction((tx) =>
      pedirSincronizacaoGoogle(
        tx,
        this.fila,
        atividades.map(({ id }) => id),
        PRIORIDADE_DO_LOTE,
      ),
    );
  }

  /** `POST /atividades/:id/google/sincronizar` — "Tentar de novo" (quem pede já viu a atividade). */
  async pedirDeNovo(atividadeId: string): Promise<void> {
    const atividade = await this.prisma.atividade.findUnique({
      where: { id: atividadeId },
      select: {
        tipo: true,
        googleEventoId: true,
        responsavelId: true,
      },
    });
    if (!atividade) {
      throw new NaoEncontradoException('Atividade não encontrada.');
    }
    if (atividade.tipo !== 'REUNIAO' && !atividade.googleEventoId) {
      throw new RegraVioladaException(
        'R6.12',
        'Só reuniões vão para a agenda do Google.',
        { atividadeId },
      );
    }
    const estado = await this.conexoes.estadoDe(atividade.responsavelId);
    if (estado !== 'CONECTADA' && !atividade.googleEventoId) {
      throw new RegraVioladaException(
        'R6.12',
        estado === 'RECONECTAR'
          ? 'A agenda do Google do responsável precisa ser conectada de novo antes de sincronizar.'
          : 'O responsável não conectou a agenda do Google.',
        { atividadeId, estadoDaAgenda: estado },
      );
    }
    await this.prisma.$transaction((tx) =>
      pedirSincronizacaoGoogle(tx, this.fila, [atividadeId]),
    );
  }

  private async executar(
    trabalho: Trabalho<DadosDaSincronizacaoGoogle>,
  ): Promise<void> {
    const { atividadeId } = trabalho.dados;
    const inicio = new Date();
    try {
      await this.sincronizar(
        atividadeId,
        trabalho.dados.conferenciasDoMeet ?? 0,
      );
    } catch (erro) {
      if (!(erro instanceof ErroDoGoogle)) throw erro;
      const ultima = trabalho.tentativa > TENTATIVAS_DA_SINCRONIZACAO;
      const repetir = erro.tipo === 'passageira' && !ultima;
      // Um job mais novo pode ter sincronizado enquanto este falhava: não sobrescreve o resultado dele.
      await this.prisma.atividade.updateMany({
        where: {
          id: atividadeId,
          OR: [
            { googleSincronizadoEm: null },
            { googleSincronizadoEm: { lt: inicio } },
          ],
        },
        data: {
          googleSincronizacao: repetir ? 'PENDENTE' : 'ERRO',
          googleSincronizacaoErro: mensagemDoErro(erro, repetir),
          googleSincronizadoEm: new Date(),
        },
      });
      if (repetir) {
        throw erro; // o pg-boss tenta de novo, com espera exponencial
      }
      await this.logs.aviso(
        'Google',
        `Reunião não sincronizada com o Google Agenda: ${erro.message}`,
        { atividadeId },
      );
    }
  }

  /** Reconcilia a atividade com o Google (lança `ErroDoGoogle` nas falhas). */
  async sincronizar(
    atividadeId: string,
    conferenciasDoMeet = 0,
  ): Promise<void> {
    const reuniao = await this.prisma.atividade.findUnique({
      where: { id: atividadeId },
      select: SELECAO,
    });
    if (!reuniao) return;
    const estadoDaAgenda = await this.conexoes.estadoDe(reuniao.responsavelId);
    const responsavelConectado = estadoDaAgenda === 'CONECTADA';
    const quer = querEvento(reuniao, responsavelConectado);

    // 1. O evento que existe numa agenda que não é mais a certa sai de lá.
    let atual = reuniao;
    if (reuniao.googleEventoId && reuniao.googleUsuarioId) {
      const outraAgenda = reuniao.googleUsuarioId !== reuniao.responsavelId;
      const deixouDeValer =
        reuniao.tipo !== 'REUNIAO' ||
        reuniao.status === 'CANCELADA' ||
        !reuniao.inicioEm ||
        !reuniao.fimEm;
      if (outraAgenda || deixouDeValer) {
        await this.apagar(reuniao);
        atual = {
          ...reuniao,
          googleEventoId: null,
          googleUsuarioId: null,
          googleEventoLink: null,
          meetLink: null,
          googleConteudo: null,
          googleConvidado: null,
        };
        await this.prisma.atividade.update({
          where: { id: reuniao.id },
          data: {
            googleEventoId: null,
            googleUsuarioId: null,
            googleEventoLink: null,
            meetLink: null,
            googleConteudo: null,
            googleConvidado: null,
          },
        });
      }
    }

    // 2. Sem evento a ter: nada mais a fazer (sem agenda conectada, cancelada, concluída sem evento…).
    if (!quer) {
      // A agenda do responsável caiu (RECONECTAR): a reunião pendente fica em erro até ele reconectar.
      const esperaReconectar =
        estadoDaAgenda === 'RECONECTAR' &&
        reuniao.tipo === 'REUNIAO' &&
        reuniao.status === 'PENDENTE' &&
        reuniao.inicioEm !== null;
      await this.prisma.atividade.update({
        where: { id: reuniao.id },
        data: {
          googleSincronizacao: esperaReconectar
            ? 'ERRO'
            : atual.googleEventoId === null || !responsavelConectado
              ? null
              : 'OK',
          googleSincronizacaoErro: esperaReconectar
            ? 'A agenda do Google do responsável precisa ser conectada de novo (Configurações > Minha agenda do Google).'
            : null,
          googleSincronizadoEm: new Date(),
        },
      });
      return;
    }

    // 3. Criar ou atualizar.
    const { corpo, resumo, avisos, convidado } = conteudoDoEvento(
      atual,
      this.ambiente.urlPublica,
    );
    const responsavelId = atual.responsavelId;
    let evento: EventoDoGoogle | null = null;
    let versao = atual.googleVersao;
    let eventoId = atual.googleEventoId;
    // Enquanto o Google cria o Meet pedido (conferências), não se pede outro.
    let faltaMeet =
      atual.gerarMeet && !atual.meetLink && conferenciasDoMeet === 0;
    const sobraMeet = !atual.gerarMeet && atual.meetLink !== null;
    const convidadoAntes = atual.googleConvidado;
    const mudouConvite =
      (convidado?.toLowerCase() ?? null) !==
      (convidadoAntes?.toLowerCase() ?? null);

    if (eventoId) {
      const mudouConteudo = atual.googleConteudo !== resumo;
      if (mudouConteudo || faltaMeet || sobraMeet) {
        // Lê o evento quando é preciso saber o que já está lá: o Meet de um pedido anterior ainda
        // em criação (não pedir outro) e os convidados atuais (para mesclar, não sobrescrever).
        let existente: EventoDoGoogle | null = null;
        if (faltaMeet || mudouConvite) {
          existente = await this.lerOuNulo(responsavelId, eventoId);
          if (!existente) {
            eventoId = null;
          } else if (
            faltaMeet &&
            (existente.meetEstado === 'pending' || existente.meetLink)
          ) {
            faltaMeet = false;
          }
        }
        if (eventoId && !mudouConteudo && !faltaMeet && !sobraMeet) {
          evento = existente;
        } else if (eventoId) {
          const patch: Record<string, unknown> = { ...corpo };
          delete patch.attendees;
          if (mudouConvite) {
            patch.attendees = mesclarConvidados(
              existente?.convidados ?? [],
              convidadoAntes,
              convidado,
            );
          }
          if (faltaMeet) {
            versao += 1;
            patch.conferenceData = pedidoDoMeet(atual.id, versao);
          } else if (sobraMeet) {
            patch.conferenceData = null;
          }
          try {
            evento = await this.conexoes.comAcesso(responsavelId, (acesso) =>
              alterarEvento(
                this.bases(),
                this.buscar(),
                acesso,
                eventoId as string,
                patch,
                // Quem sai ou entra no convite (e o convidado que fica) fica sabendo.
                convidado || convidadoAntes ? 'all' : 'none',
              ),
            );
          } catch (erro) {
            // Apagado no Google (pela pessoa) ou de outra conta: cria de novo.
            if (
              erro instanceof ErroDoGoogle &&
              (erro.status === 404 || erro.status === 410)
            ) {
              eventoId = null;
            } else {
              throw erro;
            }
          }
        }
      } else if (conferenciasDoMeet > 0) {
        evento = await this.lerOuNulo(responsavelId, eventoId);
        if (!evento) eventoId = null;
      }
    }
    if (!eventoId) {
      versao += 1;
      const id = idDoEvento(atual.id, versao);
      const novo: Record<string, unknown> = {
        ...corpo,
        id,
        ...(atual.gerarMeet
          ? { conferenceData: pedidoDoMeet(atual.id, versao) }
          : {}),
      };
      try {
        evento = await this.conexoes.comAcesso(responsavelId, (acesso) =>
          inserirEvento(this.bases(), this.buscar(), acesso, novo, avisos),
        );
      } catch (erro) {
        // O insert deu certo mas a resposta se perdeu: o id já existe — adota e atualiza.
        if (erro instanceof ErroDoGoogle && erro.status === 409) {
          evento = await this.conexoes.comAcesso(responsavelId, (acesso) =>
            alterarEvento(
              this.bases(),
              this.buscar(),
              acesso,
              id,
              corpo,
              avisos,
            ),
          );
        } else {
          throw erro;
        }
      }
      eventoId = evento.id || id;
    }

    const meetPendente = evento?.meetEstado === 'pending';
    await this.prisma.atividade.update({
      where: { id: atual.id },
      data: {
        googleEventoId: eventoId,
        googleUsuarioId: responsavelId,
        googleVersao: versao,
        googleConteudo: resumo,
        googleConvidado: convidado,
        ...(evento
          ? {
              googleEventoLink: evento.htmlLink ?? atual.googleEventoLink,
              meetLink: atual.gerarMeet
                ? (evento.meetLink ?? atual.meetLink)
                : null,
            }
          : {}),
        googleSincronizacao: !meetPendente
          ? 'OK'
          : conferenciasDoMeet < CONFERENCIAS_DO_MEET
            ? 'PENDENTE'
            : 'ERRO',
        googleSincronizacaoErro:
          meetPendente && conferenciasDoMeet >= CONFERENCIAS_DO_MEET
            ? 'O Google ainda está criando o link do Meet: tente de novo em instantes.'
            : null,
        googleSincronizadoEm: new Date(),
      },
    });
    if (meetPendente && conferenciasDoMeet < CONFERENCIAS_DO_MEET) {
      await this.fila.enviar<DadosDaSincronizacaoGoogle>(
        FILA_SINCRONIZAR_REUNIAO_GOOGLE,
        { atividadeId: atual.id, conferenciasDoMeet: conferenciasDoMeet + 1 },
        {
          atrasoSegundos: ESPERA_DO_MEET_SEGUNDOS,
          prioridade: PRIORIDADE_INTERATIVA,
        },
      );
    }
  }

  /** Apaga o evento da agenda de quem o tem (se ainda está conectada); sem acesso, só esquece. */
  private async apagar(reuniao: ReuniaoLida): Promise<void> {
    const dono = reuniao.googleUsuarioId as string;
    if ((await this.conexoes.estadoDe(dono)) !== 'CONECTADA') {
      return;
    }
    try {
      await this.conexoes.comAcesso(dono, (acesso) =>
        apagarEvento(
          this.bases(),
          this.buscar(),
          acesso,
          reuniao.googleEventoId as string,
          // Havia convidado: ele recebe o cancelamento (senão fica com um convite que não vale).
          reuniao.googleConvidado ||
            (reuniao.convidarContato && reuniao.contato?.email)
            ? 'all'
            : 'none',
        ),
      );
    } catch (erro) {
      // A agenda antiga perdeu o acesso no meio: o evento fica lá; o resto segue.
      if (erro instanceof ErroDoGoogle && erro.tipo === 'concessao') return;
      throw erro;
    }
  }

  /** O evento como está no Google, ou `null` se não existe mais (404/410). */
  private async lerOuNulo(
    responsavelId: string,
    eventoId: string,
  ): Promise<EventoDoGoogle | null> {
    try {
      return await this.conexoes.comAcesso(responsavelId, (acesso) =>
        obterEvento(this.bases(), this.buscar(), acesso, eventoId),
      );
    } catch (erro) {
      if (
        erro instanceof ErroDoGoogle &&
        (erro.status === 404 || erro.status === 410)
      ) {
        return null;
      }
      throw erro;
    }
  }

  private bases() {
    return this.conexoes.bases();
  }

  private buscar() {
    return this.conexoes.buscar();
  }
}

function pedidoDoMeet(atividadeId: string, versao: number) {
  return {
    createRequest: {
      requestId: `${atividadeId}-${versao}`,
      conferenceSolutionKey: { type: 'hangoutsMeet' },
    },
  };
}

function mensagemDoErro(erro: ErroDoGoogle, repetir: boolean): string {
  const base =
    erro.tipo === 'concessao'
      ? `A agenda do Google do responsável precisa ser conectada de novo. ${erro.message}`
      : erro.tipo === 'passageira'
        ? `O Google não atendeu agora (${erro.message})`
        : `O Google recusou a reunião: ${erro.message}`;
  return (repetir ? `${base} O CRM vai tentar de novo sozinho.` : base).slice(
    0,
    500,
  );
}
