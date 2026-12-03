import { Injectable } from '@nestjs/common';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { ehDiretoria } from '../comum/dominio/papeis';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CATEGORIAS_DE_PASSAGEM } from '../sdr/categoria-passagem';
import type {
  CelulaBi,
  ConteudoDoPainel,
  FiltroResolvido,
  TabelaBi,
} from './bi.tipos';
import {
  type DefinicaoDeCartao,
  montarCartoes,
  numero,
  tabela,
  type Valores,
} from './cartoes';
import { sqlConversasVisiveis, sqlPessoas, VERDADEIRO } from './escopo-bi';
import { diasDoIntervalo, percentual } from './periodo';
import { FUSO_DO_BI } from './bi.constantes';

const CARTOES: readonly DefinicaoDeCartao[] = [
  {
    chave: 'atendidas',
    rotulo: 'Conversas atendidas pela IA',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Conversas que a IA (SDR) assumiu no período.',
  },
  {
    chave: 'qualificadas',
    rotulo: 'Qualificadas',
    unidade: 'numero',
    melhorQuando: 'maior',
    dica: 'Leads que a IA qualificou e passou ao Comercial no período.',
  },
  {
    chave: 'desqualificadas',
    rotulo: 'Desqualificadas',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Leads que a IA desqualificou no período.',
  },
  {
    chave: 'passadas',
    rotulo: 'Passadas para a equipe',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Conversas que a IA passou para uma pessoa no período (o motivo está na tabela "Passagens por motivo").',
  },
  {
    chave: 'primeiraResposta',
    rotulo: 'Primeira resposta da IA (média)',
    unidade: 'segundos',
    melhorQuando: 'menor',
    dica: 'Tempo médio entre o início da conversa e a primeira resposta da IA, nas conversas atendidas no modo automático (as que a IA começou, pela prospecção, ficam de fora).',
  },
  {
    chave: 'primeiraRespostaMediana',
    rotulo: 'Primeira resposta da IA (mediana)',
    unidade: 'segundos',
    melhorQuando: 'menor',
    dica: 'Metade das conversas foi respondida pela IA em menos que isto.',
  },
  {
    chave: 'negociosGanhos',
    rotulo: 'Qualificadas que viraram negócio ganho',
    unidade: 'numero',
    melhorQuando: 'maior',
    dica: 'Leads qualificados no período cujo negócio no Comercial está ganho hoje.',
  },
  {
    chave: 'conversao',
    rotulo: 'Conversão para o Comercial',
    unidade: 'percentual',
    melhorQuando: 'maior',
    dica: 'Qualificadas do período cujo negócio foi ganho, sobre o total de qualificadas. Sem qualificadas, não há valor.',
  },
  {
    chave: 'followUpsEnviados',
    rotulo: 'Follow-ups enviados',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Mensagens de follow-up que a IA enviou no período a leads que não responderam (texto, IA ou template).',
  },
  {
    chave: 'responderamAoFollowUp',
    rotulo: 'Responderam ao follow-up',
    unidade: 'numero',
    melhorQuando: 'maior',
    dica: 'Conversas em que o lead escreveu depois de um follow-up enviado no período.',
  },
  {
    chave: 'prospectados',
    rotulo: 'Contatos prospectados',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Contatos a quem a IA mandou a primeira mensagem numa prospecção, no período (R31.27).',
  },
  {
    chave: 'responderamProspeccao',
    rotulo: 'Responderam à prospecção',
    unidade: 'numero',
    melhorQuando: 'maior',
    dica: 'Dos prospectados no período, os que escreveram depois da primeira mensagem da IA.',
  },
  {
    chave: 'qualificadosProspeccao',
    rotulo: 'Qualificados pela prospecção',
    unidade: 'numero',
    melhorQuando: 'maior',
    dica: 'Dos prospectados no período, os que a IA já qualificou e passou ao Comercial.',
  },
  {
    chave: 'emAtendimento',
    rotulo: 'IA atendendo agora',
    unidade: 'numero',
    melhorQuando: null,
    dica: 'Conversas em que a IA está atendendo neste momento.',
  },
  {
    chave: 'tokens',
    rotulo: 'Tokens gastos',
    unidade: 'numero',
    melhorQuando: 'menor',
    dica: 'Tokens de entrada, saída e cache gastos pela IA no período (o simulador não conta; sem filtro, entram as aberturas de prospecção descartadas ou com falha). Só Admin e C-level veem.',
  },
  {
    chave: 'tokensPorConversa',
    rotulo: 'Tokens por conversa atendida',
    unidade: 'numero',
    melhorQuando: 'menor',
    dica: 'Tokens gastos no período divididos pelas conversas em que a IA agiu. Só Admin e C-level veem.',
  },
];

