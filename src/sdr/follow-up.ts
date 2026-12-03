/**
 * Follow-up do SDR com IA (R31.26): a configuração (leitura tolerante e
 * validação, com as mensagens em português), o cálculo do próximo envio (espera
 * + horário), o texto que entra no estado do turno e as variáveis do texto fixo.
 * Funções puras: o `MotorSdr` agenda, varre e executa.
 *
 * Formato gravado em `sdr_configuracoes.follow_up`:
 *
 * ```json
 * { "ativo": false,
 *   "tentativas": [{ "esperaMinutos": 60, "modo": "IA", "instrucao": "…" },
 *                  { "esperaMinutos": 4320, "modo": "TEXTO", "texto": "Oi, {{contato.primeiroNome}}!…" }],
 *   "horario": { "tipo": "PROPRIO", "janela": { "fusoHorario": "America/Sao_Paulo", "dias": { "1": [ … ] } } },
 *   "aoTerminar": { "esperaMinutos": 1440, "acao": "ENCERRAR" } }
 * ```
 */
import {
  FUSO_HORARIO_PADRAO,
  type HorarioDeAtendimento,
  lerHorario,
  partesLocais,
  situacaoDoHorario,
  validarHorario,
} from '../atendimento/horario';
import {
  aplicarVariaveis,
  valoresDasVariaveis,
  variaveisDesconhecidas,
} from '../atendimento/variaveis';
import type { ProblemaDeCampo } from '../comum/validacao/validacao';
import { LIMITES_DO_SDR as L } from './sdr.constantes';

export const MODOS_DO_FOLLOW_UP = ['IA', 'TEXTO'] as const;
export type ModoDoFollowUp = (typeof MODOS_DO_FOLLOW_UP)[number];

export const TIPOS_DE_HORARIO_DO_FOLLOW_UP = [
  'QUALQUER',
  'CANAL',
  'PROPRIO',
] as const;
export type TipoDeHorarioDoFollowUp =
  (typeof TIPOS_DE_HORARIO_DO_FOLLOW_UP)[number];

export const ACOES_AO_TERMINAR = [
  'MANTER',
  'ENCERRAR',
  'PASSAR_EQUIPE',
  'DESQUALIFICAR',
] as const;
export type AcaoAoTerminar = (typeof ACOES_AO_TERMINAR)[number];

/** Rótulos das ações (a tela usa os mesmos). */
export const ROTULO_DA_ACAO_AO_TERMINAR: Readonly<
  Record<AcaoAoTerminar, string>
> = {
  MANTER: 'Deixar com a IA',
  ENCERRAR: 'Resolver a conversa',
  PASSAR_EQUIPE: 'Passar para a equipe',
  DESQUALIFICAR: 'Desqualificar o lead',
};

export type TentativaDeFollowUp =
  | { esperaMinutos: number; modo: 'IA'; instrucao: string }
  | { esperaMinutos: number; modo: 'TEXTO'; texto: string };

export type HorarioDoFollowUp =
  | { tipo: 'QUALQUER' }
  | { tipo: 'CANAL' }
  | { tipo: 'PROPRIO'; janela: HorarioDeAtendimento };

export interface AoTerminarDoFollowUp {
  esperaMinutos: number;
  acao: AcaoAoTerminar;
}

export interface ConfiguracaoDeFollowUp {
  ativo: boolean;
  tentativas: TentativaDeFollowUp[];
  horario: HorarioDoFollowUp;
  aoTerminar: AoTerminarDoFollowUp;
}

/** Template do WhatsApp oficial para fora da janela de 24 h (`sdr_canais.template_follow_up`). */
export interface TemplateDeFollowUp {
  nome: string;
  idioma: string;
  variaveis?: { corpo: string[] };
}

const DIA_UTIL = [{ inicio: '08:00', fim: '20:00' }];

