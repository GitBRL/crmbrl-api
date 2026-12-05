/**
 * Chamadas ao Google (G11, R6.11–R6.13) por `fetch`, sem biblioteca: OAuth 2.0 do usuário
 * (diálogo, troca do `code`, renovação e revogação) e a Calendar API v3 na agenda principal.
 * Caminhos e formatos reais (pesquisa em `trabalho/referencias/google-agenda-meet.md`); nos testes
 * e no ambiente dos agentes só as bases mudam (`GOOGLE_OAUTH_URL`, `GOOGLE_TOKEN_URL`,
 * `GOOGLE_API_URL`). Tempo limite, sem seguir redirecionamentos e leitura limitada a 1 MB.
 * Nenhum token, segredo ou corpo de token entra em mensagem de erro.
 */
import { lerTexto } from '../webhooks/aplicativos/chamadas-http';
import { FalhaNoAplicativoError } from '../webhooks/aplicativos/tipos';

export const PRAZO_DO_GOOGLE_MS = 10_000;

export const ESCOPO_DA_AGENDA =
  'https://www.googleapis.com/auth/calendar.events';

/** Escopos pedidos no login (R6.11). */
export const ESCOPOS_DO_GOOGLE = [
  'openid',
  'email',
  'profile',
  ESCOPO_DA_AGENDA,
] as const;

export interface BasesDoGoogle {
  readonly oauthUrl: string;
  readonly tokenUrl: string;
  readonly apiUrl: string;
}

export interface AppDoGoogle {
  readonly clientId: string;
  readonly segredo: string;
}

/**
 * Como a falha deve ser tratada:
 * - `credencial`: o token de acesso foi recusado (401) — renovar e tentar uma vez;
 * - `concessao`: o Google recusou a renovação/troca (`invalid_grant`, app errado) — a pessoa reconecta;
 * - `passageira`: 429, 5xx, cota, rede ou tempo esgotado — tentar de novo mais tarde;
 * - `definitiva`: outro 4xx (pedido recusado) — não adianta repetir igual.
 */
export type TipoDeFalhaDoGoogle =
  'credencial' | 'concessao' | 'passageira' | 'definitiva';

export class ErroDoGoogle extends Error {
  constructor(
    mensagem: string,
    readonly tipo: TipoDeFalhaDoGoogle,
    readonly status: number | null = null,
    readonly motivo: string | null = null,
  ) {
    super(mensagem);
    this.name = 'ErroDoGoogle';
  }
}

/** Motivos de 403 que são limite de uso (passageiros). */
const MOTIVOS_DE_LIMITE = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
  'dailyLimitExceeded',
]);

interface Pedido {
  readonly url: string;
  readonly metodo?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly token?: string;
  readonly corpo?: unknown;
  readonly formulario?: Readonly<Record<string, string>>;
  /** Status aceitos como sucesso além de 2xx (ex.: 404/410 ao apagar). */
  readonly aceitar?: readonly number[];
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor.trim() : null;
}

function objeto(valor: unknown): Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : {};
}

/** O motivo do erro no corpo do Google: `error.errors[0].reason`, `error.status` ou `error` (OAuth). */
export function motivoDoErro(dados: unknown): string | null {
  const raiz = objeto(dados);
  if (typeof raiz.error === 'string') {
    return raiz.error;
  }
  const erro = objeto(raiz.error);
  const lista = Array.isArray(erro.errors) ? erro.errors : [];
  return (
    texto(objeto(lista[0]).reason) ??
    texto(objeto(objeto(erro.details)).reason) ??
    texto(erro.status)
  );
}

/** Classifica a resposta de erro (status + motivo) da Calendar API. */
export function tipoDaFalha(
  status: number,
  motivo: string | null,
): TipoDeFalhaDoGoogle {
  if (status === 401) return 'credencial';
  if (status === 429 || status >= 500 || status === 408) return 'passageira';
  if (status === 403 && motivo !== null && MOTIVOS_DE_LIMITE.has(motivo)) {
    return 'passageira';
  }
  return 'definitiva';
}

