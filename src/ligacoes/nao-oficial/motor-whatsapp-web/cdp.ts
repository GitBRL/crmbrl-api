/**
 * Cliente mínimo do Chrome DevTools Protocol sobre o WebSocket nativo do Node 24 (G14, R13.31):
 * sem dependência nova. A interface {@link ConexaoCdp} deixa os testes usarem um CDP falso.
 */

export type Ouvinte = (parametros: Record<string, unknown>) => void;

export interface ConexaoCdp {
  enviar<T = Record<string, unknown>>(
    metodo: string,
    parametros?: Record<string, unknown>,
  ): Promise<T>;
  em(evento: string, ouvinte: Ouvinte): void;
  /** Chamado uma vez quando a conexão cai (ou é fechada). */
  aoFechar(ouvinte: () => void): void;
  fechar(): void;
}

const PRAZO_PADRAO_MS = 30_000;

export class ClienteCdp implements ConexaoCdp {
  private seq = 0;
  private readonly pendentes = new Map<
    number,
    {
      metodo: string;
      resolver: (v: unknown) => void;
      rejeitar: (e: Error) => void;
      prazo: NodeJS.Timeout;
    }
  >();
  private readonly ouvintes = new Map<string, Ouvinte[]>();
  private readonly aoFecharOuvintes: (() => void)[] = [];
  private fechado = false;

  private constructor(private readonly ws: WebSocket) {}

  static async conectar(url: string, prazoMs = 10_000): Promise<ClienteCdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolver, rejeitar) => {
      const prazo = setTimeout(() => {
        ws.close();
        rejeitar(new Error('CDP: tempo esgotado ao conectar'));
      }, prazoMs);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(prazo);
          resolver();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(prazo);
          rejeitar(new Error('CDP: erro no WebSocket'));
        },
        { once: true },
      );
    });
    const c = new ClienteCdp(ws);
    ws.addEventListener('message', (e: MessageEvent) => {
      c.receber(String(e.data));
    });
    ws.addEventListener('close', () => c.marcarFechado());
    return c;
  }

  private receber(texto: string): void {
    let m: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
    };
    try {
      m = JSON.parse(texto) as typeof m;
    } catch {
      return;
    }
    if (m.id !== undefined) {
      const p = this.pendentes.get(m.id);
      if (!p) return;
      this.pendentes.delete(m.id);
      clearTimeout(p.prazo);
      if (m.error) {
        p.rejeitar(new Error(`${p.metodo}: ${m.error.message ?? 'erro'}`));
      } else {
        p.resolver(m.result ?? {});
      }
      return;
    }
    if (m.method) {
      for (const o of this.ouvintes.get(m.method) ?? []) {
        try {
          o(m.params ?? {});
        } catch {
          /* um ouvinte com erro não derruba os outros */
        }
      }
    }
  }

  private marcarFechado(): void {
    if (this.fechado) return;
    this.fechado = true;
    for (const p of this.pendentes.values()) {
      clearTimeout(p.prazo);
      p.rejeitar(new Error(`${p.metodo}: conexão CDP fechada`));
    }
    this.pendentes.clear();
    for (const o of this.aoFecharOuvintes) o();
  }

  enviar<T = Record<string, unknown>>(
    metodo: string,
    parametros: Record<string, unknown> = {},
  ): Promise<T> {
    if (this.fechado) {
      return Promise.reject(new Error(`${metodo}: conexão CDP fechada`));
    }
    const id = ++this.seq;
    return new Promise<T>((resolver, rejeitar) => {
      const prazo = setTimeout(() => {
        this.pendentes.delete(id);
        rejeitar(new Error(`${metodo}: sem resposta do Chrome`));
      }, PRAZO_PADRAO_MS);
      this.pendentes.set(id, {
        metodo,
        resolver: resolver as (v: unknown) => void,
        rejeitar,
        prazo,
      });
      this.ws.send(JSON.stringify({ id, method: metodo, params: parametros }));
    });
  }

  em(evento: string, ouvinte: Ouvinte): void {
    this.ouvintes.set(evento, [...(this.ouvintes.get(evento) ?? []), ouvinte]);
  }

  aoFechar(ouvinte: () => void): void {
    if (this.fechado) ouvinte();
    else this.aoFecharOuvintes.push(ouvinte);
  }

  fechar(): void {
    try {
      this.ws.close();
    } catch {
      /* já fechado */
    }
    this.marcarFechado();
  }
}

/** Resultado de `Runtime.evaluate` com `returnByValue`. */
export async function avaliar<T>(
  cdp: ConexaoCdp,
  expressao: string,
  aguardarPromessa = false,
): Promise<T | undefined> {
  const r = await cdp.enviar<{
    result?: { value?: T };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  }>('Runtime.evaluate', {
    expression: expressao,
    returnByValue: true,
    awaitPromise: aguardarPromessa,
  });
  if (r.exceptionDetails) {
    throw new Error(
      r.exceptionDetails.exception?.description?.split('\n')[0] ??
        r.exceptionDetails.text ??
        'erro ao avaliar na página',
    );
  }
  return r.result?.value;
}