/** Cartões que só a diretoria vê (o custo da IA é assunto de configuração). */
const SO_DIRETORIA: ReadonlySet<string> = new Set([
  'tokens',
  'tokensPorConversa',
]);
const DE_AGORA: ReadonlySet<string> = new Set(['emAtendimento']);

interface LinhaDeEventos {
  chave: string | null;
  qualificadas: number;
  desqualificadas: number;
  passadas: number;
  conversas_com_acao: number;
  follow_ups_enviados: number;
  responderam_ao_follow_up: number;
  tokens_entrada: number;
  tokens_saida: number;
  tokens_cache_leitura: number;
  tokens_cache_escrita: number;
  ganhos: number;
}

interface LinhaDeAtendidas {
  chave: string | null;
  atendidas: number;
  primeira_media: number | null;
  primeira_mediana: number | null;
}

type Contagens = Omit<LinhaDeEventos, 'chave'> &
  Omit<LinhaDeAtendidas, 'chave'>;

const SEM_EVENTOS: Omit<LinhaDeEventos, 'chave'> = {
  qualificadas: 0,
  desqualificadas: 0,
  passadas: 0,
  conversas_com_acao: 0,
  follow_ups_enviados: 0,
  responderam_ao_follow_up: 0,
  tokens_entrada: 0,
  tokens_saida: 0,
  tokens_cache_leitura: 0,
  tokens_cache_escrita: 0,
  ganhos: 0,
};

const SEM_ATENDIDAS: Omit<LinhaDeAtendidas, 'chave'> = {
  atendidas: 0,
  primeira_media: null,
  primeira_mediana: null,
};

function totalDeTokens(l: LinhaDeEventos | Contagens): number {
  return (
    l.tokens_entrada +
    l.tokens_saida +
    l.tokens_cache_leitura +
    l.tokens_cache_escrita
  );
}

/**
 * Painel SDR com IA (R20, R31.22): conversas atendidas, qualificadas,
 * desqualificadas e passadas para a equipe (por motivo), primeira resposta da
 * IA, conversão para o Comercial, follow-ups enviados e respondidos (R31.26),
 * prospecção pela IA (R31.27: prospectados, responderam, qualificados e a
 * tabela por prospecção) e custo em tokens, por canal e por dia.
 * Visibilidade: a das conversas (R12) — como o Atendimento, o Marketing não vê o
 * painel. O custo em tokens só aparece para Admin e C-level.
 *
 * Contagem: "atendidas" pelo início da atuação da IA; qualificadas,
 * desqualificadas e passadas pelo dia da decisão (registro de decisões);
 * tokens pelo dia de cada turno. Turnos do simulador não entram.
 */
@Injectable()
export class PainelSdrService {
  constructor(private readonly prisma: PrismaService) {}

  async calcular(
    usuario: UsuarioAutenticado,
    filtro: FiltroResolvido,
  ): Promise<ConteudoDoPainel> {
    const base = this.condicoes(usuario, filtro);
    const custo = ehDiretoria(usuario.papel);
    const semConversa =
      custo &&
      !filtro.area &&
      !filtro.canalId &&
      !filtro.filaId &&
      filtro.pessoas === null;
    const [atual, agora] = await Promise.all([
      this.valoresDoPeriodo(base, filtro.de, filtro.ate, semConversa),
      this.valoresDeAgora(base),
    ]);
    const anterior =
      filtro.anteriorDe && filtro.anteriorAte
        ? await this.valoresDoPeriodo(
            base,
            filtro.anteriorDe,
            filtro.anteriorAte,
            semConversa,
          )
        : null;
    const [porCanal, porDia, passagensPorMotivo, prospeccoes] =
      await Promise.all([
        this.porCanal(base, filtro, custo),
        this.porDia(base, filtro, custo),
        this.passagensPorMotivo(base, filtro),
        this.prospeccoes(base, filtro.de, filtro.ate),
      ]);
    const prospeccoesAntes =
      filtro.anteriorDe && filtro.anteriorAte
        ? await this.prospeccoes(base, filtro.anteriorDe, filtro.anteriorAte)
        : null;
    const cartoes = montarCartoes(
      CARTOES,
      { ...atual, ...agora, ...totaisDaProspeccao(prospeccoes) },
      anterior && prospeccoesAntes
        ? { ...anterior, ...totaisDaProspeccao(prospeccoesAntes) }
        : anterior,
      DE_AGORA,
    ).filter((c) => custo || !SO_DIRETORIA.has(c.chave));
    return {
      cartoes,
      tabelas: {
        porCanal,
        porDia,
        passagensPorMotivo,
        porProspeccao: this.porProspeccao(prospeccoes),
      },
      meta: { custoEmTokens: custo },
    };
  }