async function chamar(
  buscar: typeof fetch,
  pedido: Pedido,
): Promise<{ status: number; dados: unknown }> {
  let resposta: Response;
  try {
    resposta = await buscar(pedido.url, {
      method: pedido.metodo ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(pedido.token ? { Authorization: `Bearer ${pedido.token}` } : {}),
        ...(pedido.formulario
          ? { 'Content-Type': 'application/x-www-form-urlencoded' }
          : pedido.corpo !== undefined
            ? { 'Content-Type': 'application/json' }
            : {}),
      },
      body: pedido.formulario
        ? new URLSearchParams(pedido.formulario).toString()
        : pedido.corpo !== undefined
          ? JSON.stringify(pedido.corpo)
          : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(PRAZO_DO_GOOGLE_MS),
    });
  } catch (erro) {
    const nome =
      typeof erro === 'object' && erro !== null && 'name' in erro
        ? String((erro as { name: unknown }).name)
        : '';
    throw new ErroDoGoogle(
      nome === 'TimeoutError' || nome === 'AbortError'
        ? `O Google não respondeu em ${PRAZO_DO_GOOGLE_MS / 1000} s.`
        : 'Não foi possível falar com o Google (falha de conexão).',
      'passageira',
    );
  }
  let bruto: string;
  try {
    bruto = await lerTexto(resposta, 'Google');
  } catch (erro) {
    if (erro instanceof FalhaNoAplicativoError) {
      throw new ErroDoGoogle(erro.message, 'passageira', resposta.status);
    }
    throw erro;
  }
  let dados: unknown = null;
  if (bruto) {
    try {
      dados = JSON.parse(bruto) as unknown;
    } catch {
      dados = null;
    }
  }
  const ok =
    (resposta.status >= 200 && resposta.status < 300) ||
    (pedido.aceitar?.includes(resposta.status) ?? false);
  if (!ok) {
    const motivo = motivoDoErro(dados);
    throw new ErroDoGoogle(
      `O Google respondeu HTTP ${resposta.status}${motivo ? ` (${motivo.slice(0, 60)})` : ''}.`,
      tipoDaFalha(resposta.status, motivo),
      resposta.status,
      motivo,
    );
  }
  if (bruto && dados === null) {
    throw new ErroDoGoogle(
      'O Google respondeu algo que não é JSON.',
      'passageira',
      resposta.status,
    );
  }
  return { status: resposta.status, dados };
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

/** O endereço do diálogo de consentimento (aberto no navegador da pessoa). */
export function urlDoDialogo(
  bases: BasesDoGoogle,
  dados: {
    clientId: string;
    redirectUri: string;
    state: string;
    loginHint?: string | null;
  },
): string {
  const parametros = new URLSearchParams({
    client_id: dados.clientId,
    redirect_uri: dados.redirectUri,
    response_type: 'code',
    scope: ESCOPOS_DO_GOOGLE.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: dados.state,
    ...(dados.loginHint ? { login_hint: dados.loginHint } : {}),
  });
  return `${bases.oauthUrl}/o/oauth2/v2/auth?${parametros.toString().replace(/\+/g, '%20')}`;
}

export interface TokensDoGoogle {
  readonly acesso: string;
  readonly refresh: string | null;
  readonly expiraEmSegundos: number;
  readonly escopos: string[];
  readonly idToken: string | null;
}

function lerTokens(dados: unknown): TokensDoGoogle {
  const r = objeto(dados);
  const acesso = texto(r.access_token);
  if (!acesso) {
    throw new ErroDoGoogle(
      'O Google não devolveu o token de acesso.',
      'passageira',
    );
  }
  const expira = Number(r.expires_in);
  return {
    acesso,
    refresh: texto(r.refresh_token),
    expiraEmSegundos: Number.isFinite(expira) && expira > 0 ? expira : 3600,
    escopos: (texto(r.scope) ?? '').split(/\s+/).filter(Boolean),
    idToken: texto(r.id_token),
  };
}

