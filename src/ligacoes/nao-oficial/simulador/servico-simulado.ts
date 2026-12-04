import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type {
  EstadoAparelho,
  EventoLigacoesWa,
  FimLigacoesWa,
} from '../contrato-ligacoes-wa';
import { FilaDeEventosLigacoesWa } from '../comum/fila-de-eventos';
import { ConexaoWs, OPCODE } from './websocket-minimo';

/**
 * Serviço de ligações do WhatsApp não oficial **simulado** (G14, R13.31): cumpre o contrato HTTP/WS
 * de `contrato-ligacoes-wa.ts` sem falar com o WhatsApp. Usado pelos testes e2e e pelo ambiente dos
 * agentes (`node dist/ligacoes/nao-oficial/simulador/main.js`). Nunca use com número real.
 *
 * - Parear: QR falso que renova a cada 20 s; conecta sozinho depois de `esperaPareamentoMs`
 *   (0 = só por `POST /simulador/numeros/:id/ler-qr`).
 * - Ligar: telefone terminado em 0000 = sem WhatsApp (422); 1111 = o cliente recusa; 2222 = não atende;
 *   os outros tocam e o cliente atende depois de `atenderMs` (0 = só por `.../cliente-atende`).
 * - Áudio: eco do microfone; sem fala, um tom baixo de 440 Hz em quadros de 20 ms.
 * - Rotas do simulador (com o token): `POST /simulador/receber {numeroId, telefone, nome?}`,
 *   `POST /simulador/numeros/:id/ler-qr|desvincular`,
 *   `POST /simulador/ligacoes/:id/cliente-atende|cliente-desliga|cliente-recusa|atender-no-celular|falha-midia`,
 *   `POST /simulador/ligacoes/:id/cliente-mudo {mudo}`.
 */
export interface OpcoesDoSimulado {
  token: string;
  /** Base da API (`http://host:porta`) para os eventos; pode ser definida depois (`definirUrlApi`). */
  urlApi?: string;
  esperaPareamentoMs?: number;
  atenderMs?: number;
  /** Esperas entre as tentativas de entregar um evento. */
  esperasMs?: number[];
  log?: (texto: string) => void;
}

interface Numero {
  id: string;
  estado: EstadoAparelho;
  telefone: string | null;
  qr: string | null;
  qrExpiraEm: Date | null;
  pareado: boolean;
  temporizadores: NodeJS.Timeout[];
}

interface Chamada {
  id: string;
  numeroId: string;
  direcao: 'RECEBIDA' | 'FEITA';
  telefone: string;
  ligacaoId?: string;
  estado:
    | 'tocando'
    | 'chamando'
    | 'tocando_no_cliente'
    | 'em_andamento'
    | 'no_celular';
  atendidaEm: number | null;
  porNos: '' | 'recusar' | 'desligar';
  ws: ConexaoWs | null;
  ultimoMicrofone: number;
  tom: NodeJS.Timeout | null;
  fase: number;
  temporizadores: NodeJS.Timeout[];
}

const VALIDADE_DO_QR_MS = 20_000;
const AMOSTRAS_20MS = 320;

export class ServicoLigacoesWaSimulado {
  private servidor: Server | null = null;
  private readonly numeros = new Map<string, Numero>();
  private readonly chamadas = new Map<string, Chamada>();
  private readonly eventos: FilaDeEventosLigacoesWa;

  constructor(private readonly opcoes: OpcoesDoSimulado) {
    this.eventos = new FilaDeEventosLigacoesWa({
      token: opcoes.token,
      urlApi: opcoes.urlApi ?? null,
      esperasMs: opcoes.esperasMs,
      log: (texto) => this.log(texto),
    });
  }

  /** Eventos entregues (para os testes). */
  get entregues(): EventoLigacoesWa[] {
    return this.eventos.entregues;
  }

  definirUrlApi(url: string): void {
    this.eventos.definirUrlApi(url);
  }