  /** Conversas `c` (filas `f`) que o usuário vê, com os filtros do painel. */
  private condicoes(
    usuario: UsuarioAutenticado,
    filtro: FiltroResolvido,
  ): Prisma.Sql {
    return Prisma.sql`${sqlConversasVisiveis(usuario)}
      AND ${filtro.area ? Prisma.sql`f.area = ${filtro.area}` : VERDADEIRO}
      AND ${sqlPessoas(Prisma.sql`c.responsavel_id`, filtro.pessoas)}
      AND ${filtro.canalId ? Prisma.sql`c.canal_id = ${filtro.canalId}::uuid` : VERDADEIRO}
      AND ${filtro.filaId ? Prisma.sql`c.fila_id = ${filtro.filaId}::uuid` : VERDADEIRO}`;
  }

  /** Eventos (decisões) do período, agrupados por `chave`. */
  private eventos(
    chave: Prisma.Sql,
    base: Prisma.Sql,
    de: Date,
    ate: Date,
  ): Promise<LinhaDeEventos[]> {
    return this.prisma.$queryRaw<LinhaDeEventos[]>(Prisma.sql`
      SELECT ${chave} AS chave,
        (count(*) FILTER (WHERE d.tipo = 'QUALIFICADO'::tipo_decisao_sdr))::int AS qualificadas,
        (count(*) FILTER (WHERE d.tipo = 'DESQUALIFICADO'::tipo_decisao_sdr))::int AS desqualificadas,
        (count(*) FILTER (WHERE d.categoria IS NOT NULL))::int AS passadas,
        (count(DISTINCT d.conversa_id) FILTER (WHERE d.tipo IN ('TURNO'::tipo_decisao_sdr, 'QUALIFICADO'::tipo_decisao_sdr, 'DESQUALIFICADO'::tipo_decisao_sdr, 'FOLLOW_UP'::tipo_decisao_sdr)))::int AS conversas_com_acao,
        (count(*) FILTER (WHERE d.tipo = 'FOLLOW_UP'::tipo_decisao_sdr AND d.acao = 'CONTINUAR'::acao_sdr))::int AS follow_ups_enviados,
        (count(DISTINCT d.conversa_id) FILTER (WHERE d.tipo = 'FOLLOW_UP'::tipo_decisao_sdr AND d.acao = 'CONTINUAR'::acao_sdr AND c.ultima_entrada_em > d.criado_em))::int AS responderam_ao_follow_up,
        (coalesce(sum(d.tokens_entrada), 0))::int AS tokens_entrada,
        (coalesce(sum(d.tokens_saida), 0))::int AS tokens_saida,
        (coalesce(sum(d.tokens_cache_leitura), 0))::int AS tokens_cache_leitura,
        (coalesce(sum(d.tokens_cache_escrita), 0))::int AS tokens_cache_escrita,
        (count(*) FILTER (WHERE d.tipo = 'QUALIFICADO'::tipo_decisao_sdr AND n.status = 'GANHO'::status_negocio))::int AS ganhos
      FROM sdr_decisoes d
        JOIN conversas c ON c.id = d.conversa_id
        LEFT JOIN filas_atendimento f ON f.id = c.fila_id
        LEFT JOIN sdr_conversas s ON s.conversa_id = d.conversa_id
        LEFT JOIN negocios n ON n.id = s.negocio_id AND n.excluido_em IS NULL
      WHERE d.simulador = false AND d.criado_em >= ${de} AND d.criado_em < ${ate}
        AND ${base}
      GROUP BY 1`);
  }

