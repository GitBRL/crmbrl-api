/**
 * Google falso dos testes da G11 (R6.11–R6.13), em processo: `/token` (code e refresh, com
 * `id_token` sem assinatura), `/revoke`, `/oauth2/v3/userinfo` e a Calendar API v3 da agenda
 * principal (`events.insert/patch/get/delete/list`, Meet falso por `conferenceData.createRequest`).
 * Cada conta (e-mail) tem a sua agenda. O teste programa falhas (`falhar`), a recusa da renovação
 * (`recusarRenovacao`), o escopo negado e eventos externos (`adicionarEvento`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ServidorFalso } from './servicos-de-login';

export const APP_GOOGLE = {
  id: '123456789012-crmbrlteste.apps.googleusercontent.com',
  segredo: 'google-segredo-0123456789',
};

const ESCOPO_AGENDA = 'https://www.googleapis.com/auth/calendar.events';

export interface EventoFalso {
  id: string;
  status: 'confirmed' | 'cancelled';
  summary?: string;
  description?: string;
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  transparency?: string;
  eventType?: string;
  attendees?: { email: string; responseStatus?: string; self?: boolean }[];
  extendedProperties?: { private?: Record<string, string> };
  conferenceData?: Record<string, unknown>;
  hangoutLink?: string;
  htmlLink: string;
  /** Pedidos de Meet já atendidos (o mesmo requestId é ignorado). */
  requestIds?: string[];
}

interface Conta {
  email: string;
  sub: string;
}

export class GoogleFalso extends ServidorFalso {
  private codigos = new Map<
    string,
    { conta: Conta; escopos: string; redirect: string | null; refresh: boolean }
  >();
  /** access token → conta. */
  acessos = new Map<string, Conta>();
  /** refresh token → conta. */
  refreshes = new Map<string, Conta>();
  /** Agenda de cada e-mail: id → evento. */
  agendas = new Map<string, Map<string, EventoFalso>>();
  revogados: string[] = [];
  recusarRenovacao = false;
  /** Os próximos N pedidos à Calendar API respondem este status. */
  private falhas: { status: number; motivo: string; restantes: number }[] = [];
  /** O Meet nasce `pending` e fica pronto na leitura seguinte. */
  meetPendente = false;
  private sequencia = 0;

  limpar(): void {
    this.pedidos = [];
    this.codigos.clear();
    this.acessos.clear();
    this.refreshes.clear();
    this.agendas.clear();
    this.revogados = [];
    this.recusarRenovacao = false;
    this.falhas = [];
    this.meetPendente = false;
  }

  /** O `code` que o diálogo devolveria para a conta (com ou sem o escopo da agenda). */
  novoCodigo(
    email: string,
    opcoes: {
      semAgenda?: boolean;
      redirect?: string;
      semRefresh?: boolean;
    } = {},
  ): string {
    const codigo = `g-code-${++this.sequencia}`;
    this.codigos.set(codigo, {
      conta: { email, sub: `sub-${email}` },
      escopos: [
        'openid',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
        ...(opcoes.semAgenda ? [] : [ESCOPO_AGENDA]),
      ].join(' '),
      redirect: opcoes.redirect ?? null,
      refresh: !opcoes.semRefresh,
    });
    return codigo;
  }

  falhar(status: number, vezes = 1, motivo = 'backendError'): void {
    this.falhas.push({ status, motivo, restantes: vezes });
  }

  /** Vence todos os acessos (o próximo uso dá 401 e o CRM renova). */
  vencerAcessos(): void {
    this.acessos.clear();
  }

  agenda(email: string): Map<string, EventoFalso> {
    let agenda = this.agendas.get(email);
    if (!agenda) {
      agenda = new Map();
      this.agendas.set(email, agenda);
    }
    return agenda;
  }

  /** Os eventos (não apagados) que o CRM criou na agenda da conta. */
  eventosDoCrm(email: string): EventoFalso[] {
    return [...this.agenda(email).values()].filter(
      (e) =>
        e.status !== 'cancelled' &&
        e.extendedProperties?.private?.crmAtividadeId,
    );
  }

  /** A pessoa apaga o evento na agenda: como no Google, ele continua lá como `cancelled`. */
  apagarNaAgenda(email: string, id: string): void {
    const evento = this.agenda(email).get(id);
    if (evento) evento.status = 'cancelled';
  }

