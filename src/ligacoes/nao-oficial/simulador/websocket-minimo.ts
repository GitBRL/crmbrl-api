import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * WebSocket mínimo (RFC 6455) só para o serviço de ligações **simulado** e os testes: quadros
 * inteiros (sem fragmentação), sem extensões. Evita dependência nova (o `ws` do Socket.IO não é
 * dependência declarada da API).
 */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = {
  texto: 0x1,
  binario: 0x2,
  fechar: 0x8,
  ping: 0x9,
  pong: 0xa,
} as const;

export function aceiteDaChave(chave: string): string {
  return createHash('sha1')
    .update(chave + GUID)
    .digest('base64');
}

/** Monta um quadro (mascarado quando é o cliente que manda). */
export function quadro(
  opcode: number,
  dados: Buffer,
  mascarar = false,
): Buffer {
  const tamanho = dados.length;
  const extra = tamanho < 126 ? 0 : tamanho < 65536 ? 2 : 8;
  const cabeca = Buffer.alloc(2 + extra + (mascarar ? 4 : 0));
  cabeca[0] = 0x80 | opcode;
  const marca = mascarar ? 0x80 : 0;
  if (tamanho < 126) {
    cabeca[1] = marca | tamanho;
  } else if (tamanho < 65536) {
    cabeca[1] = marca | 126;
    cabeca.writeUInt16BE(tamanho, 2);
  } else {
    cabeca[1] = marca | 127;
    cabeca.writeBigUInt64BE(BigInt(tamanho), 2);
  }
  if (!mascarar) {
    return Buffer.concat([cabeca, dados]);
  }
  const mascara = randomBytes(4);
  mascara.copy(cabeca, 2 + extra);
  const corpo = Buffer.from(dados);
  for (let i = 0; i < corpo.length; i++) {
    corpo[i] = (corpo[i] as number) ^ (mascara[i % 4] as number);
  }
  return Buffer.concat([cabeca, corpo]);
}

export interface Quadro {
  opcode: number;
  dados: Buffer;
}

/** Lê quadros de um fluxo (acumula até ter o quadro inteiro). */
export class LeitorDeQuadros {
  private buf = Buffer.alloc(0);

  empurrar(pedaco: Buffer): Quadro[] {
    this.buf = Buffer.concat([this.buf, pedaco]);
    const saida: Quadro[] = [];
    for (;;) {
      if (this.buf.length < 2) {
        return saida;
      }
      const opcode = (this.buf[0] as number) & 0x0f;
      const mascarado = ((this.buf[1] as number) & 0x80) !== 0;
      let tamanho = (this.buf[1] as number) & 0x7f;
      let pos = 2;
      if (tamanho === 126) {
        if (this.buf.length < 4) return saida;
        tamanho = this.buf.readUInt16BE(2);
        pos = 4;
      } else if (tamanho === 127) {
        if (this.buf.length < 10) return saida;
        tamanho = Number(this.buf.readBigUInt64BE(2));
        pos = 10;
      }
      const mascara = mascarado ? this.buf.subarray(pos, pos + 4) : null;
      if (mascarado) pos += 4;
      if (this.buf.length < pos + tamanho) {
        return saida;
      }
      const dados = Buffer.from(this.buf.subarray(pos, pos + tamanho));
      if (mascara) {
        for (let i = 0; i < dados.length; i++) {
          dados[i] = (dados[i] as number) ^ (mascara[i % 4] as number);
        }
      }
      saida.push({ opcode, dados });
      this.buf = this.buf.subarray(pos + tamanho);
    }
  }
}

/** Uma conexão WebSocket do lado do servidor (sobre o socket do upgrade). */
export class ConexaoWs {
  private readonly leitor = new LeitorDeQuadros();
  private fechada = false;

  constructor(
    private readonly socket: Duplex,
    aoReceber: (q: Quadro) => void,
    aoFechar: () => void,
  ) {
    socket.on('data', (pedaco: Buffer) => {
      for (const q of this.leitor.empurrar(pedaco)) {
        if (q.opcode === OPCODE.fechar) {
          this.fechar(1000, '');
          continue;
        }
        if (q.opcode === OPCODE.ping) {
          this.enviar(OPCODE.pong, q.dados);
          continue;
        }
        aoReceber(q);
      }
    });
    socket.on('close', () => {
      this.fechada = true;
      aoFechar();
    });
    socket.on('error', () => socket.destroy());
  }

  /** Responde o handshake. `false` se o pedido não era de WebSocket. */
  static aceitar(pedido: IncomingMessage, socket: Duplex): boolean {
    const chave = pedido.headers['sec-websocket-key'];
    if (typeof chave !== 'string') {
      return false;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${aceiteDaChave(chave)}\r\n\r\n`,
    );
    return true;
  }

  get aberta(): boolean {
    return !this.fechada && this.socket.writable;
  }

  enviar(opcode: number, dados: Buffer): void {
    if (this.aberta) {
      this.socket.write(quadro(opcode, dados));
    }
  }

  texto(objeto: unknown): void {
    this.enviar(OPCODE.texto, Buffer.from(JSON.stringify(objeto)));
  }

  fechar(codigo: number, motivo: string): void {
    if (!this.aberta) {
      return;
    }
    const corpo = Buffer.alloc(2 + Buffer.byteLength(motivo));
    corpo.writeUInt16BE(codigo, 0);
    corpo.write(motivo, 2);
    this.socket.write(quadro(OPCODE.fechar, corpo));
    this.fechada = true;
    this.socket.end();
  }
}
