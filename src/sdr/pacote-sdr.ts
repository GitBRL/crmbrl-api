/**
 * Pacote do SDR com IA (R31.28): leitura e conferência do JSON e montagem do
 * resumo. Funções puras; quem grava é o `PacoteSdrService`.
 */
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DadosInvalidosException } from '../comum/erros/excecoes';
import {
  listarProblemas,
  resumirProblemas,
  type ProblemaDeCampo,
} from '../comum/validacao/validacao';
import {
  AtualizarConfiguracaoSdrDto,
  CriarArtigoSdrDto,
  CriarCriterioSdrDto,
} from './dto/sdr.dto';
import { normalizarChave } from './qualificacao';

/** Campos de `PUT /sdr/configuracao` que o pacote aceita. */
export const CAMPOS_DA_CONFIGURACAO_DO_PACOTE = [
  'nomeAssistente',
  'tom',
  'apresentacao',
  'mensagemPassagem',
  'modelo',
  'esforco',
  'esperaAgrupamentoSegundos',
  'maxMensagensPorConversa',
  'maxMensagensSemAvanco',
  'maxTokensPorConversa',
  'orcamentoMensalTokens',
  'notaMinimaQualificado',
  'faixaQuente',
  'faixaMorno',
  'regrasPassagem',
  'followUp',
  'prospeccao',
] as const;

const CHAVES_DO_PACOTE = [
  'versao',
  'configuracao',
  'artigos',
  'criterios',
  'criteriosDoModeloParaInativar',
  'artigosParaInativar',
] as const;

const CHAVES_DO_ARTIGO = ['titulo', 'conteudo', 'ativo', 'ordem'];
const CHAVES_DO_CRITERIO = [
  'chave',
  'rotulo',
  'instrucao',
  'tipo',
  'opcoes',
  'alvo',
  'campo',
  'peso',
  'obrigatorio',
  'ordem',
  'ativo',
];

const MAX_LISTA_A_INATIVAR = 200;
const MAX_TEXTO_RESUMIDO = 80;

export interface PacoteSdr {
  configuracao: AtualizarConfiguracaoSdrDto;
  artigos: CriarArtigoSdrDto[];
  criterios: CriarCriterioSdrDto[];
  criteriosParaInativar: string[];
  artigosParaInativar: string[];
}

export interface AlteracaoDeCampo {
  campo: string;
  antes: string;
  depois: string;
}

export interface ResumoDeItens {
  novos: string[];
  atualizados: string[];
  inativados: string[];
  mantidos: number;
}

export interface ResumoDoPacote {
  configuracao: { alteracoes: AlteracaoDeCampo[] };
  artigos: ResumoDeItens;
  criterios: ResumoDeItens;
  avisos: string[];
}