  async iniciar(porta = 0, host = '127.0.0.1'): Promise<string> {
    this.servidor = createServer((pedido, resposta) => {
      this.rotear(pedido, resposta).catch((erro: unknown) => {
        this.log(
          `erro: ${erro instanceof Error ? erro.message : String(erro)}`,
        );
        this.responder(resposta, 500, {
          mensagem: 'Erro interno do simulador.',
        });
      });
    });
    this.servidor.on('upgrade', (pedido, socket, cabeca) =>
      this.aoUpgrade(pedido, socket, cabeca),
    );
    await new Promise<void>((resolver) =>
      this.servidor?.listen(porta, host, resolver),
    );
    const endereco = this.servidor.address() as AddressInfo;
    return `http://${host}:${endereco.port}`;
  }

  async fechar(): Promise<void> {
    for (const c of this.chamadas.values()) this.limparChamada(c);
    for (const n of this.numeros.values())
      n.temporizadores.forEach(clearTimeout);
    this.chamadas.clear();
    this.numeros.clear();
    this.eventos.limpar();
    await new Promise<void>((resolver) => {
      if (!this.servidor) return resolver();
      this.servidor.closeAllConnections();
      this.servidor.close(() => resolver());
    });
  }

  /** Espera a fila de eventos esvaziar (testes). */
  async aguardarEventos(): Promise<void> {
    await this.eventos.aguardar();
  }

  /** Esquece números e chamadas (entre testes), sem fechar o servidor. */
  limpar(): void {
    for (const c of this.chamadas.values()) this.limparChamada(c);
    for (const n of this.numeros.values())
      n.temporizadores.forEach(clearTimeout);
    this.chamadas.clear();
    this.numeros.clear();
    this.eventos.limpar();
  }

  // ---------------------------------------------------------------- HTTP

  private log(texto: string): void {
    this.opcoes.log?.(`[ligacoes-wa simulado] ${texto}`);
  }