  adicionarEvento(
    email: string,
    evento: Partial<EventoFalso> & Pick<EventoFalso, 'start' | 'end'>,
  ): EventoFalso {
    const id = evento.id ?? `externo${++this.sequencia}`;
    const completo: EventoFalso = {
      status: 'confirmed',
      htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
      ...evento,
      id,
    };
    this.agenda(email).set(id, completo);
    return completo;
  }

  private emitir(conta: Conta, comRefresh: boolean) {
    const access = `g-acesso-${++this.sequencia}`;
    this.acessos.set(access, conta);
    let refresh: string | undefined;
    if (comRefresh) {
      refresh = `g-refresh-${++this.sequencia}`;
      this.refreshes.set(refresh, conta);
    }
    return { access, refresh };
  }

  private idToken(conta: Conta): string {
    const b64 = (o: unknown) =>
      Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b64({ alg: 'none' })}.${b64({ sub: conta.sub, email: conta.email, email_verified: true })}.assinatura`;
  }

  private meet(): string {
    const letras = 'abcdefghijklmnopqrstuvwxyz';
    const parte = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => letras[(this.sequencia * 7 + i * 3) % 26],
      ).join('');
    this.sequencia += 1;
    return `https://meet.google.com/${parte(3)}-${parte(4)}-${parte(3)}`;
  }

  private aplicarMeet(evento: EventoFalso, pedido: unknown): void {
    if (pedido === null) {
      delete evento.conferenceData;
      delete evento.hangoutLink;
      return;
    }
    const criar = (pedido as { createRequest?: { requestId?: string } })
      ?.createRequest;
    if (!criar?.requestId) return;
    evento.requestIds ??= [];
    if (evento.requestIds.includes(criar.requestId)) return;
    evento.requestIds.push(criar.requestId);
    const uri = this.meet();
    if (this.meetPendente) {
      evento.conferenceData = {
        createRequest: { ...criar, status: { statusCode: 'pending' } },
        pronto: uri,
      };
      return;
    }
    evento.conferenceData = {
      createRequest: { ...criar, status: { statusCode: 'success' } },
      entryPoints: [{ entryPointType: 'video', uri }],
      conferenceSolution: { key: { type: 'hangoutsMeet' } },
    };
    evento.hangoutLink = uri;
  }

  /** O que a API devolve (sem os campos internos; o Meet pendente fica pronto na leitura). */
  private publico(evento: EventoFalso, ler = false): Record<string, unknown> {
    const { requestIds: _r, ...resto } = evento;
    const cd = evento.conferenceData as
      { pronto?: string; createRequest?: Record<string, unknown> } | undefined;
    if (ler && cd?.pronto) {
      evento.conferenceData = {
        createRequest: {
          ...cd.createRequest,
          status: { statusCode: 'success' },
        },
        entryPoints: [{ entryPointType: 'video', uri: cd.pronto }],
      };
      evento.hangoutLink = cd.pronto;
      return this.publico(evento);
    }
    return resto;
  }

  protected tratar(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    corpo: Record<string, unknown>,
  ): void {
    const metodo = req.method ?? 'GET';
    if (url.pathname === '/token' && metodo === 'POST') {
      if (
        corpo.client_id !== APP_GOOGLE.id ||
        corpo.client_secret !== APP_GOOGLE.segredo
      ) {
        return this.responder(res, 401, { error: 'invalid_client' });
      }
      if (corpo.grant_type === 'authorization_code') {
        const codigo = this.codigos.get(String(corpo.code));
        this.codigos.delete(String(corpo.code));
        if (
          !codigo ||
          (codigo.redirect !== null && codigo.redirect !== corpo.redirect_uri)
        ) {
          return this.responder(res, 400, { error: 'invalid_grant' });
        }
        const { access, refresh } = this.emitir(codigo.conta, codigo.refresh);
        return this.responder(res, 200, {
          access_token: access,
          expires_in: 3599,
          ...(refresh ? { refresh_token: refresh } : {}),
          scope: codigo.escopos,
          token_type: 'Bearer',
          id_token: this.idToken(codigo.conta),
        });
      }
      if (corpo.grant_type === 'refresh_token') {
        const conta = this.refreshes.get(String(corpo.refresh_token));
        if (this.recusarRenovacao || !conta) {
          return this.responder(res, 400, {
            error: 'invalid_grant',
            error_description: 'Token has been expired or revoked.',
          });
        }
        const { access } = this.emitir(conta, false);
        return this.responder(res, 200, {
          access_token: access,
          expires_in: 3599,
          scope: `openid ${ESCOPO_AGENDA}`,
          token_type: 'Bearer',
        });
      }
      return this.responder(res, 400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/revoke' && metodo === 'POST') {
      const token = typeof corpo.token === 'string' ? corpo.token : '';
      this.revogados.push(token);
      this.refreshes.delete(token);
      this.acessos.delete(token);
      return this.responder(res, 200, {});
    }
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const conta = token ? this.acessos.get(token) : undefined;
    if (!conta) {
      return this.responder(res, 401, {
        error: {
          code: 401,
          message: 'Invalid Credentials',
          errors: [{ reason: 'authError' }],
          status: 'UNAUTHENTICATED',
        },
      });
    }
    if (url.pathname === '/oauth2/v3/userinfo') {
      return this.responder(res, 200, { sub: conta.sub, email: conta.email });
    }
    const falha = this.falhas[0];
    if (falha && url.pathname.startsWith('/calendar/')) {
      falha.restantes -= 1;
      if (falha.restantes <= 0) this.falhas.shift();
      return this.responder(res, falha.status, {
        error: {
          code: falha.status,
          message: 'Falha programada',
          errors: [{ reason: falha.motivo }],
        },
      });
    }
    const base = '/calendar/v3/calendars/primary/events';
    if (!url.pathname.startsWith(base)) {
      return this.responder(res, 404, { error: { code: 404 } });
    }
    const agenda = this.agenda(conta.email);
    const id = decodeURIComponent(url.pathname.slice(base.length + 1));
    if (!id && metodo === 'POST') {
      const novoId =
        typeof corpo.id === 'string' ? corpo.id : `ev${++this.sequencia}`;
      if (agenda.has(novoId)) {
        return this.responder(res, 409, {
          error: { code: 409, errors: [{ reason: 'duplicate' }] },
        });
      }
      const { conferenceData, ...resto } = corpo;
      const evento: EventoFalso = {
        ...(resto as unknown as EventoFalso),
        id: novoId,
        status: 'confirmed',
        htmlLink: `https://www.google.com/calendar/event?eid=${novoId}`,
      };
      this.aplicarMeet(evento, conferenceData);
      agenda.set(novoId, evento);
      return this.responder(res, 200, this.publico(evento));
    }
    if (!id && metodo === 'GET') {
      const de = new Date(url.searchParams.get('timeMin') ?? 0).getTime();
      const ate = new Date(
        url.searchParams.get('timeMax') ?? '2999-01-01',
      ).getTime();
      const tempo = (d: { dateTime?: string; date?: string }) =>
        new Date(d.dateTime ?? `${d.date}T00:00:00Z`).getTime();
      // Como o Google sem `showDeleted`: os apagados não vêm na lista.
      const itens = [...agenda.values()]
        .filter(
          (e) =>
            e.status !== 'cancelled' &&
            tempo(e.start) < ate &&
            tempo(e.end) > de,
        )
        .sort((a, b) => tempo(a.start) - tempo(b.start))
        .map((e) => this.publico(e));
      return this.responder(res, 200, {
        kind: 'calendar#events',
        items: itens,
      });
    }
    const evento = agenda.get(id);
    if (metodo === 'DELETE') {
      // Como no Google: apagar marca `cancelled` (o id continua ocupado); apagar de novo é 410.
      if (!evento || evento.status === 'cancelled')
        return this.responder(res, 410, {
          error: { code: 410, errors: [{ reason: 'deleted' }] },
        });
      evento.status = 'cancelled';
      return this.responder(res, 204);
    }
    if (!evento) {
      return this.responder(res, 404, {
        error: { code: 404, errors: [{ reason: 'notFound' }] },
      });
    }
    if (metodo === 'GET') {
      return this.responder(res, 200, this.publico(evento, true));
    }
    if (metodo === 'PATCH') {
      const { conferenceData, id: _id, ...resto } = corpo;
      Object.assign(evento, resto);
      if ('conferenceData' in corpo) this.aplicarMeet(evento, conferenceData);
      return this.responder(res, 200, this.publico(evento));
    }
    return this.responder(res, 405, {});
  }
}