/** O padrão (desligado: o follow-up manda mensagem a lead real). O mesmo do banco. */
export const FOLLOW_UP_PADRAO: ConfiguracaoDeFollowUp = {
  ativo: false,
  tentativas: [
    {
      esperaMinutos: 60,
      modo: 'IA',
      instrucao:
        'Retome a conversa de forma leve, lembrando o último assunto, e faça uma pergunta simples.',
    },
    {
      esperaMinutos: 1440,
      modo: 'IA',
      instrucao:
        'Pergunte se ficou alguma dúvida e ofereça ajuda com o próximo passo, sem pressionar.',
    },
    {
      esperaMinutos: 4320,
      modo: 'TEXTO',
      texto:
        'Oi, {{contato.primeiroNome}}! Vou encerrar nosso atendimento por aqui, mas é só me chamar quando quiser continuar.',
    },
  ],
  horario: {
    tipo: 'PROPRIO',
    janela: {
      fusoHorario: FUSO_HORARIO_PADRAO,
      dias: {
        '1': DIA_UTIL,
        '2': DIA_UTIL,
        '3': DIA_UTIL,
        '4': DIA_UTIL,
        '5': DIA_UTIL,
        '6': [{ inicio: '08:00', fim: '14:00' }],
      },
    },
  },
  aoTerminar: { esperaMinutos: 1440, acao: 'ENCERRAR' },
};

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

type Objeto = Record<string, unknown>;

