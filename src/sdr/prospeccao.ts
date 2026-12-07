/**
 * Prospecção pela IA (R31.27): funções puras — a configuração geral (limite por
 * canal e intervalo entre prospecções do mesmo contato), os motivos de
 * inelegibilidade e os textos em português, o pedido que vai no estado do turno
 * do Claude, o horário padrão, o telefone mascarado e o cálculo de quando o
 * próximo envio pode sair (horário + limite do dia).
 *
 * O `EnvioDeProspeccaoSdr` reivindica, confere e envia; o
 * `ProspeccoesSdrService` cria, lista e muda a situação.
 */
import {
  FUSO_HORARIO_PADRAO,
  type HorarioDeAtendimento,
  lerHorario,
  situacaoDoHorario,
} from '../atendimento/horario';
import type { ParametrosDoFluxo } from '../bi/analise/cliente-anthropic';
import { ehPalavraDeSaida } from '../disparos/ritmo';
import { inicioDoProximoDia } from '../canais/whatsapp/protecoes';
import type { ProblemaDeCampo } from '../comum/validacao/validacao';
import type { TipoCanal } from '../generated/prisma/client';
import {
  type DadosDoPrompt,
  type MensagemParaOModelo,
  mensagemDoLead,
  mensagensDaConversa,
  montarPedidoDoSdr,
} from './prompt-sdr';

/** Código da regra (vai em `detalhes.regra`, nunca no texto). */
export const REGRA_PROSPECCAO = 'R31.27';

/** Fila da varredura (todo minuto) e do envio de cada prospecção. */
export const FILA_VARREDURA_PROSPECCAO = 'sdr.prospeccao.varredura';
export const FILA_ENVIO_PROSPECCAO = 'sdr.prospeccao.enviar';

/** Limites das prospecções (a tela valida igual). */
export const LIMITES_DA_PROSPECCAO = {
  nome: { min: 3, max: 120 },
  objetivo: { min: 10, max: 600 },
  contatos: { min: 1, max: 2000 },
  /** Público por segmento: acima disso, a prospecção não é criada (refine o segmento). */
  segmento: 5000,
  limitePorDia: { min: 1, max: 500 },
  intervaloSegundos: { min: 30, max: 3600 },
  limiteDiarioPorCanal: { min: 1, max: 1000 },
  intervaloMinimoDias: { min: 0, max: 365 },
  /** Começar no máximo daqui a tantos dias. */
  inicioEmDias: 90,
} as const;

export const LIMITE_POR_DIA_PADRAO = 40;
export const INTERVALO_MINIMO_PADRAO_SEGUNDOS = 120;
export const INTERVALO_MAXIMO_PADRAO_SEGUNDOS = 300;

/** Tentativas de envio de um item com falha passageira da IA (na 3ª, `FALHOU`). */
export const TENTATIVAS_DO_ITEM = 3;
/** Espera antes de tentar de novo o item que falhou (multiplicada pela tentativa). */
export const ESPERA_DA_NOVA_TENTATIVA_MS = 5 * 60_000;
/** Item reivindicado há mais que isto sem terminar: volta a `PENDENTE` (o envio caiu no meio). */
export const REIVINDICACAO_VENCIDA_MS = 15 * 60_000;
/** Enquanto o envio de uma prospecção roda, a varredura não a pega de novo (até isto). */
export const RESERVA_DO_ENVIO_MS = 10 * 60_000;
/** Itens que um job percorre seguidos quando não sai nada (ignorados, falhas). */
export const ITENS_POR_RODADA = 25;
/** Prospecções que a varredura acorda por rodada. */
export const LOTE_DA_VARREDURA_PROSPECCAO = 50;
/** Variação somada à abertura do horário e à virada do dia (espalha os envios). */
export const VARIACAO_MAXIMA_MS = 10 * 60_000;

/** Configuração geral, em `sdr_configuracoes.prospeccao` (só o Admin muda). */
export interface ConfiguracaoDeProspeccao {
  /** Envios por dia em cada canal, somando todas as prospecções. */
  limiteDiarioPorCanal: number;
  /** Dias mínimos entre duas prospecções do mesmo contato. */
  intervaloMinimoDias: number;
}

export const PROSPECCAO_PADRAO: ConfiguracaoDeProspeccao = {
  limiteDiarioPorCanal: 60,
  intervaloMinimoDias: 30,
};

