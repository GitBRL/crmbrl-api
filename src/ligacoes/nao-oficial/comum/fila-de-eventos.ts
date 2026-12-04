import { randomBytes } from 'node:crypto';
import {
  CABECALHO_TOKEN_LIGACOES_WA,
  type EventoLigacoesWa,
} from '../contrato-ligacoes-wa';

/**
 * Fila de eventos do serviço `ligacoes-wa` para a API (G14, R13.31): entrega na ordem em que
 * aconteceram (`POST {API}/api/v1/interno/ligacoes-wa/eventos` com `X-Token-Interno`) e tenta de novo
 * quando a resposta não é 2xx. Usada pelo simulador e pelo motor do WhatsApp Web.
 */
export interface OpcoesDaFilaDeEventos {
  token: string;
  /** Base da API (`http://host:porta`); pode ser definida depois (`definirUrlApi`). */
  urlApi?: string | null;
  /** Esperas entre as tentativas; acabou a lista, o evento é descartado (com aviso no log). */
  esperasMs?: number[];
  /**
   * Desiste na hora de um 4xx definitivo (corpo recusado pela API), em vez de insistir. 408 e 429
   * continuam com nova tentativa. O simulador mantém o padrão antigo (insiste em tudo).
   */
  desistirEm4xx?: boolean;
  log?: (texto: string) => void;
  /** Para os testes. */
  fetch?: typeof fetch;
}

export const ESPERAS_PADRAO_MS = [200, 500, 1000, 2000, 4000, 8000];

export class FilaDeEventosLigacoesWa {
  private readonly fila: EventoLigacoesWa[] = [];
  private enviando: Promise<void> | null = null;
  private urlApi: string | null;
  /** Eventos entregues (para os testes). */
  readonly entregues: EventoLigacoesWa[] = [];

  constructor(private readonly opcoes: OpcoesDaFilaDeEventos) {
    this.urlApi = opcoes.urlApi ? opcoes.urlApi.replace(/\/+$/, '') : null;
  }

  definirUrlApi(url: string): void {
    this.urlApi = url.replace(/\/+$/, '');
    this.drenar();
  }

  /** Põe o evento na fila (com `id` e `em` se faltarem) e começa a entregar. */
  publicar(evento: EventoLigacoesWa): EventoLigacoesWa {
    const completo: EventoLigacoesWa = {
      id: randomBytes(12).toString('hex'),
      em: new Date().toISOString(),
      ...evento,
    };
    this.fila.push(completo);
    this.drenar();
    return completo;
  }

  /** Espera a fila esvaziar (testes e desligamento). */
  async aguardar(): Promise<void> {
    while (this.enviando) {
      await this.enviando;
    }
  }

  get pendentes(): number {
    return this.fila.length;
  }

  /** Esquece os pendentes e os entregues (entre testes). */
  limpar(): void {
    this.fila.length = 0;
    this.entregues.length = 0;
  }

  private drenar(): void {
    if (this.enviando || !this.urlApi || this.fila.length === 0) return;
    this.enviando = (async () => {
      while (this.fila.length > 0 && this.urlApi) {
        const evento = this.fila[0] as EventoLigacoesWa;
        await this.entregar(evento);
        if (this.fila[0] === evento) this.fila.shift();
      }
    })().finally(() => {
      this.enviando = null;
      if (this.fila.length > 0) this.drenar();
    });
  }

  private log(texto: string): void {
    this.opcoes.log?.(texto);
  }

  private async entregar(evento: EventoLigacoesWa): Promise<void> {
    const esperas = this.opcoes.esperasMs ?? ESPERAS_PADRAO_MS;
    const buscar = this.opcoes.fetch ?? fetch;
    for (let tentativa = 0; ; tentativa++) {
      try {
        const resposta = await buscar(
          `${this.urlApi}/api/v1/interno/ligacoes-wa/eventos`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [CABECALHO_TOKEN_LIGACOES_WA]: this.opcoes.token,
            },
            body: JSON.stringify(evento),
            signal: AbortSignal.timeout(10_000),
          },
        );
        await resposta.text();
        if (resposta.ok) {
          this.entregues.push(evento);
          return;
        }
        this.log(
          `evento ${evento.tipo} recusado pela API (${resposta.status})`,
        );
        if (
          this.opcoes.desistirEm4xx &&
          resposta.status >= 400 &&
          resposta.status < 500 &&
          resposta.status !== 408 &&
          resposta.status !== 429
        ) {
          this.log(`evento ${evento.tipo} descartado (recusa definitiva)`);
          return;
        }
      } catch (erro) {
        this.log(
          `evento ${evento.tipo} não entregue: ${erro instanceof Error ? erro.message : String(erro)}`,
        );
      }
      const espera = esperas[tentativa];
      if (espera === undefined) {
        this.log(`evento ${evento.tipo} descartado depois das tentativas`);
        return;
      }
      await new Promise((resolver) => setTimeout(resolver, espera));
    }
  }
}
