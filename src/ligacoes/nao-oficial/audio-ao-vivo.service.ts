import {
  request as requestHttp,
  type IncomingMessage,
  type Server,
} from 'node:http';
import { request as requestHttps } from 'node:https';
import type { Duplex } from 'node:stream';
import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { nomeDoCookieDeSessao } from '../../auth/cookies';
import { SessoesService } from '../../auth/sessoes.service';
import { executarComoAtor } from '../../comum/contexto/contexto-requisicao';
import { AMBIENTE, type Ambiente } from '../../config/ambiente';
import { PrismaService } from '../../prisma/prisma.service';
import { autenticarHandshake } from '../../tempo-real/autenticacao-socket';
import { ClienteLigacoesWa } from './cliente-ligacoes-wa';
import {
  CABECALHO_TOKEN_LIGACOES_WA,
  ROTAS_LIGACOES_WA,
} from './contrato-ligacoes-wa';

/** `/api/v1/ligacoes/:id/audio-ao-vivo` */
const CAMINHO =
  /^\/api\/v1\/ligacoes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/audio-ao-vivo\/?$/i;

/** Cabeçalhos do handshake repassados ao serviço (o resto fica: cookie, origem…). */
const CABECALHOS_DO_HANDSHAKE = [
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
];

/** Decisão sobre um pedido de áudio (pura, testada). */
export type DecisaoDoAudio =
  | { aceito: true; idChamada: string }
  | { aceito: false; status: 403 | 404 | 409; motivo: string };

export function decidirAudio(
  ligacao: {
    provedor: string;
    atendenteId: string | null;
    estado: string;
    direcao: string;
    idMeta: string | null;
  } | null,
  usuarioId: string,
): DecisaoDoAudio {
  if (!ligacao || ligacao.provedor !== 'WHATSAPP_NAO_OFICIAL') {
    return { aceito: false, status: 404, motivo: 'ligacao_nao_encontrada' };
  }
  if (ligacao.atendenteId !== usuarioId) {
    return { aceito: false, status: 403, motivo: 'nao_e_o_atendente' };
  }
  const ativa =
    ligacao.estado === 'EM_ANDAMENTO' ||
    (ligacao.direcao === 'FEITA' &&
      (ligacao.estado === 'CHAMANDO' || ligacao.estado === 'TOCANDO'));
  if (!ativa || !ligacao.idMeta) {
    return { aceito: false, status: 409, motivo: 'ligacao_sem_audio' };
  }
  return { aceito: true, idChamada: ligacao.idMeta };
}

const TEXTO_DO_STATUS: Record<number, string> = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  502: 'Bad Gateway',
};

/**
 * Áudio ao vivo das ligações do WhatsApp não oficial (G14, R13.31): `GET /api/v1/ligacoes/:id/audio-ao-vivo`
 * com upgrade para WebSocket. A API confere origem e sessão (como o Socket.IO) e que quem pede é o
 * atendente da ligação ativa; depois **repassa os bytes** ao serviço `ligacoes-wa`
 * (`/ligacoes/:idChamada/audio`), sem interpretar o protocolo (só `node:http`, sem dependência nova).
 * Recusas saem como resposta HTTP antes do upgrade (o navegador vê `close` 1006).
 */