export function chaveDoTitulo(titulo: string): string {
  return titulo.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Texto curto para o resumo: textos longos são cortados; objetos viram JSON compacto. */
export function resumirValor(valor: unknown): string {
  if (valor === null || valor === undefined) {
    return '—';
  }
  const texto =
    typeof valor === 'string'
      ? valor
      : (JSON.stringify(valor) ?? String(valor));
  if (texto.length <= MAX_TEXTO_RESUMIDO) {
    return texto;
  }
  return `${texto.slice(0, MAX_TEXTO_RESUMIDO).trimEnd()}… (${texto.length} caracteres)`;
}

/** Campos da configuração que mudaram, com os valores resumidos. */
export function alteracoesDaConfiguracao(
  antes: Record<string, unknown>,
  depois: Record<string, unknown>,
  campos: readonly string[] = CAMPOS_DA_CONFIGURACAO_DO_PACOTE,
): AlteracaoDeCampo[] {
  const lista: AlteracaoDeCampo[] = [];
  for (const campo of campos) {
    if (JSON.stringify(antes[campo]) === JSON.stringify(depois[campo])) {
      continue;
    }
    lista.push({
      campo,
      antes: resumirValor(antes[campo]),
      depois: resumirValor(depois[campo]),
    });
  }
  return lista;
}

function indice(prefixo: string, i: number): string {
  return `${prefixo}[${i}]`;
}

async function conferir<T extends object>(
  classe: new () => T,
  bruto: Record<string, unknown>,
  prefixo: string,
  problemas: ProblemaDeCampo[],
): Promise<T> {
  const instancia = plainToInstance(classe, bruto);
  const erros = await validate(instancia, {
    whitelist: true,
    forbidNonWhitelisted: true,
    validationError: { target: false, value: false },
  });
  problemas.push(...listarProblemas(erros, prefixo));
  return instancia;
}

function listaDeTextos(
  valor: unknown,
  campo: string,
  problemas: ProblemaDeCampo[],
): string[] {
  if (valor === undefined) {
    return [];
  }
  if (!Array.isArray(valor)) {
    problemas.push({ campo, mensagens: ['deve ser uma lista'] });
    return [];
  }
  if (valor.length > MAX_LISTA_A_INATIVAR) {
    problemas.push({
      campo,
      mensagens: [`deve ter no máximo ${MAX_LISTA_A_INATIVAR} itens`],
    });
    return [];
  }
  const textos: string[] = [];
  valor.forEach((item, i) => {
    if (typeof item !== 'string' || item.trim() === '') {
      problemas.push({
        campo: indice(campo, i),
        mensagens: ['deve ser um texto'],
      });
    } else {
      textos.push(item.trim());
    }
  });
  return textos;
}

function desconhecidas(
  objeto: Record<string, unknown>,
  conhecidas: readonly string[],
): string[] {
  return Object.keys(objeto).filter((k) => !conhecidas.includes(k));
}

/**
 * Confere o pacote inteiro com as mesmas regras dos DTOs do SDR. Erros de
 * estrutura dizem onde estão (`criterios[3].peso: …`); campos que o pacote não
 * conhece são ignorados e viram avisos.
 */
export async function lerPacote(
  corpo: unknown,
): Promise<{ pacote: PacoteSdr; avisos: string[] }> {
  const problemas: ProblemaDeCampo[] = [];
  const avisos: string[] = [];
  if (!ehObjeto(corpo)) {
    throw new DadosInvalidosException(
      'Dados inválidos — o pacote deve ser um objeto JSON.',
      { campos: [{ campo: 'pacote', mensagens: ['deve ser um objeto JSON'] }] },
    );
  }
  for (const k of desconhecidas(corpo, CHAVES_DO_PACOTE)) {
    avisos.push(`"${k}" não faz parte do pacote e foi ignorado.`);
  }

  // Configuração
  let configuracao = new AtualizarConfiguracaoSdrDto();
  if (corpo.configuracao !== undefined) {
    if (ehObjeto(corpo.configuracao)) {
      const cfg: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(corpo.configuracao)) {
        if (
          (CAMPOS_DA_CONFIGURACAO_DO_PACOTE as readonly string[]).includes(k)
        ) {
          cfg[k] = v;
        } else {
          avisos.push(
            `configuracao.${k} não é um campo da configuração do SDR e foi ignorado.`,
          );
        }
      }
      configuracao = await conferir(
        AtualizarConfiguracaoSdrDto,
        cfg,
        'configuracao',
        problemas,
      );
    } else {
      problemas.push({
        campo: 'configuracao',
        mensagens: ['deve ser um objeto'],
      });
    }
  }

  // Artigos e critérios
  const artigos: CriarArtigoSdrDto[] = [];
  const titulos = new Set<string>();
  if (corpo.artigos !== undefined) {
    if (!Array.isArray(corpo.artigos)) {
      problemas.push({ campo: 'artigos', mensagens: ['deve ser uma lista'] });
    } else {
      for (const [i, item] of (corpo.artigos as unknown[]).entries()) {
        const p = indice('artigos', i);
        if (!ehObjeto(item)) {
          problemas.push({ campo: p, mensagens: ['deve ser um objeto'] });
          continue;
        }
        for (const k of desconhecidas(item, CHAVES_DO_ARTIGO)) {
          avisos.push(`${p}.${k} foi ignorado.`);
        }
        const limpo = Object.fromEntries(
          Object.entries(item).filter(([k]) => CHAVES_DO_ARTIGO.includes(k)),
        );
        const dto = await conferir(CriarArtigoSdrDto, limpo, p, problemas);
        if (typeof dto.titulo === 'string') {
          const k = chaveDoTitulo(dto.titulo);
          if (titulos.has(k)) {
            problemas.push({
              campo: `${p}.titulo`,
              mensagens: ['título repetido no pacote'],
            });
          }
          titulos.add(k);
        }
        artigos.push(dto);
      }
    }
  }

  const criterios: CriarCriterioSdrDto[] = [];
  const chaves = new Set<string>();
  if (corpo.criterios !== undefined) {
    if (!Array.isArray(corpo.criterios)) {
      problemas.push({ campo: 'criterios', mensagens: ['deve ser uma lista'] });
    } else {
      for (const [i, item] of (corpo.criterios as unknown[]).entries()) {
        const p = indice('criterios', i);
        if (!ehObjeto(item)) {
          problemas.push({ campo: p, mensagens: ['deve ser um objeto'] });
          continue;
        }
        for (const k of desconhecidas(item, CHAVES_DO_CRITERIO)) {
          avisos.push(`${p}.${k} foi ignorado.`);
        }
        const limpo = Object.fromEntries(
          Object.entries(item).filter(([k]) => CHAVES_DO_CRITERIO.includes(k)),
        );
        const dto = await conferir(CriarCriterioSdrDto, limpo, p, problemas);
        if (typeof dto.chave === 'string') {
          const k = normalizarChave(dto.chave);
          if (chaves.has(k)) {
            problemas.push({
              campo: `${p}.chave`,
              mensagens: ['chave repetida no pacote'],
            });
          }
          chaves.add(k);
        }
        criterios.push(dto);
      }
    }
  }

  const criteriosParaInativar = listaDeTextos(
    corpo.criteriosDoModeloParaInativar,
    'criteriosDoModeloParaInativar',
    problemas,
  ).map(normalizarChave);
  const artigosParaInativar = listaDeTextos(
    corpo.artigosParaInativar,
    'artigosParaInativar',
    problemas,
  );
  criteriosParaInativar.forEach((c, i) => {
    if (chaves.has(c)) {
      problemas.push({
        campo: indice('criteriosDoModeloParaInativar', i),
        mensagens: ['o critério também está em "criterios"'],
      });
    }
  });
  artigosParaInativar.forEach((t, i) => {
    if (titulos.has(chaveDoTitulo(t))) {
      problemas.push({
        campo: indice('artigosParaInativar', i),
        mensagens: ['o artigo também está em "artigos"'],
      });
    }
  });

  if (problemas.length > 0) {
    throw new DadosInvalidosException(resumirProblemas(problemas), {
      campos: problemas,
    });
  }
  return {
    pacote: {
      configuracao,
      artigos,
      criterios,
      criteriosParaInativar,
      artigosParaInativar,
    },
    avisos,
  };
}
