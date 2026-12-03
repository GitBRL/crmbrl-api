/**
 * Prospecções pela IA (R31.27): canais que servem, prévia, criação (em lote e
 * individual), lista, detalhe com os itens e as ações (pausar, retomar,
 * cancelar). O envio é do `EnvioDeProspeccaoSdr`.
 *
 * Quem usa: criar, pausar, retomar e cancelar — Admin e líderes; ver — Admin e
 * C-level todas, o líder as da área dele e as próprias; membro, 403. Os
 * contatos são de todos (matriz §12): o líder prospecta qualquer contato, e o
 * segmento só filtra pelos funis que ele vê (R5.9). A elegibilidade lê
 * negócios e conversas de todas as áreas (contexto de sistema do banco): o
 * líder do Marketing não pode prospectar um cliente do Comercial.
 */
import { Inject, Injectable } from '@nestjs/common';
import { lerHorario, validarHorario } from '../atendimento/horario';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { RegistroCanais } from '../canais/registro-canais';
import {
  estruturaDoTemplate,
  valoresQueFaltam,
} from '../canais/whatsapp-oficial/formato-meta';
import { executarComoSistemaNoBanco } from '../comum/contexto/contexto-requisicao';
import { ehDiretoria, ehLider, setorDaPessoa } from '../comum/dominio/papeis';
import {
  ConflitoException,
  DadosInvalidosException,
  NaoEncontradoException,
  RegraVioladaException,
  SemPermissaoException,
} from '../comum/erros/excecoes';
import { montarPagina, type Pagina } from '../comum/paginacao/paginacao';
import { SegmentosService } from '../comum/segmentos/segmentos.service';
import type { ProblemaDeCampo } from '../comum/validacao/validacao';
import { AMBIENTE, type Ambiente } from '../config/ambiente';
import { estimarDuracao } from '../disparos/ritmo';
import {
  type Canal,
  Prisma,
  type SdrProspeccao,
  type StatusItemProspeccaoSdr,
  type StatusProspeccaoSdr,
  type WhatsappNumero,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { travarChave } from '../prisma/travas';
import { ConfiguracaoSdrService } from './configuracao-sdr.service';
import type {
  AcaoDaProspeccaoDto,
  CriarProspeccaoDto,
  FiltroItensDaProspeccaoDto,
  FiltroProspeccoesDto,
  PreviaDaProspeccaoDto,
  ProspectarContatoDto,
} from './dto/prospeccao.dto';
import { usoDoNumeroHoje } from './uso-do-numero';
import {
  type CanalDaProspeccao,
  type ContatoAvaliado,
  ElegibilidadeDaProspeccao,
} from './elegibilidade-prospeccao.service';
import {
  EnvioDeProspeccaoSdr,
  type Espera,
} from './envio-prospeccao-sdr.service';
import {
  dataEHora,
  type TemplateDeFollowUp,
  validarFormatoDoTemplate,
} from './follow-up';
import {
  type ConfiguracaoDeProspeccao,
  HORARIO_PADRAO_DA_PROSPECCAO,
  horarioDaProspeccao,
  inicioDoDia,
  INTERVALO_MAXIMO_PADRAO_SEGUNDOS,
  INTERVALO_MINIMO_PADRAO_SEGUNDOS,
  LIMITE_POR_DIA_PADRAO,
  LIMITES_DA_PROSPECCAO,
  mascararTelefone,
  nomeDaIndividual,
  REGRA_PROSPECCAO,
  RESERVA_DO_ENVIO_MS,
  rotuloDoMotivo,
} from './prospeccao';

// ---------------------------------------------------------------------------
// Formatos de saída
// ---------------------------------------------------------------------------

export interface CanalDeProspeccao {
  id: string;
  nome: string;
  tipo: CanalDaProspeccao;
  /** `IA` no WhatsApp comum, `TEMPLATE` no oficial. */
  modoAbertura: 'IA' | 'TEMPLATE';
  /** O limite diário por canal da configuração (todas as prospecções somadas). */
  limiteDiario: number;
  enviadosHoje: number;
  /** O que ainda cabe hoje: o menor entre o limite da prospecção no canal e o do número. */
  restanteHoje: number;
  /** WhatsApp comum: o que sobra do limite diário do número (R13, com o aquecimento); nulo no oficial. */
  restanteNoNumero: number | null;
}

export interface ContatoDaAmostra {
  id: string;
  nome: string;
  /** Mascarado (LGPD). */
  telefone: string | null;
  elegivel: boolean;
  motivo: string | null;
  rotulo: string | null;
}

export interface IgnoradosPorMotivo {
  motivo: string;
  rotulo: string;
  total: number;
}

export interface PreviaDaProspeccao {
  canal: { id: string; nome: string; tipo: string };
  modoAbertura: 'IA' | 'TEMPLATE';
  total: number;
  elegiveis: number;
  ignorados: IgnoradosPorMotivo[];
  amostra: ContatoDaAmostra[];
  /** Do início previsto ao fim previsto (horário e limites do dia); nula se não dá para prever. */
  estimativaMinutos: number | null;
  estimativa: {
    inicioPrevisto: string;
    terminoPrevisto: string | null;
    dias: number;
    enviosPorHora: number;
  };
  limites: {
    limitePorDia: number;
    limiteDiarioPorCanal: number;
    restanteHojeNoCanal: number;
  };
}

export interface ResumoDaProspeccao {
  id: string;
  nome: string;
  status: StatusProspeccaoSdr;
  individual: boolean;
  canal: { id: string; nome: string; tipo: string };
  modoAbertura: 'IA' | 'TEMPLATE';
  criadaPor: { id: string; nome: string } | null;
  area: string | null;
  criadoEm: string;
  inicioEm: string | null;
  proximoEnvioEm: string | null;
  pausadaEm: string | null;
  pausaMotivo: string | null;
  concluidaEm: string | null;
  canceladaEm: string | null;
  total: number;
  /** Pendentes e em envio. */
  pendentes: number;
  enviados: number;
  ignorados: number;
  falharam: number;
  cancelados: number;
  responderam: number;
  qualificados: number;
  acoes: { pausar: boolean; retomar: boolean; cancelar: boolean };
}

export interface ItemDaProspeccao {
  id: string;
  contato: { id: string; nome: string; telefone: string | null };
  status: StatusItemProspeccaoSdr;
  /** Código (`opt_out`, `negocio_aberto`, `falha_da_ia`…). */
  motivo: string | null;
  rotuloMotivo: string | null;
  detalhe: string | null;
  tentativas: number;
  /** Falha passageira da IA: quando o item é tentado de novo. */
  proximaTentativaEm: string | null;
  enviadoEm: string | null;
  respondeu: boolean;
  situacaoSdr: string | null;
  nota: number | null;
  temperatura: string | null;
  conversaId: string | null;
}

export interface DetalheDaProspeccao extends ResumoDaProspeccao {
  objetivo: string;
  template: TemplateDeFollowUp | null;
  tipoPublico: string;
  segmento: unknown;
  limitePorDia: number;
  intervaloMinimoSegundos: number;
  intervaloMaximoSegundos: number;
  horarioEnvio: unknown;
  ignoradosPorMotivo: IgnoradosPorMotivo[];
  itens: Pagina<ItemDaProspeccao>;
}

export interface ResultadoDaIndividual {
  prospeccao: ResumoDaProspeccao;
  item: ItemDaProspeccao;
  enviada: boolean;
  /** Quando sai (ou saiu); nulo se não vai sair. */
  previstoPara: string | null;
  motivoDaEspera: 'horario' | 'limite' | 'nova_tentativa' | null;
  aviso: string;
  /**
   * Clique repetido: o contato já tinha item pendente (ou em envio) neste canal
   * e a resposta é esse item (200), sem criar outra prospecção.
   */
  jaExistia: boolean;
}

type CanalComNumero = Canal & {
  sdr: { modo: string } | null;
  whatsappNumero: Pick<WhatsappNumero, 'status' | 'pausadoEm'> | null;
};

function iso(data: Date | null | undefined): string | null {
  return data ? data.toISOString() : null;
}

function falhaDeRegra(
  mensagem: string,
  detalhes: Record<string, unknown> = {},
): RegraVioladaException {
  return new RegraVioladaException(REGRA_PROSPECCAO, mensagem, detalhes);
}

/** Admin e líderes criam e conduzem. */
function exigirGestor(usuario: UsuarioAutenticado): void {
  if (usuario.papel !== 'ADMIN' && !ehLider(usuario.papel)) {
    throw new SemPermissaoException(
      'Só o Admin e os líderes criam e conduzem prospecções pela IA.',
      { regra: REGRA_PROSPECCAO },
    );
  }
}

/** Admin, C-level e líderes veem. */
function exigirLeitor(usuario: UsuarioAutenticado): void {
  if (!ehDiretoria(usuario.papel) && !ehLider(usuario.papel)) {
    throw new SemPermissaoException(
      'Só o Admin, o C-level e os líderes veem as prospecções pela IA.',
      { regra: REGRA_PROSPECCAO },
    );
  }
}

/** O recorte que a pessoa vê: diretoria tudo; líder, as da área e as próprias. */
function filtroDeVisiveis(
  usuario: UsuarioAutenticado,
): Prisma.SdrProspeccaoWhereInput {
  if (ehDiretoria(usuario.papel)) {
    return {};
  }
  const area = setorDaPessoa(usuario);
  return area
    ? { OR: [{ area }, { criadoPorId: usuario.id }] }
    : { criadoPorId: usuario.id };
}

@Injectable()
export class ProspeccoesSdrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configuracao: ConfiguracaoSdrService,
    private readonly elegibilidade: ElegibilidadeDaProspeccao,
    private readonly envio: EnvioDeProspeccaoSdr,
    private readonly segmentos: SegmentosService,
    private readonly auditoria: AuditoriaService,
    private readonly registro: RegistroCanais,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
  ) {}

  // -------------------------------------------------------------------------
  // Canais
  // -------------------------------------------------------------------------

  /** Os canais que servem (WhatsApp conectado ou oficial sem erro, com o SDR automático) e o que sobra hoje. */
  async canais(usuario: UsuarioAutenticado): Promise<CanalDeProspeccao[]> {
    exigirLeitor(usuario);
    if (!this.ambiente.anthropic.configurada) {
      return [];
    }
    const cfg = await this.configDeProspeccao();
    const canais = await this.prisma.canal.findMany({
      where: {
        tipo: { in: ['WHATSAPP', 'WHATSAPP_OFICIAL'] },
        ativo: true,
        excluidoEm: null,
        sdr: { modo: 'AUTOMATICO' },
      },
      include: {
        sdr: { select: { modo: true } },
        whatsappNumero: { select: { status: true, pausadoEm: true } },
      },
      orderBy: { nome: 'asc' },
    });
    const servem = canais.filter((c) => this.motivoDoCanal(c) === null);
    const enviados = await this.enviadosHojePorCanal(servem.map((c) => c.id));
    const agora = new Date();
    return Promise.all(
      servem.map(async (c): Promise<CanalDeProspeccao> => {
        const hoje = enviados.get(c.id) ?? 0;
        const uso = await executarComoSistemaNoBanco(() =>
          usoDoNumeroHoje(this.prisma, c.id, agora),
        );
        const noNumero = uso ? Math.max(0, uso.limite - uso.usados) : null;
        const naProspeccao = Math.max(0, cfg.limiteDiarioPorCanal - hoje);
        return {
          id: c.id,
          nome: c.nome,
          tipo: c.tipo as CanalDaProspeccao,
          modoAbertura: c.tipo === 'WHATSAPP_OFICIAL' ? 'TEMPLATE' : 'IA',
          limiteDiario: cfg.limiteDiarioPorCanal,
          enviadosHoje: hoje,
          restanteHoje:
            noNumero === null ? naProspeccao : Math.min(naProspeccao, noNumero),
          restanteNoNumero: noNumero,
        };
      }),
    );
  }

  /** Templates aprovados do canal oficial (para quem não usa o Atendimento, como o líder do Marketing). */
  async templatesDoCanal(usuario: UsuarioAutenticado, canalId: string) {
    exigirGestor(usuario);
    const canal = await this.prisma.canal.findFirst({
      where: { id: canalId, excluidoEm: null },
    });
    if (!canal) {
      throw new NaoEncontradoException('Canal não encontrado.');
    }
    const adaptador = this.registro.buscar(canal.tipo);
    if (canal.tipo !== 'WHATSAPP_OFICIAL' || !adaptador?.listarTemplates) {
      return { suportado: false, itens: [] };
    }
    const itens = await adaptador.listarTemplates(canal, {
      somenteUsaveis: true,
    });
    return { suportado: true, itens };
  }

  private motivoDoCanal(canal: CanalComNumero): string | null {
    if (canal.tipo !== 'WHATSAPP' && canal.tipo !== 'WHATSAPP_OFICIAL') {
      return 'A IA só inicia conversa pelo WhatsApp: Instagram, Messenger, chat do site e e-mail não permitem.';
    }
    if (canal.excluidoEm || !canal.ativo) {
      return 'O canal está desativado.';
    }
    if (!this.ambiente.anthropic.configurada) {
      return 'A IA não está configurada neste servidor (falta a chave da Anthropic).';
    }
    if (canal.sdr?.modo !== 'AUTOMATICO') {
      return 'O SDR com IA não está no modo automático neste canal: o Admin liga em Configurações → SDR com IA.';
    }
    if (canal.tipo === 'WHATSAPP') {
      if (canal.whatsappNumero?.status !== 'CONECTADO') {
        return 'O número de WhatsApp deste canal está desconectado.';
      }
      if (canal.whatsappNumero.pausadoEm) {
        return 'O número de WhatsApp deste canal está pausado.';
      }
    }
    if (canal.tipo === 'WHATSAPP_OFICIAL' && canal.ultimoErro) {
      return 'O WhatsApp oficial deste canal está com erro de conexão: confira nas configurações do canal.';
    }
    return null;
  }

  /** O canal serve para prospectar? 404 se não existe; 422 com o motivo se não serve. */
  private async canalQueServe(canalId: string): Promise<CanalComNumero> {
    const canal = await this.prisma.canal.findFirst({
      where: { id: canalId, excluidoEm: null },
      include: {
        sdr: { select: { modo: true } },
        whatsappNumero: { select: { status: true, pausadoEm: true } },
      },
    });
    if (!canal) {
      throw new NaoEncontradoException('Canal não encontrado.');
    }
    const motivo = this.motivoDoCanal(canal);
    if (motivo) {
      throw falhaDeRegra(motivo, { motivo: 'canal_nao_serve' });
    }
    return canal;
  }

  private async enviadosHojePorCanal(
    canalIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (canalIds.length === 0) {
      return new Map();
    }
    const linhas = await this.prisma.$queryRaw<
      { canal_id: string; total: number }[]
    >(Prisma.sql`
      SELECT s.canal_id, count(*)::int AS total
        FROM sdr_prospeccoes_contatos i
        JOIN sdr_prospeccoes s ON s.id = i.prospeccao_id
       WHERE i.status = 'ENVIADO'::status_item_prospeccao_sdr
         AND i.enviado_em >= ${inicioDoDia(new Date())}
         AND s.canal_id IN (${Prisma.join(canalIds.map((id) => Prisma.sql`${id}::uuid`))})
       GROUP BY 1`);
    return new Map(linhas.map((l) => [l.canal_id, l.total]));
  }

  private async configDeProspeccao(): Promise<ConfiguracaoDeProspeccao> {
    return (await this.configuracao.geral()).configuracao.prospeccao;
  }

  // -------------------------------------------------------------------------
  // Validação da entrada
  // -------------------------------------------------------------------------

  private horario(valor: unknown): Prisma.InputJsonObject {
    if (valor === undefined || valor === null) {
      return HORARIO_PADRAO_DA_PROSPECCAO as unknown as Prisma.InputJsonObject;
    }
    const lido = validarHorario(valor);
    if (lido.erros) {
      throw new DadosInvalidosException(
        `Horário de envio inválido: ${lido.erros[0]}`,
        { campos: [{ campo: 'horarioEnvio', mensagens: lido.erros }] },
      );
    }
    return lido.horario as unknown as Prisma.InputJsonObject;
  }

  private intervalos(dto: {
    intervaloMinimoSegundos?: number;
    intervaloMaximoSegundos?: number;
  }): { minimo: number; maximo: number } {
    const minimo =
      dto.intervaloMinimoSegundos ?? INTERVALO_MINIMO_PADRAO_SEGUNDOS;
    const maximo =
      dto.intervaloMaximoSegundos ??
      Math.max(minimo, INTERVALO_MAXIMO_PADRAO_SEGUNDOS);
    if (maximo < minimo) {
      throw new DadosInvalidosException(
        'O intervalo máximo precisa ser maior ou igual ao mínimo.',
        {
          campos: [
            {
              campo: 'intervaloMaximoSegundos',
              mensagens: ['deve ser maior ou igual ao intervalo mínimo'],
            },
          ],
        },
      );
    }
    return { minimo, maximo };
  }

  private inicio(inicioEm: string | undefined, agora: Date): Date | null {
    if (!inicioEm) {
      return null;
    }
    const quando = new Date(inicioEm);
    if (
      quando.getTime() >
      agora.getTime() + LIMITES_DA_PROSPECCAO.inicioEmDias * 24 * 60 * 60_000
    ) {
      throw new DadosInvalidosException(
        `O início pode ser marcado para até ${LIMITES_DA_PROSPECCAO.inicioEmDias} dias.`,
        {
          campos: [
            {
              campo: 'inicioEm',
              mensagens: [
                `até ${LIMITES_DA_PROSPECCAO.inicioEmDias} dias a partir de hoje`,
              ],
            },
          ],
        },
      );
    }
    return quando.getTime() > agora.getTime() ? quando : null;
  }

  /**
   * O modo de abertura do canal e o template (só no oficial): aprovado, sem
   * mídia nem variáveis no cabeçalho e nos botões, um valor por variável do corpo.
   */
  private async abertura(
    canal: Canal,
    dto: { modoAbertura?: 'IA' | 'TEMPLATE'; template?: unknown },
  ): Promise<{ modo: 'IA' | 'TEMPLATE'; template: TemplateDeFollowUp | null }> {
    const modo = canal.tipo === 'WHATSAPP_OFICIAL' ? 'TEMPLATE' : 'IA';
    if (dto.modoAbertura && dto.modoAbertura !== modo) {
      throw falhaDeRegra(
        modo === 'TEMPLATE'
          ? 'No WhatsApp oficial a conversa começa por um template aprovado: escolha o template da primeira mensagem.'
          : 'No WhatsApp comum a IA escreve a primeira mensagem a partir do objetivo: o template só vale no WhatsApp oficial.',
        { campos: [{ campo: 'modoAbertura', mensagens: [`use ${modo}`] }] },
      );
    }
    if (modo === 'IA') {
      if (dto.template !== undefined && dto.template !== null) {
        throw falhaDeRegra(
          'O template só vale no WhatsApp oficial: no WhatsApp comum a IA escreve a primeira mensagem.',
          {
            campos: [
              { campo: 'template', mensagens: ['só no WhatsApp oficial'] },
            ],
          },
        );
      }
      return { modo, template: null };
    }
    if (dto.template === undefined || dto.template === null) {
      throw falhaDeRegra(
        'Escolha o template aprovado da primeira mensagem: no WhatsApp oficial, a conversa começa por um template.',
        { campos: [{ campo: 'template', mensagens: ['é obrigatório'] }] },
      );
    }
    const formato = validarFormatoDoTemplate(dto.template);
    if (formato.erros) {
      const campos: ProblemaDeCampo[] = formato.erros.map((e) => ({
        ...e,
        campo: e.campo.replace(/^templateFollowUp/, 'template'),
      }));
      throw falhaDeRegra(
        `Template inválido: ${campos[0]?.mensagens[0] ?? 'confira o nome e o idioma'}.`,
        { campos },
      );
    }
    const pedido = formato.template;
    const template = await this.prisma.whatsappOficialTemplate.findFirst({
      where: { canalId: canal.id, nome: pedido.nome, idioma: pedido.idioma },
    });
    if (!template) {
      throw falhaDeRegra(
        `O template "${pedido.nome}" (${pedido.idioma}) não existe neste canal: sincronize os templates e escolha um aprovado.`,
        {
          campos: [
            { campo: 'template.nome', mensagens: ['template inexistente'] },
          ],
        },
      );
    }
    if (template.status !== 'APPROVED') {
      throw falhaDeRegra(
        `O template "${template.nome}" não está aprovado pela Meta (situação: ${template.status}).`,
        {
          campos: [
            { campo: 'template.nome', mensagens: ['template não aprovado'] },
          ],
        },
      );
    }
    const estrutura = estruturaDoTemplate(template.componentes);
    const cabecalho = estrutura.cabecalho;
    if (
      (cabecalho &&
        (cabecalho.formato !== 'TEXT' || cabecalho.variaveis.length > 0)) ||
      estrutura.botoes.some((b) => b.variaveis.length > 0)
    ) {
      throw falhaDeRegra(
        'A prospecção só usa templates sem mídia e sem variáveis no cabeçalho e nos botões: escolha outro template.',
        {
          campos: [
            {
              campo: 'template.nome',
              mensagens: ['template com mídia ou variáveis fora do corpo'],
            },
          ],
        },
      );
    }
    const corpo = pedido.variaveis?.corpo ?? [];
    const pedidas = estrutura.corpo.variaveis.length;
    if (
      corpo.length !== pedidas ||
      valoresQueFaltam(estrutura, { corpo }).length > 0
    ) {
      throw falhaDeRegra(
        pedidas === 0
          ? 'Este template não tem variáveis no corpo.'
          : `O corpo do template tem ${pedidas} ${pedidas === 1 ? 'variável' : 'variáveis'}: preencha um valor para cada uma.`,
        {
          campos: [
            {
              campo: 'template.variaveis.corpo',
              mensagens: [
                pedidas === 0
                  ? 'este template não tem variáveis no corpo'
                  : `preencha ${pedidas === 1 ? 'a variável' : `as ${pedidas} variáveis`} do corpo`,
              ],
            },
          ],
        },
      );
    }
    return { modo, template: pedido };
  }

  /** Os contatos do público, na ordem (lista sem repetição, ou o segmento por id). */
  private async publico(
    usuario: UsuarioAutenticado,
    dto: { contatoIds?: string[]; segmento?: Record<string, unknown> },
  ): Promise<{ tipo: 'CONTATOS' | 'SEGMENTO'; ids: string[] }> {
    const temLista = dto.contatoIds !== undefined;
    const temSegmento = dto.segmento !== undefined;
    if (temLista === temSegmento) {
      throw new DadosInvalidosException(
        'Informe o público: a lista de contatos ou o segmento (um dos dois).',
        {
          campos: [
            {
              campo: temLista ? 'segmento' : 'contatoIds',
              mensagens: ['informe contatoIds ou segmento, um dos dois'],
            },
          ],
        },
      );
    }
    if (temLista) {
      const ids = [...new Set(dto.contatoIds)];
      const existentes = await this.prisma.contato.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });
      if (existentes.length !== ids.length) {
        const achados = new Set(existentes.map((c) => c.id));
        const faltam = ids.filter((id) => !achados.has(id));
        throw new DadosInvalidosException(
          faltam.length === 1
            ? 'Um dos contatos não foi encontrado.'
            : `${faltam.length} contatos não foram encontrados.`,
          {
            campos: [
              { campo: 'contatoIds', mensagens: ['contato não encontrado'] },
            ],
            contatos: faltam.slice(0, 20),
          },
        );
      }
      return { tipo: 'CONTATOS', ids };
    }
    const segmento = await this.segmentos.validarParaUsuario(
      dto.segmento,
      usuario,
    );
    const restricao = await this.segmentos.opcoesDoUsuario(usuario);
    const ids: string[] = [];
    for await (const lote of this.segmentos.iterarIds(segmento, {
      ...restricao,
      excluirOptOut: false,
      lote: 1000,
    })) {
      ids.push(...lote);
      if (ids.length > LIMITES_DA_PROSPECCAO.segmento) {
        throw falhaDeRegra(
          `O segmento tem mais de ${LIMITES_DA_PROSPECCAO.segmento} contatos: refine o filtro ou divida em mais prospecções.`,
          { motivo: 'publico_grande' },
        );
      }
    }
    if (ids.length === 0) {
      throw falhaDeRegra('Nenhum contato está neste segmento.', {
        motivo: 'publico_vazio',
      });
    }
    return { tipo: 'SEGMENTO', ids };
  }

  /** Elegibilidade no contexto de sistema do banco (lê negócios e conversas de todas as áreas). */
  private avaliar(
    canal: CanalDaProspeccao,
    ids: readonly string[],
    cfg: ConfiguracaoDeProspeccao,
  ): Promise<ContatoAvaliado[]> {
    return executarComoSistemaNoBanco(() =>
      this.elegibilidade.avaliar(canal, ids, cfg),
    );
  }

  private ignoradosPorMotivo(
    avaliados: readonly { motivo: string | null }[],
    cfg: ConfiguracaoDeProspeccao,
  ): IgnoradosPorMotivo[] {
    const contagem = new Map<string, number>();
    for (const a of avaliados) {
      if (a.motivo) {
        contagem.set(a.motivo, (contagem.get(a.motivo) ?? 0) + 1);
      }
    }
    return [...contagem.entries()]
      .map(([motivo, total]) => ({
        motivo,
        rotulo: rotuloDoMotivo(motivo, cfg),
        total,
      }))
      .sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo));
  }

  // -------------------------------------------------------------------------
  // Prévia e criação
  // -------------------------------------------------------------------------

  async previa(
    usuario: UsuarioAutenticado,
    dto: PreviaDaProspeccaoDto,
  ): Promise<PreviaDaProspeccao> {
    exigirGestor(usuario);
    const canal = await this.canalQueServe(dto.canalId);
    const cfg = await this.configDeProspeccao();
    const horario = this.horario(dto.horarioEnvio);
    const { minimo, maximo } = this.intervalos(dto);
    const agora = new Date();
    const inicio = this.inicio(dto.inicioEm, agora) ?? agora;
    const publico = await this.publico(usuario, dto);
    const avaliados = await this.avaliar(
      canal.tipo as CanalDaProspeccao,
      publico.ids,
      cfg,
    );
    const elegiveis = avaliados.filter((a) => !a.motivo);
    const amostra = [
      ...elegiveis.slice(0, 5),
      ...avaliados
        .filter((a) => a.motivo)
        .slice(0, Math.max(0, 5 - elegiveis.length)),
    ].map((a): ContatoDaAmostra => ({
      id: a.id,
      nome: a.nome,
      telefone: mascararTelefone(a.telefone),
      elegivel: !a.motivo,
      motivo: a.motivo,
      rotulo: a.motivo ? rotuloDoMotivo(a.motivo, cfg) : null,
    }));
    const limitePorDia = dto.limitePorDia ?? LIMITE_POR_DIA_PADRAO;
    const enviadosHoje =
      (await this.enviadosHojePorCanal([canal.id])).get(canal.id) ?? 0;
    const estimativa = estimarDuracao({
      total: elegiveis.length,
      ritmo: {
        intervaloMinimoSegundos: Math.max(60, minimo),
        intervaloMaximoSegundos: Math.max(60, maximo),
        loteTamanho: null,
        lotePausaSegundos: null,
      },
      pisos: [],
      limitesDoDia: [Math.min(limitePorDia, cfg.limiteDiarioPorCanal)],
      janela: horario,
      inicio,
    });
    return {
      canal: { id: canal.id, nome: canal.nome, tipo: canal.tipo },
      modoAbertura: canal.tipo === 'WHATSAPP_OFICIAL' ? 'TEMPLATE' : 'IA',
      total: avaliados.length,
      elegiveis: elegiveis.length,
      ignorados: this.ignoradosPorMotivo(avaliados, cfg),
      amostra,
      estimativaMinutos: estimativa.terminoPrevisto
        ? Math.max(
            0,
            Math.ceil(
              (estimativa.terminoPrevisto.getTime() - inicio.getTime()) /
                60_000,
            ),
          )
        : null,
      estimativa: {
        inicioPrevisto: inicio.toISOString(),
        terminoPrevisto: iso(estimativa.terminoPrevisto),
        dias: estimativa.dias,
        enviosPorHora: estimativa.enviosPorHora,
      },
      limites: {
        limitePorDia,
        limiteDiarioPorCanal: cfg.limiteDiarioPorCanal,
        restanteHojeNoCanal: Math.max(
          0,
          cfg.limiteDiarioPorCanal - enviadosHoje,
        ),
      },
    };
  }

  async criar(
    usuario: UsuarioAutenticado,
    dto: CriarProspeccaoDto,
  ): Promise<DetalheDaProspeccao> {
    exigirGestor(usuario);
    const canal = await this.canalQueServe(dto.canalId);
    const { modo, template } = await this.abertura(canal, dto);
    const cfg = await this.configDeProspeccao();
    const horario = this.horario(dto.horarioEnvio);
    const { minimo, maximo } = this.intervalos(dto);
    const agora = new Date();
    const inicioEm = this.inicio(dto.inicioEm, agora);
    const publico = await this.publico(usuario, dto);
    const avaliados = await this.avaliar(
      canal.tipo as CanalDaProspeccao,
      publico.ids,
      cfg,
    );
    const elegiveis = avaliados.filter((a) => !a.motivo).length;
    const ignorados = this.ignoradosPorMotivo(avaliados, cfg);
    if (elegiveis === 0) {
      throw falhaDeRegra(
        'Nenhum contato do público pode ser prospectado agora: veja os motivos na prévia.',
        { motivo: 'sem_elegiveis', ignorados },
      );
    }
    const id = await this.prisma.$transaction(async (tx) => {
      const p = await tx.sdrProspeccao.create({
        data: {
          nome: dto.nome,
          canalId: canal.id,
          objetivo: dto.objetivo,
          abertura: modo,
          template: (template ?? undefined) as
            Prisma.InputJsonObject | undefined,
          tipoPublico: publico.tipo,
          segmento:
            publico.tipo === 'SEGMENTO'
              ? (dto.segmento as Prisma.InputJsonObject)
              : undefined,
          limitePorDia: dto.limitePorDia ?? LIMITE_POR_DIA_PADRAO,
          intervaloMinimoSegundos: minimo,
          intervaloMaximoSegundos: maximo,
          horario,
          status: inicioEm ? 'AGENDADA' : 'EM_ANDAMENTO',
          area: setorDaPessoa(usuario),
          criadoPorId: usuario.id,
          inicioEm,
          total: avaliados.length,
        },
      });
      await tx.sdrProspeccaoContato.createMany({
        data: avaliados.map((a, ordem) => ({
          prospeccaoId: p.id,
          contatoId: a.id,
          ordem,
          status: a.motivo ? ('IGNORADO' as const) : ('PENDENTE' as const),
          motivo: a.motivo,
        })),
      });
      await this.auditoria.registrar(tx, {
        acao: 'sdr.prospeccao.criada',
        entidade: 'sdr_prospeccao',
        entidadeId: p.id,
        resumo:
          `Prospecção pela IA "${p.nome}" criada: ${elegiveis} de ${avaliados.length} contato(s) pelo ${canal.nome}`.slice(
            0,
            300,
          ),
        dados: {
          regra: REGRA_PROSPECCAO,
          canalId: canal.id,
          modoAbertura: modo,
          template: template
            ? { nome: template.nome, idioma: template.idioma }
            : null,
          tipoPublico: publico.tipo,
          total: avaliados.length,
          elegiveis,
          ignorados: Object.fromEntries(
            ignorados.map((i) => [i.motivo, i.total]),
          ),
          limitePorDia: p.limitePorDia,
          intervaloMinimoSegundos: minimo,
          intervaloMaximoSegundos: maximo,
          inicioEm: iso(inicioEm),
        },
      });
      if (!inicioEm) {
        await this.envio.enfileirar(p.id, { tx });
      }
      return p.id;
    });
    return this.detalhe(usuario, id, { pagina: 1, porPagina: 20 });
  }

  /**
   * A individual (botão do contato ou do negócio): uma prospecção de um
   * contato, enviada na hora se o horário e o limite do canal deixam (sem o
   * intervalo entre envios); senão, diz quando sai.
   */
  async prospectarContato(
    usuario: UsuarioAutenticado,
    dto: ProspectarContatoDto,
  ): Promise<ResultadoDaIndividual> {
    exigirGestor(usuario);
    const canal = await this.canalQueServe(dto.canalId);
    const { modo, template } = await this.abertura(canal, dto);
    const cfg = await this.configDeProspeccao();
    const horario = this.horario(dto.horarioEnvio);
    const contato = await this.prisma.contato.findUnique({
      where: { id: dto.contatoId },
      select: { id: true, nome: true },
    });
    if (!contato) {
      throw new NaoEncontradoException('Contato não encontrado.');
    }
    // Clique repetido: o item que já está pendente (ou saindo) neste canal.
    const jaPendente = await this.itemEmAberto(
      this.prisma,
      contato.id,
      canal.id,
    );
    if (jaPendente) {
      return this.individualQueJaExistia(usuario, jaPendente, cfg);
    }
    const [avaliado] = await this.avaliar(
      canal.tipo as CanalDaProspeccao,
      [contato.id],
      cfg,
    );
    if (!avaliado || avaliado.motivo) {
      const motivo = avaliado?.motivo ?? 'excluido';
      throw falhaDeRegra(rotuloDoMotivo(motivo, cfg), { motivo });
    }
    const agora = new Date();
    const reserva = new Date(agora.getTime() + RESERVA_DO_ENVIO_MS);
    const criada = await this.prisma.$transaction(async (tx) => {
      // Dois cliques ao mesmo tempo: o segundo espera a trava e devolve o item do primeiro.
      await travarChave(tx, 'sdr-prospeccao-individual', contato.id, canal.id);
      const doOutroClique = await this.itemEmAberto(tx, contato.id, canal.id);
      if (doOutroClique) {
        return { jaExistia: doOutroClique };
      }
      const p = await tx.sdrProspeccao.create({
        data: {
          nome: nomeDaIndividual(contato.nome, agora),
          canalId: canal.id,
          objetivo: dto.objetivo,
          abertura: modo,
          template: (template ?? undefined) as
            Prisma.InputJsonObject | undefined,
          tipoPublico: 'INDIVIDUAL',
          limitePorDia: 1,
          horario,
          status: 'EM_ANDAMENTO',
          area: setorDaPessoa(usuario),
          criadoPorId: usuario.id,
          // Reservada para o envio desta requisição (a varredura não a pega junto).
          proximoEnvioEm: reserva,
          total: 1,
        },
      });
      await tx.sdrProspeccaoContato.create({
        data: { prospeccaoId: p.id, contatoId: contato.id, ordem: 0 },
      });
      await this.auditoria.registrar(tx, {
        acao: 'sdr.prospeccao.criada',
        entidade: 'sdr_prospeccao',
        entidadeId: p.id,
        resumo:
          `Prospecção pela IA de "${contato.nome}" pelo ${canal.nome}`.slice(
            0,
            300,
          ),
        dados: {
          regra: REGRA_PROSPECCAO,
          canalId: canal.id,
          modoAbertura: modo,
          template: template
            ? { nome: template.nome, idioma: template.idioma }
            : null,
          tipoPublico: 'INDIVIDUAL',
          total: 1,
          elegiveis: 1,
        },
        relacionados: { contato: contato.id },
      });
      return p;
    });
    if ('jaExistia' in criada) {
      return this.individualQueJaExistia(usuario, criada.jaExistia, cfg);
    }
    const espera: Espera = await this.envio.enviarIndividual(
      criada.id,
      criada.proximoEnvioEm as Date,
    );
    const [resumo] = await this.resumos(usuario, [
      await this.prisma.sdrProspeccao.findUniqueOrThrow({
        where: { id: criada.id },
      }),
    ]);
    const item = (await this.itens(criada.id, cfg, { pagina: 1, porPagina: 1 }))
      .itens[0];
    const enviada = item.status === 'ENVIADO';
    const previsto = enviada
      ? item.enviadoEm
      : resumo.status === 'EM_ANDAMENTO' &&
          (item.status === 'PENDENTE' || item.status === 'ENVIANDO')
        ? espera.motivo === 'nova_tentativa' && item.proximaTentativaEm
          ? item.proximaTentativaEm
          : iso(espera.quando)
        : null;
    const motivoDaEspera =
      !enviada &&
      (espera.motivo === 'horario' ||
        espera.motivo === 'limite' ||
        espera.motivo === 'nova_tentativa') &&
      (item.status === 'PENDENTE' || item.status === 'ENVIANDO')
        ? espera.motivo
        : null;
    return {
      prospeccao: resumo,
      item,
      enviada,
      previstoPara: previsto,
      motivoDaEspera,
      aviso: this.avisoDaIndividual(item, resumo, previsto, motivoDaEspera),
      jaExistia: false,
    };
  }

  /** O item pendente (ou em envio) do contato neste canal, numa prospecção que ainda corre. */
  private itemEmAberto(
    db: Pick<Prisma.TransactionClient, 'sdrProspeccaoContato'>,
    contatoId: string,
    canalId: string,
  ): Promise<{ id: string; prospeccaoId: string } | null> {
    return db.sdrProspeccaoContato.findFirst({
      where: {
        contatoId,
        status: { in: ['PENDENTE', 'ENVIANDO'] },
        prospeccao: {
          canalId,
          status: { in: ['AGENDADA', 'EM_ANDAMENTO', 'PAUSADA'] },
        },
      },
      orderBy: { criadoEm: 'desc' },
      select: { id: true, prospeccaoId: true },
    });
  }

  /**
   * A resposta idempotente da individual (200): o item que já existia. De outra
   * área (a pessoa não vê a prospecção), 409 sem revelar qual.
   */
  private async individualQueJaExistia(
    usuario: UsuarioAutenticado,
    existente: { id: string; prospeccaoId: string },
    cfg: ConfiguracaoDeProspeccao,
  ): Promise<ResultadoDaIndividual> {
    const p = await this.prisma.sdrProspeccao.findFirst({
      where: {
        AND: [{ id: existente.prospeccaoId }, filtroDeVisiveis(usuario)],
      },
    });
    if (!p) {
      throw new ConflitoException(
        'O contato já está numa prospecção em andamento neste canal.',
        { regra: REGRA_PROSPECCAO, motivo: 'ja_em_prospeccao' },
      );
    }
    const [resumo] = await this.resumos(usuario, [p]);
    const item = (
      await this.itens(p.id, cfg, { pagina: 1, porPagina: 1 }, existente.id)
    ).itens[0];
    const enviada = item.status === 'ENVIADO';
    const previsto = enviada
      ? item.enviadoEm
      : item.status === 'ENVIANDO'
        ? new Date().toISOString()
        : p.status === 'PAUSADA'
          ? null
          : (item.proximaTentativaEm ?? iso(p.proximoEnvioEm ?? p.inicioEm));
    return {
      prospeccao: resumo,
      item,
      enviada,
      previstoPara: previsto,
      motivoDaEspera: null,
      aviso: enviada
        ? 'A IA enviou a mensagem.'
        : item.status === 'ENVIANDO'
          ? 'Este contato já está numa prospecção: a IA está enviando a mensagem agora.'
          : p.status === 'PAUSADA'
            ? 'Este contato já está numa prospecção pausada.'
            : 'Este contato já está numa prospecção: a mensagem ainda vai sair.',
      jaExistia: true,
    };
  }

  private avisoDaIndividual(
    item: ItemDaProspeccao,
    p: ResumoDaProspeccao,
    previsto: string | null,
    motivo: ResultadoDaIndividual['motivoDaEspera'],
  ): string {
    if (item.status === 'ENVIADO') {
      return 'A IA enviou a mensagem.';
    }
    if (item.status === 'IGNORADO' || item.status === 'FALHOU') {
      return `A mensagem não foi enviada: ${(item.rotuloMotivo ?? item.detalhe ?? 'o contato não pode ser prospectado agora.').replace(/^./, (c) => c.toLowerCase())}`;
    }
    if (p.status === 'PAUSADA') {
      return `A prospecção foi pausada: ${p.pausaMotivo ?? 'confira o canal.'}`;
    }
    const quando = previsto
      ? dataEHora(new Date(previsto)).replace(
          /^(\d\d\/\d\d)\/\d{4} às (.*)$/,
          '$2 de $1',
        )
      : null;
    if (!quando) {
      return 'A IA vai enviar a mensagem assim que o horário de envio abrir.';
    }
    return motivo === 'horario'
      ? `A IA vai enviar às ${quando} (fora do horário de envio).`
      : motivo === 'limite'
        ? `A IA vai enviar às ${quando} (limite do dia do canal).`
        : motivo === 'nova_tentativa'
          ? `A IA não conseguiu escrever agora: nova tentativa às ${quando}.`
          : `A IA vai enviar às ${quando}.`;
  }

  // -------------------------------------------------------------------------
  // Lista e detalhe
  // -------------------------------------------------------------------------

  async listar(
    usuario: UsuarioAutenticado,
    filtro: FiltroProspeccoesDto,
  ): Promise<Pagina<ResumoDaProspeccao>> {
    exigirLeitor(usuario);
    const where: Prisma.SdrProspeccaoWhereInput = {
      AND: [
        filtroDeVisiveis(usuario),
        filtro.status?.length ? { status: { in: filtro.status } } : {},
        filtro.canalId ? { canalId: filtro.canalId } : {},
      ],
    };
    const [linhas, total] = await Promise.all([
      this.prisma.sdrProspeccao.findMany({
        where,
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
      }),
      this.prisma.sdrProspeccao.count({ where }),
    ]);
    return montarPagina(await this.resumos(usuario, linhas), total, filtro);
  }

  async detalhe(
    usuario: UsuarioAutenticado,
    id: string,
    filtro: FiltroItensDaProspeccaoDto,
  ): Promise<DetalheDaProspeccao> {
    exigirLeitor(usuario);
    const p = await this.obter(usuario, id);
    const cfg = await this.configDeProspeccao();
    const [resumo] = await this.resumos(usuario, [p]);
    const ignorados = await this.prisma.sdrProspeccaoContato.groupBy({
      by: ['motivo'],
      where: { prospeccaoId: p.id, status: 'IGNORADO' },
      _count: { _all: true },
    });
    return {
      ...resumo,
      objetivo: p.objetivo,
      template: p.template as TemplateDeFollowUp | null,
      tipoPublico: p.tipoPublico,
      segmento: p.segmento,
      limitePorDia: p.limitePorDia,
      intervaloMinimoSegundos: p.intervaloMinimoSegundos,
      intervaloMaximoSegundos: p.intervaloMaximoSegundos,
      horarioEnvio: lerHorario(p.horario) ?? horarioDaProspeccao(p.horario),
      ignoradosPorMotivo: ignorados
        .map((g) => ({
          motivo: g.motivo ?? 'outro',
          rotulo: rotuloDoMotivo(g.motivo ?? 'outro', cfg),
          total: g._count._all,
        }))
        .sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo)),
      itens: await this.itens(p.id, cfg, filtro),
    };
  }

  /** A prospecção, se a pessoa a vê (404 se não: não revela que existe). */
  private async obter(
    usuario: UsuarioAutenticado,
    id: string,
  ): Promise<SdrProspeccao> {
    const p = await this.prisma.sdrProspeccao.findFirst({
      where: { AND: [{ id }, filtroDeVisiveis(usuario)] },
    });
    if (!p) {
      throw new NaoEncontradoException('Prospecção não encontrada.');
    }
    return p;
  }

  /**
   * Resumos com as contagens (respondeu e qualificou: lidos no contexto de
   * sistema do banco); `acoes` já considera o papel de quem consulta (o C-level só vê).
   */
  private async resumos(
    usuario: UsuarioAutenticado,
    linhas: readonly SdrProspeccao[],
  ): Promise<ResumoDaProspeccao[]> {
    const conduz = usuario.papel === 'ADMIN' || ehLider(usuario.papel);
    if (linhas.length === 0) {
      return [];
    }
    const ids = linhas.map((p) => p.id);
    const [canais, pessoas, grupos, resultados] = await Promise.all([
      this.prisma.canal.findMany({
        where: { id: { in: [...new Set(linhas.map((p) => p.canalId))] } },
        select: { id: true, nome: true, tipo: true },
      }),
      this.prisma.usuario.findMany({
        where: {
          id: {
            in: [
              ...new Set(
                linhas
                  .map((p) => p.criadoPorId)
                  .filter((u): u is string => !!u),
              ),
            ],
          },
        },
        select: { id: true, nome: true },
      }),
      this.prisma.sdrProspeccaoContato.groupBy({
        by: ['prospeccaoId', 'status'],
        where: { prospeccaoId: { in: ids } },
        _count: { _all: true },
      }),
      executarComoSistemaNoBanco(() =>
        this.prisma.$queryRaw<
          { prospeccao_id: string; responderam: number; qualificados: number }[]
        >(Prisma.sql`
          SELECT i.prospeccao_id,
            (count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM mensagens m
                WHERE m.conversa_id = i.conversa_id
                  AND m.direcao::text = 'ENTRADA'
                  AND m.tipo::text <> 'REACAO'
                  AND m.excluida_em IS NULL
                  AND m.criado_em > i.enviado_em)))::int AS responderam,
            (count(*) FILTER (WHERE s.qualificada_em IS NOT NULL))::int AS qualificados
          FROM sdr_prospeccoes_contatos i
            LEFT JOIN sdr_conversas s ON s.conversa_id = i.conversa_id AND s.prospeccao_id = i.prospeccao_id
          WHERE i.status = 'ENVIADO'::status_item_prospeccao_sdr
            AND i.prospeccao_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
          GROUP BY 1`),
      ),
    ]);
    const canalPorId = new Map(canais.map((c) => [c.id, c]));
    const pessoaPorId = new Map(pessoas.map((u) => [u.id, u]));
    const resultadoPorId = new Map(resultados.map((r) => [r.prospeccao_id, r]));
    return linhas.map((p): ResumoDaProspeccao => {
      const conta = (status: StatusItemProspeccaoSdr) =>
        grupos.find((g) => g.prospeccaoId === p.id && g.status === status)
          ?._count._all ?? 0;
      const canal = canalPorId.get(p.canalId);
      const criador = p.criadoPorId ? pessoaPorId.get(p.criadoPorId) : null;
      const r = resultadoPorId.get(p.id);
      return {
        id: p.id,
        nome: p.nome,
        status: p.status,
        individual: p.tipoPublico === 'INDIVIDUAL',
        canal: {
          id: p.canalId,
          nome: canal?.nome ?? 'Canal removido',
          tipo: canal?.tipo ?? 'WHATSAPP',
        },
        modoAbertura: p.abertura,
        criadaPor: criador ? { id: criador.id, nome: criador.nome } : null,
        area: p.area,
        criadoEm: p.criadoEm.toISOString(),
        inicioEm: iso(p.inicioEm),
        proximoEnvioEm:
          p.status === 'EM_ANDAMENTO' || p.status === 'AGENDADA'
            ? iso(p.proximoEnvioEm ?? p.inicioEm)
            : null,
        pausadaEm: iso(p.pausadaEm),
        pausaMotivo: p.pausaMotivo,
        concluidaEm: iso(p.concluidaEm),
        canceladaEm: iso(p.canceladaEm),
        total: p.total,
        pendentes: conta('PENDENTE') + conta('ENVIANDO'),
        enviados: conta('ENVIADO'),
        ignorados: conta('IGNORADO'),
        falharam: conta('FALHOU'),
        cancelados: conta('CANCELADO'),
        responderam: r?.responderam ?? 0,
        qualificados: r?.qualificados ?? 0,
        acoes: {
          pausar:
            conduz && (p.status === 'EM_ANDAMENTO' || p.status === 'AGENDADA'),
          retomar: conduz && p.status === 'PAUSADA',
          cancelar:
            conduz &&
            (p.status === 'EM_ANDAMENTO' ||
              p.status === 'AGENDADA' ||
              p.status === 'PAUSADA'),
        },
      };
    });
  }

  /** Os itens (paginados): contato com o telefone mascarado, situação, resposta e o SDR da conversa. */
  private async itens(
    prospeccaoId: string,
    cfg: ConfiguracaoDeProspeccao,
    filtro: FiltroItensDaProspeccaoDto,
    itemId?: string,
  ): Promise<Pagina<ItemDaProspeccao>> {
    const where: Prisma.SdrProspeccaoContatoWhereInput = {
      prospeccaoId,
      ...(filtro.status ? { status: filtro.status } : {}),
      ...(itemId ? { id: itemId } : {}),
    };
    const [linhas, total] = await Promise.all([
      this.prisma.sdrProspeccaoContato.findMany({
        where,
        orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
        skip: (filtro.pagina - 1) * filtro.porPagina,
        take: filtro.porPagina,
        include: {
          contato: { select: { id: true, nome: true, telefone: true } },
        },
      }),
      this.prisma.sdrProspeccaoContato.count({ where }),
    ]);
    const conversaIds = linhas
      .map((i) => i.conversaId)
      .filter((c): c is string => !!c);
    const [estados, respostas] = await Promise.all([
      conversaIds.length
        ? this.prisma.sdrConversa.findMany({
            where: { conversaId: { in: conversaIds }, prospeccaoId },
            select: {
              conversaId: true,
              situacao: true,
              nota: true,
              temperatura: true,
            },
          })
        : Promise.resolve([]),
      conversaIds.length
        ? executarComoSistemaNoBanco(() =>
            this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
              SELECT i.id FROM sdr_prospeccoes_contatos i
               WHERE i.id IN (${Prisma.join(linhas.map((l) => Prisma.sql`${l.id}::uuid`))})
                 AND i.status = 'ENVIADO'::status_item_prospeccao_sdr
                 AND EXISTS (
                   SELECT 1 FROM mensagens m
                    WHERE m.conversa_id = i.conversa_id
                      AND m.direcao::text = 'ENTRADA'
                      AND m.tipo::text <> 'REACAO'
                      AND m.excluida_em IS NULL
                      AND m.criado_em > i.enviado_em)`),
          )
        : Promise.resolve([]),
    ]);
    const estadoPorConversa = new Map(estados.map((e) => [e.conversaId, e]));
    const responderam = new Set(respostas.map((r) => r.id));
    return montarPagina(
      linhas.map((i): ItemDaProspeccao => {
        const estado = i.conversaId
          ? estadoPorConversa.get(i.conversaId)
          : undefined;
        return {
          id: i.id,
          contato: {
            id: i.contato.id,
            nome: i.contato.nome,
            telefone: mascararTelefone(i.contato.telefone),
          },
          status: i.status,
          motivo: i.motivo,
          rotuloMotivo:
            i.status === 'IGNORADO' && i.motivo
              ? rotuloDoMotivo(i.motivo, cfg)
              : null,
          detalhe: i.detalhe,
          tentativas: i.tentativas,
          proximaTentativaEm:
            i.status === 'PENDENTE' ? iso(i.proximaTentativaEm) : null,
          enviadoEm: iso(i.enviadoEm),
          respondeu: responderam.has(i.id),
          situacaoSdr: estado?.situacao ?? null,
          nota: estado?.nota ?? null,
          temperatura: estado?.temperatura ?? null,
          conversaId: i.conversaId,
        };
      }),
      total,
      filtro,
    );
  }

  // -------------------------------------------------------------------------
  // Ações
  // -------------------------------------------------------------------------

  async pausar(
    usuario: UsuarioAutenticado,
    id: string,
    dto: AcaoDaProspeccaoDto,
  ): Promise<ResumoDaProspeccao> {
    exigirGestor(usuario);
    await this.obter(usuario, id);
    const p = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sdr_prospeccoes WHERE id = ${id}::uuid FOR UPDATE`;
      const atual = await tx.sdrProspeccao.findUniqueOrThrow({ where: { id } });
      if (atual.status !== 'EM_ANDAMENTO' && atual.status !== 'AGENDADA') {
        throw new ConflitoException(
          'Só dá para pausar uma prospecção em andamento ou agendada.',
          { regra: REGRA_PROSPECCAO, status: atual.status },
        );
      }
      const motivo = dto.motivo || `Pausada por ${usuario.nome}.`;
      const salva = await tx.sdrProspeccao.update({
        where: { id },
        data: { status: 'PAUSADA', pausadaEm: new Date(), pausaMotivo: motivo },
      });
      await this.auditoria.registrar(tx, {
        acao: 'sdr.prospeccao.pausada',
        entidade: 'sdr_prospeccao',
        entidadeId: id,
        resumo: `Prospecção "${atual.nome}" pausada`.slice(0, 300),
        dados: { regra: REGRA_PROSPECCAO, motivo, automatica: false },
      });
      return salva;
    });
    const [resumo] = await this.resumos(usuario, [p]);
    return resumo;
  }

  async retomar(
    usuario: UsuarioAutenticado,
    id: string,
  ): Promise<ResumoDaProspeccao> {
    exigirGestor(usuario);
    const antes = await this.obter(usuario, id);
    // O canal precisa servir de novo (senão a varredura pausaria na hora).
    await this.canalQueServe(antes.canalId);
    const p = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sdr_prospeccoes WHERE id = ${id}::uuid FOR UPDATE`;
      const atual = await tx.sdrProspeccao.findUniqueOrThrow({ where: { id } });
      if (atual.status !== 'PAUSADA') {
        throw new ConflitoException(
          'Só dá para retomar uma prospecção pausada.',
          {
            regra: REGRA_PROSPECCAO,
            status: atual.status,
          },
        );
      }
      const agendada =
        atual.inicioEm !== null && atual.inicioEm.getTime() > Date.now();
      const salva = await tx.sdrProspeccao.update({
        where: { id },
        // O próximo envio fica como estava: o intervalo e o limite do dia continuam valendo.
        data: {
          status: agendada ? 'AGENDADA' : 'EM_ANDAMENTO',
          pausadaEm: null,
          pausaMotivo: null,
        },
      });
      await this.auditoria.registrar(tx, {
        acao: 'sdr.prospeccao.retomada',
        entidade: 'sdr_prospeccao',
        entidadeId: id,
        resumo: `Prospecção "${atual.nome}" retomada`.slice(0, 300),
        dados: { regra: REGRA_PROSPECCAO, motivoDaPausa: atual.pausaMotivo },
      });
      if (!agendada) {
        await this.envio.enfileirar(id, { tx });
      }
      return salva;
    });
    const [resumo] = await this.resumos(usuario, [p]);
    return resumo;
  }

  async cancelar(
    usuario: UsuarioAutenticado,
    id: string,
    dto: AcaoDaProspeccaoDto,
  ): Promise<ResumoDaProspeccao> {
    exigirGestor(usuario);
    await this.obter(usuario, id);
    const p = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM sdr_prospeccoes WHERE id = ${id}::uuid FOR UPDATE`;
      const atual = await tx.sdrProspeccao.findUniqueOrThrow({ where: { id } });
      if (
        atual.status !== 'EM_ANDAMENTO' &&
        atual.status !== 'AGENDADA' &&
        atual.status !== 'PAUSADA'
      ) {
        throw new ConflitoException(
          'Esta prospecção já terminou ou foi cancelada.',
          { regra: REGRA_PROSPECCAO, status: atual.status },
        );
      }
      // Os pendentes e o que está em envio (a transação do envio confere e desiste).
      const cancelados = await tx.sdrProspeccaoContato.updateMany({
        where: { prospeccaoId: id, status: { in: ['PENDENTE', 'ENVIANDO'] } },
        data: { status: 'CANCELADO', reivindicadoEm: null },
      });
      const salva = await tx.sdrProspeccao.update({
        where: { id },
        data: { status: 'CANCELADA', canceladaEm: new Date() },
      });
      await this.auditoria.registrar(tx, {
        acao: 'sdr.prospeccao.cancelada',
        entidade: 'sdr_prospeccao',
        entidadeId: id,
        resumo: `Prospecção "${atual.nome}" cancelada`.slice(0, 300),
        dados: {
          regra: REGRA_PROSPECCAO,
          motivo: dto.motivo ?? null,
          itensCancelados: cancelados.count,
        },
      });
      return salva;
    });
    const [resumo] = await this.resumos(usuario, [p]);
    return resumo;
  }
}