/** Chamada ao `/token`: 4xx (menos 408/429) = concessão recusada (`invalid_grant`, app errado). */
async function chamarToken(
  buscar: typeof fetch,
  url: string,
  formulario: Record<string, string>,
): Promise<TokensDoGoogle> {
  try {
    const { dados } = await chamar(buscar, {
      url,
      metodo: 'POST',
      formulario,
    });
    return lerTokens(dados);
  } catch (erro) {
    if (
      erro instanceof ErroDoGoogle &&
      erro.status !== null &&
      erro.status >= 400 &&
      erro.status < 500 &&
      erro.status !== 408 &&
      erro.status !== 429
    ) {
      throw new ErroDoGoogle(
        erro.motivo === 'invalid_client' ||
          erro.motivo === 'unauthorized_client'
          ? 'O Google recusou o app (ID ou segredo errado em Configurações > Apps de login).'
          : 'O Google recusou o acesso à agenda (revogado, senha trocada ou expirado): conecte de novo.',
        'concessao',
        erro.status,
        erro.motivo,
      );
    }
    throw erro;
  }
}

export function trocarCodigo(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  app: AppDoGoogle,
  redirectUri: string,
  codigo: string,
): Promise<TokensDoGoogle> {
  return chamarToken(buscar, `${bases.tokenUrl}/token`, {
    grant_type: 'authorization_code',
    code: codigo,
    client_id: app.clientId,
    client_secret: app.segredo,
    redirect_uri: redirectUri,
  });
}

export function renovarAcesso(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  app: AppDoGoogle,
  refresh: string,
): Promise<TokensDoGoogle> {
  return chamarToken(buscar, `${bases.tokenUrl}/token`, {
    grant_type: 'refresh_token',
    refresh_token: refresh,
    client_id: app.clientId,
    client_secret: app.segredo,
  });
}

/** Revoga o token no Google (`POST /revoke`). Melhor esforço: nunca lança. */
export async function revogar(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  token: string,
): Promise<boolean> {
  try {
    await chamar(buscar, {
      url: `${bases.tokenUrl}/revoke`,
      metodo: 'POST',
      formulario: { token },
    });
    return true;
  } catch {
    return false;
  }
}

export interface ContaDoGoogle {
  readonly sub: string | null;
  readonly email: string | null;
}

/**
 * As declarações do `id_token` (recebido direto do `/token` por HTTPS, então dispensa a conferência
 * da assinatura). `null` se não der para ler.
 */
export function contaDoIdToken(idToken: string | null): ContaDoGoogle | null {
  if (!idToken) return null;
  const partes = idToken.split('.');
  if (partes.length < 2) return null;
  try {
    const carga = objeto(
      JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8')),
    );
    const sub = texto(carga.sub);
    const email = texto(carga.email);
    return sub || email ? { sub, email } : null;
  } catch {
    return null;
  }
}

