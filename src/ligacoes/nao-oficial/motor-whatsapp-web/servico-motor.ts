import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { timingSafeEqual } from 'node:crypto';
import {
  type AcaoLigacoesWa,
  CABECALHO_TOKEN_LIGACOES_WA,
  type EstadoAparelho,
  type EstadoDoAparelho,
  type EventoLigacoesWa,
} from '../contrato-ligacoes-wa';
import { FilaDeEventosLigacoesWa } from '../comum/fila-de-eventos';
import { ConexaoWs, OPCODE } from '../simulador/websocket-minimo';
import { FilaDeEntrada, lerAudioDaPagina, SaidaDeAudio } from './audio';
import { type AbrirNavegador, abrirChrome } from './chrome';
import { type EstadoDaLigacao, MaquinaDaLigacao } from './maquina-ligacao';
import { SessaoDoNumero } from './sessao-do-numero';
import {
  EXPRESSOES,
  type FotoDaPagina,
  type FotoDeChamada,
  ROTULOS,
} from './whatsapp-web';

/**
 * Serviço `ligacoes-wa` com o motor REAL: WhatsApp Web num Chrome headless por número, comandado por
 * CDP (G14, R13.31). Cumpre o contrato de `contrato-ligacoes-wa.ts` (o mesmo do simulador).
 *
 * - Um Chrome por número pareado; perfil em `<dados>/numeros/<numeroId>` (com `brl-numero.json`
 *   depois de conectado). Ao subir, reabre os números que já tinham sessão.
 * - Pareamento pelo QR do WhatsApp Web (renova sozinho); conectado → telefone do próprio WhatsApp Web;
 *   desconectado no celular → DESCONECTADO {desvinculado: true} e o perfil é apagado.
 * - Ligações: detectadas pelo modelo interno de chamadas da página (ver `whatsapp-web.ts`);
 *   atender/recusar/desligar por clique; ligar pela função interna do WhatsApp Web (plano B: abrir a
 *   conversa e clicar "Ligação de voz"). Uma ligação por número por vez; vídeo e grupo são ignorados.
 * - Áudio: WebSocket `/ligacoes/:id/audio` (PCM16 LE mono 16 kHz, 20 ms ao navegador).
 */

export interface OpcoesDoMotor {
  token: string;
  urlApi?: string;
  /** Pasta persistente (`LIGACOES_WA_DADOS`, padrão /dados). */
  dados: string;
  chrome: { executavel: string; sandbox: boolean };
  /** Para os testes (CDP falso). */
  abrirNavegador?: AbrirNavegador;
  log?: (texto: string) => void;
  agora?: () => number;
  esperasDeEventosMs?: number[];
  esperasDeReaberturaMs?: number[];
  fetch?: typeof fetch;
  /** Quanto o `parear` espera o primeiro QR antes de responder (o resto vai por evento). */
  prazoDoQrMs?: number;
  /** Quanto o `ligar` espera a chamada aparecer na página. */
  prazoDeLigarMs?: number;
  /** Quanto o `atender` espera a ligação conectar. */
  prazoDeAtenderMs?: number;
  /** Sem ler o QR por este tempo, fecha o Chrome (economiza memória). */
  prazoDePareamentoMs?: number;
  /** Máximo de números (Chromes) ao mesmo tempo. */
  maximoDeNumeros?: number;
}

const VALIDADE_DO_QR_MS = 20_000;
/** Lote de voz do atendente mandado à página (até 80 ms por vez, a cada 40 ms). */
const LOTE_DE_ENTRADA_BYTES = 2560;
const INTERVALO_DE_ENTRADA_MS = 40;
/** Chamada conhecida que some das fotos por mais que isto (página recarregou) é encerrada. */
const SUMIDA_MS = 4000;
const ARQUIVO_DO_NUMERO = 'brl-numero.json';
const ID_VALIDO = /^[A-Za-z0-9_-]{1,64}$/;

interface Numero {
  id: string;
  estado: EstadoAparelho;
  telefone: string | null;
  qr: string | null;
  qrExpiraEm: Date | null;
  motivo: string | null;
  /** Já esteve conectado (perfil com sessão): voltar ao QR = desvinculado. */
  pareado: boolean;
  pareandoDesde: number;
  sessao: SessaoDoNumero;
  /** Ligação feita esperando a chamada aparecer na página. */
  ligando: MaquinaDaLigacao | null;
  /** Chamadas da página ignoradas (vídeo, grupo, sem telefone, segunda chamada). */
  ignoradas: Set<string>;
  removendo: boolean;
}