/** Qualquer horário: todos os dias, 24 horas (decisão de 07/12/2026), em São Paulo. */
export const HORARIO_PADRAO_DA_PROSPECCAO: HorarioDeAtendimento = {
  fusoHorario: FUSO_HORARIO_PADRAO,
  dias: Object.fromEntries(
    ['0', '1', '2', '3', '4', '5', '6'].map((dia) => [
      dia,
      [{ inicio: '00:00', fim: '24:00' }],
    ]),
  ),
};

// ---------------------------------------------------------------------------
// Configuração geral
// ---------------------------------------------------------------------------

function ehObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function inteiroEntre(
  valor: unknown,
  limite: { min: number; max: number },
): number | null {
  return typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= limite.min &&
    valor <= limite.max
    ? valor
    : null;
}

/**
 * Valida a parte enviada (`limiteDiarioPorCanal`, `intervaloMinimoDias`); o que
 * não veio fica como está em `atual`.
 */
export function validarConfiguracaoDeProspeccao(
  valor: unknown,
  atual: ConfiguracaoDeProspeccao,
):
  | { prospeccao: ConfiguracaoDeProspeccao; erros?: never }
  | { erros: ProblemaDeCampo[]; prospeccao?: never } {
  if (!ehObjeto(valor)) {
    return {
      erros: [
        {
          campo: 'prospeccao',
          mensagens: [
            'informe o limite diário por canal e o intervalo mínimo em dias',
          ],
        },
      ],
    };
  }
  const erros: ProblemaDeCampo[] = [];
  const novo = { ...atual };
  const L = LIMITES_DA_PROSPECCAO;
  if (valor.limiteDiarioPorCanal !== undefined) {
    const n = inteiroEntre(valor.limiteDiarioPorCanal, L.limiteDiarioPorCanal);
    if (n === null) {
      erros.push({
        campo: 'prospeccao.limiteDiarioPorCanal',
        mensagens: [
          `use um número inteiro de ${L.limiteDiarioPorCanal.min} a ${L.limiteDiarioPorCanal.max}`,
        ],
      });
    } else {
      novo.limiteDiarioPorCanal = n;
    }
  }
  if (valor.intervaloMinimoDias !== undefined) {
    const n = inteiroEntre(valor.intervaloMinimoDias, L.intervaloMinimoDias);
    if (n === null) {
      erros.push({
        campo: 'prospeccao.intervaloMinimoDias',
        mensagens: [
          `use um número inteiro de ${L.intervaloMinimoDias.min} a ${L.intervaloMinimoDias.max} dias`,
        ],
      });
    } else {
      novo.intervaloMinimoDias = n;
    }
  }
  return erros.length > 0 ? { erros } : { prospeccao: novo };
}

/** Lê a configuração gravada (tolerante: o que não vale fica no padrão). */
export function lerConfiguracaoDeProspeccao(
  json: unknown,
): ConfiguracaoDeProspeccao {
  if (!ehObjeto(json)) {
    return { ...PROSPECCAO_PADRAO };
  }
  const L = LIMITES_DA_PROSPECCAO;
  return {
    limiteDiarioPorCanal:
      inteiroEntre(json.limiteDiarioPorCanal, L.limiteDiarioPorCanal) ??
      PROSPECCAO_PADRAO.limiteDiarioPorCanal,
    intervaloMinimoDias:
      inteiroEntre(json.intervaloMinimoDias, L.intervaloMinimoDias) ??
      PROSPECCAO_PADRAO.intervaloMinimoDias,
  };
}

// ---------------------------------------------------------------------------
// Elegibilidade
// ---------------------------------------------------------------------------

/**
 * Códigos de quem não pode ser prospectado, na ordem em que são conferidos.
 * Ter responsável na equipe **não** impede a prospecção (decisão de 02/12/2026:
 * quase todo contato tem o responsável de quem o criou ou importou); o lead
 * qualificado segue a R31.5 (rodízio). A entrada (R31.1) continua barrando.
 */
export const MOTIVOS_DE_INELEGIBILIDADE = [
  'excluido',
  'sem_telefone',
  'opt_out',
  'nao_contatar_whatsapp',
  'cliente',
  'negocio_aberto',
  'ia_ja_atende',
  'conversa_com_pessoa',
  'conversa_aguardando',
  'prospectado_recentemente',
] as const;
export type MotivoDeInelegibilidade =
  (typeof MOTIVOS_DE_INELEGIBILIDADE)[number];

