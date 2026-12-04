/**
 * Contrato HTTP/WebSocket entre a API e o serviço de ligações do WhatsApp não oficial (`ligacoes-wa`,
 * G14, R13.31). Vale para qualquer motor (Go + meowcaller, WhatsApp Web por CDP, o simulador desta
 * pasta): o serviço só precisa cumprir estas rotas e mandar estes eventos.
 *
 * API → serviço (`LIGACOES_WA_URL_INTERNA`, cabeçalho `X-Token-Interno`):
 * - `POST /numeros/:numeroId/parear` `{telefone?}` → {@link EstadoDoAparelho} (QR em texto; renova sozinho)
 * - `GET /numeros/:numeroId/estado` → {@link EstadoDoAparelho}
 * - `DELETE /numeros/:numeroId` → desconecta e apaga a sessão
 * - `POST /ligacoes` `{numeroId, telefone, ligacaoId}` → 201 `{idChamada, telefone}`; 409 `nao_conectado`,
 *   422 `sem_whatsapp`
 * - `POST /ligacoes/:idChamada/atender|recusar|desligar` → 200; 404 `ligacao_desconhecida`, 409 `whatsapp_recusou`
 * - `GET /ligacoes/:idChamada/audio` — WebSocket: binário PCM16 LE mono 16 kHz nos dois sentidos (ao navegador,
 *   quadros de 20 ms); texto JSON `{"tipo":"estado","estado":"aguardando|em_andamento|encerrada"}`,
 *   `{"tipo":"cliente_mudo","mudo":bool}`, `{"tipo":"pong"}`; fecha com 1000 no fim e 4000 se substituído.
 *
 * Serviço → API: `POST /api/v1/interno/ligacoes-wa/eventos` com o mesmo token ({@link EventoLigacoesWa}),
 * na ordem em que aconteceram, com nova tentativa se a resposta não for 2xx.
 */

export const CABECALHO_TOKEN_LIGACOES_WA = 'x-token-interno';

export const ROTAS_LIGACOES_WA = {
  parear: (numeroId: string) =>
    `/numeros/${encodeURIComponent(numeroId)}/parear`,
  estado: (numeroId: string) =>
    `/numeros/${encodeURIComponent(numeroId)}/estado`,
  numero: (numeroId: string) => `/numeros/${encodeURIComponent(numeroId)}`,
  ligar: () => '/ligacoes',
  acao: (idChamada: string, acao: AcaoLigacoesWa) =>
    `/ligacoes/${encodeURIComponent(idChamada)}/${acao}`,
  audio: (idChamada: string) =>
    `/ligacoes/${encodeURIComponent(idChamada)}/audio`,
} as const;

export type AcaoLigacoesWa = 'atender' | 'recusar' | 'desligar';

export type EstadoAparelho = 'DESCONECTADO' | 'PAREANDO' | 'CONECTADO';

export interface EstadoDoAparelho {
  numeroId: string;
  estado: EstadoAparelho;
  qr?: string | null;
  qrExpiraEm?: string | null;
  telefone?: string | null;
  motivo?: string | null;
}

/**
 * Código do fim da chamada mandado pelo serviço em `ligacao.encerrada`:
 * `encerrada_pelo_atendente` (o CRM desligou), `recusada_pelo_crm`, `recusada_pelo_cliente` (feita),
 * `recusada_no_celular` (recebida recusada no celular), `sem_resposta`, `falha`, `encerrada_pelo_cliente`.
 */
export type FimLigacoesWa =
  | 'encerrada_pelo_atendente'
  | 'recusada_pelo_crm'
  | 'recusada_pelo_cliente'
  | 'recusada_no_celular'
  | 'sem_resposta'
  | 'falha'
  | 'encerrada_pelo_cliente';

export const TIPOS_DE_EVENTO_LIGACOES_WA = [
  'pareamento',
  'ligacao.recebida',
  'ligacao.tocando_no_cliente',
  'ligacao.atendida',
  'ligacao.encerrada',
  'ligacao.falha_midia',
] as const;

export type TipoDeEventoLigacoesWa =
  (typeof TIPOS_DE_EVENTO_LIGACOES_WA)[number];

/**
 * Evento do serviço. `dados` por tipo:
 * - `pareamento`: `{estado, qr?, qrExpiraEm?, telefone?, motivo?, desvinculado?}`
 * - `ligacao.recebida`: `{telefone, nome?, ocorridaEm?}` (voz 1:1; vídeo e grupo não chegam)
 * - `ligacao.tocando_no_cliente`: `{}` (feita)
 * - `ligacao.atendida`: `{por: 'crm' | 'celular' | 'cliente'}`
 * - `ligacao.encerrada`: `{motivo: FimLigacoesWa, atendida, duracaoSegundos, noCelular?}`
 * - `ligacao.falha_midia`: `{erro}`
 */
export interface EventoLigacoesWa {
  id?: string;
  tipo: TipoDeEventoLigacoesWa;
  numeroId: string;
  idChamada?: string;
  /** Id da ligação no CRM (nas feitas, o que a API mandou em `POST /ligacoes`). */
  ligacaoId?: string;
  em?: string;
  dados?: Record<string, unknown>;
}