interface Chamada {
  maquina: MaquinaDaLigacao;
  numero: Numero;
  ws: ConexaoWs | null;
  saida: SaidaDeAudio;
  entrada: FilaDeEntrada;
  bomba: NodeJS.Timeout | null;
  enviandoEntrada: boolean;
  vistaEm: number;
  ultimoEstadoWs: string;
  ultimoMudo: boolean;
}

type Resposta = { status: number; corpo: unknown };

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ServicoMotorWhatsappWeb {
  private servidor: Server | null = null;
  private readonly numeros = new Map<string, Numero>();
  private readonly chamadas = new Map<string, Chamada>();
  readonly eventos: FilaDeEventosLigacoesWa;
  private readonly agora: () => number;
  private readonly abrirNavegador: AbrirNavegador;

  constructor(private readonly o: OpcoesDoMotor) {
    this.agora = o.agora ?? Date.now;
    this.abrirNavegador = o.abrirNavegador ?? abrirChrome;
    this.eventos = new FilaDeEventosLigacoesWa({
      token: o.token,
      urlApi: o.urlApi ?? null,
      esperasMs: o.esperasDeEventosMs ?? [
        200, 500, 1000, 2000, 4000, 8000, 15_000, 30_000, 30_000, 60_000,
        60_000, 60_000,
      ],
      desistirEm4xx: true,
      log: (t) => this.log(t),
      fetch: o.fetch,
    });
  }

  // ------------------------------------------------------------------ ciclo de vida

  async iniciar(porta = 0, host = '127.0.0.1'): Promise<string> {
    this.servidor = createServer((pedido, resposta) => {
      this.rotear(pedido, resposta).catch((erro: unknown) => {
        this.log(
          `erro: ${erro instanceof Error ? erro.message : String(erro)}`,
        );
        this.responder(resposta, {
          status: 500,
          corpo: {
            codigo: 'erro_interno',
            mensagem: 'Erro interno do serviço de ligações.',
          },
        });
      });
    });
    this.servidor.on('upgrade', (pedido, socket, cabeca) =>
      this.aoUpgrade(pedido, socket as Duplex, cabeca),
    );
    await new Promise<void>((resolver) =>
      this.servidor?.listen(porta, host, resolver),
    );
    const endereco = this.servidor.address() as AddressInfo;
    return `http://${host}:${endereco.port}`;
  }

  /** Reabre os números que já tinham sessão (perfil com `brl-numero.json`). */
  async reabrirSessoes(): Promise<string[]> {
    const pasta = join(this.o.dados, 'numeros');
    let nomes: string[] = [];
    try {
      nomes = await readdir(pasta);
    } catch {
      return [];
    }
    const reabertos: string[] = [];
    for (const id of nomes) {
      if (!ID_VALIDO.test(id)) continue;
      try {
        const marca = JSON.parse(
          await readFile(join(pasta, id, ARQUIVO_DO_NUMERO), 'utf8'),
        ) as { telefone?: string | null };
        const n = this.criarNumero(id, true);
        n.telefone = marca.telefone ?? null;
        reabertos.push(id);
        n.sessao.abrir().catch((e: unknown) => {
          this.log(`número ${id}: não consegui abrir o Chrome: ${String(e)}`);
        });
      } catch {
        // perfil sem sessão concluída: fica para o próximo parear
      }
    }
    return reabertos;
  }

  async fechar(): Promise<void> {
    const agora = this.agora();
    for (const c of Array.from(this.chamadas.values())) {
      this.finalizar(c, c.maquina.falhar(agora));
    }
    await Promise.all(
      Array.from(this.numeros.values()).map((n) => n.sessao.fechar()),
    );
    this.numeros.clear();
    this.chamadas.clear();
    await new Promise<void>((resolver) => {
      if (!this.servidor) return resolver();
      this.servidor.closeAllConnections();
      this.servidor.close(() => resolver());
    });
  }

  private log(texto: string): void {
    this.o.log?.(`[ligacoes-wa] ${texto}`);
  }

  private publicar(evento: EventoLigacoesWa): void {
    this.eventos.publicar(evento);
  }

  // ------------------------------------------------------------------ HTTP

  private autenticado(pedido: IncomingMessage): boolean {
    const recebido = pedido.headers[CABECALHO_TOKEN_LIGACOES_WA];
    if (typeof recebido !== 'string') return false;
    const a = Buffer.from(recebido);
    const b = Buffer.from(this.o.token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private responder(resposta: ServerResponse, r: Resposta): void {
    if (resposta.headersSent) return;
    resposta.writeHead(r.status, {
      'content-type': 'application/json; charset=utf-8',
    });
    resposta.end(JSON.stringify(r.corpo));
  }

  private async corpo(
    pedido: IncomingMessage,
  ): Promise<Record<string, unknown>> {
    const partes: Buffer[] = [];
    let total = 0;
    for await (const parte of pedido) {
      total += (parte as Buffer).length;
      if (total > 64 * 1024) throw new Error('corpo grande demais');
      partes.push(parte as Buffer);
    }
    const texto = Buffer.concat(partes).toString('utf8');
    if (!texto) return {};
    try {
      const dados: unknown = JSON.parse(texto);
      return dados && typeof dados === 'object'
        ? (dados as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  private async rotear(
    pedido: IncomingMessage,
    resposta: ServerResponse,
  ): Promise<void> {
    const metodo = pedido.method ?? 'GET';
    const caminho = (pedido.url ?? '/').split('?')[0] ?? '/';
    if (metodo === 'GET' && caminho === '/saude') {
      return this.responder(resposta, {
        status: 200,
        corpo: {
          status: 'ok',
          motor: 'whatsapp-web',
          numeros: this.numeros.size,
          ligacoes: this.chamadas.size,
          eventosPendentes: this.eventos.pendentes,
        },
      });
    }
    if (!this.autenticado(pedido)) {
      return this.responder(resposta, {
        status: 401,
        corpo: {
          codigo: 'token_invalido',
          mensagem: 'Token interno ausente ou inválido.',
        },
      });
    }
    let partes: string[];
    try {
      partes = caminho.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      return this.responder(resposta, naoEncontrada());
    }
    const corpo = metodo === 'GET' ? {} : await this.corpo(pedido);
    const [a, b, c] = partes;
    if (a === 'numeros' && b && partes.length <= 3) {
      if (!ID_VALIDO.test(b)) {
        return this.responder(resposta, {
          status: 400,
          corpo: {
            codigo: 'numero_invalido',
            mensagem: 'Identificador de número inválido.',
          },
        });
      }
      if (metodo === 'POST' && c === 'parear') {
        return this.responder(resposta, await this.parear(b));
      }
      if (metodo === 'GET' && c === 'estado') {
        return this.responder(resposta, { status: 200, corpo: this.estado(b) });
      }
      if (metodo === 'DELETE' && !c) {
        await this.remover(b);
        return this.responder(resposta, { status: 200, corpo: this.estado(b) });
      }
    }
    if (a === 'ligacoes' && metodo === 'POST' && !b) {
      const numeroId = texto(corpo.numeroId);
      const telefone = (texto(corpo.telefone) ?? '').replace(/\D/g, '');
      if (!numeroId || telefone.length < 8) {
        return this.responder(resposta, {
          status: 400,
          corpo: {
            codigo: 'corpo_invalido',
            mensagem: 'Informe numeroId e telefone.',
          },
        });
      }
      return this.responder(
        resposta,
        await this.ligar(
          numeroId,
          telefone,
          texto(corpo.ligacaoId) ?? undefined,
        ),
      );
    }
    if (
      a === 'ligacoes' &&
      b &&
      metodo === 'POST' &&
      (c === 'atender' || c === 'recusar' || c === 'desligar') &&
      partes.length === 3
    ) {
      return this.responder(resposta, await this.agir(b, c));
    }
    this.responder(resposta, naoEncontrada());
  }

  // ------------------------------------------------------------------ números

  private criarNumero(id: string, pareado: boolean): Numero {
    const perfil = this.pastaDoNumero(id);
    const n: Numero = {
      id,
      estado: pareado ? 'PAREANDO' : 'DESCONECTADO',
      telefone: null,
      qr: null,
      qrExpiraEm: null,
      motivo: null,
      pareado,
      pareandoDesde: this.agora(),
      ligando: null,
      ignoradas: new Set(),
      removendo: false,
      sessao: undefined as unknown as SessaoDoNumero,
    };
    n.sessao = new SessaoDoNumero({
      numeroId: id,
      chrome: {
        executavel: this.o.chrome.executavel,
        sandbox: this.o.chrome.sandbox,
        perfil,
      },
      abrirNavegador: async (opcoes) => {
        await mkdir(perfil, { recursive: true });
        return this.abrirNavegador(opcoes);
      },
      log: (t) => this.log(`número ${id}: ${t}`),
      esperasDeReaberturaMs: this.o.esperasDeReaberturaMs,
      ouvintes: {
        aoFoto: (foto) => this.aoFoto(n, foto),
        aoAudio: (carga) => this.aoAudio(n, carga),
        aoCair: () => this.aoCair(n),
      },
    });
    this.numeros.set(id, n);
    return n;
  }

  private pastaDoNumero(id: string): string {
    return join(this.o.dados, 'numeros', id);
  }

  estado(numeroId: string): EstadoDoAparelho {
    const n = this.numeros.get(numeroId);
    if (!n) return { numeroId, estado: 'DESCONECTADO' };
    const qrVale =
      n.estado === 'PAREANDO' &&
      n.qr &&
      n.qrExpiraEm &&
      n.qrExpiraEm.getTime() > this.agora();
    return {
      numeroId,
      estado: n.estado,
      ...(qrVale ? { qr: n.qr, qrExpiraEm: n.qrExpiraEm?.toISOString() } : {}),
      ...(n.telefone ? { telefone: n.telefone } : {}),
      ...(n.motivo && n.estado === 'DESCONECTADO' ? { motivo: n.motivo } : {}),
    };
  }

  private async parear(numeroId: string): Promise<Resposta> {
    let n = this.numeros.get(numeroId);
    if (n && n.estado === 'CONECTADO')
      return { status: 200, corpo: this.estado(numeroId) };
    if (!n) {
      const limite = this.o.maximoDeNumeros ?? 5;
      if (this.numeros.size >= limite) {
        return {
          status: 409,
          corpo: {
            codigo: 'limite_de_numeros',
            mensagem: `O serviço de ligações já atende ${limite} números (LIGACOES_WA_MAXIMO_NUMEROS).`,
          },
        };
      }
      n = this.criarNumero(numeroId, false);
    }
    const numero = n;
    if (numero.estado === 'DESCONECTADO') {
      numero.estado = 'PAREANDO';
      numero.pareandoDesde = this.agora();
      numero.motivo = null;
    }
    try {
      await numero.sessao.abrir();
    } catch (erro) {
      this.numeros.delete(numeroId);
      this.log(
        `número ${numeroId}: Chrome não abriu: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
      return {
        status: 503,
        corpo: {
          codigo: 'chrome_indisponivel',
          mensagem: 'O navegador do serviço de ligações não abriu.',
        },
      };
    }
    // Espera o primeiro QR (ou a sessão já logada) por um tempo curto; o resto vai por evento.
    const prazo = this.agora() + (this.o.prazoDoQrMs ?? 10_000);
    while (
      this.agora() < prazo &&
      numero.estado === 'PAREANDO' &&
      !numero.qr &&
      this.numeros.get(numeroId) === numero
    ) {
      await esperar(200);
    }
    return { status: 200, corpo: this.estado(numeroId) };
  }

  private mudarNumero(
    n: Numero,
    estado: EstadoAparelho,
    extra: { motivo?: string; desvinculado?: boolean } = {},
  ): void {
    n.estado = estado;
    n.motivo = extra.motivo ?? null;
    if (estado !== 'PAREANDO') {
      n.qr = null;
      n.qrExpiraEm = null;
    }
    this.publicar({
      tipo: 'pareamento',
      numeroId: n.id,
      dados: {
        estado,
        ...(n.qr ? { qr: n.qr, qrExpiraEm: n.qrExpiraEm?.toISOString() } : {}),
        ...(n.telefone ? { telefone: n.telefone } : {}),
        ...extra,
      },
    });
  }

  /** Fecha o Chrome e apaga o perfil (DELETE da API, desvinculado no celular, QR não lido). */
  private async descartar(n: Numero, sair: boolean): Promise<void> {
    if (n.removendo) return;
    n.removendo = true;
    for (const c of Array.from(this.chamadas.values())) {
      if (c.numero === n) this.finalizar(c, c.maquina.encerrar(this.agora()));
    }
    if (sair && n.sessao.aberta && n.pareado) {
      await n.sessao.avaliar(EXPRESSOES.sair(), true).catch(() => undefined);
    }
    await n.sessao.fechar();
    if (this.numeros.get(n.id) === n) this.numeros.delete(n.id);
    await this.apagarPasta(n.id);
  }

  /**
   * Apaga o perfil do número. O Chrome (e os processos filhos dele) podem ainda estar soltando arquivos
   * logo depois de fechado: tenta de novo (ENOTEMPTY/EBUSY) e, se não der, só registra — uma falha aqui
   * nunca pode derrubar o serviço (os outros números continuam).
   */
  private async apagarPasta(numeroId: string): Promise<void> {
    try {
      await rm(this.pastaDoNumero(numeroId), {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 300,
      });
    } catch (erro) {
      this.log(
        `número ${numeroId}: não consegui apagar o perfil: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
    }
  }

  private async remover(numeroId: string): Promise<void> {
    const n = this.numeros.get(numeroId);
    if (!n) {
      await this.apagarPasta(numeroId);
      return;
    }
    for (const c of this.chamadas.values()) {
      const m = c.maquina;
      if (
        c.numero === n &&
        m.ativa &&
        (m.porNos === '' || m.porNos === 'atender')
      ) {
        m.porNos = 'desligar';
      }
    }
    await this.descartar(n, true);
  }

  private aoFoto(n: Numero, foto: FotoDaPagina): void {
    if (n.removendo || this.numeros.get(n.id) !== n) return;
    const agora = this.agora();
    if (foto.situacao === 'qr') {
      if (n.pareado) {
        this.log(
          `número ${n.id}: o WhatsApp Web voltou ao QR (desconectado pelo celular)`,
        );
        n.telefone = null;
        this.mudarNumero(n, 'DESCONECTADO', {
          motivo: 'O aparelho de ligações foi desconectado pelo celular.',
          desvinculado: true,
        });
        void this.descartar(n, false).catch((e: unknown) =>
          this.log(`número ${n.id}: falha ao descartar: ${String(e)}`),
        );
        return;
      }
      if (
        agora - n.pareandoDesde >
        (this.o.prazoDePareamentoMs ?? 5 * 60_000)
      ) {
        this.mudarNumero(n, 'DESCONECTADO', {
          motivo: 'O QR do aparelho de ligações não foi lido a tempo.',
        });
        void this.descartar(n, false).catch((e: unknown) =>
          this.log(`número ${n.id}: falha ao descartar: ${String(e)}`),
        );
        return;
      }
      if (foto.qr && foto.qr !== n.qr) {
        n.qr = foto.qr;
        n.qrExpiraEm = new Date(agora + VALIDADE_DO_QR_MS);
        this.mudarNumero(n, 'PAREANDO');
      }
      return;
    }
    if (foto.situacao === 'logado') {
      if (n.estado !== 'CONECTADO') {
        n.pareado = true;
        n.telefone = foto.telefone ?? n.telefone;
        this.mudarNumero(n, 'CONECTADO');
        void writeFile(
          join(this.pastaDoNumero(n.id), ARQUIVO_DO_NUMERO),
          JSON.stringify({
            numeroId: n.id,
            telefone: n.telefone,
            conectadoEm: new Date(agora).toISOString(),
          }),
        ).catch((e: unknown) =>
          this.log(
            `número ${n.id}: não gravei a marca da sessão: ${String(e)}`,
          ),
        );
      }
      this.aplicarChamadas(n, foto, agora);
    }
  }

  // ------------------------------------------------------------------ chamadas

  private chamadaPelaPagina(n: Numero, idNaPagina: string): Chamada | null {
    for (const c of this.chamadas.values()) {
      if (c.numero === n && c.maquina.idNaPagina === idNaPagina) return c;
    }
    return null;
  }

  private ativaDoNumero(n: Numero): Chamada | null {
    for (const c of this.chamadas.values()) {
      if (c.numero === n && c.maquina.ativa) return c;
    }
    return null;
  }

  private aplicarChamadas(n: Numero, foto: FotoDaPagina, agora: number): void {
    const vistas = new Set<string>();
    for (const f of foto.chamadas) {
      vistas.add(f.id);
      let c = this.chamadaPelaPagina(n, f.id);
      if (!c) {
        c = this.novaChamadaDaPagina(n, f, agora);
        if (!c) continue;
      }
      c.vistaEm = agora;
      this.aplicarFoto(c, f, agora);
    }
    for (const c of Array.from(this.chamadas.values())) {
      if (c.numero !== n || !c.maquina.ativa || !c.maquina.idNaPagina) continue;
      if (!vistas.has(c.maquina.idNaPagina) && agora - c.vistaEm > SUMIDA_MS) {
        this.log(`ligação ${c.maquina.idChamada}: sumiu da página; encerrada`);
        this.finalizar(c, c.maquina.encerrar(agora));
      }
    }
    // Página recarregada no meio da ligação: liga a captura de novo.
    const ativa = this.ativaDoNumero(n);
    if (ativa?.maquina.estado === 'em_andamento' && !foto.capturando) {
      void n.sessao.capturar(true).catch(() => undefined);
    }
  }

  private novaChamadaDaPagina(
    n: Numero,
    f: FotoDeChamada,
    agora: number,
  ): Chamada | null {
    if (f.fim || n.ignoradas.has(f.id)) return null;
    if (f.saida) {
      if (n.ligando && !n.ligando.idNaPagina) {
        n.ligando.idNaPagina = f.id;
        return this.chamadas.get(n.ligando.idChamada) ?? null;
      }
      n.ignoradas.add(f.id);
      // Só o CRM liga por este Chrome: uma feita sem dono é sobra de um `ligar` que desistiu.
      this.log(`número ${n.id}: ligação feita sem pedido do CRM; desligando`);
      void n.sessao.clicar(ROTULOS.desligar).catch(() => false);
      return null;
    }
    if (f.video || f.grupo) {
      n.ignoradas.add(f.id);
      this.log(
        `número ${n.id}: ligação recebida de ${f.video ? 'vídeo' : 'grupo'} ignorada (G8 trata)`,
      );
      return null;
    }
    if (this.ativaDoNumero(n)) {
      n.ignoradas.add(f.id);
      this.log(
        `número ${n.id}: segunda ligação recebida ignorada (uma por vez)`,
      );
      return null;
    }
    if (!f.telefone) {
      n.ignoradas.add(f.id);
      this.log(
        `[whatsapp-web] número ${n.id}: ligação recebida sem telefone do chamador (LID sem mapeamento); não vai ao CRM`,
      );
      return null;
    }
    const maquina = new MaquinaDaLigacao({
      idChamada: f.id,
      numeroId: n.id,
      direcao: 'RECEBIDA',
      telefone: f.telefone,
      agora,
    });
    maquina.idNaPagina = f.id;
    const c = this.registrar(maquina, n, agora);
    this.publicar(
      maquina.eventoRecebida(f.nome, new Date(agora).toISOString()),
    );
    return c;
  }

  private registrar(
    maquina: MaquinaDaLigacao,
    n: Numero,
    agora: number,
  ): Chamada {
    const c: Chamada = {
      maquina,
      numero: n,
      ws: null,
      saida: new SaidaDeAudio(this.agora),
      entrada: new FilaDeEntrada(),
      bomba: null,
      enviandoEntrada: false,
      vistaEm: agora,
      ultimoEstadoWs: '',
      ultimoMudo: false,
    };
    this.chamadas.set(maquina.idChamada, c);
    return c;
  }

  private aplicarFoto(c: Chamada, f: FotoDeChamada, agora: number): void {
    const antes = c.maquina.estado;
    const eventos = c.maquina.aplicar(f, agora);
    if (!c.maquina.ativa) {
      this.finalizar(c, eventos);
      return;
    }
    for (const e of eventos) this.publicar(e);
    if (antes !== 'em_andamento' && c.maquina.estado === 'em_andamento') {
      this.iniciarAudio(c);
    }
    this.atualizarWs(c);
  }

  /** Publica os eventos finais e limpa a chamada. */
  private finalizar(c: Chamada, eventos: EventoLigacoesWa[]): void {
    for (const e of eventos) this.publicar(e);
    this.pararAudio(c);
    c.ws?.texto({ tipo: 'estado', estado: 'encerrada' });
    c.ws?.fechar(1000, 'encerrada');
    c.ws = null;
    this.chamadas.delete(c.maquina.idChamada);
    if (c.numero.ligando === c.maquina) c.numero.ligando = null;
    if (!this.ativaDoNumero(c.numero) && c.numero.sessao.aberta) {
      void c.numero.sessao.capturar(false).catch(() => undefined);
    }
  }

  private aoCair(n: Numero): void {
    const agora = this.agora();
    for (const c of Array.from(this.chamadas.values())) {
      if (c.numero === n) this.finalizar(c, c.maquina.falhar(agora));
    }
  }

  private async ligar(
    numeroId: string,
    telefone: string,
    ligacaoId: string | undefined,
  ): Promise<Resposta> {
    const n = this.numeros.get(numeroId);
    if (!n || n.estado !== 'CONECTADO' || !n.sessao.aberta) {
      return {
        status: 409,
        corpo: {
          codigo: 'nao_conectado',
          mensagem: 'O aparelho de ligações deste número não está conectado.',
        },
      };
    }
    if (this.ativaDoNumero(n) || n.ligando) {
      return {
        status: 409,
        corpo: {
          codigo: 'ocupado',
          mensagem: 'Este número já está em uma ligação.',
        },
      };
    }
    const agora = this.agora();
    const maquina = new MaquinaDaLigacao({
      idChamada: `WW${randomBytes(8).toString('hex').toUpperCase()}`,
      numeroId,
      direcao: 'FEITA',
      telefone,
      ligacaoId,
      agora,
    });
    n.ligando = maquina;
    const c = this.registrar(maquina, n, agora);
    const desistir = (
      status: number,
      codigo: string,
      mensagem: string,
    ): Resposta => {
      if (n.ligando === maquina) n.ligando = null;
      this.pararAudio(c);
      this.chamadas.delete(maquina.idChamada);
      return { status, corpo: { codigo, mensagem } };
    };
    let r: { ok?: boolean; erro?: string; detalhe?: string } | undefined;
    try {
      r = await n.sessao.avaliar(EXPRESSOES.ligar(telefone), true);
    } catch (erro) {
      r = {
        erro: 'falhou',
        detalhe: erro instanceof Error ? erro.message : String(erro),
      };
    }
    if (r?.erro === 'sem_whatsapp') {
      return desistir(422, 'sem_whatsapp', 'Este telefone não tem WhatsApp.');
    }
    if (r?.erro === 'modulo_ausente') {
      // Plano B: abrir a conversa e clicar em "Ligação de voz".
      this.log(
        `[whatsapp-web] ligar pela função interna indisponível; tentando pela conversa`,
      );
      const aberta = await n.sessao
        .avaliar<{ ok?: boolean; erro?: string }>(
          EXPRESSOES.abrirConversa(telefone),
          true,
        )
        .catch(() => undefined);
      if (aberta?.erro === 'sem_whatsapp') {
        return desistir(422, 'sem_whatsapp', 'Este telefone não tem WhatsApp.');
      }
      await esperar(1500);
      const clicou = aberta?.ok
        ? await n.sessao.clicar(ROTULOS.ligacaoDeVoz).catch(() => false)
        : false;
      if (!clicou) {
        return desistir(
          422,
          'whatsapp_recusou',
          'O WhatsApp Web não iniciou a ligação.',
        );
      }
    } else if (r?.erro || !r?.ok) {
      this.log(
        `ligar: o WhatsApp Web recusou (${r?.erro ?? 'sem resposta'}${r?.detalhe ? `: ${r.detalhe}` : ''})`,
      );
      return desistir(
        422,
        'whatsapp_recusou',
        'O WhatsApp Web não iniciou a ligação.',
      );
    }
    // Espera a chamada aparecer na página (o observador liga `idNaPagina`).
    const prazo = this.agora() + (this.o.prazoDeLigarMs ?? 15_000);
    while (!maquina.idNaPagina && maquina.ativa && this.agora() < prazo) {
      await esperar(100);
    }
    if (!maquina.idNaPagina) {
      if (!maquina.ativa) {
        return desistir(
          422,
          'whatsapp_recusou',
          'A ligação terminou antes de começar.',
        );
      }
      this.log(
        `[whatsapp-web] ligar: a chamada não apareceu no modelo interno em ${this.o.prazoDeLigarMs ?? 15_000} ms`,
      );
      return desistir(
        422,
        'whatsapp_recusou',
        'O WhatsApp Web não iniciou a ligação.',
      );
    }
    if (n.ligando === maquina) n.ligando = null;
    return { status: 201, corpo: { idChamada: maquina.idChamada, telefone } };
  }

  private async agir(
    idChamada: string,
    acao: AcaoLigacoesWa,
  ): Promise<Resposta> {
    const c = this.chamadas.get(idChamada);
    if (!c || !c.maquina.ativa) {
      return {
        status: 404,
        corpo: {
          codigo: 'ligacao_desconhecida',
          mensagem: 'Ligação não encontrada.',
        },
      };
    }
    const m = c.maquina;
    const recusou = (mensagem: string): Resposta => ({
      status: 409,
      corpo: { codigo: 'whatsapp_recusou', mensagem },
    });
    if (acao === 'atender') {
      if (m.direcao !== 'RECEBIDA') return recusou('Só a recebida é atendida.');
      if (m.estado === 'em_andamento')
        return { status: 200, corpo: { ok: true } };
      if (m.estado !== 'tocando') return recusou('A ligação não está tocando.');
      m.porNos = 'atender';
      const clicou = await c.numero.sessao
        .clicar(ROTULOS.aceitar)
        .catch(() => false);
      if (!clicou) {
        m.porNos = '';
        return recusou('O botão de atender não apareceu no WhatsApp Web.');
      }
      const prazo = this.agora() + (this.o.prazoDeAtenderMs ?? 8000);
      while (m.ativa && m.estado === 'tocando' && this.agora() < prazo) {
        await esperar(100);
      }
      // o estado muda por fora (fotos da página) durante a espera
      const depois = m.estado as EstadoDaLigacao;
      if (!m.ativa) return recusou('A ligação terminou antes de ser atendida.');
      if (depois === 'no_celular')
        return recusou('A ligação foi atendida no celular.');
      if (depois === 'tocando') {
        this.log(
          `ligação ${idChamada}: cliquei em atender e ela ainda não conectou`,
        );
      }
      return { status: 200, corpo: { ok: true } };
    }
    const porNosAntes = m.porNos;
    if (m.porNos === '' || m.porNos === 'atender') m.porNos = acao;
    const ordem =
      acao === 'recusar' && m.estado === 'tocando'
        ? [ROTULOS.recusar, ROTULOS.desligar]
        : [ROTULOS.desligar, ROTULOS.recusar];
    for (const rotulos of ordem) {
      const clicou = await c.numero.sessao.clicar(rotulos).catch(() => false);
      if (clicou) return { status: 200, corpo: { ok: true } };
    }
    if (!m.ativa) return { status: 200, corpo: { ok: true } };
    if (m.estado === 'no_celular') {
      // Atendida no celular: o CRM não controla mais; só para de acompanhar.
      this.finalizar(c, m.encerrar(this.agora()));
      return { status: 200, corpo: { ok: true } };
    }
    m.porNos = porNosAntes;
    return recusou('O botão de encerrar não apareceu no WhatsApp Web.');
  }

  // ------------------------------------------------------------------ áudio

  private aoAudio(n: Numero, carga: string): void {
    const c = this.ativaDoNumero(n);
    if (!c || c.maquina.estado !== 'em_andamento' || !c.ws) return;
    const lido = lerAudioDaPagina(carga);
    if (!lido) return;
    for (const q of c.saida.receber(lido.contexto, lido.taxa, lido.pcm)) {
      c.ws.enviar(OPCODE.binario, q);
    }
  }

  private iniciarAudio(c: Chamada): void {
    void c.numero.sessao
      .capturar(true)
      .catch((e: unknown) =>
        this.log(
          `ligação ${c.maquina.idChamada}: não liguei a captura: ${String(e)}`,
        ),
      );
    if (c.bomba) return;
    c.bomba = setInterval(() => {
      if (c.enviandoEntrada || c.entrada.tamanho === 0) return;
      const lote = c.entrada.tirar(LOTE_DE_ENTRADA_BYTES);
      c.enviandoEntrada = true;
      c.numero.sessao
        .entrada(lote)
        .catch(() => undefined)
        .finally(() => {
          c.enviandoEntrada = false;
        });
    }, INTERVALO_DE_ENTRADA_MS);
  }

  private pararAudio(c: Chamada): void {
    if (c.bomba) clearInterval(c.bomba);
    c.bomba = null;
    c.entrada.limpar();
    c.saida.limpar();
  }

  private atualizarWs(c: Chamada): void {
    if (!c.ws) return;
    const estado = c.maquina.estadoDoAudio;
    if (estado !== c.ultimoEstadoWs) {
      c.ultimoEstadoWs = estado;
      c.ws.texto({ tipo: 'estado', estado });
    }
    if (c.maquina.clienteMudo !== c.ultimoMudo) {
      c.ultimoMudo = c.maquina.clienteMudo;
      c.ws.texto({ tipo: 'cliente_mudo', mudo: c.ultimoMudo });
    }
  }

  private aoUpgrade(
    pedido: IncomingMessage,
    socket: Duplex,
    cabeca: Buffer,
  ): void {
    const partes =
      (pedido.url ?? '').split('?')[0]?.split('/').filter(Boolean) ?? [];
    const recusar = (status: number): void => {
      socket.end(
        `HTTP/1.1 ${status} Recusado\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
    };
    if (!this.autenticado(pedido)) return recusar(401);
    if (
      partes[0] !== 'ligacoes' ||
      partes[2] !== 'audio' ||
      !partes[1] ||
      partes.length !== 3
    ) {
      return recusar(404);
    }
    let id: string;
    try {
      id = decodeURIComponent(partes[1]);
    } catch {
      return recusar(404);
    }
    const c = this.chamadas.get(id);
    if (!c || !c.maquina.ativa) return recusar(404);
    if (!ConexaoWs.aceitar(pedido, socket)) return recusar(400);
    if (cabeca.length > 0) socket.unshift(cabeca);
    const anterior = c.ws;
    const ws: ConexaoWs = new ConexaoWs(
      socket,
      (q) => {
        if (q.opcode === OPCODE.binario) {
          if (c.maquina.estado === 'em_andamento') c.entrada.empurrar(q.dados);
        } else if (q.opcode === OPCODE.texto) {
          try {
            if (
              (JSON.parse(q.dados.toString('utf8')) as { tipo?: string })
                .tipo === 'ping'
            ) {
              ws.texto({ tipo: 'pong' });
            }
          } catch {
            /* texto inválido: ignorado */
          }
        }
      },
      () => {
        if (c.ws === ws) c.ws = null;
      },
    );
    c.ws = ws;
    anterior?.fechar(4000, 'substituida');
    c.ultimoEstadoWs = c.maquina.estadoDoAudio;
    ws.texto({ tipo: 'estado', estado: c.ultimoEstadoWs });
    c.ultimoMudo = c.maquina.clienteMudo;
    if (c.ultimoMudo) ws.texto({ tipo: 'cliente_mudo', mudo: true });
  }
}

function naoEncontrada(): Resposta {
  return {
    status: 404,
    corpo: { codigo: 'rota_desconhecida', mensagem: 'Rota desconhecida.' },
  };
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor.trim() : null;
}