/** O motivo em português (para a prévia, a lista e o 422). */
export function rotuloDoMotivo(
  motivo: string,
  config: Pick<
    ConfiguracaoDeProspeccao,
    'intervaloMinimoDias'
  > = PROSPECCAO_PADRAO,
): string {
  switch (motivo as MotivoDeInelegibilidade) {
    case 'excluido':
      return 'O contato foi excluído.';
    case 'sem_telefone':
      return 'O contato não tem telefone para o WhatsApp.';
    case 'opt_out':
      return 'O contato pediu para não receber mensagens (opt-out).';
    case 'nao_contatar_whatsapp':
      return 'O contato está marcado para não ser contatado por WhatsApp.';
    case 'cliente':
      return 'O contato já é cliente (negócio ganho no Comercial).';
    case 'negocio_aberto':
      return 'O contato tem negócio aberto no Comercial ou no CS.';
    case 'ia_ja_atende':
      return 'A IA já está atendendo este contato em outra conversa.';
    case 'conversa_com_pessoa':
      return 'O contato tem conversa em aberto com a equipe.';
    case 'conversa_aguardando':
      return 'O contato escreveu e está esperando resposta da equipe.';
    case 'prospectado_recentemente':
      return `O contato já foi prospectado nos últimos ${config.intervaloMinimoDias} dias.`;
    default:
      return 'O contato não pode ser prospectado agora.';
  }
}

/** O que a elegibilidade precisa saber do contato (sem consultar nada). */
export interface ContatoParaElegibilidade {
  excluidoEm: Date | null;
  telefone: string | null;
  /** Tipos de identificador do contato (`WHATSAPP`, `WHATSAPP_LID`…). */
  identificadores: readonly string[];
  optOutMarketing: boolean;
  naoContatarPorWhatsapp: boolean;
}

/** O que vem do banco sobre o contato (negócios, conversas, prospecções). */
export interface SituacaoDoContato {
  cliente: boolean;
  negocioAberto: boolean;
  iaAtende: boolean;
  conversaComPessoa: boolean;
  /** Conversa aberta em que o contato espera a equipe (aguardando, ou entrada depois da última saída). */
  conversaAguardando: boolean;
  prospectadoRecentemente: boolean;
}

/** Os identificadores que servem de destino no canal (além do telefone). */
export const IDENTIFICADORES_DO_CANAL: Readonly<
  Record<'WHATSAPP' | 'WHATSAPP_OFICIAL', readonly string[]>
> = {
  WHATSAPP: ['WHATSAPP', 'WHATSAPP_LID'],
  WHATSAPP_OFICIAL: ['WHATSAPP', 'WHATSAPP_BSUID'],
};

/**
 * O contato está esperando a equipe nesta conversa aberta? `aguardandoDesde`
 * preenchido, ou uma entrada dele depois da última saída (ou sem saída nenhuma).
 */
export function conversaEsperaAEquipe(c: {
  aguardandoDesde: Date | null;
  ultimaEntradaEm: Date | null;
  ultimaSaidaEm: Date | null;
}): boolean {
  if (c.aguardandoDesde) {
    return true;
  }
  return (
    c.ultimaEntradaEm !== null &&
    (c.ultimaSaidaEm === null ||
      c.ultimaEntradaEm.getTime() > c.ultimaSaidaEm.getTime())
  );
}