  private responder(
    resposta: ServerResponse,
    status: number,
    corpo: unknown,
  ): void {
    if (resposta.headersSent) return;
    resposta.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
    });
    resposta.end(JSON.stringify(corpo));
  }

  private autenticado(pedido: IncomingMessage): boolean {
    return pedido.headers['x-token-interno'] === this.opcoes.token;
  }

  private async corpo(
    pedido: IncomingMessage,
  ): Promise<Record<string, unknown>> {
    const partes: Buffer[] = [];
    for await (const parte of pedido) partes.push(parte as Buffer);
    const texto = Buffer.concat(partes).toString('utf8');
    if (!texto) return {};
    const dados: unknown = JSON.parse(texto);
    return dados && typeof dados === 'object'
      ? (dados as Record<string, unknown>)
      : {};
  }

  private async rotear(
    pedido: IncomingMessage,
    resposta: ServerResponse,
  ): Promise<void> {
    const metodo = pedido.method ?? 'GET';
    const caminho = (pedido.url ?? '/').split('?')[0] ?? '/';
    if (metodo === 'GET' && caminho === '/saude') {
      return this.responder(resposta, 200, { status: 'ok', simulado: true });
    }
    if (!this.autenticado(pedido)) {
      return this.responder(resposta, 401, {
        codigo: 'token_invalido',
        mensagem: 'Token interno ausente ou inválido.',
      });
    }
    const partes = caminho.split('/').filter(Boolean).map(decodeURIComponent);
    const corpo = metodo === 'GET' ? {} : await this.corpo(pedido);
    const [a, b, c, d] = partes;

    if (a === 'numeros' && b) {
      if (metodo === 'POST' && c === 'parear') {
        return this.responder(
          resposta,
          200,
          this.parear(b, texto(corpo.telefone)),
        );
      }
      if (metodo === 'GET' && c === 'estado') {
        return this.responder(resposta, 200, this.estado(b));
      }
      if (metodo === 'DELETE' && !c) {
        this.remover(b);
        return this.responder(resposta, 200, this.estado(b));
      }
    }
    if (a === 'ligacoes' && metodo === 'POST' && !b) {
      const numeroId = texto(corpo.numeroId);
      const telefone = (texto(corpo.telefone) ?? '').replace(/\D/g, '');
      if (!numeroId || !telefone) {
        return this.responder(resposta, 400, {
          codigo: 'corpo_invalido',
          mensagem: 'Informe numeroId e telefone.',
        });
      }
      const r = this.ligar(
        numeroId,
        telefone,
        texto(corpo.ligacaoId) ?? undefined,
      );
      if ('erro' in r) {
        return this.responder(resposta, r.erro === 'sem_whatsapp' ? 422 : 409, {
          codigo: r.erro,
          mensagem:
            r.erro === 'sem_whatsapp'
              ? 'Este telefone não tem WhatsApp.'
              : 'O aparelho de ligações deste número não está conectado.',
        });
      }
      return this.responder(resposta, 201, r);
    }
    if (
      a === 'ligacoes' &&
      b &&
      metodo === 'POST' &&
      (c === 'atender' || c === 'recusar' || c === 'desligar')
    ) {
      const chamada = this.chamadas.get(b);
      if (!chamada) {
        return this.responder(resposta, 404, {
          codigo: 'ligacao_desconhecida',
          mensagem: 'Ligação não encontrada.',
        });
      }
      const erro = this.agir(chamada, c);
      return erro
        ? this.responder(resposta, 409, {
            codigo: 'whatsapp_recusou',
            mensagem: erro,
          })
        : this.responder(resposta, 200, { ok: true });
    }
    if (a === 'simulador') {
      return this.simulador(resposta, b, c, d, corpo);
    }
    this.responder(resposta, 404, { mensagem: 'Rota desconhecida.' });
  }

  private simulador(
    resposta: ServerResponse,
    b: string | undefined,
    c: string | undefined,
    d: string | undefined,
    corpo: Record<string, unknown>,
  ): void {
    if (b === 'receber') {
      const numeroId = texto(corpo.numeroId);
      const telefone = (texto(corpo.telefone) ?? '').replace(/\D/g, '');
      if (!numeroId || !telefone) {
        return this.responder(resposta, 400, {
          mensagem: 'Informe numeroId e telefone.',
        });
      }
      const id = this.receber(numeroId, telefone, texto(corpo.nome));
      return id
        ? this.responder(resposta, 201, { idChamada: id })
        : this.responder(resposta, 409, {
            codigo: 'nao_conectado',
            mensagem: 'O aparelho de ligações deste número não está conectado.',
          });
    }
    if (b === 'numeros' && c) {
      const numero = this.numeros.get(c);
      if (!numero)
        return this.responder(resposta, 404, {
          mensagem: 'Número desconhecido.',
        });
      if (d === 'ler-qr') this.concluirPareamento(numero);
      else if (d === 'desvincular') {
        numero.pareado = false;
        numero.telefone = null;
        this.mudarNumero(numero, 'DESCONECTADO', {
          motivo: 'O aparelho de ligações foi desconectado pelo celular.',
          desvinculado: true,
        });
      } else
        return this.responder(resposta, 404, {
          mensagem: 'Rota desconhecida.',
        });
      return this.responder(resposta, 200, { ok: true });
    }
    if (b === 'ligacoes' && c) {
      const chamada = this.chamadas.get(c);
      if (!chamada)
        return this.responder(resposta, 404, {
          mensagem: 'Ligação simulada não encontrada.',
        });
      switch (d) {
        case 'cliente-atende':
          this.clienteAtende(chamada);
          break;
        case 'cliente-desliga':
          this.terminar(chamada, 'peer_terminate');
          break;
        case 'cliente-recusa':
          this.terminar(chamada, 'rejected');
          break;
        case 'atender-no-celular':
          if (chamada.direcao === 'RECEBIDA' && chamada.estado === 'tocando') {
            chamada.estado = 'no_celular';
            chamada.atendidaEm = Date.now();
            this.publicar({
              tipo: 'ligacao.atendida',
              numeroId: chamada.numeroId,
              idChamada: chamada.id,
              dados: { por: 'celular' },
            });
          }
          break;
        case 'falha-midia':
          this.publicar({
            tipo: 'ligacao.falha_midia',
            numeroId: chamada.numeroId,
            idChamada: chamada.id,
            ligacaoId: chamada.ligacaoId,
            dados: { erro: 'simulada' },
          });
          this.terminar(chamada, 'falha_de_midia');
          break;
        case 'cliente-mudo':
          chamada.ws?.texto({
            tipo: 'cliente_mudo',
            mudo: corpo.mudo === true,
          });
          break;
        default:
          return this.responder(resposta, 404, {
            mensagem: 'Rota desconhecida.',
          });
      }
      return this.responder(resposta, 200, { ok: true });
    }
    this.responder(resposta, 404, { mensagem: 'Rota desconhecida.' });
  }

  // ---------------------------------------------------------------- números

  private estado(numeroId: string) {
    const n = this.numeros.get(numeroId);
    if (!n) return { numeroId, estado: 'DESCONECTADO' as EstadoAparelho };
    const qrVale =
      n.estado === 'PAREANDO' &&
      n.qr &&
      n.qrExpiraEm &&
      n.qrExpiraEm.getTime() > Date.now();
    return {
      numeroId,
      estado: n.estado,
      ...(qrVale ? { qr: n.qr, qrExpiraEm: n.qrExpiraEm?.toISOString() } : {}),
      ...(n.telefone ? { telefone: n.telefone } : {}),
    };
  }

  private parear(numeroId: string, telefone: string | null) {
    let n = this.numeros.get(numeroId);
    if (n && n.estado !== 'DESCONECTADO') return this.estado(numeroId);
    if (!n) {
      n = {
        id: numeroId,
        estado: 'DESCONECTADO',
        telefone: null,
        qr: null,
        qrExpiraEm: null,
        pareado: false,
        temporizadores: [],
      };
      this.numeros.set(numeroId, n);
    }
    const numero = n;
    numero.telefone = numero.telefone ?? telefone ?? '5511900000000';
    if (numero.pareado) {
      numero.temporizadores.push(
        setTimeout(() => this.concluirPareamento(numero), 50),
      );
      numero.estado = 'PAREANDO';
      return this.estado(numeroId);
    }
    let serie = 1;
    const novoQr = () => {
      numero.qr = `SIMULADO-QR:${numeroId}:${serie++}`;
      numero.qrExpiraEm = new Date(Date.now() + VALIDADE_DO_QR_MS);
      this.mudarNumero(numero, 'PAREANDO');
    };
    novoQr();
    numero.temporizadores.push(setInterval(novoQr, VALIDADE_DO_QR_MS - 2000));
    const espera = this.opcoes.esperaPareamentoMs ?? 5000;
    if (espera > 0) {
      numero.temporizadores.push(
        setTimeout(() => this.concluirPareamento(numero), espera),
      );
    }
    return this.estado(numeroId);
  }

  private concluirPareamento(n: Numero): void {
    n.temporizadores.forEach((t) => clearTimeout(t));
    n.temporizadores = [];
    if (n.estado === 'CONECTADO') return;
    n.pareado = true;
    n.qr = null;
    n.qrExpiraEm = null;
    this.mudarNumero(n, 'CONECTADO');
  }

  private mudarNumero(
    n: Numero,
    estado: EstadoAparelho,
    extra: { motivo?: string; desvinculado?: boolean } = {},
  ): void {
    n.estado = estado;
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

  private remover(numeroId: string): void {
    const n = this.numeros.get(numeroId);
    // cópia: agir() tira a chamada do mapa
    for (const c of Array.from(this.chamadas.values())) {
      if (c.numeroId === numeroId) this.agir(c, 'desligar');
    }
    n?.temporizadores.forEach((t) => clearTimeout(t));
    this.numeros.delete(numeroId);
  }

  // ---------------------------------------------------------------- chamadas

  private novaChamada(
    numeroId: string,
    direcao: Chamada['direcao'],
    telefone: string,
    ligacaoId?: string,
  ): Chamada {
    const c: Chamada = {
      id: `SIM${randomBytes(8).toString('hex').toUpperCase()}`,
      numeroId,
      direcao,
      telefone,
      ligacaoId,
      estado: direcao === 'RECEBIDA' ? 'tocando' : 'chamando',
      atendidaEm: null,
      porNos: '',
      ws: null,
      ultimoMicrofone: 0,
      tom: null,
      fase: 0,
      temporizadores: [],
    };
    this.chamadas.set(c.id, c);
    return c;
  }

  private receber(
    numeroId: string,
    telefone: string,
    nome: string | null,
  ): string | null {
    if (this.numeros.get(numeroId)?.estado !== 'CONECTADO') return null;
    const c = this.novaChamada(numeroId, 'RECEBIDA', telefone);
    this.publicar({
      tipo: 'ligacao.recebida',
      numeroId,
      idChamada: c.id,
      dados: {
        telefone,
        ...(nome ? { nome } : {}),
        ocorridaEm: new Date().toISOString(),
      },
    });
    return c.id;
  }

  private ligar(
    numeroId: string,
    telefone: string,
    ligacaoId?: string,
  ):
    | { idChamada: string; telefone: string }
    | { erro: 'nao_conectado' | 'sem_whatsapp' } {
    if (this.numeros.get(numeroId)?.estado !== 'CONECTADO')
      return { erro: 'nao_conectado' };
    if (telefone.endsWith('0000')) return { erro: 'sem_whatsapp' };
    const c = this.novaChamada(numeroId, 'FEITA', telefone, ligacaoId);
    c.temporizadores.push(
      setTimeout(() => {
        if (!this.chamadas.has(c.id)) return;
        c.estado = 'tocando_no_cliente';
        this.publicar({
          tipo: 'ligacao.tocando_no_cliente',
          numeroId,
          idChamada: c.id,
          ligacaoId,
          dados: {},
        });
        this.enviarEstado(c);
        if (telefone.endsWith('1111')) {
          c.temporizadores.push(
            setTimeout(() => this.terminar(c, 'rejected'), 800),
          );
        } else if (
          !telefone.endsWith('2222') &&
          (this.opcoes.atenderMs ?? 2000) > 0
        ) {
          c.temporizadores.push(
            setTimeout(
              () => this.clienteAtende(c),
              this.opcoes.atenderMs ?? 2000,
            ),
          );
        }
      }, 300),
    );
    return { idChamada: c.id, telefone };
  }

  private clienteAtende(c: Chamada): void {
    if (
      c.direcao !== 'FEITA' ||
      c.estado === 'em_andamento' ||
      !this.chamadas.has(c.id)
    )
      return;
    c.estado = 'em_andamento';
    c.atendidaEm = Date.now();
    this.publicar({
      tipo: 'ligacao.atendida',
      numeroId: c.numeroId,
      idChamada: c.id,
      ligacaoId: c.ligacaoId,
      dados: { por: 'cliente' },
    });
    this.enviarEstado(c);
  }

  private agir(
    c: Chamada,
    acao: 'atender' | 'recusar' | 'desligar',
  ): string | null {
    if (acao === 'atender') {
      if (c.direcao !== 'RECEBIDA') return 'Só a recebida é atendida.';
      if (c.estado === 'em_andamento') return null;
      if (c.estado !== 'tocando') return 'A ligação não está tocando.';
      c.estado = 'em_andamento';
      c.atendidaEm = Date.now();
      this.publicar({
        tipo: 'ligacao.atendida',
        numeroId: c.numeroId,
        idChamada: c.id,
        dados: { por: 'crm' },
      });
      this.enviarEstado(c);
      return null;
    }
    c.porNos = c.porNos || acao;
    this.terminar(c, acao === 'recusar' ? 'rejected' : 'hangup');
    return null;
  }

  private terminar(c: Chamada, motivoOriginal: string): void {
    if (!this.chamadas.delete(c.id)) return;
    const atendida = c.atendidaEm !== null;
    const motivo = classificarFim(
      c.direcao,
      atendida,
      c.porNos,
      motivoOriginal,
    );
    c.ws?.texto({ tipo: 'estado', estado: 'encerrada' });
    c.ws?.fechar(1000, 'encerrada');
    this.limparChamada(c);
    this.publicar({
      tipo: 'ligacao.encerrada',
      numeroId: c.numeroId,
      idChamada: c.id,
      ligacaoId: c.ligacaoId,
      dados: {
        motivo,
        motivoOriginal,
        atendida,
        duracaoSegundos: atendida
          ? Math.round((Date.now() - (c.atendidaEm ?? Date.now())) / 1000)
          : 0,
        noCelular: c.estado === 'no_celular',
      },
    });
  }

  private limparChamada(c: Chamada): void {
    c.temporizadores.forEach((t) => clearTimeout(t));
    if (c.tom) clearInterval(c.tom);
    c.tom = null;
  }

  // ---------------------------------------------------------------- áudio (WebSocket)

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
    if (partes[0] !== 'ligacoes' || partes[2] !== 'audio' || !partes[1])
      return recusar(404);
    const c = this.chamadas.get(decodeURIComponent(partes[1]));
    if (!c) return recusar(404);
    if (!ConexaoWs.aceitar(pedido, socket)) return recusar(400);
    if (cabeca.length > 0) socket.unshift(cabeca);
    const anterior = c.ws;
    const ws: ConexaoWs = new ConexaoWs(
      socket,
      (q) => {
        if (q.opcode === OPCODE.binario) {
          c.ultimoMicrofone = Date.now();
          if (c.estado === 'em_andamento') {
            for (let i = 0; i < q.dados.length; i += AMOSTRAS_20MS * 2) {
              ws.enviar(
                OPCODE.binario,
                q.dados.subarray(i, i + AMOSTRAS_20MS * 2),
              );
            }
          }
        } else if (q.opcode === OPCODE.texto) {
          try {
            if (
              (JSON.parse(q.dados.toString('utf8')) as { tipo?: string })
                .tipo === 'ping'
            )
              ws.texto({ tipo: 'pong' });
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
    this.enviarEstado(c);
    if (!c.tom) {
      c.tom = setInterval(() => {
        if (
          c.estado !== 'em_andamento' ||
          !c.ws ||
          Date.now() - c.ultimoMicrofone < 300
        )
          return;
        const pcm = Buffer.alloc(AMOSTRAS_20MS * 2);
        for (let i = 0; i < AMOSTRAS_20MS; i++) {
          pcm.writeInt16LE(Math.round(3000 * Math.sin(c.fase)), i * 2);
          c.fase += (2 * Math.PI * 440) / 16000;
        }
        c.fase %= 2 * Math.PI;
        c.ws.enviar(OPCODE.binario, pcm);
      }, 20);
    }
  }

  private enviarEstado(c: Chamada): void {
    c.ws?.texto({
      tipo: 'estado',
      estado: c.estado === 'em_andamento' ? 'em_andamento' : 'aguardando',
    });
  }

  // ---------------------------------------------------------------- eventos

  private publicar(evento: EventoLigacoesWa): void {
    this.eventos.publicar(evento);
  }
}

/** O mesmo código de fim do serviço real (ver `FimLigacoesWa`). */
export function classificarFim(
  direcao: 'RECEBIDA' | 'FEITA',
  atendida: boolean,
  porNos: '' | 'recusar' | 'desligar',
  motivo: string,
): FimLigacoesWa {
  if (porNos === 'recusar') return 'recusada_pelo_crm';
  if (porNos === 'desligar') return 'encerrada_pelo_atendente';
  if (motivo.startsWith('server:') || motivo === 'falha_de_midia')
    return 'falha';
  if (motivo === 'rejected')
    return direcao === 'FEITA'
      ? 'recusada_pelo_cliente'
      : 'recusada_no_celular';
  if (!atendida && direcao === 'FEITA' && motivo.includes('timeout'))
    return 'sem_resposta';
  return 'encerrada_pelo_cliente';
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}
