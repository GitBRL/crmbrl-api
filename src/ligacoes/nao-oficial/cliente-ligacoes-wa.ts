import { Inject, Injectable, Logger } from '@nestjs/common';
import { contextoAtual } from '../../comum/contexto/contexto-requisicao';
import { AMBIENTE, type Ambiente } from '../../config/ambiente';
import {
  type AcaoLigacoesWa,
  CABECALHO_TOKEN_LIGACOES_WA,
  type EstadoDoAparelho,
  ROTAS_LIGACOES_WA,
} from './contrato-ligacoes-wa';

/** Prazo dos comandos (ligar espera o WhatsApp aceitar o pedido: até ~30 s no serviço). */
const PRAZO_DO_COMANDO_MS = 15_000;
const PRAZO_DE_LIGAR_MS = 35_000;

/** Resposta de erro do serviço (HTTP), para quem chama decidir a mensagem. */
export class ErroLigacoesWa extends Error {
  constructor(
    /** 0 = o serviço não respondeu. */
    readonly status: number,
    readonly codigo: string | null,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroLigacoesWa';
  }

  get indisponivel(): boolean {
    return this.status === 0 || this.status >= 500 || this.status === 401;
  }
}

/**
 * Comandos da API ao serviço `ligacoes-wa` (G14, R13.31), pelo contrato de
 * `contrato-ligacoes-wa.ts`. Lança {@link ErroLigacoesWa}; quem chama traduz
 * para a resposta HTTP do CRM.
 */
@Injectable()
export class ClienteLigacoesWa {
  private readonly logger = new Logger('LigacoesWa');

  constructor(@Inject(AMBIENTE) private readonly ambiente: Ambiente) {}

  get urlInterna(): string {
    return this.ambiente.ligacoesWa.urlInterna;
  }

  get tokenInterno(): string {
    return this.ambiente.ligacoesWa.tokenInterno;
  }

  parear(numeroId: string, telefone: string | null): Promise<EstadoDoAparelho> {
    return this.pedir(
      'POST',
      ROTAS_LIGACOES_WA.parear(numeroId),
      telefone ? { telefone } : {},
    );
  }

  estado(numeroId: string): Promise<EstadoDoAparelho> {
    return this.pedir('GET', ROTAS_LIGACOES_WA.estado(numeroId));
  }

  remover(numeroId: string): Promise<EstadoDoAparelho> {
    return this.pedir('DELETE', ROTAS_LIGACOES_WA.numero(numeroId));
  }

  ligar(
    numeroId: string,
    telefone: string,
    ligacaoId: string,
  ): Promise<{ idChamada: string; telefone: string }> {
    return this.pedir(
      'POST',
      ROTAS_LIGACOES_WA.ligar(),
      { numeroId, telefone, ligacaoId },
      PRAZO_DE_LIGAR_MS,
    );
  }

  async agir(idChamada: string, acao: AcaoLigacoesWa): Promise<void> {
    await this.pedir('POST', ROTAS_LIGACOES_WA.acao(idChamada, acao), {});
  }

  private async pedir<T>(
    metodo: 'GET' | 'POST' | 'DELETE',
    caminho: string,
    corpo?: object,
    prazoMs = PRAZO_DO_COMANDO_MS,
  ): Promise<T> {
    if (!this.tokenInterno) {
      // Produção sem LIGACOES_WA_TOKEN_INTERNO: recurso desligado.
      throw new ErroLigacoesWa(
        0,
        'nao_configurado',
        'Serviço de ligações não configurado.',
      );
    }
    let resposta: Response;
    try {
      resposta = await fetch(`${this.urlInterna}${caminho}`, {
        method: metodo,
        headers: {
          [CABECALHO_TOKEN_LIGACOES_WA]: this.tokenInterno,
          'x-request-id': contextoAtual().requisicaoId,
          ...(corpo ? { 'content-type': 'application/json' } : {}),
        },
        ...(corpo ? { body: JSON.stringify(corpo) } : {}),
        signal: AbortSignal.timeout(prazoMs),
        redirect: 'error',
      });
    } catch (erro) {
      this.logger.warn(
        `Serviço de ligações não respondeu (${metodo} ${caminho}): ${erro instanceof Error ? erro.message : String(erro)}`,
      );
      throw new ErroLigacoesWa(0, null, 'O serviço de ligações não respondeu.');
    }
    const texto = await resposta.text();
    let dados: unknown = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = null;
    }
    if (resposta.ok) {
      return dados as T;
    }
    const { codigo, mensagem } = (dados ?? {}) as {
      codigo?: string;
      mensagem?: string;
    };
    if (resposta.status === 401) {
      this.logger.error(
        'O serviço de ligações recusou o token interno: confira LIGACOES_WA_TOKEN_INTERNO na API e no serviço.',
      );
    }
    throw new ErroLigacoesWa(
      resposta.status,
      typeof codigo === 'string' ? codigo : null,
      typeof mensagem === 'string' ? mensagem : `HTTP ${resposta.status}`,
    );
  }
}