/** O primeiro motivo que impede a prospecção (nulo = pode). */
export function motivoDeInelegibilidade(
  canal: 'WHATSAPP' | 'WHATSAPP_OFICIAL',
  contato: ContatoParaElegibilidade,
  situacao: SituacaoDoContato,
): MotivoDeInelegibilidade | null {
  if (contato.excluidoEm) {
    return 'excluido';
  }
  const comDestino =
    !!contato.telefone ||
    contato.identificadores.some((tipo) =>
      IDENTIFICADORES_DO_CANAL[canal].includes(tipo),
    );
  if (!comDestino) {
    return 'sem_telefone';
  }
  if (contato.optOutMarketing) {
    return 'opt_out';
  }
  if (contato.naoContatarPorWhatsapp) {
    return 'nao_contatar_whatsapp';
  }
  if (situacao.cliente) {
    return 'cliente';
  }
  if (situacao.negocioAberto) {
    return 'negocio_aberto';
  }
  if (situacao.iaAtende) {
    return 'ia_ja_atende';
  }
  if (situacao.conversaComPessoa) {
    return 'conversa_com_pessoa';
  }
  if (situacao.conversaAguardando) {
    return 'conversa_aguardando';
  }
  if (situacao.prospectadoRecentemente) {
    return 'prospectado_recentemente';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pedido para não receber mais (R4.6)
// ---------------------------------------------------------------------------

/** Frases de quem pede para parar (sem acento, minúsculas). */
const FRASES_DE_SAIDA: readonly RegExp[] = [
  /\bnao (quero|desejo|gostaria de|preciso) (mais )?(receber|ser contatad)/,
  /\b(para|pare|parem|parar|pode parar) de (me )?(mandar|enviar|chamar|contatar|ligar)/,
  /\bnao (me )?(mande|mandem|envie|enviem|chame|chamem|contate|contatem) mais\b/,
  /\b(me )?(tira|tire|tirem|remova|removam|remove|exclua|excluam|exclui|apaga|apague)( o meu numero| meu numero| meu contato| o meu contato)? (da|dessa|desta|de sua|da sua|de vossa) lista\b/,
  /\bdescadastr/,
  /\bcancelar (a )?inscricao\b/,
  /\bnao me (incomode|incomodem|perturbe|perturbem)\b/,
];

function normalizada(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A mensagem do contato pede para não receber mais mensagens? Uma palavra de
 * saída sozinha (as dos Disparos: SAIR, PARAR, CANCELAR, sem acento nem caixa)
 * ou uma frase como "não quero receber", "pare de mandar", "me tira da lista".
 */
export function pedidoParaNaoReceber(
  texto: string | null | undefined,
  palavras: readonly string[],
): boolean {
  if (!texto) {
    return false;
  }
  if (ehPalavraDeSaida(texto, palavras)) {
    return true;
  }
  const t = normalizada(texto);
  return FRASES_DE_SAIDA.some((frase) => frase.test(t));
}

/** O que a IA responde a quem pediu para não receber mais (o opt-out já aplicado). */
export const MENSAGEM_DE_SAIDA_DA_PROSPECCAO =
  'Tudo bem! Você não vai mais receber mensagens nossas por aqui. Se mudar de ideia, é só nos chamar.';

// ---------------------------------------------------------------------------
// Pedido ao Claude
// ---------------------------------------------------------------------------

/** A parte fixa do pedido de prospecção (também conferida contra vazamento, R31.9). */
export const FRASE_FIXA_DA_PROSPECCAO =
  'Escreva só a primeira mensagem para o contato: apresente-se como assistente virtual da empresa, diga em poucas palavras por que está entrando em contato, seja breve, faça uma pergunta só, não fale de preço nem de condições e diga que a pessoa pode pedir para não receber mais mensagens. Use a ação "continuar" e devolva os critérios vazios.';

/** A última mensagem do usuário na abertura (sintética, como no follow-up). */
export const MENSAGEM_SINTETICA_DA_PROSPECCAO =
  '[início da prospecção: o contato ainda não escreveu]';

function umaLinha(texto: string): string {
  return texto.replace(/\s+/g, ' ').trim();
}

/** O pedido que vai no estado do turno (bloco de sistema fora do cache). */
export function instrucaoDaProspeccao(objetivo: string): string {
  return `PROSPECÇÃO: o contato não escreveu; você inicia a conversa. Objetivo: ${umaLinha(objetivo).replace(/[.\s]+$/, '')}. ${FRASE_FIXA_DA_PROSPECCAO}`;
}

/**
 * O pedido `turno_sdr` da abertura: a persona, os critérios e a base em cache,
 * como num turno comum; o estado do turno diz que é uma prospecção (com o
 * objetivo); o histórico é o da conversa reaproveitada (se houver) e a última
 * mensagem do usuário é a sintética. A IA só sabe o primeiro nome do contato.
 */
export function montarPedidoDaProspeccao(
  base: Omit<DadosDoPrompt, 'contexto'>,
  p: {
    canal: TipoCanal;
    nomeDoContato: string;
    objetivo: string;
    historico?: readonly MensagemParaOModelo[];
  },
): ParametrosDoFluxo {
  return montarPedidoDoSdr(
    {
      ...base,
      contexto: {
        canal: p.canal,
        nome: p.nomeDoContato.trim().split(/\s+/)[0] || null,
        primeiraRespostaDaIa: true,
        mensagensDaIa: 0,
        origem: 'prospeccao',
        valores: new Map(),
        nota: null,
        temperatura: null,
        depoisDoLead: [],
        prospeccao: instrucaoDaProspeccao(p.objetivo),
      },
    },
    mensagensDaConversa(
      p.historico ?? [],
      undefined,
      mensagemDoLead(MENSAGEM_SINTETICA_DA_PROSPECCAO),
    ),
  );
}

/** O que a abertura não pode repetir (R31.9), além da configuração sigilosa: o objetivo e a frase fixa. */
export function textoSigilosoDaProspeccao(objetivo: string): string {
  return [umaLinha(objetivo), FRASE_FIXA_DA_PROSPECCAO].join('\n');
}

// ---------------------------------------------------------------------------
// Ritmo, horário e limites
// ---------------------------------------------------------------------------

/** 00:00 de hoje em São Paulo (o limite do dia conta daí). */
export function inicioDoDia(agora: Date): Date {
  return new Date(inicioDoProximoDia(agora).getTime() - 24 * 60 * 60_000);
}

/** Uma variação de 0 a 10 minutos (aberturas e viradas de dia não saem todas juntas). */
export function variacao(aleatorio: () => number = Math.random): number {
  return Math.floor(aleatorio() * VARIACAO_MAXIMA_MS);
}

/** A espera até o próximo envio da prospecção: aleatória entre o mínimo e o máximo. */
export function esperaEntreEnvios(
  p: { intervaloMinimoSegundos: number; intervaloMaximoSegundos: number },
  aleatorio: () => number = Math.random,
): number {
  const minimo = Math.max(
    LIMITES_DA_PROSPECCAO.intervaloSegundos.min,
    p.intervaloMinimoSegundos,
  );
  const maximo = Math.max(minimo, p.intervaloMaximoSegundos);
  return Math.round((minimo + aleatorio() * (maximo - minimo)) * 1000);
}

/** O horário gravado na prospecção (sem horário válido, o padrão). */
export function horarioDaProspeccao(json: unknown): HorarioDeAtendimento {
  return lerHorario(json) ?? HORARIO_PADRAO_DA_PROSPECCAO;
}

/**
 * Quando o próximo envio pode sair: a partir de `desde` (agora, ou o fim do
 * intervalo), pulando para o dia seguinte se o limite do dia acabou e para a
 * próxima abertura do horário. Nulo se o horário não abre nos próximos dias.
 */
export function quandoPodeEnviar(p: {
  agora: Date;
  desde?: Date | null;
  horario: HorarioDeAtendimento;
  limiteDoDiaAtingido: boolean;
}): Date | null {
  let alvo =
    p.desde && p.desde.getTime() > p.agora.getTime() ? p.desde : p.agora;
  if (p.limiteDoDiaAtingido) {
    const amanha = inicioDoProximoDia(p.agora);
    if (amanha.getTime() > alvo.getTime()) {
      alvo = amanha;
    }
  }
  const situacao = situacaoDoHorario(p.horario, alvo);
  if (situacao.aberto) {
    return alvo;
  }
  return situacao.proximaAbertura;
}

/**
 * O prazo da abertura no gateway do WhatsApp (`metadados.naoEnviarDepoisDe`):
 * o fim da janela de envio aberta agora, e nunca depois da meia-noite de São
 * Paulo (o limite do número recomeça no dia seguinte). Passado o prazo, o
 * gateway marca `FALHOU` em vez de adiar para a madrugada ou segurar o envio.
 */
export function prazoDaAbertura(
  horario: HorarioDeAtendimento,
  agora: Date,
): Date {
  const fimDoDia = inicioDoProximoDia(agora);
  const situacao = situacaoDoHorario(horario, agora);
  const fechamento = situacao.aberto ? situacao.proximoFechamento : null;
  return fechamento && fechamento.getTime() < fimDoDia.getTime()
    ? fechamento
    : fimDoDia;
}

// ---------------------------------------------------------------------------
// LGPD
// ---------------------------------------------------------------------------

/** Telefone mascarado para listas e prévias: `+55 11 •••••-7777`. */
export function mascararTelefone(telefone: string | null): string | null {
  if (!telefone) {
    return null;
  }
  const digitos = telefone.replace(/\D/g, '');
  if (digitos.length < 8) {
    return '••••';
  }
  const fim = digitos.slice(-4);
  if (digitos.startsWith('55') && digitos.length >= 12) {
    return `+55 ${digitos.slice(2, 4)} •••••-${fim}`;
  }
  return `+${digitos.slice(0, 2)} •••••-${fim}`;
}

/** Nome automático da prospecção individual: "<contato> — 02/12/2026". */
export function nomeDaIndividual(contato: string, agora: Date): string {
  const data = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO_HORARIO_PADRAO,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(agora);
  const base = contato.trim() || 'Contato';
  return `${base.slice(0, LIMITES_DA_PROSPECCAO.nome.max - 14)} — ${data}`;
}
