/**
 * Envio da prospecção pela IA (R31.27). A IA manda mensagem **sozinha** a quem
 * não pediu contato: nada sai em duplicidade, acima dos limites ou fora do
 * horário, nem para quem ficou inelegível entre a prévia e o envio.
 *
 * - **Varredura** (`sdr.prospeccao.varredura`, todo minuto): começa as
 *   agendadas, devolve a `PENDENTE` os itens de um envio que caiu no meio e
 *   enfileira o envio das prospecções vencidas (`proximo_envio_em`).
 * - **Envio** (`sdr.prospeccao.enviar`): reserva a prospecção (um envio por
 *   vez, `UPDATE … RETURNING` com o vencimento), confere canal, orçamento,
 *   horário e limites, reivindica um item `PENDENTE` de forma atômica
 *   (`FOR UPDATE SKIP LOCKED`) e o processa: elegibilidade; no modo IA, a
 *   chamada ao Claude **fora** da transação; numa transação (prospecção e item
 *   travados, mais as travas do contato e do canal), confere tudo de novo e só
 *   então cria ou reaproveita a conversa, cria o estado do SDR (`ATIVA`,
 *   `AUTOMATICO`, origem `prospeccao`), registra `ASSUMIU` e `TURNO`, envia
 *   como `IA` (texto ou template), agenda o follow-up (R31.26) e marca o item
 *   `ENVIADO`. Se algo mudou, nada sai (os tokens contam no registro).
 * - A **individual** (botão do contato) passa pelo mesmo caminho, na hora.
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ROTULO_DO_TIPO_DE_CANAL } from '../canais/registro-canais';
import { EVENTOS_DO_ATENDIMENTO } from '../atendimento/atendimento.constantes';
import { inicioDaContagem, lerHorario } from '../atendimento/horario';
import { ConversasService } from '../atendimento/conversas.service';
import {
  type GanchoDeSaidaQueFalhou,
  GanchosDoAtendimento,
} from '../atendimento/ganchos-do-atendimento';
import { MotorDoAtendimento } from '../atendimento/motor-do-atendimento.service';
import { prazosDoSla } from '../atendimento/sla';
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
import { EventosDominioService } from '../eventos/eventos-dominio.service';
import { FilaService } from '../fila/fila.service';
import {
  type Canal,
  type Contato,
  type Mensagem,
  Prisma,
  type SdrProspeccao,
  type WhatsappNumero,
} from '../generated/prisma/client';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { PrismaService, type Tx } from '../prisma/prisma.service';
import { travarChave } from '../prisma/travas';
import {
  type ConfiguracaoParaOMotor,
  ConfiguracaoSdrService,
} from './configuracao-sdr.service';
import { EfeitosSdrService } from './efeitos-sdr.service';
import {
  type CanalDaProspeccao,
  ElegibilidadeDaProspeccao,
} from './elegibilidade-prospeccao.service';
import { conferirTurnoDoSdr, type TurnoDoSdr } from './esquema-sdr';
import {
  agendamentoInicialDoFollowUp,
  lerTemplateDeFollowUp,
  podeEnviarAgora,
  textoComVariaveis,
} from './follow-up';
import {
  OrcamentoSdrService,
  type UsoDeTokensSdr,
} from './orcamento-sdr.service';
import {
  type MensagemParaOModelo,
  textoSigilosoDaConfiguracao,
  vazaInstrucoesDoSdr,
} from './prompt-sdr';
import {
  conversaEsperaAEquipe,
  ESPERA_DA_NOVA_TENTATIVA_MS,
  esperaEntreEnvios,
  FILA_ENVIO_PROSPECCAO,
  FILA_VARREDURA_PROSPECCAO,
  horarioDaProspeccao,
  inicioDoDia,
  ITENS_POR_RODADA,
  LOTE_DA_VARREDURA_PROSPECCAO,
  montarPedidoDaProspeccao,
  prazoDaAbertura,
  quandoPodeEnviar,
  REGRA_PROSPECCAO,
  REIVINDICACAO_VENCIDA_MS,
  RESERVA_DO_ENVIO_MS,
  rotuloDoMotivo,
  TENTATIVAS_DO_ITEM,
  textoSigilosoDaProspeccao,
  variacao,
} from './prospeccao';
import { TIPOS_NOTIFICACAO_SDR } from './sdr.constantes';
import { type BancoDoNumero, usoDoNumeroHoje } from './uso-do-numero';
import {
  ATOR_DO_SDR,
  MOTIVO_DO_AVISO,
  TransicoesSdrService,
} from './transicoes-sdr.service';

const OBSERVADOR_NULO: ObservadorDaChamada = {
  aoIniciarTentativa: () => undefined,
  aoMudarDeFase: () => undefined,
  aoReceberTexto: () => undefined,
};

const USO_ZERO: UsoDeTokensSdr = {
  entrada: 0,
  saida: 0,
  cacheLeitura: 0,
  cacheEscrita: 0,
};

/** O job do envio. */
export interface PedidoDeEnvioDaProspeccao {
  prospeccaoId: string;
}

type CanalDoEnvio = Canal & {
  sdr: { modo: string } | null;
  whatsappNumero: Pick<WhatsappNumero, 'status' | 'pausadoEm'> | null;
};

/** O item reivindicado (o instante da reivindicação identifica o dono). */
interface ItemReivindicado {
  id: string;
  contatoId: string;
  reivindicadoEm: Date;
  tentativas: number;
}

/** O que a abertura leva para a transação do envio. */
interface Abertura {
  texto: string;
  template?: TemplatePreparado;
  turno?: TurnoDoSdr;
  uso: UsoDeTokensSdr;
  tentativas: number;
  modelo: string | null;
}

/** Resultado de um item. */
export type ResultadoDoItem =
  | { tipo: 'enviado'; conversaId: string; mensagemId: string }
  | { tipo: 'ignorado'; motivo: string }
  | { tipo: 'falhou'; detalhe: string }
  /** Falha passageira: o item volta a `PENDENTE` e é tentado de novo mais tarde. */
  | { tipo: 'nova_tentativa'; quando: Date }
  /** Horário ou limite mudou no meio: o item volta a `PENDENTE`; a prospecção espera até `quando`. */
  | { tipo: 'adiado'; quando: Date | null; motivo: 'horario' | 'limite' }
  /** A prospecção foi pausada (pela pessoa ou pelo sistema) ou cancelada no meio. */
  | { tipo: 'parou' };

/** Por que a prospecção espera (a individual diz isso na resposta). */
export interface Espera {
  quando: Date | null;
  motivo: 'horario' | 'limite' | 'nova_tentativa' | 'intervalo' | null;
}

/** Bloqueio do canal (pausa a prospecção). */
function bloqueioDoCanal(
  canal: CanalDoEnvio,
  iaConfigurada: boolean,
): string | null {
  if (canal.excluidoEm || !canal.ativo) {
    return 'O canal da prospecção foi desativado.';
  }
  if (canal.sdr?.modo !== 'AUTOMATICO') {
    return 'O SDR com IA saiu do modo automático neste canal.';
  }
  if (!iaConfigurada) {
    return 'A chave da IA (Anthropic) não está configurada no servidor.';
  }
  if (canal.tipo === 'WHATSAPP') {
    if (canal.whatsappNumero?.status !== 'CONECTADO') {
      return 'O número de WhatsApp do canal está desconectado.';
    }
    if (canal.whatsappNumero.pausadoEm) {
      return 'O número de WhatsApp do canal está pausado.';
    }
  }
  if (canal.tipo === 'WHATSAPP_OFICIAL' && canal.ultimoErro) {
    return 'O WhatsApp oficial do canal está com erro de conexão.';
  }
  return null;
}