function ehObjeto(valor: unknown): valor is Objeto {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

const minutos = (n: number) => n.toLocaleString('pt-BR');

const MENSAGEM_DA_ESPERA = `a espera deve ser um número inteiro de ${minutos(L.followUpEsperaMinutos.min)} a ${minutos(L.followUpEsperaMinutos.max)} minutos (30 dias)`;

function espera(valor: unknown): number | null {
  return typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= L.followUpEsperaMinutos.min &&
    valor <= L.followUpEsperaMinutos.max
    ? valor
    : null;
}

function textoEntre(
  valor: unknown,
  limite: { min: number; max: number },
): string | null {
  if (typeof valor !== 'string') {
    return null;
  }
  const limpo = valor.trim();
  return limpo.length >= limite.min && limpo.length <= limite.max
    ? limpo
    : null;
}

/** As variáveis `{{…}}` desconhecidas, como texto para a mensagem de erro. */
function problemaDeVariaveis(texto: string): string | null {
  const desconhecidas = variaveisDesconhecidas(texto);
  return desconhecidas.length > 0
    ? `variável desconhecida: ${desconhecidas.map((nome) => `{{${nome}}}`).join(', ')}`
    : null;
}

function validarTentativa(
  valor: unknown,
  campo: string,
  erros: ProblemaDeCampo[],
): TentativaDeFollowUp | null {
  if (!ehObjeto(valor)) {
    erros.push({
      campo,
      mensagens: ['cada tentativa precisa de espera e modo'],
    });
    return null;
  }
  const esperaMinutos = espera(valor.esperaMinutos);
  if (esperaMinutos === null) {
    erros.push({
      campo: `${campo}.esperaMinutos`,
      mensagens: [MENSAGEM_DA_ESPERA],
    });
  }
  if (valor.modo === 'IA') {
    const instrucao = textoEntre(valor.instrucao, L.followUpInstrucao);
    if (instrucao === null) {
      erros.push({
        campo: `${campo}.instrucao`,
        mensagens: [
          `a instrução para a IA deve ter de ${L.followUpInstrucao.min} a ${L.followUpInstrucao.max} caracteres`,
        ],
      });
      return null;
    }
    return esperaMinutos === null
      ? null
      : { esperaMinutos, modo: 'IA', instrucao };
  }
  if (valor.modo === 'TEXTO') {
    const texto = textoEntre(valor.texto, L.followUpTexto);
    if (texto === null) {
      erros.push({
        campo: `${campo}.texto`,
        mensagens: [
          `o texto deve ter de ${L.followUpTexto.min} a ${minutos(L.followUpTexto.max)} caracteres`,
        ],
      });
      return null;
    }
    const variaveis = problemaDeVariaveis(texto);
    if (variaveis) {
      erros.push({ campo: `${campo}.texto`, mensagens: [variaveis] });
      return null;
    }
    return esperaMinutos === null
      ? null
      : { esperaMinutos, modo: 'TEXTO', texto };
  }
  erros.push({
    campo: `${campo}.modo`,
    mensagens: ['use IA (a IA escreve) ou TEXTO (texto fixo)'],
  });
  return null;
}

function validarHorarioDoFollowUp(
  valor: unknown,
  erros: ProblemaDeCampo[],
): HorarioDoFollowUp | null {
  const tipo = ehObjeto(valor) ? valor.tipo : undefined;
  if (tipo === 'QUALQUER' || tipo === 'CANAL') {
    return { tipo };
  }
  if (tipo === 'PROPRIO') {
    const lido = validarHorario((valor as Objeto).janela);
    if (lido.erros) {
      erros.push({ campo: 'followUp.horario', mensagens: lido.erros });
      return null;
    }
    return { tipo, janela: lido.horario };
  }
  erros.push({
    campo: 'followUp.horario',
    mensagens: [
      'use QUALQUER (a qualquer hora), CANAL (o horário do canal) ou PROPRIO',
    ],
  });
  return null;
}

function validarAoTerminar(
  valor: unknown,
  erros: ProblemaDeCampo[],
): AoTerminarDoFollowUp | null {
  if (!ehObjeto(valor)) {
    erros.push({
      campo: 'followUp.aoTerminar',
      mensagens: ['informe a espera e a ação ao terminar'],
    });
    return null;
  }
  const esperaMinutos = espera(valor.esperaMinutos);
  if (esperaMinutos === null) {
    erros.push({
      campo: 'followUp.aoTerminar.esperaMinutos',
      mensagens: [MENSAGEM_DA_ESPERA],
    });
  }
  const acao = (ACOES_AO_TERMINAR as readonly unknown[]).includes(valor.acao)
    ? (valor.acao as AcaoAoTerminar)
    : null;
  if (acao === null) {
    erros.push({
      campo: 'followUp.aoTerminar.acao',
      mensagens: ['use MANTER, ENCERRAR, PASSAR_EQUIPE ou DESQUALIFICAR'],
    });
  }
  return esperaMinutos !== null && acao !== null
    ? { esperaMinutos, acao }
    : null;
}

/**
 * Confere a configuração do follow-up. Cada parte enviada (`ativo`,
 * `tentativas`, `horario`, `aoTerminar`) substitui a mesma parte de `base`; as
 * que faltam ficam como estão. Chaves desconhecidas são ignoradas. Devolve a
 * configuração normalizada (textos aparados) ou os problemas, por campo.
 */
export function validarFollowUp(
  valor: unknown,
  base: ConfiguracaoDeFollowUp = FOLLOW_UP_PADRAO,
):
  | { followUp: ConfiguracaoDeFollowUp; erros?: never }
  | { erros: ProblemaDeCampo[]; followUp?: never } {
  if (!ehObjeto(valor)) {
    return {
      erros: [
        {
          campo: 'followUp',
          mensagens: ['informe a configuração do follow-up'],
        },
      ],
    };
  }
  const erros: ProblemaDeCampo[] = [];
  let ativo = base.ativo;
  if (valor.ativo !== undefined) {
    if (typeof valor.ativo === 'boolean') {
      ativo = valor.ativo;
    } else {
      erros.push({
        campo: 'followUp.ativo',
        mensagens: ['deve ser verdadeiro ou falso'],
      });
    }
  }
  let tentativas = base.tentativas;
  if (valor.tentativas !== undefined) {
    const lista = valor.tentativas;
    if (
      !Array.isArray(lista) ||
      lista.length < L.followUpTentativas.min ||
      lista.length > L.followUpTentativas.max
    ) {
      erros.push({
        campo: 'followUp.tentativas',
        mensagens: [
          `informe de ${L.followUpTentativas.min} a ${L.followUpTentativas.max} tentativas`,
        ],
      });
    } else {
      const lidas = lista.map((item, indice) =>
        validarTentativa(item, `followUp.tentativas.${indice}`, erros),
      );
      if (lidas.every((t): t is TentativaDeFollowUp => t !== null)) {
        tentativas = lidas;
      }
    }
  }
  let horario = base.horario;
  if (valor.horario !== undefined) {
    horario = validarHorarioDoFollowUp(valor.horario, erros) ?? horario;
  }
  let aoTerminar = base.aoTerminar;
  if (valor.aoTerminar !== undefined) {
    aoTerminar = validarAoTerminar(valor.aoTerminar, erros) ?? aoTerminar;
  }
  if (erros.length > 0) {
    return { erros };
  }
  return { followUp: { ativo, tentativas, horario, aoTerminar } };
}

/**
 * Lê a configuração gravada. Partes ausentes vêm do padrão; se o que está
 * gravado não vale (editado à mão), o follow-up fica **desligado** — nunca
 * manda mensagem por causa de uma configuração quebrada.
 */
export function lerFollowUp(json: unknown): ConfiguracaoDeFollowUp {
  const lido = validarFollowUp(json, FOLLOW_UP_PADRAO);
  return lido.erros ? { ...FOLLOW_UP_PADRAO, ativo: false } : lido.followUp;
}

/**
 * Confere o formato do template do follow-up (`{ nome, idioma, variaveis?: {
 * corpo } }`). Se o template existe e está aprovado no canal, quem confere é
 * o serviço (precisa do banco).
 */
export function validarFormatoDoTemplate(
  valor: unknown,
):
  | { template: TemplateDeFollowUp; erros?: never }
  | { erros: ProblemaDeCampo[]; template?: never } {
  if (!ehObjeto(valor)) {
    return {
      erros: [
        {
          campo: 'templateFollowUp',
          mensagens: ['informe o nome e o idioma do template'],
        },
      ],
    };
  }
  const erros: ProblemaDeCampo[] = [];
  const nome = textoEntre(valor.nome, L.templateNome);
  if (nome === null) {
    erros.push({
      campo: 'templateFollowUp.nome',
      mensagens: ['informe o nome do template'],
    });
  }
  const idioma = textoEntre(valor.idioma, L.templateIdioma);
  if (idioma === null) {
    erros.push({
      campo: 'templateFollowUp.idioma',
      mensagens: ['informe o idioma do template (por exemplo, pt_BR)'],
    });
  }
  let corpo: string[] | undefined;
  if (valor.variaveis !== undefined && valor.variaveis !== null) {
    const lista = ehObjeto(valor.variaveis) ? valor.variaveis.corpo : null;
    if (
      lista !== undefined &&
      (!Array.isArray(lista) || lista.length > L.templateVariaveis)
    ) {
      erros.push({
        campo: 'templateFollowUp.variaveis.corpo',
        mensagens: [
          `deve ser uma lista de até ${L.templateVariaveis} textos, um por variável do corpo`,
        ],
      });
    } else if (Array.isArray(lista)) {
      corpo = [];
      lista.forEach((item: unknown, indice) => {
        const campo = `templateFollowUp.variaveis.corpo.${indice}`;
        const texto = textoEntre(item, L.templateVariavel);
        if (texto === null) {
          erros.push({
            campo,
            mensagens: [
              `preencha a variável (até ${minutos(L.templateVariavel.max)} caracteres)`,
            ],
          });
          return;
        }
        const variaveis = problemaDeVariaveis(texto);
        if (variaveis) {
          erros.push({ campo, mensagens: [variaveis] });
          return;
        }
        corpo?.push(texto);
      });
    }
  }
  if (erros.length > 0 || nome === null || idioma === null) {
    return { erros };
  }
  return {
    template: {
      nome,
      idioma,
      ...(corpo && corpo.length > 0 ? { variaveis: { corpo } } : {}),
    },
  };
}

/** Lê o template gravado no canal (nulo se não há ou se não vale). */
export function lerTemplateDeFollowUp(
  json: unknown,
): TemplateDeFollowUp | null {
  if (json === null || json === undefined) {
    return null;
  }
  const lido = validarFormatoDoTemplate(json);
  return lido.erros ? null : lido.template;
}

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

/** O horário que vale para o envio (nulo = a qualquer hora). */
export function horarioDoFollowUp(
  config: Pick<ConfiguracaoDeFollowUp, 'horario'>,
  horarioDoCanal: unknown,
): HorarioDeAtendimento | null {
  switch (config.horario.tipo) {
    case 'QUALQUER':
      return null;
    case 'CANAL':
      // Canal sem horário (ou com horário inválido) = a qualquer hora.
      return lerHorario(horarioDoCanal);
    case 'PROPRIO':
      return config.horario.janela;
  }
}

/** Maior variação somada à próxima abertura do horário (evita a rajada de envios na abertura). */
export const VARIACAO_MAXIMA_NA_ABERTURA_MS = 10 * 60_000;

/** Uma variação aleatória de 0 a 10 minutos, para espalhar os envios da abertura. */
export function variacaoNaAbertura(
  aleatorio: () => number = Math.random,
): number {
  return Math.floor(aleatorio() * VARIACAO_MAXIMA_NA_ABERTURA_MS);
}

/**
 * Quando enviar: `base` + a espera; fora do horário, na próxima abertura (mais
 * `variacaoMs`, para os vencimentos da abertura não saírem todos juntos).
 * (O "ao terminar" não manda mensagem: não passa por aqui.)
 */
export function proximoEnvio(
  base: Date,
  esperaMinutos: number,
  horario: HorarioDeAtendimento | null,
  variacaoMs = 0,
): Date {
  const alvo = new Date(base.getTime() + esperaMinutos * 60_000);
  if (!horario) {
    return alvo;
  }
  const situacao = situacaoDoHorario(horario, alvo);
  if (situacao.aberto || !situacao.proximaAbertura) {
    return alvo;
  }
  return new Date(situacao.proximaAbertura.getTime() + variacaoMs);
}

/**
 * O agendamento quando a IA envia no automático e a conversa segue com ela
 * (R31.26): a 1ª tentativa, ajustada ao horário; desligado, nada agendado. Vale
 * para a resposta comum, a apresentação do fluxo e a abertura da prospecção
 * (R31.27).
 */
export function agendamentoInicialDoFollowUp(
  followUp: ConfiguracaoDeFollowUp,
  horarioDoCanal: unknown,
  agora: Date = new Date(),
  variacaoMs: number = variacaoNaAbertura(),
): { followUpEnviados: number; followUpProximoEm: Date | null } {
  const primeira = followUp.tentativas[0];
  if (!followUp.ativo || !primeira) {
    return { followUpEnviados: 0, followUpProximoEm: null };
  }
  return {
    followUpEnviados: 0,
    followUpProximoEm: proximoEnvio(
      agora,
      primeira.esperaMinutos,
      horarioDoFollowUp(followUp, horarioDoCanal),
      variacaoMs,
    ),
  };
}

/** Pode enviar agora? Se não, quando (a próxima abertura). */
export function podeEnviarAgora(
  horario: HorarioDeAtendimento | null,
  agora: Date = new Date(),
): { pode: true } | { pode: false; proximaAbertura: Date | null } {
  if (!horario) {
    return { pode: true };
  }
  const situacao = situacaoDoHorario(horario, agora);
  return situacao.aberto
    ? { pode: true }
    : { pode: false, proximaAbertura: situacao.proximaAbertura };
}

/**
 * O agendamento depois de um envio (`enviados` = tentativas já enviadas, com
 * esta): a próxima tentativa, ajustada ao horário, ou — depois da última — o
 * "ao terminar", que não espera horário.
 */
export function agendamentoDepoisDoEnvio(
  config: ConfiguracaoDeFollowUp,
  enviados: number,
  agora: Date,
  horario: HorarioDeAtendimento | null,
  variacaoMs = 0,
): Date {
  const proxima = config.tentativas[enviados];
  return proxima
    ? proximoEnvio(agora, proxima.esperaMinutos, horario, variacaoMs)
    : new Date(agora.getTime() + config.aoTerminar.esperaMinutos * 60_000);
}

/**
 * O vencimento pela configuração **atual** (R31.26: mudar as esperas vale para
 * o que já está marcado): `base` é o último passo da sequência (a última
 * mensagem da IA, ou a tentativa que não foi enviada) e `enviados` as
 * tentativas já usadas. Sem variação: é a conferência da execução.
 */
export function vencimentoPelaConfiguracao(
  config: ConfiguracaoDeFollowUp,
  enviados: number,
  base: Date,
  horario: HorarioDeAtendimento | null,
): Date {
  return agendamentoDepoisDoEnvio(config, enviados, base, horario, 0);
}

// ---------------------------------------------------------------------------
// Texto
// ---------------------------------------------------------------------------

/** `02/12/2026 às 14:30`, no fuso. */
export function dataEHora(instante: Date, fuso = FUSO_HORARIO_PADRAO): string {
  const p = partesLocais(instante, fuso);
  const d = (n: number) => String(n).padStart(2, '0');
  return `${d(p.dia)}/${d(p.mes)}/${p.ano} às ${d(p.hora)}:${d(p.minuto)}`;
}

/** A parte fixa do pedido de follow-up (também conferida contra vazamento, R31.9). */
export const FRASE_FIXA_DO_FOLLOW_UP =
  'Escreva só a mensagem de retomada: curta, sem repetir a última mensagem, sem pressionar, sem inventar preço ou condição. Use a ação "continuar" e devolva os critérios vazios.';

/**
 * O que a resposta do follow-up não pode repetir (R31.9), além da configuração
 * sigilosa: a instrução do Admin para a tentativa e a frase fixa do pedido.
 */
export function textoSigilosoDoFollowUp(instrucao: string): string {
  return [instrucao.replace(/\s+/g, ' ').trim(), FRASE_FIXA_DO_FOLLOW_UP].join(
    '\n',
  );
}

/** O pedido de follow-up que vai no estado do turno (bloco de sistema fora do cache). */
export function instrucaoDoFollowUp(p: {
  tentativa: number;
  total: number;
  desde: Date;
  instrucao: string;
  fuso?: string;
}): string {
  const instrucao = p.instrucao.replace(/\s+/g, ' ').trim();
  return `FOLLOW-UP ${p.tentativa} de ${p.total}: o lead não responde desde ${dataEHora(p.desde, p.fuso)}; instrução do Admin: ${instrucao}. ${FRASE_FIXA_DO_FOLLOW_UP}`;
}

/** A última mensagem do usuário no follow-up (sintética, como no `iniciar`). */
export const MENSAGEM_SINTETICA_DO_FOLLOW_UP =
  '[o lead não respondeu à última mensagem]';

/** O contato e o canal para as variáveis do texto fixo e do template. */
export interface DadosDoTextoDoFollowUp {
  contato: {
    nome: string;
    email: string | null;
    telefone: string | null;
    empresa: string | null;
  };
  /** O nome da assistente: `usuario.nome` e `usuario.primeiroNome`. */
  nomeAssistente: string;
  canal: { nome: string };
  fusoHorario?: string;
  agora?: Date;
}

/** Aplica as variáveis das respostas rápidas (`usuario.*` = a assistente). */
export function textoComVariaveis(
  texto: string,
  dados: DadosDoTextoDoFollowUp,
): string {
  return aplicarVariaveis(
    texto,
    valoresDasVariaveis({
      contato: dados.contato,
      usuario: { nome: dados.nomeAssistente },
      canal: dados.canal,
      fusoHorario: dados.fusoHorario,
      agora: dados.agora,
    }),
  ).trim();
}

/** O contato de exemplo do simulador. */
export const CONTATO_DE_EXEMPLO: DadosDoTextoDoFollowUp['contato'] = {
  nome: 'Maria Silva',
  email: 'maria.silva@exemplo.com',
  telefone: '5511988887777',
  empresa: null,
};