@Injectable()
export class AudioAoVivoService
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger('LigacoesWa');
  private readonly origens: ReadonlySet<string>;
  /** Sockets em uso (o do navegador e o do serviço): fechados ao desligar, senão o `close` do HTTP espera por eles. */
  private readonly abertos = new Set<Duplex>();

  constructor(
    private readonly adaptador: HttpAdapterHost,
    private readonly prisma: PrismaService,
    private readonly sessoes: SessoesService,
    private readonly cliente: ClienteLigacoesWa,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
  ) {
    this.origens = new Set(ambiente.origensPermitidas);
  }

  onApplicationBootstrap(): void {
    const servidor = this.adaptador.httpAdapter?.getHttpServer() as
      Server | undefined;
    servidor?.on(
      'upgrade',
      (pedido: IncomingMessage, socket: Duplex, cabeca: Buffer) => {
        const caminho = (pedido.url ?? '').split('?')[0] ?? '';
        const achado = CAMINHO.exec(caminho);
        if (!achado) {
          return; // Socket.IO e outros
        }
        this.acompanhar(socket);
        this.atender(pedido, socket, cabeca, achado[1] as string).catch(
          (erro: unknown) => {
            this.logger.warn(
              `Áudio ao vivo falhou: ${erro instanceof Error ? erro.message : String(erro)}`,
            );
            recusar(socket, 502);
          },
        );
      },
    );
  }

  beforeApplicationShutdown(): void {
    for (const socket of this.abertos) {
      socket.destroy();
    }
    this.abertos.clear();
  }

  private acompanhar(socket: Duplex): void {
    this.abertos.add(socket);
    socket.once('close', () => this.abertos.delete(socket));
  }

  private async atender(
    pedido: IncomingMessage,
    socket: Duplex,
    cabeca: Buffer,
    ligacaoId: string,
  ): Promise<void> {
    socket.on('error', () => socket.destroy());
    const autenticacao = await autenticarHandshake(
      pedido.headers,
      this.origens,
      this.sessoes,
      nomeDoCookieDeSessao(this.ambiente),
    );
    if (!autenticacao.aceito) {
      recusar(socket, autenticacao.erro === 'origem_nao_permitida' ? 403 : 401);
      return;
    }
    const ligacao = await executarComoAtor(
      {
        tipoAtor: 'SISTEMA',
        descricao: 'Áudio ao vivo',
        bancoComoSistema: true,
      },
      () =>
        this.prisma.ligacao.findUnique({
          where: { id: ligacaoId },
          select: {
            provedor: true,
            atendenteId: true,
            estado: true,
            direcao: true,
            idMeta: true,
          },
        }),
    );
    const decisao = decidirAudio(ligacao, autenticacao.usuario.id);
    if (!decisao.aceito) {
      recusar(socket, decisao.status);
      return;
    }
    this.repassar(pedido, socket, cabeca, decisao.idChamada);
  }

  private repassar(
    pedido: IncomingMessage,
    socket: Duplex,
    cabeca: Buffer,
    idChamada: string,
  ): void {
    const destino = new URL(
      ROTAS_LIGACOES_WA.audio(idChamada),
      this.cliente.urlInterna,
    );
    const cabecalhos: Record<string, string> = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      [CABECALHO_TOKEN_LIGACOES_WA]: this.cliente.tokenInterno,
    };
    for (const nome of CABECALHOS_DO_HANDSHAKE) {
      const valor = pedido.headers[nome];
      if (typeof valor === 'string') {
        cabecalhos[nome] = valor;
      }
    }
    const fazer = destino.protocol === 'https:' ? requestHttps : requestHttp;
    const saida = fazer(destino, { method: 'GET', headers: cabecalhos });
    saida.setTimeout(10_000, () => saida.destroy(new Error('tempo esgotado')));
    saida.on('error', (erro) => {
      this.logger.warn(
        `Serviço de ligações não abriu o áudio: ${erro.message}`,
      );
      recusar(socket, 502);
    });
    saida.on('response', (resposta) => {
      // O serviço recusou o upgrade (ligação já terminou, token…): repassa o status.
      resposta.resume();
      recusar(socket, resposta.statusCode === 404 ? 409 : 502);
    });
    saida.on(
      'upgrade',
      (resposta, servico: Duplex, cabecaDoServico: Buffer) => {
        saida.setTimeout(0);
        this.acompanhar(servico);
        let linhas = 'HTTP/1.1 101 Switching Protocols\r\n';
        for (let i = 0; i < resposta.rawHeaders.length; i += 2) {
          linhas += `${resposta.rawHeaders[i]}: ${resposta.rawHeaders[i + 1]}\r\n`;
        }
        socket.write(`${linhas}\r\n`);
        if (cabecaDoServico.length > 0) {
          socket.write(cabecaDoServico);
        }
        if (cabeca.length > 0) {
          servico.write(cabeca);
        }
        servico.on('error', () => socket.destroy());
        socket.on('error', () => servico.destroy());
        servico.on('close', () => socket.destroy());
        socket.on('close', () => servico.destroy());
        servico.pipe(socket);
        socket.pipe(servico);
      },
    );
    saida.end();
  }
}

function recusar(socket: Duplex, status: number): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.end(
    `HTTP/1.1 ${status} ${TEXTO_DO_STATUS[status] ?? 'Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}