  /** Conversas que a IA assumiu no período, agrupadas por `chave`. */
  private atendidas(
    chave: Prisma.Sql,
    base: Prisma.Sql,
    de: Date,
    ate: Date,
  ): Promise<LinhaDeAtendidas[]> {
    const tempo = Prisma.sql`extract(epoch FROM s.primeira_resposta_em - c.criado_em)`;
    // A conversa que a IA começou (prospecção, R31.27) não tem "primeira resposta": o contato não esperava.
    const comPrimeiraResposta = Prisma.sql`s.primeira_resposta_em IS NOT NULL AND s.origem <> 'prospeccao'`;
    return this.prisma.$queryRaw<LinhaDeAtendidas[]>(Prisma.sql`
      SELECT ${chave} AS chave,
        (count(*))::int AS atendidas,
        (avg(${tempo}) FILTER (WHERE ${comPrimeiraResposta}))::float AS primeira_media,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY ${tempo}) FILTER (WHERE ${comPrimeiraResposta}))::float AS primeira_mediana
      FROM sdr_conversas s
        JOIN conversas c ON c.id = s.conversa_id
        LEFT JOIN filas_atendimento f ON f.id = c.fila_id
      WHERE s.criado_em >= ${de} AND s.criado_em < ${ate} AND ${base}
      GROUP BY 1`);
  }

  /**
   * Os cartões do período. `semConversa`: soma aos tokens os das decisões sem
   * conversa (aberturas da prospecção descartadas ou com falha, R31.27) — só no
   * painel sem filtro de área, pessoa, canal ou fila (elas não têm nenhum deles).
   */
  private async valoresDoPeriodo(
    base: Prisma.Sql,
    de: Date,
    ate: Date,
    semConversa = false,
  ): Promise<Valores> {
    const [[e], [a], [sem]] = await Promise.all([
      this.eventos(Prisma.sql`NULL::uuid`, base, de, ate),
      this.atendidas(Prisma.sql`NULL::uuid`, base, de, ate),
      semConversa
        ? this.prisma.$queryRaw<
            {
              tokens_entrada: number;
              tokens_saida: number;
              tokens_cache_leitura: number;
              tokens_cache_escrita: number;
            }[]
          >(Prisma.sql`
            SELECT (coalesce(sum(d.tokens_entrada), 0))::int AS tokens_entrada,
              (coalesce(sum(d.tokens_saida), 0))::int AS tokens_saida,
              (coalesce(sum(d.tokens_cache_leitura), 0))::int AS tokens_cache_leitura,
              (coalesce(sum(d.tokens_cache_escrita), 0))::int AS tokens_cache_escrita
            FROM sdr_decisoes d
            WHERE d.conversa_id IS NULL AND d.simulador = false
              AND d.criado_em >= ${de} AND d.criado_em < ${ate}`)
        : Promise.resolve([undefined]),
    ]);
    const linha = { ...SEM_EVENTOS, ...SEM_ATENDIDAS, ...e, ...a };
    if (sem) {
      linha.tokens_entrada += sem.tokens_entrada;
      linha.tokens_saida += sem.tokens_saida;
      linha.tokens_cache_leitura += sem.tokens_cache_leitura;
      linha.tokens_cache_escrita += sem.tokens_cache_escrita;
    }
    return valores(linha);
  }