@Injectable()
export class EnvioDeProspeccaoSdr
  implements OnModuleInit, GanchoDeSaidaQueFalhou
{
  private readonly logger = new Logger('ProspeccaoSdr');

  constructor(
    private readonly prisma: PrismaService,
    private readonly fila: FilaService,
    private readonly configuracao: ConfiguracaoSdrService,
    private readonly orcamento: OrcamentoSdrService,
    private readonly efeitos: EfeitosSdrService,
    private readonly transicoes: TransicoesSdrService,
    private readonly chamada: ChamadaClaudeService,
    private readonly registro: RegistroCanais,
    private readonly notificacoes: NotificacoesService,
    private readonly auditoria: AuditoriaService,
    private readonly elegibilidade: ElegibilidadeDaProspeccao,
    private readonly motorAtendimento: MotorDoAtendimento,
    private readonly eventos: EventosDominioService,
    private readonly ganchos: GanchosDoAtendimento,
    private readonly conversasAtendimento: ConversasService,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
  ) {}

  async onModuleInit(): Promise<void> {
    this.ganchos.registrarSaidaQueFalhou(this);
    await this.fila.trabalhar<PedidoDeEnvioDaProspeccao>(
      FILA_ENVIO_PROSPECCAO,
      async (trabalho) => {
        await this.executar(trabalho.dados.prospeccaoId);
      },
      {
        concorrencia: 2,
        intervaloDeConsultaSegundos: 2,
        tentativas: 0,
        prazoDeExecucaoSegundos: 600,
      },
    );
    await this.fila.trabalhar(
      FILA_VARREDURA_PROSPECCAO,
      async () => {
        await this.varrer();
      },
      { tentativas: 0 },
    );
    await this.fila.agendar(FILA_VARREDURA_PROSPECCAO, '* * * * *');
  }

  /** Enfileira o envio da prospecção (na transação de quem chama, se houver). */
  async enfileirar(
    prospeccaoId: string,
    opcoes: { tx?: Tx; atrasoSegundos?: number; unico?: boolean } = {},
  ): Promise<void> {
    await this.fila.enviar<PedidoDeEnvioDaProspeccao>(
      FILA_ENVIO_PROSPECCAO,
      { prospeccaoId },
      {
        tx: opcoes.tx,
        atrasoSegundos: opcoes.atrasoSegundos,
        tentativas: 0,
        // Na varredura: um job pendente por prospecção basta (a reserva barra os repetidos).
        ...(opcoes.unico ? { chaveUnica: `prospeccao:${prospeccaoId}` } : {}),
      },
    );
  }

  // -------------------------------------------------------------------------
  // Varredura
  // -------------------------------------------------------------------------

  /**
   * Todo minuto: começa as agendadas, devolve a `PENDENTE` os itens de um
   * envio que caiu no meio (a transação do envio é atômica: item `ENVIANDO`
   * nunca teve mensagem) e enfileira o envio das prospecções vencidas.
   * Público para os testes.
   */
  async varrer(
    agora: Date = new Date(),
  ): Promise<{ ativadas: number; recuperados: number; enfileiradas: number }> {
    return executarComoAtor(ATOR_DO_SDR, async () => {
      const ativadas = await this.prisma.sdrProspeccao.updateMany({
        where: { status: 'AGENDADA', inicioEm: { lte: agora } },
        data: { status: 'EM_ANDAMENTO', proximoEnvioEm: null },
      });
      const recuperados = await this.prisma.sdrProspeccaoContato.updateMany({
        where: {
          status: 'ENVIANDO',
          reivindicadoEm: {
            lt: new Date(agora.getTime() - REIVINDICACAO_VENCIDA_MS),
          },
        },
        data: { status: 'PENDENTE', reivindicadoEm: null },
      });
      const vencidas = await this.prisma.sdrProspeccao.findMany({
        where: {
          status: 'EM_ANDAMENTO',
          OR: [{ proximoEnvioEm: null }, { proximoEnvioEm: { lte: agora } }],
        },
        orderBy: [{ proximoEnvioEm: { sort: 'asc', nulls: 'first' } }],
        take: LOTE_DA_VARREDURA_PROSPECCAO,
        select: { id: true },
      });
      for (const { id } of vencidas) {
        await this.enfileirar(id, { unico: true });
      }
      return {
        ativadas: ativadas.count,
        recuperados: recuperados.count,
        enfileiradas: vencidas.length,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Envio (job)
  // -------------------------------------------------------------------------

  /**
   * O job: reserva a prospecção (só um envio por vez; outro job da mesma
   * prospecção não faz nada), roda a rodada e grava o próximo vencimento.
   * Público para os testes.
   */
  async executar(prospeccaoId: string): Promise<Espera | null> {
    return executarComoAtor(ATOR_DO_SDR, async () => {
      const reserva = await this.reservar(prospeccaoId);
      if (!reserva) {
        return null;
      }
      let espera: Espera = { quando: new Date(), motivo: null };
      try {
        espera = await this.rodada(prospeccaoId, false);
      } finally {
        await this.liberarReserva(prospeccaoId, reserva, espera.quando);
      }
      return espera;
    });
  }

  /**
   * A individual, na hora (a criação já reservou a prospecção): o mesmo
   * caminho do job, sem o intervalo entre envios.
   */
  async enviarIndividual(prospeccaoId: string, reserva: Date): Promise<Espera> {
    return executarComoAtor(ATOR_DO_SDR, async () => {
      let espera: Espera = { quando: new Date(), motivo: null };
      try {
        espera = await this.rodada(prospeccaoId, true);
      } finally {
        await this.liberarReserva(prospeccaoId, reserva, espera.quando);
      }
      return espera;
    });
  }

  /** `proximo_envio_em` vencido → reserva por alguns minutos (o valor é a prova da reserva). */
  private async reservar(prospeccaoId: string): Promise<Date | null> {
    const linhas = await this.prisma.$queryRaw<{ proximo_envio_em: Date }[]>(
      Prisma.sql`
        UPDATE sdr_prospeccoes
           SET proximo_envio_em = now() + ${RESERVA_DO_ENVIO_MS} * interval '1 millisecond',
               atualizado_em = now()
         WHERE id = ${prospeccaoId}::uuid
           AND status = 'EM_ANDAMENTO'::status_prospeccao_sdr
           AND (proximo_envio_em IS NULL OR proximo_envio_em <= now())
        RETURNING proximo_envio_em`,
    );
    return linhas[0] ? new Date(linhas[0].proximo_envio_em) : null;
  }

  /** Grava o próximo vencimento, se a reserva ainda é desta rodada. */
  private async liberarReserva(
    prospeccaoId: string,
    reserva: Date,
    quando: Date | null,
  ): Promise<void> {
    const proximo = quando ?? new Date(Date.now() + 24 * 60 * 60_000);
    const r = await this.prisma.sdrProspeccao.updateMany({
      where: { id: prospeccaoId, proximoEnvioEm: reserva },
      data: { proximoEnvioEm: proximo },
    });
    const atraso = (proximo.getTime() - Date.now()) / 1000;
    if (r.count > 0 && atraso < 60) {
      // A varredura passa a cada minuto: intervalos curtos voltam por um job agendado.
      const ainda = await this.prisma.sdrProspeccao.count({
        where: { id: prospeccaoId, status: 'EM_ANDAMENTO' },
      });
      if (ainda > 0) {
        await this.enfileirar(prospeccaoId, {
          atrasoSegundos: Math.max(0, Math.ceil(atraso)),
        });
      }
    }
  }

  /**
   * Uma rodada: confere a prospecção e o canal, espera o horário e os limites,
   * e envia um item (os ignorados não gastam a vez: segue para o próximo, até
   * `ITENS_POR_RODADA` e dentro de metade da reserva). Devolve quando a próxima
   * rodada pode sair. Parou (pausada, cancelada, canal fora): "já" — a
   * varredura só pega as que estão em andamento.
   */
  private async rodada(
    prospeccaoId: string,
    individual: boolean,
  ): Promise<Espera> {
    const inicio = Date.now();
    const parou: Espera = { quando: new Date(), motivo: null };
    for (let i = 0; i < ITENS_POR_RODADA; i++) {
      if (Date.now() - inicio > RESERVA_DO_ENVIO_MS / 2) {
        // A reserva vence: a próxima rodada continua daqui.
        return { quando: new Date(), motivo: null };
      }
      const p = await this.prisma.sdrProspeccao.findUnique({
        where: { id: prospeccaoId },
      });
      if (!p || p.status !== 'EM_ANDAMENTO') {
        return parou;
      }
      const cfg = await this.configuracao.paraOMotor();
      const canal = await this.canal(this.prisma, p.canalId);
      const bloqueio = canal
        ? bloqueioDoCanal(canal, this.ambiente.anthropic.configurada)
        : 'O canal da prospecção foi removido.';
      if (bloqueio) {
        await this.pausarPeloSistema(p.id, bloqueio);
        return parou;
      }
      if (p.abertura === 'IA' && (await this.orcamento.esgotado())) {
        await this.pausarPeloSistema(
          p.id,
          'O orçamento mensal de tokens do SDR com IA acabou.',
        );
        return parou;
      }
      const agora = new Date();
      const horario = horarioDaProspeccao(p.horario);
      const espera = await this.esperaDoHorarioEDosLimites(
        this.prisma,
        p,
        cfg,
        agora,
      );
      if (espera) {
        return espera;
      }
      const item = await this.reivindicar(p.id);
      if (!item) {
        return this.semItem(p.id, agora);
      }
      const r = await this.processar(p, canal as CanalDoEnvio, item, cfg);
      switch (r.tipo) {
        case 'enviado':
          await this.concluirSeTerminou(p.id);
          return individual
            ? { quando: new Date(), motivo: null }
            : {
                quando: new Date(Date.now() + esperaEntreEnvios(p)),
                motivo: 'intervalo',
              };
        case 'ignorado':
          await this.concluirSeTerminou(p.id);
          continue;
        case 'falhou':
          // Uma falha gastou a chamada (ou o template não serviu): o próximo espera um minuto.
          await this.concluirSeTerminou(p.id);
          return { quando: new Date(Date.now() + 60_000), motivo: null };
        case 'nova_tentativa':
          // Outro item pode sair antes: a rodada volta no próximo minuto.
          return {
            quando: new Date(Date.now() + 60_000),
            motivo: 'nova_tentativa',
          };
        case 'adiado':
          return {
            quando:
              r.quando ??
              quandoPodeEnviar({
                agora: new Date(),
                horario,
                limiteDoDiaAtingido: true,
              }),
            motivo: r.motivo,
          };
        case 'parou':
          return parou;
      }
    }
    return { quando: new Date(), motivo: null };
  }

  /** Sem item reivindicável: tentativas marcadas para depois, ou a prospecção acabou. */
  private async semItem(prospeccaoId: string, agora: Date): Promise<Espera> {
    const depois = await this.prisma.sdrProspeccaoContato.findFirst({
      where: {
        prospeccaoId,
        status: 'PENDENTE',
        proximaTentativaEm: { gt: agora },
      },
      orderBy: { proximaTentativaEm: 'asc' },
      select: { proximaTentativaEm: true },
    });
    if (depois?.proximaTentativaEm) {
      return { quando: depois.proximaTentativaEm, motivo: 'nova_tentativa' };
    }
    await this.concluirSeTerminou(prospeccaoId);
    return { quando: new Date(Date.now() + 60_000), motivo: null };
  }

  /** O horário fechado ou o limite do dia (da prospecção ou do canal) fazem esperar. */
  private async esperaDoHorarioEDosLimites(
    db: Pick<Tx, '$queryRaw'> & BancoDoNumero,
    p: SdrProspeccao,
    cfg: ConfiguracaoParaOMotor,
    agora: Date,
  ): Promise<Espera | null> {
    const horario = horarioDaProspeccao(p.horario);
    const aberto = podeEnviarAgora(horario, agora);
    if (!aberto.pode) {
      return {
        quando: new Date(
          (aberto.proximaAbertura?.getTime() ?? agora.getTime() + 60 * 60_000) +
            variacao(),
        ),
        motivo: 'horario',
      };
    }
    if (
      (await this.noLimiteDoDia(db, p, cfg, agora)) ||
      (await this.numeroNoLimite(db, p.canalId, agora))
    ) {
      const quando = quandoPodeEnviar({
        agora,
        horario,
        limiteDoDiaAtingido: true,
      });
      return {
        quando: new Date(
          (quando?.getTime() ?? agora.getTime() + 60 * 60_000) + variacao(),
        ),
        motivo: 'limite',
      };
    }
    return null;
  }

  /**
   * O número do WhatsApp comum chegou ao limite do dia (R13, com o aquecimento)?
   * Então a abertura espera a próxima abertura do horário no dia seguinte (o
   * gateway a adiaria para a madrugada).
   */
  private async numeroNoLimite(
    db: BancoDoNumero,
    canalId: string,
    agora: Date,
  ): Promise<boolean> {
    const uso = await usoDoNumeroHoje(db, canalId, agora);
    return uso !== null && uso.usados >= uso.limite;
  }

  /** Enviados hoje (São Paulo) na prospecção e no canal (todas as prospecções) — chegou ao limite? */
  private async noLimiteDoDia(
    db: Pick<Tx, '$queryRaw'>,
    p: Pick<SdrProspeccao, 'id' | 'canalId' | 'limitePorDia' | 'tipoPublico'>,
    cfg: ConfiguracaoParaOMotor,
    agora: Date,
  ): Promise<boolean> {
    const [linha] = await db.$queryRaw<
      { na_prospeccao: number; no_canal: number }[]
    >(Prisma.sql`
      SELECT (count(*) FILTER (WHERE i.prospeccao_id = ${p.id}::uuid))::int AS na_prospeccao,
             count(*)::int AS no_canal
        FROM sdr_prospeccoes_contatos i
        JOIN sdr_prospeccoes s ON s.id = i.prospeccao_id
       WHERE i.status = 'ENVIADO'::status_item_prospeccao_sdr
         AND i.enviado_em >= ${inicioDoDia(agora)}
         AND s.canal_id = ${p.canalId}::uuid`);
    const naProspeccao = linha?.na_prospeccao ?? 0;
    const noCanal = linha?.no_canal ?? 0;
    return (
      noCanal >= cfg.prospeccao.limiteDiarioPorCanal ||
      (p.tipoPublico !== 'INDIVIDUAL' && naProspeccao >= p.limitePorDia)
    );
  }

  /** Reivindica o próximo item `PENDENTE` (atômico: dois envios nunca pegam o mesmo). */
  private async reivindicar(
    prospeccaoId: string,
  ): Promise<ItemReivindicado | null> {
    const linhas = await this.prisma.$queryRaw<
      {
        id: string;
        contato_id: string;
        reivindicado_em: Date;
        tentativas: number;
      }[]
    >(Prisma.sql`
      UPDATE sdr_prospeccoes_contatos i
         SET status = 'ENVIANDO'::status_item_prospeccao_sdr,
             reivindicado_em = now(),
             atualizado_em = now()
       WHERE i.id = (
               SELECT id FROM sdr_prospeccoes_contatos
                WHERE prospeccao_id = ${prospeccaoId}::uuid
                  AND status = 'PENDENTE'::status_item_prospeccao_sdr
                  AND (proxima_tentativa_em IS NULL OR proxima_tentativa_em <= now())
                ORDER BY ordem, id
                LIMIT 1
                FOR UPDATE SKIP LOCKED)
         AND i.status = 'PENDENTE'::status_item_prospeccao_sdr
      RETURNING i.id, i.contato_id, i.reivindicado_em, i.tentativas`);
    const l = linhas[0];
    return l
      ? {
          id: l.id,
          contatoId: l.contato_id,
          reivindicadoEm: new Date(l.reivindicado_em),
          tentativas: l.tentativas,
        }
      : null;
  }

  // -------------------------------------------------------------------------
  // Um item
  // -------------------------------------------------------------------------

  private async processar(
    p: SdrProspeccao,
    canal: CanalDoEnvio,
    item: ItemReivindicado,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<ResultadoDoItem> {
    const tipoCanal = canal.tipo as CanalDaProspeccao;
    const [avaliado] = await this.elegibilidade.avaliar(
      tipoCanal,
      [item.contatoId],
      cfg.prospeccao,
    );
    if (!avaliado || avaliado.motivo) {
      const motivo = avaliado?.motivo ?? 'excluido';
      await this.fecharItem(item, { status: 'IGNORADO', motivo });
      return { tipo: 'ignorado', motivo };
    }
    const contato = await this.prisma.contato.findUniqueOrThrow({
      where: { id: item.contatoId },
    });
    let abertura: Abertura;
    if (p.abertura === 'TEMPLATE') {
      const preparado = await this.prepararTemplate(p, canal, contato, cfg);
      if (preparado.tipo !== 'ok') {
        return this.semAbertura(p, item, preparado);
      }
      abertura = {
        texto: preparado.template.texto,
        template: preparado.template,
        uso: USO_ZERO,
        tentativas: 1,
        modelo: null,
      };
    } else {
      const escrita = await this.escreverAbertura(p, canal, contato, item, cfg);
      if (escrita.tipo !== 'ok') {
        return escrita.resultado;
      }
      abertura = escrita.abertura;
    }
    try {
      return await this.aplicarEnvio(p.id, item, abertura, cfg);
    } catch (erro) {
      // Nada saiu (a transação desfez tudo): os tokens contam e o item falha com o motivo.
      const detalhe = erro instanceof Error ? erro.message : String(erro);
      this.logger.error(
        `Prospecção ${p.id}: erro ao enviar ao contato ${item.contatoId}: ${detalhe}`,
      );
      await this.registrarTokens(abertura, cfg, {
        titulo: 'Prospecção: a abertura não pôde ser enviada (erro ao gravar)',
        tipo: 'FALHA',
      });
      await this.fecharItem(item, {
        status: 'FALHOU',
        motivo: 'erro',
        detalhe: 'Não foi possível enviar a mensagem (erro ao gravar).',
      });
      return { tipo: 'falhou', detalhe };
    }
  }

  /** Template que não serve: pausa a prospecção (vale para todos) ou falha o item (só este contato). */
  private async semAbertura(
    p: SdrProspeccao,
    item: ItemReivindicado,
    r:
      | { tipo: 'pausar'; motivo: string }
      | { tipo: 'ignorar'; motivo: string }
      | { tipo: 'falhar'; detalhe: string },
  ): Promise<ResultadoDoItem> {
    if (r.tipo === 'pausar') {
      await this.soltarItem(item);
      await this.pausarPeloSistema(p.id, r.motivo);
      return { tipo: 'parou' };
    }
    if (r.tipo === 'ignorar') {
      await this.fecharItem(item, { status: 'IGNORADO', motivo: r.motivo });
      return { tipo: 'ignorado', motivo: r.motivo };
    }
    await this.fecharItem(item, {
      status: 'FALHOU',
      motivo: 'template',
      detalhe: r.detalhe,
    });
    return { tipo: 'falhou', detalhe: r.detalhe };
  }

  /** O template da prospecção, preenchido para o contato e conferido pelo adaptador oficial. */
  private async prepararTemplate(
    p: SdrProspeccao,
    canal: CanalDoEnvio,
    contato: Contato,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<
    | { tipo: 'ok'; template: TemplatePreparado }
    | { tipo: 'pausar'; motivo: string }
    | { tipo: 'ignorar'; motivo: string }
    | { tipo: 'falhar'; detalhe: string }
  > {
    const escolhido = lerTemplateDeFollowUp(p.template);
    const adaptador = this.registro.buscar(canal.tipo);
    if (!escolhido || !adaptador?.prepararTemplate) {
      return {
        tipo: 'pausar',
        motivo: 'O template da primeira mensagem não está configurado.',
      };
    }
    const modelo = await this.prisma.whatsappOficialTemplate.findFirst({
      where: {
        canalId: canal.id,
        nome: escolhido.nome,
        idioma: escolhido.idioma,
        status: 'APPROVED',
      },
      select: { id: true, categoria: true },
    });
    if (!modelo) {
      return {
        tipo: 'pausar',
        motivo: `O template "${escolhido.nome}" não está mais aprovado no canal.`,
      };
    }
    if (naoContatarPorWhatsapp(contato)) {
      return { tipo: 'ignorar', motivo: 'nao_contatar_whatsapp' };
    }
    if (contato.optOutMarketing) {
      return { tipo: 'ignorar', motivo: 'opt_out' };
    }
    const empresa = contato.empresaId
      ? await this.prisma.empresa.findUnique({
          where: { id: contato.empresaId },
          select: { nome: true },
        })
      : null;
    const dados = {
      contato: {
        nome: contato.nome,
        email: contato.email,
        telefone: contato.telefone,
        empresa: empresa?.nome ?? null,
      },
      nomeAssistente: cfg.config.nomeAssistente,
      canal: { nome: canal.nome },
      fusoHorario: horarioDaProspeccao(p.horario).fusoHorario,
    };
    const corpo = (escolhido.variaveis?.corpo ?? []).map((v) =>
      textoComVariaveis(v, dados),
    );
    if (corpo.some((v) => !v)) {
      return {
        tipo: 'falhar',
        detalhe:
          'Uma variável do template ficou vazia para este contato: nada foi enviado.',
      };
    }
    try {
      const preparado = await adaptador.prepararTemplate(
        canal,
        { templateId: modelo.id, variaveis: { corpo } },
        { arquivoMime: null },
      );
      return preparado.tipo === 'TEXTO'
        ? { tipo: 'ok', template: preparado }
        : {
            tipo: 'pausar',
            motivo: `O template "${escolhido.nome}" pede mídia: escolha um template só com texto.`,
          };
    } catch (erro) {
      return {
        tipo: 'pausar',
        motivo:
          `O template "${escolhido.nome}" não pôde ser preparado: ${erro instanceof Error ? erro.message : String(erro)}`.slice(
            0,
            300,
          ),
      };
    }
  }

  /**
   * A IA escreve a abertura (fora da transação). Falha passageira: o item volta
   * para depois (na 3ª, `FALHOU`); chave recusada: pausa; resposta vazia, outra
   * ação ou vazamento (R31.9, também do objetivo e do pedido): `FALHOU`.
   */
  private async escreverAbertura(
    p: SdrProspeccao,
    canal: CanalDoEnvio,
    contato: Contato,
    item: ItemReivindicado,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<
    | { tipo: 'ok'; abertura: Abertura }
    | { tipo: 'nao'; resultado: ResultadoDoItem }
  > {
    const historico = await this.historicoReaproveitavel(canal.id, contato.id);
    let valor: TurnoDoSdr;
    let uso: UsoDeTokensSdr;
    let tentativas: number;
    try {
      const resultado = await this.chamada.executar(
        montarPedidoDaProspeccao(
          {
            config: cfg.config,
            regras: cfg.regras,
            criterios: cfg.criterios,
            artigos: cfg.artigos,
          },
          {
            canal: canal.tipo,
            nomeDoContato: contato.nome,
            objetivo: p.objetivo,
            historico,
          },
        ),
        OBSERVADOR_NULO,
        conferirTurnoDoSdr,
        new AbortController().signal,
      );
      valor = resultado.valor;
      uso = resultado.uso;
      tentativas = resultado.tentativas;
    } catch (erro) {
      if (!(erro instanceof FalhaDaChamada)) {
        await this.soltarItem(item);
        throw erro;
      }
      return {
        tipo: 'nao',
        resultado: await this.falhaDaIa(p, item, cfg, erro),
      };
    }
    const resposta = valor.resposta.trim();
    const problema = !resposta
      ? 'A IA não escreveu a mensagem de abertura.'
      : valor.acao !== 'CONTINUAR'
        ? `A IA pediu outra ação (${valor.acao.toLowerCase()}) em vez de abrir a conversa.`
        : vazaInstrucoesDoSdr(
              resposta,
              `${textoSigilosoDaConfiguracao(cfg)}\n${textoSigilosoDaProspeccao(p.objetivo)}`,
            )
          ? 'A mensagem da IA repetia as instruções internas (proteção contra vazamento).'
          : null;
    const abertura: Abertura = {
      texto: resposta,
      turno: valor,
      uso,
      tentativas,
      modelo: cfg.config.modelo,
    };
    if (problema) {
      await this.registrarTokens(abertura, cfg, {
        titulo: `Prospecção: abertura não enviada — ${problema.replace(/\.$/, '').toLowerCase()}`,
        tipo: 'BLOQUEIO',
      });
      await this.fecharItem(item, {
        status: 'FALHOU',
        motivo: 'resposta_da_ia',
        detalhe: `${problema} Nada foi enviado.`,
      });
      return { tipo: 'nao', resultado: { tipo: 'falhou', detalhe: problema } };
    }
    return { tipo: 'ok', abertura };
  }

  /** O histórico da conversa em aberto que vai ser reaproveitada (sem responsável, sem SDR). */
  private async historicoReaproveitavel(
    canalId: string,
    contatoId: string,
  ): Promise<MensagemParaOModelo[]> {
    const aberta = await this.prisma.conversa.findFirst({
      where: {
        canalId,
        contatoId,
        status: { not: 'RESOLVIDA' },
        responsavelId: null,
        sdr: null,
      },
      select: { id: true },
    });
    if (!aberta) {
      return [];
    }
    const mensagens = await this.prisma.mensagem.findMany({
      where: {
        conversaId: aberta.id,
        direcao: { in: ['ENTRADA', 'SAIDA'] },
        excluidaEm: null,
        tipo: { not: 'REACAO' },
        OR: [{ status: null }, { status: { not: 'FALHOU' } }],
      },
      orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
      take: 20,
      select: { direcao: true, texto: true },
    });
    return mensagens.reverse().map((m) => ({
      papel: m.direcao === 'ENTRADA' ? 'lead' : 'equipe',
      texto: m.texto?.trim() || '[mídia]',
    }));
  }

  /** Falha da chamada ao Claude na abertura (R31.11 adaptada: nada é enviado). */
  private async falhaDaIa(
    p: SdrProspeccao,
    item: ItemReivindicado,
    cfg: ConfiguracaoParaOMotor,
    erro: FalhaDaChamada,
  ): Promise<ResultadoDoItem> {
    this.logger.warn(
      `Prospecção ${p.id}: a IA falhou na abertura (${erro.codigo}, ${erro.tentativas} tentativa(s))`,
    );
    await this.registrarTokens(
      {
        uso: erro.uso,
        tentativas: erro.tentativas,
        modelo: cfg.config.modelo,
      },
      cfg,
      {
        titulo: 'Prospecção: a IA não conseguiu escrever a abertura',
        tipo: 'FALHA',
      },
    );
    if (erro.codigo === 'chave_recusada') {
      await this.soltarItem(item);
      await this.pausarPeloSistema(
        p.id,
        'A Anthropic recusou a chave da IA configurada no servidor.',
      );
      return { tipo: 'parou' };
    }
    const passageira = [
      'tempo_esgotado',
      'indisponivel',
      'resposta_invalida',
    ].includes(erro.codigo);
    const tentativas = item.tentativas + 1;
    if (passageira && tentativas < TENTATIVAS_DO_ITEM) {
      const quando = new Date(
        Date.now() + ESPERA_DA_NOVA_TENTATIVA_MS * tentativas,
      );
      await this.prisma.sdrProspeccaoContato.updateMany({
        where: {
          id: item.id,
          status: 'ENVIANDO',
          reivindicadoEm: item.reivindicadoEm,
        },
        data: {
          status: 'PENDENTE',
          reivindicadoEm: null,
          tentativas,
          proximaTentativaEm: quando,
          detalhe: 'A IA ficou indisponível: nova tentativa em alguns minutos.',
        },
      });
      return { tipo: 'nova_tentativa', quando };
    }
    const detalhe = passageira
      ? `A IA ficou indisponível em ${tentativas} tentativas: nada foi enviado.`
      : 'A IA não conseguiu escrever a mensagem de abertura: nada foi enviado.';
    await this.fecharItem(item, {
      status: 'FALHOU',
      motivo: 'falha_da_ia',
      detalhe,
      tentativas,
    });
    return { tipo: 'falhou', detalhe };
  }

  /**
   * A transação do envio: prospecção e item travados, mais as travas do contato
   * e do canal (dois envios nunca passam do limite nem pegam o mesmo contato).
   * Confere tudo de novo; só então abre a conversa e envia.
   */
  private async aplicarEnvio(
    prospeccaoId: string,
    item: ItemReivindicado,
    abertura: Abertura,
    cfg: ConfiguracaoParaOMotor,
  ): Promise<ResultadoDoItem> {
    const resultado = await this.prisma.$transaction(
      async (
        tx,
      ): Promise<
        | ResultadoDoItem
        | { tipo: 'descartar'; titulo: string; resultado: ResultadoDoItem }
      > => {
        await tx.$queryRaw`SELECT id FROM sdr_prospeccoes WHERE id = ${prospeccaoId}::uuid FOR UPDATE`;
        const p = await tx.sdrProspeccao.findUniqueOrThrow({
          where: { id: prospeccaoId },
        });
        await tx.$queryRaw`SELECT id FROM sdr_prospeccoes_contatos WHERE id = ${item.id}::uuid FOR UPDATE`;
        const atual = await tx.sdrProspeccaoContato.findUnique({
          where: { id: item.id },
        });
        if (
          !atual ||
          atual.status !== 'ENVIANDO' ||
          atual.reivindicadoEm?.getTime() !== item.reivindicadoEm.getTime()
        ) {
          // Cancelada, ou o item foi devolvido e reivindicado de novo: este envio não vale.
          return {
            tipo: 'descartar',
            titulo:
              'Prospecção: abertura descartada (o item mudou durante o envio)',
            resultado: { tipo: 'parou' },
          };
        }
        if (p.status !== 'EM_ANDAMENTO') {
          await this.soltarItemNa(tx, item);
          return {
            tipo: 'descartar',
            titulo:
              'Prospecção: abertura descartada (a prospecção foi pausada)',
            resultado: { tipo: 'parou' },
          };
        }
        await travarChave(tx, 'sdr-prospeccao-contato', item.contatoId);
        await travarChave(tx, 'sdr-prospeccao-canal', p.canalId);
        const canal = await this.canal(tx, p.canalId);
        const bloqueio = canal
          ? bloqueioDoCanal(canal, this.ambiente.anthropic.configurada)
          : 'O canal da prospecção foi removido.';
        if (bloqueio || !canal) {
          await this.soltarItemNa(tx, item);
          await this.pausarNa(tx, p, bloqueio ?? 'O canal foi removido.');
          return {
            tipo: 'descartar',
            titulo:
              'Prospecção: abertura descartada (o canal deixou de servir)',
            resultado: { tipo: 'parou' },
          };
        }
        const agora = new Date();
        // O horário e os limites do dia (da prospecção e do canal), de novo, com o canal travado.
        // A individual não tem intervalo, mas respeita o horário e o limite do canal.
        const espera = await this.esperaDoHorarioEDosLimites(tx, p, cfg, agora);
        if (espera) {
          await this.soltarItemNa(tx, item);
          return {
            tipo: 'descartar',
            titulo:
              espera.motivo === 'horario'
                ? 'Prospecção: abertura descartada (o horário de envio fechou)'
                : 'Prospecção: abertura descartada (limite do dia atingido)',
            resultado: {
              tipo: 'adiado',
              quando: espera.quando,
              motivo: espera.motivo === 'horario' ? 'horario' : 'limite',
            },
          };
        }
        const tipoCanal = canal.tipo as CanalDaProspeccao;
        const [avaliado] = await this.elegibilidade.avaliar(
          tipoCanal,
          [item.contatoId],
          cfg.prospeccao,
          { db: tx, agora },
        );
        const contato = await tx.contato.findUnique({
          where: { id: item.contatoId },
        });
        let motivo: string | null =
          avaliado?.motivo ?? (contato ? null : 'excluido');
        if (!motivo && contato && abertura.template) {
          // A mesma marcação que o adaptador oficial confere (o template sairia e falharia lá).
          motivo = naoContatarPorWhatsapp(contato)
            ? 'nao_contatar_whatsapp'
            : contato.optOutMarketing
              ? 'opt_out'
              : null;
        }
        if (motivo || !contato) {
          await tx.sdrProspeccaoContato.update({
            where: { id: item.id },
            data: {
              status: 'IGNORADO',
              motivo: motivo ?? 'excluido',
              reivindicadoEm: null,
            },
          });
          return {
            tipo: 'descartar',
            titulo:
              'Prospecção: abertura descartada (o contato deixou de poder ser prospectado)',
            resultado: { tipo: 'ignorado', motivo: motivo ?? 'excluido' },
          };
        }

        // A conversa: a aberta no canal (sem responsável e sem SDR: a elegibilidade
        // acabou de conferir) ou uma nova, na fila padrão do canal, sem responsável.
        await travarChave(tx, 'atendimento-conversa', canal.id, contato.id);
        const aberta = await tx.conversa.findFirst({
          where: {
            canalId: canal.id,
            contatoId: contato.id,
            status: { not: 'RESOLVIDA' },
          },
          include: {
            sdr: { select: { id: true } },
            mensagens: {
              where: { direcao: 'SAIDA', excluidaEm: null },
              orderBy: { criadoEm: 'desc' },
              take: 1,
              select: { criadoEm: true },
            },
          },
        });
        // Com a conversa travada (uma entrada do contato espera esta trava): de novo,
        // ninguém da equipe nela e o contato não está esperando resposta.
        const naConversa =
          aberta && (aberta.responsavelId || aberta.sdr)
            ? 'conversa_com_pessoa'
            : aberta &&
                conversaEsperaAEquipe({
                  aguardandoDesde: aberta.aguardandoDesde,
                  ultimaEntradaEm: aberta.ultimaEntradaEm,
                  ultimaSaidaEm: aberta.mensagens[0]?.criadoEm ?? null,
                })
              ? 'conversa_aguardando'
              : null;
        if (naConversa) {
          await tx.sdrProspeccaoContato.update({
            where: { id: item.id },
            data: {
              status: 'IGNORADO',
              motivo: naConversa,
              reivindicadoEm: null,
            },
          });
          return {
            tipo: 'descartar',
            titulo:
              naConversa === 'conversa_aguardando'
                ? 'Prospecção: abertura descartada (o contato espera resposta da equipe)'
                : 'Prospecção: abertura descartada (o contato já está em conversa)',
            resultado: { tipo: 'ignorado', motivo: naConversa },
          };
        }
        const conversaId =
          aberta?.id ?? (await this.criarConversa(tx, canal, contato, p));
        const conversa = await tx.conversa.findUniqueOrThrow({
          where: { id: conversaId },
          include: {
            canal: true,
            contato: true,
            fila: { select: { area: true } },
          },
        });
        await tx.sdrConversa.create({
          data: {
            conversaId,
            situacao: 'ATIVA',
            modo: 'AUTOMATICO',
            origem: 'prospeccao',
            prospeccaoId: p.id,
            processadoAte: agora,
            situacaoDesde: agora,
          },
        });
        await this.transicoes.registrarDecisao(tx, {
          conversaId,
          tipo: 'ASSUMIU',
          titulo: 'A IA iniciou a prospecção',
          motivo: `Prospecção "${p.nome}".`,
          modo: 'AUTOMATICO',
          auditar: true,
        });
        const decisaoId = await this.transicoes.registrarDecisao(tx, {
          conversaId,
          tipo: 'TURNO',
          acao: 'CONTINUAR',
          titulo: abertura.template
            ? 'A IA enviou o template de abertura da prospecção'
            : 'A IA enviou a mensagem de abertura da prospecção',
          motivo: abertura.template
            ? `Template "${(abertura.template.metadados.template as { nome?: string } | undefined)?.nome ?? ''}" da prospecção.`
            : abertura.turno?.motivo || 'Abertura da prospecção.',
          resumo: abertura.turno?.resumo || null,
          resposta: abertura.texto,
          modo: 'AUTOMATICO',
          modelo: abertura.modelo,
          baseVersao: abertura.modelo ? cfg.config.baseVersao : null,
          uso: abertura.uso,
          tentativas: abertura.tentativas,
        });
        const mensagemId = await this.efeitos.enviarComoIa(
          tx,
          conversa,
          abertura.texto,
          {
            ...((abertura.template?.metadados ?? {}) as Prisma.InputJsonObject),
            decisaoId,
            sdrDecisao: 'prospeccao',
            prospeccaoId: p.id,
            // O gateway não segura a abertura além da janela de hoje (R31.27): falha.
            naoEnviarDepoisDe: prazoDaAbertura(
              horarioDaProspeccao(p.horario),
              agora,
            ).toISOString(),
          },
        );
        await tx.sdrConversa.update({
          where: { conversaId },
          data: {
            mensagensIa: 1,
            resumo: abertura.turno?.resumo || null,
            tokensEntrada: abertura.uso.entrada,
            tokensSaida: abertura.uso.saida,
            tokensCacheLeitura: abertura.uso.cacheLeitura,
            tokensCacheEscrita: abertura.uso.cacheEscrita,
            // R31.26: a IA falou e a conversa segue com ela — a sequência de follow-up começa.
            ...agendamentoInicialDoFollowUp(
              cfg.followUp,
              canal.horarioAtendimento,
              agora,
            ),
          },
        });
        await tx.sdrProspeccaoContato.update({
          where: { id: item.id },
          data: {
            status: 'ENVIADO',
            enviadoEm: agora,
            conversaId,
            mensagemId,
            reivindicadoEm: null,
            proximaTentativaEm: null,
            motivo: null,
            detalhe: null,
          },
        });
        await this.auditoria.registrar(tx, {
          acao: 'sdr.prospeccao.enviada',
          entidade: 'sdr_prospeccao',
          entidadeId: p.id,
          resumo:
            `Prospecção "${p.nome}": a IA enviou a primeira mensagem${abertura.template ? ' (template)' : ''}`.slice(
              0,
              300,
            ),
          dados: {
            regra: REGRA_PROSPECCAO,
            itemId: item.id,
            conversaId,
            mensagemId,
            abertura: abertura.template ? 'TEMPLATE' : 'IA',
            tokens: abertura.uso,
          },
          relacionados: { contato: contato.id },
        });
        const completa = await this.motorAtendimento.emitirConversa(
          tx,
          conversaId,
          { nova: !aberta },
        );
        await this.motorAtendimento.publicarContagens(
          tx,
          this.motorAtendimento.afetadosPor(completa),
        );
        await this.transicoes.emitir(tx, conversaId, MOTIVO_DO_AVISO.ASSUMIU);
        await this.orcamento.avisarSeNecessario(tx);
        return { tipo: 'enviado', conversaId, mensagemId };
      },
    );
    if (resultado.tipo === 'descartar') {
      await this.registrarTokens(abertura, cfg, {
        titulo: resultado.titulo,
        tipo: 'BLOQUEIO',
      });
      return resultado.resultado;
    }
    return resultado;
  }

  /** A conversa nova da prospecção: fila padrão do canal, sem responsável (a IA atende). */
  private async criarConversa(
    tx: Tx,
    canal: CanalDoEnvio,
    contato: Contato,
    p: SdrProspeccao,
  ): Promise<string> {
    const filaPadrao = canal.filaPadraoId
      ? await tx.filaAtendimento.findFirst({
          where: { id: canal.filaPadraoId, ativa: true, excluidoEm: null },
        })
      : null;
    const conversa = await tx.conversa.create({
      data: {
        canalId: canal.id,
        contatoId: contato.id,
        filaId: filaPadrao?.id ?? null,
        // Começada pela IA: só o prazo de resolução vale (ninguém espera a primeira resposta).
        slaResolucaoAte: prazosDoSla(
          filaPadrao,
          inicioDaContagem(lerHorario(canal.horarioAtendimento), new Date()),
        ).slaResolucaoAte,
      },
    });
    await this.auditoria.registrar(tx, {
      acao: 'conversa.criada',
      entidade: 'conversa',
      entidadeId: conversa.id,
      resumo:
        `A IA começou uma conversa com "${contato.nome}" no ${ROTULO_DO_TIPO_DE_CANAL[canal.tipo]} (${canal.nome}): prospecção "${p.nome}"`.slice(
          0,
          300,
        ),
      dados: {
        canalId: canal.id,
        filaId: conversa.filaId,
        iniciadaPelaIa: true,
        prospeccaoId: p.id,
      },
      relacionados: { contato: contato.id },
    });
    await this.eventos.publicar(tx, EVENTOS_DO_ATENDIMENTO.CONVERSA_CRIADA, {
      conversaId: conversa.id,
      canalId: canal.id,
      canalTipo: canal.tipo,
      contatoId: contato.id,
      filaId: conversa.filaId,
      iniciadaPelaIa: true,
    });
    return conversa.id;
  }

  // -------------------------------------------------------------------------
  // A abertura que não saiu
  // -------------------------------------------------------------------------

  /**
   * A abertura da prospecção ficou `FALHOU` no canal (número sem WhatsApp,
   * prazo da janela vencido no gateway, falha definitiva): na mesma transação,
   * o item vira `FALHOU` (`envio`, com o erro), o SDR fica `ENCERRADA` (nada de
   * follow-up de uma mensagem que o contato não recebeu) e a conversa que a
   * prospecção abriu é resolvida pelo sistema, sem pesquisa. Conversa
   * reaproveitada (já tinha mensagens antes da abertura) fica aberta.
   */
  async aoFalharSaida(tx: Tx, mensagem: Mensagem): Promise<void> {
    const meta =
      mensagem.metadados && typeof mensagem.metadados === 'object'
        ? (mensagem.metadados as Record<string, unknown>)
        : {};
    if (
      mensagem.direcao !== 'SAIDA' ||
      mensagem.autorTipo !== 'IA' ||
      meta.sdrDecisao !== 'prospeccao'
    ) {
      return;
    }
    await executarComoAtor(ATOR_DO_SDR, async () => {
      const item = await tx.sdrProspeccaoContato.findFirst({
        where: { mensagemId: mensagem.id, status: 'ENVIADO' },
        include: { prospeccao: { select: { nome: true } } },
      });
      if (!item) {
        return;
      }
      const erro =
        mensagem.erro?.trim() || 'Não foi possível enviar a mensagem.';
      await tx.sdrProspeccaoContato.update({
        where: { id: item.id },
        data: {
          status: 'FALHOU',
          motivo: 'envio',
          detalhe: `A mensagem de abertura não foi enviada: ${erro}`.slice(
            0,
            500,
          ),
        },
      });
      const estado = await this.transicoes.travarEstado(
        tx,
        mensagem.conversaId,
      );
      if (
        estado &&
        estado.prospeccaoId === item.prospeccaoId &&
        !['ENCERRADA', 'QUALIFICADA', 'DESQUALIFICADA'].includes(
          estado.situacao,
        )
      ) {
        await tx.sdrConversa.update({
          where: { id: estado.id },
          data: {
            situacao: 'ENCERRADA',
            motivo: 'A mensagem de abertura da prospecção não foi enviada.',
            situacaoDesde: new Date(),
            execucaoDesde: null,
            followUpProximoEm: null,
            followUpEnviados: 0,
          },
        });
        await this.transicoes.marcarSugestoesObsoletas(tx, mensagem.conversaId);
        await this.transicoes.registrarDecisao(tx, {
          conversaId: mensagem.conversaId,
          tipo: 'BLOQUEIO',
          titulo: 'A abertura da prospecção não foi enviada: a IA parou',
          motivo: erro,
          modo: estado.modo,
        });
      }
      const anteriores = await tx.mensagem.count({
        where: {
          conversaId: mensagem.conversaId,
          id: { not: mensagem.id },
          criadoEm: { lt: mensagem.criadoEm },
        },
      });
      if (anteriores === 0) {
        await this.conversasAtendimento.resolverPeloSistema(
          tx,
          mensagem.conversaId,
          {
            aviso:
              'Conversa resolvida pelo sistema: a mensagem de abertura da prospecção não foi enviada.',
            resumoDaAuditoria:
              `Conversa resolvida pelo sistema: a abertura da prospecção "${item.prospeccao.nome}" não foi enviada`.slice(
                0,
                300,
              ),
          },
        );
      }
      if (estado) {
        await this.transicoes.emitir(
          tx,
          mensagem.conversaId,
          MOTIVO_DO_AVISO.ENCERRADA,
        );
      }
    });
  }

  // -------------------------------------------------------------------------
  // Apoio
  // -------------------------------------------------------------------------

  private canal(
    db: Pick<Tx, 'canal'>,
    canalId: string,
  ): Promise<CanalDoEnvio | null> {
    return db.canal.findUnique({
      where: { id: canalId },
      include: {
        sdr: { select: { modo: true } },
        whatsappNumero: { select: { status: true, pausadoEm: true } },
      },
    });
  }

  /** Tokens gastos sem conversa (abertura descartada, falha): contam no orçamento, sem o texto (LGPD). */
  private async registrarTokens(
    abertura: Pick<Abertura, 'uso' | 'tentativas' | 'modelo'>,
    cfg: ConfiguracaoParaOMotor,
    d: { titulo: string; tipo: 'BLOQUEIO' | 'FALHA' },
  ): Promise<void> {
    const total =
      abertura.uso.entrada +
      abertura.uso.saida +
      abertura.uso.cacheLeitura +
      abertura.uso.cacheEscrita;
    if (total === 0) {
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await this.transicoes.registrarDecisao(tx, {
        conversaId: null,
        tipo: d.tipo,
        titulo: d.titulo,
        modo: 'AUTOMATICO',
        modelo: abertura.modelo,
        baseVersao: abertura.modelo ? cfg.config.baseVersao : null,
        uso: abertura.uso,
        tentativas: abertura.tentativas || 1,
        auditar: false,
      });
      await this.orcamento.avisarSeNecessario(tx);
    });
  }

  /** Fecha o item reivindicado (se ainda é desta reivindicação). */
  private async fecharItem(
    item: ItemReivindicado,
    d: {
      status: 'IGNORADO' | 'FALHOU';
      motivo: string;
      detalhe?: string;
      tentativas?: number;
    },
  ): Promise<void> {
    await this.prisma.sdrProspeccaoContato.updateMany({
      where: {
        id: item.id,
        status: 'ENVIANDO',
        reivindicadoEm: item.reivindicadoEm,
      },
      data: {
        status: d.status,
        motivo: d.motivo,
        detalhe: d.detalhe ?? null,
        reivindicadoEm: null,
        proximaTentativaEm: null,
        ...(d.tentativas !== undefined ? { tentativas: d.tentativas } : {}),
      },
    });
  }

  /** Devolve o item a `PENDENTE` (nada saiu). */
  private soltarItem(item: ItemReivindicado): Promise<void> {
    return this.soltarItemNa(this.prisma, item);
  }

  private async soltarItemNa(
    db: Pick<Tx, 'sdrProspeccaoContato'>,
    item: ItemReivindicado,
  ): Promise<void> {
    await db.sdrProspeccaoContato.updateMany({
      where: {
        id: item.id,
        status: 'ENVIANDO',
        reivindicadoEm: item.reivindicadoEm,
      },
      data: { status: 'PENDENTE', reivindicadoEm: null },
    });
  }

  /** Sem pendente nem em envio: a prospecção terminou. */
  private async concluirSeTerminou(prospeccaoId: string): Promise<void> {
    const restam = await this.prisma.sdrProspeccaoContato.count({
      where: { prospeccaoId, status: { in: ['PENDENTE', 'ENVIANDO'] } },
    });
    if (restam > 0) {
      return;
    }
    await this.prisma.sdrProspeccao.updateMany({
      where: {
        id: prospeccaoId,
        status: { in: ['EM_ANDAMENTO', 'PAUSADA'] },
      },
      data: { status: 'CONCLUIDA', concluidaEm: new Date() },
    });
  }

  /** Pausa pelo sistema (orçamento, canal, template, chave): avisa quem criou. */
  private async pausarPeloSistema(
    prospeccaoId: string,
    motivo: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sdr_prospeccoes WHERE id = ${prospeccaoId}::uuid FOR UPDATE`;
      const p = await tx.sdrProspeccao.findUnique({
        where: { id: prospeccaoId },
      });
      if (p) {
        await this.pausarNa(tx, p, motivo);
      }
    });
  }

  private async pausarNa(
    tx: Tx,
    p: SdrProspeccao,
    motivo: string,
  ): Promise<void> {
    if (p.status !== 'EM_ANDAMENTO' && p.status !== 'AGENDADA') {
      return;
    }
    await tx.sdrProspeccao.update({
      where: { id: p.id },
      data: { status: 'PAUSADA', pausadaEm: new Date(), pausaMotivo: motivo },
    });
    await this.auditoria.registrar(tx, {
      acao: 'sdr.prospeccao.pausada',
      entidade: 'sdr_prospeccao',
      entidadeId: p.id,
      resumo: `Prospecção "${p.nome}" pausada pelo sistema`.slice(0, 300),
      dados: { regra: REGRA_PROSPECCAO, motivo, automatica: true },
    });
    if (p.criadoPorId) {
      await this.notificacoes.notificar(tx, p.criadoPorId, {
        tipo: TIPOS_NOTIFICACAO_SDR.PROSPECCAO_PAUSADA,
        titulo: `Prospecção "${p.nome}" pausada`.slice(0, 200),
        texto: `${motivo} Resolva e retome a prospecção.`,
        link: `/prospeccao/${p.id}`,
      });
    }
  }

  /** Para a tela: o motivo do item em português. */
  static rotulo(
    motivo: string | null,
    intervaloMinimoDias: number,
  ): string | null {
    return motivo ? rotuloDoMotivo(motivo, { intervaloMinimoDias }) : null;
  }
}