/** A conta pelo userinfo do OpenID Connect (reserva quando não há `id_token`). Nunca lança. */
export async function contaPeloUserinfo(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
): Promise<ContaDoGoogle | null> {
  try {
    const { dados } = await chamar(buscar, {
      url: `${bases.apiUrl}/oauth2/v3/userinfo`,
      token: acesso,
    });
    const r = objeto(dados);
    return { sub: texto(r.sub), email: texto(r.email) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Calendar API v3 (agenda principal)
// ---------------------------------------------------------------------------

export type EnvioDeAvisos = 'all' | 'none';

export interface EventoDoGoogle {
  readonly id: string;
  readonly status: string | null;
  readonly htmlLink: string | null;
  readonly summary: string | null;
  readonly meetLink: string | null;
  /** `pending` enquanto o Meet está sendo criado; `success`/`failure`; `null` sem pedido. */
  readonly meetEstado: string | null;
  readonly inicio: { dateTime?: string; date?: string } | null;
  readonly fim: { dateTime?: string; date?: string } | null;
  readonly transparency: string | null;
  readonly eventType: string | null;
  readonly crmAtividadeId: string | null;
  /** A própria pessoa recusou o convite (o horário não fica ocupado). */
  readonly recusado: boolean;
  /** Os convidados como o Google devolveu (para mesclar sem apagar quem a pessoa pôs lá). */
  readonly convidados: readonly Record<string, unknown>[];
}

function lerData(valor: unknown): { dateTime?: string; date?: string } | null {
  const o = objeto(valor);
  const dateTime = texto(o.dateTime);
  const date = texto(o.date);
  if (dateTime) return { dateTime };
  if (date) return { date };
  return null;
}

export function lerEvento(dados: unknown): EventoDoGoogle {
  const e = objeto(dados);
  const conferencia = objeto(e.conferenceData);
  const pontos = Array.isArray(conferencia.entryPoints)
    ? conferencia.entryPoints
    : [];
  const video = pontos
    .map(objeto)
    .find((ponto) => ponto.entryPointType === 'video');
  const estado = texto(
    objeto(objeto(objeto(conferencia.createRequest).status)).statusCode,
  );
  const convidados = Array.isArray(e.attendees) ? e.attendees.map(objeto) : [];
  const eu = convidados.find((c) => c.self === true);
  return {
    id: texto(e.id) ?? '',
    status: texto(e.status),
    htmlLink: texto(e.htmlLink),
    summary: texto(e.summary),
    meetLink: texto(video?.uri) ?? texto(e.hangoutLink),
    meetEstado: estado,
    inicio: lerData(e.start),
    fim: lerData(e.end),
    transparency: texto(e.transparency),
    eventType: texto(e.eventType),
    crmAtividadeId: texto(
      objeto(objeto(e.extendedProperties).private).crmAtividadeId,
    ),
    recusado: eu?.responseStatus === 'declined',
    convidados: convidados.filter((c) => typeof c.email === 'string'),
  };
}

const AGENDA = 'calendar/v3/calendars/primary/events';

export async function inserirEvento(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
  corpo: Record<string, unknown>,
  avisos: EnvioDeAvisos,
): Promise<EventoDoGoogle> {
  const { dados } = await chamar(buscar, {
    url: `${bases.apiUrl}/${AGENDA}?conferenceDataVersion=1&sendUpdates=${avisos}`,
    metodo: 'POST',
    token: acesso,
    corpo,
  });
  return lerEvento(dados);
}

export async function alterarEvento(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
  id: string,
  corpo: Record<string, unknown>,
  avisos: EnvioDeAvisos,
): Promise<EventoDoGoogle> {
  const { dados } = await chamar(buscar, {
    url: `${bases.apiUrl}/${AGENDA}/${encodeURIComponent(id)}?conferenceDataVersion=1&sendUpdates=${avisos}`,
    metodo: 'PATCH',
    token: acesso,
    corpo,
  });
  return lerEvento(dados);
}

export async function obterEvento(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
  id: string,
): Promise<EventoDoGoogle> {
  const { dados } = await chamar(buscar, {
    url: `${bases.apiUrl}/${AGENDA}/${encodeURIComponent(id)}`,
    token: acesso,
  });
  return lerEvento(dados);
}

/** Apaga o evento; já apagado (410) ou inexistente (404) também vale. */
export async function apagarEvento(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
  id: string,
  avisos: EnvioDeAvisos,
): Promise<void> {
  await chamar(buscar, {
    url: `${bases.apiUrl}/${AGENDA}/${encodeURIComponent(id)}?sendUpdates=${avisos}`,
    metodo: 'DELETE',
    token: acesso,
    aceitar: [404, 410],
  });
}

/** No máximo tantas páginas de 250 eventos por consulta do período. */
export const PAGINAS_MAXIMAS = 4;

/** Os eventos (expandidos) que tocam o período, da agenda principal. */
export async function listarEventos(
  bases: BasesDoGoogle,
  buscar: typeof fetch,
  acesso: string,
  de: Date,
  ate: Date,
): Promise<EventoDoGoogle[]> {
  const eventos: EventoDoGoogle[] = [];
  let pagina: string | null = null;
  for (let i = 0; i < PAGINAS_MAXIMAS; i++) {
    const parametros = new URLSearchParams({
      timeMin: de.toISOString(),
      timeMax: ate.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
      ...(pagina ? { pageToken: pagina } : {}),
    });
    const { dados } = await chamar(buscar, {
      url: `${bases.apiUrl}/${AGENDA}?${parametros.toString()}`,
      token: acesso,
    });
    const r = objeto(dados);
    for (const item of Array.isArray(r.items) ? r.items : []) {
      eventos.push(lerEvento(item));
    }
    pagina = texto(r.nextPageToken);
    if (!pagina) break;
  }
  return eventos;
}