  private async valoresDeAgora(base: Prisma.Sql): Promise<Valores> {
    const [linha] = await this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
      SELECT count(*)::int AS total
      FROM sdr_conversas s
        JOIN conversas c ON c.id = s.conversa_id
        LEFT JOIN filas_atendimento f ON f.id = c.fila_id
      WHERE s.situacao = 'ATIVA'::situacao_sdr AND c.status <> 'RESOLVIDA'::status_conversa AND ${base}`);
    return { emAtendimento: linha?.total ?? 0 };
  }

  // -------------------------------------------------------------------------
  // Tabelas
  // -------------------------------------------------------------------------

  private async porCanal(
    base: Prisma.Sql,
    filtro: FiltroResolvido,
    custo: boolean,
  ): Promise<TabelaBi> {
    const [eventos, atendidas] = await Promise.all([
      this.eventos(Prisma.sql`c.canal_id`, base, filtro.de, filtro.ate),
      this.atendidas(Prisma.sql`c.canal_id`, base, filtro.de, filtro.ate),
    ]);
    const ids = [
      ...new Set(
        [...eventos, ...atendidas]
          .map((l) => l.chave)
          .filter((id): id is string => !!id),
      ),
    ];
    const canais = ids.length
      ? await this.prisma.canal.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            nome: true,
            tipo: true,
            sdr: { select: { modo: true } },
          },
        })
      : [];
    const porId = new Map(canais.map((c) => [c.id, c]));
    const eventosPorCanal = new Map(eventos.map((l) => [l.chave, l]));
    const atendidasPorCanal = new Map(atendidas.map((l) => [l.chave, l]));
    const linhas = ids
      .map((id): Record<string, CelulaBi> => {
        const canal = porId.get(id);
        const v = valores({
          ...SEM_EVENTOS,
          ...SEM_ATENDIDAS,
          ...eventosPorCanal.get(id),
          ...atendidasPorCanal.get(id),
        });
        return {
          id,
          nome: canal?.nome ?? 'Canal removido',
          tipo: canal?.tipo ?? null,
          modo: canal?.sdr?.modo ?? 'DESLIGADO',
          atendidas: v.atendidas,
          qualificadas: v.qualificadas,
          desqualificadas: v.desqualificadas,
          passadas: v.passadas,
          primeiraResposta: v.primeiraResposta,
          negociosGanhos: v.negociosGanhos,
          conversao: v.conversao,
          ...(custo
            ? { tokens: v.tokens, tokensPorConversa: v.tokensPorConversa }
            : {}),
        };
      })
      .sort(
        (a, b) =>
          Number(b.atendidas) - Number(a.atendidas) ||
          String(a.nome).localeCompare(String(b.nome), 'pt-BR'),
      );
    return tabela(
      'porCanal',
      'SDR por canal',
      'Atendidas, qualificadas, desqualificadas, passadas para a equipe, primeira resposta, conversão e tokens de cada canal no período. "Modo" é o ajuste atual do canal.',
      [
        ['id', 'Canal', 'id'],
        ['nome', 'Canal', 'texto'],
        ['tipo', 'Tipo', 'texto'],
        ['modo', 'Modo do SDR', 'texto'],
        ['atendidas', 'Atendidas', 'numero'],
        ['qualificadas', 'Qualificadas', 'numero'],
        ['desqualificadas', 'Desqualificadas', 'numero'],
        ['passadas', 'Passadas para a equipe', 'numero'],
        ['primeiraResposta', 'Primeira resposta da IA (média)', 'segundos'],
        ['negociosGanhos', 'Viraram negócio ganho', 'numero'],
        ['conversao', 'Conversão para o Comercial', 'percentual'],
        ...(custo
          ? ([
              ['tokens', 'Tokens', 'numero'],
              ['tokensPorConversa', 'Tokens por conversa', 'numero'],
            ] as const)
          : []),
      ],
      linhas,
    );
  }

  private async porDia(
    base: Prisma.Sql,
    filtro: FiltroResolvido,
    custo: boolean,
  ): Promise<TabelaBi> {
    const { de, ate } = filtro;
    const dia = (coluna: Prisma.Sql) =>
      Prisma.sql`to_char(${coluna} AT TIME ZONE ${FUSO_DO_BI}, 'YYYY-MM-DD')`;
    const [eventos, atendidas] = await Promise.all([
      this.prisma.$queryRaw<
        (Omit<LinhaDeEventos, 'chave'> & { dia: string })[]
      >(Prisma.sql`
        SELECT ${dia(Prisma.sql`d.criado_em`)} AS dia,
          (count(*) FILTER (WHERE d.tipo = 'QUALIFICADO'::tipo_decisao_sdr))::int AS qualificadas,
          (count(*) FILTER (WHERE d.tipo = 'DESQUALIFICADO'::tipo_decisao_sdr))::int AS desqualificadas,
          (count(*) FILTER (WHERE d.categoria IS NOT NULL))::int AS passadas,
          (coalesce(sum(d.tokens_entrada), 0))::int AS tokens_entrada,
          (coalesce(sum(d.tokens_saida), 0))::int AS tokens_saida,
          (coalesce(sum(d.tokens_cache_leitura), 0))::int AS tokens_cache_leitura,
          (coalesce(sum(d.tokens_cache_escrita), 0))::int AS tokens_cache_escrita
        FROM sdr_decisoes d
          JOIN conversas c ON c.id = d.conversa_id
          LEFT JOIN filas_atendimento f ON f.id = c.fila_id
        WHERE d.simulador = false AND d.criado_em >= ${de} AND d.criado_em < ${ate} AND ${base}
        GROUP BY 1`),
      this.prisma.$queryRaw<{ dia: string; atendidas: number }[]>(Prisma.sql`
        SELECT ${dia(Prisma.sql`s.criado_em`)} AS dia, count(*)::int AS atendidas
        FROM sdr_conversas s
          JOIN conversas c ON c.id = s.conversa_id
          LEFT JOIN filas_atendimento f ON f.id = c.fila_id
        WHERE s.criado_em >= ${de} AND s.criado_em < ${ate} AND ${base}
        GROUP BY 1`),
    ]);
    const porEvento = new Map(eventos.map((l) => [l.dia, l]));
    const porAtendida = new Map(atendidas.map((l) => [l.dia, l.atendidas]));
    return tabela(
      'porDia',
      'SDR por dia',
      'Conversas atendidas, qualificadas, desqualificadas e passadas para a equipe por dia (fuso de Brasília)' +
        (custo ? ', e tokens gastos.' : '.'),
      [
        ['dia', 'Dia', 'data'],
        ['atendidas', 'Atendidas', 'numero'],
        ['qualificadas', 'Qualificadas', 'numero'],
        ['desqualificadas', 'Desqualificadas', 'numero'],
        ['passadas', 'Passadas para a equipe', 'numero'],
        ...(custo ? ([['tokens', 'Tokens', 'numero']] as const) : []),
      ],
      diasDoIntervalo(de, ate).map((d): Record<string, CelulaBi> => {
        const e = porEvento.get(d);
        return {
          dia: d,
          atendidas: porAtendida.get(d) ?? 0,
          qualificadas: e?.qualificadas ?? 0,
          desqualificadas: e?.desqualificadas ?? 0,
          passadas: e?.passadas ?? 0,
          ...(custo
            ? { tokens: e ? totalDeTokens({ ...SEM_ATENDIDAS, ...e }) : 0 }
            : {}),
        };
      }),
    );
  }

  /**
   * Prospecção pela IA (R31.27), por prospecção: os contatos a quem a IA mandou a
   * primeira mensagem no período (nas conversas que a pessoa vê), os que
   * escreveram depois dela e os que a IA já qualificou.
   */
  private prospeccoes(
    base: Prisma.Sql,
    de: Date,
    ate: Date,
  ): Promise<LinhaDeProspeccao[]> {
    return this.prisma.$queryRaw<LinhaDeProspeccao[]>(Prisma.sql`
      SELECT p.id, p.nome,
        count(*)::int AS enviados,
        (count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM mensagens m
            WHERE m.conversa_id = i.conversa_id
              AND m.direcao::text = 'ENTRADA'
              AND m.tipo::text <> 'REACAO'
              AND m.excluida_em IS NULL
              AND m.criado_em > i.enviado_em)))::int AS responderam,
        (count(*) FILTER (WHERE s.qualificada_em IS NOT NULL))::int AS qualificados
      FROM sdr_prospeccoes_contatos i
        JOIN sdr_prospeccoes p ON p.id = i.prospeccao_id
        JOIN conversas c ON c.id = i.conversa_id
        LEFT JOIN filas_atendimento f ON f.id = c.fila_id
        LEFT JOIN sdr_conversas s ON s.conversa_id = i.conversa_id AND s.prospeccao_id = i.prospeccao_id
      WHERE i.status = 'ENVIADO'::status_item_prospeccao_sdr
        AND i.enviado_em >= ${de} AND i.enviado_em < ${ate}
        AND ${base}
      GROUP BY p.id, p.nome`);
  }

  private porProspeccao(linhas: readonly LinhaDeProspeccao[]): TabelaBi {
    return tabela(
      'porProspeccao',
      'Prospecção pela IA',
      'Por prospecção: contatos a quem a IA mandou a primeira mensagem no período, os que responderam e os que a IA já qualificou.',
      [
        ['id', 'Prospecção', 'id'],
        ['nome', 'Prospecção', 'texto'],
        ['enviados', 'Prospectados', 'numero'],
        ['responderam', 'Responderam', 'numero'],
        ['qualificados', 'Qualificados', 'numero'],
        ['taxaDeResposta', 'Taxa de resposta', 'percentual'],
      ],
      linhas
        .map((l): Record<string, CelulaBi> => ({
          id: l.id,
          nome: l.nome,
          enviados: l.enviados,
          responderam: l.responderam,
          qualificados: l.qualificados,
          taxaDeResposta: percentual(l.responderam, l.enviados),
        }))
        .sort(
          (a, b) =>
            Number(b.enviados) - Number(a.enviados) ||
            String(a.nome).localeCompare(String(b.nome), 'pt-BR'),
        ),
    );
  }

  private async passagensPorMotivo(
    base: Prisma.Sql,
    filtro: FiltroResolvido,
  ): Promise<TabelaBi> {
    const linhas = await this.prisma.$queryRaw<
      { categoria: string; total: number }[]
    >(Prisma.sql`
      SELECT d.categoria, count(*)::int AS total
      FROM sdr_decisoes d
        JOIN conversas c ON c.id = d.conversa_id
        LEFT JOIN filas_atendimento f ON f.id = c.fila_id
      WHERE d.simulador = false AND d.categoria IS NOT NULL
        AND d.criado_em >= ${filtro.de} AND d.criado_em < ${filtro.ate} AND ${base}
      GROUP BY 1`);
    const total = linhas.reduce((soma, l) => soma + l.total, 0);
    return tabela(
      'passagensPorMotivo',
      'Passagens para a equipe por motivo',
      'Por que a IA passou a conversa para uma pessoa no período: pedido do lead, assunto sensível, limites, orçamento, falhas e outros.',
      [
        ['categoria', 'Motivo', 'id'],
        ['motivo', 'Motivo', 'texto'],
        ['total', 'Passagens', 'numero'],
        ['percentual', 'Parte do total', 'percentual'],
      ],
      linhas
        .map((l): Record<string, CelulaBi> => ({
          categoria: l.categoria,
          motivo:
            (CATEGORIAS_DE_PASSAGEM as Record<string, string>)[l.categoria] ??
            l.categoria,
          total: l.total,
          percentual: percentual(l.total, total),
        }))
        .sort(
          (a, b) =>
            Number(b.total) - Number(a.total) ||
            String(a.motivo).localeCompare(String(b.motivo), 'pt-BR'),
        ),
    );
  }
}

interface LinhaDeProspeccao {
  id: string;
  nome: string;
  enviados: number;
  responderam: number;
  qualificados: number;
}

function totaisDaProspeccao(linhas: readonly LinhaDeProspeccao[]): Valores {
  return {
    prospectados: linhas.reduce((s, l) => s + l.enviados, 0),
    responderamProspeccao: linhas.reduce((s, l) => s + l.responderam, 0),
    qualificadosProspeccao: linhas.reduce((s, l) => s + l.qualificados, 0),
  };
}

function valores(
  l: Omit<LinhaDeEventos, 'chave'> & Omit<LinhaDeAtendidas, 'chave'>,
): Valores {
  const tokens = totalDeTokens(l);
  return {
    atendidas: l.atendidas,
    qualificadas: l.qualificadas,
    desqualificadas: l.desqualificadas,
    passadas: l.passadas,
    primeiraResposta: numero(l.primeira_media, 0),
    primeiraRespostaMediana: numero(l.primeira_mediana, 0),
    negociosGanhos: l.ganhos,
    conversao: percentual(l.ganhos, l.qualificadas),
    followUpsEnviados: l.follow_ups_enviados,
    responderamAoFollowUp: l.responderam_ao_follow_up,
    tokens,
    tokensPorConversa:
      l.conversas_com_acao > 0
        ? Math.round(tokens / l.conversas_com_acao)
        : null,
  };
}
