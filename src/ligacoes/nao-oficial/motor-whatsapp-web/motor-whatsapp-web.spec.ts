import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as requestHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { EventoLigacoesWa } from '../contrato-ligacoes-wa';
import { FilaDeEventosLigacoesWa } from '../comum/fila-de-eventos';
import {
  LeitorDeQuadros,
  OPCODE,
  type Quadro,
  quadro,
} from '../simulador/websocket-minimo';
import {
  amostrasParaPcm,
  BYTES_POR_QUADRO,
  energia,
  FatiadorDeQuadros,
  FilaDeEntrada,
  lerAudioDaPagina,
  pcmParaAmostras,
  Reamostrador,
  SaidaDeAudio,
  SeletorDeContexto,
} from './audio';
import type { ConexaoCdp, Ouvinte } from './cdp';
import type { NavegadorAberto, OpcoesDoChrome } from './chrome';
import { argumentosDoChrome } from './chrome';
import {
  CHAMANDO_VIRA_TOCANDO_MS,
  classificarFimWeb,
  MaquinaDaLigacao,
} from './maquina-ligacao';
import { ServicoMotorWhatsappWeb } from './servico-motor';
import {
  BINDING_AUDIO,
  BINDING_EVENTO,
  type FotoDaPagina,
  type FotoDeChamada,
  lerFotoDaPagina,
  SCRIPT_DA_PAGINA,
} from './whatsapp-web';

// ---------------------------------------------------------------- utilidades

function tom(freq: number, taxa: number, ms: number, amp = 10000): Int16Array {
  const n = Math.round((taxa * ms) / 1000);
  return Int16Array.from({ length: n }, (_, i) =>
    Math.round(amp * Math.sin((2 * Math.PI * freq * i) / taxa)),
  );
}

function frequencia(a: Int16Array, taxa: number): number {
  let cruz = 0;
  for (let i = 1; i < a.length; i++) {
    if ((a[i - 1] as number) < 0 !== (a[i] as number) < 0) cruz++;
  }
  return cruz / 2 / (a.length / taxa);
}

function foto(parcial: Partial<FotoDeChamada> & { id: string }): FotoDeChamada {
  return {
    saida: false,
    video: false,
    grupo: false,
    telefone: '5511977776666',
    nome: null,
    estado: 'ReceivedCall',
    fase: 'tocando',
    resultado: null,
    falha: null,
    clienteMudo: false,
    conectada: false,
    fim: false,
    ...parcial,
  };
}

async function esperarAte(cond: () => boolean, ms = 3000): Promise<void> {
  const prazo = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > prazo) throw new Error('condição não aconteceu a tempo');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** CDP falso: grava os comandos e responde os `Runtime.evaluate` com `avaliar`. */
class CdpFalso implements ConexaoCdp {
  readonly enviados: { metodo: string; params: Record<string, unknown> }[] = [];
  private readonly ouvintes = new Map<string, Ouvinte[]>();
  private readonly fechamento: (() => void)[] = [];
  avaliar: (expressao: string) => unknown = () => undefined;

  async enviar<T>(metodo: string, params: Record<string, unknown> = {}) {
    this.enviados.push({ metodo, params });
    if (metodo === 'Runtime.evaluate') {
      return {
        result: { value: await this.avaliar(String(params.expression)) },
      } as T;
    }
    return {} as T;
  }

  em(evento: string, f: Ouvinte): void {
    this.ouvintes.set(evento, [...(this.ouvintes.get(evento) ?? []), f]);
  }

  aoFechar(f: () => void): void {
    this.fechamento.push(f);
  }

  fechar(): void {
    this.fechamento.splice(0).forEach((f) => f());
  }

  emitir(evento: string, params: Record<string, unknown>): void {
    for (const f of this.ouvintes.get(evento) ?? []) f(params);
  }

  foto(parcial: Partial<FotoDaPagina>): void {
    this.emitir('Runtime.bindingCalled', {
      name: BINDING_EVENTO,
      payload: JSON.stringify({
        situacao: 'logado',
        qr: null,
        telefone: '5511900001111',
        chamadas: [],
        capturando: false,
        avisos: [],
        ...parcial,
      }),
    });
  }

  audio(carga: string): void {
    this.emitir('Runtime.bindingCalled', {
      name: BINDING_AUDIO,
      payload: carga,
    });
  }

  cliques(): { x: unknown; y: unknown }[] {
    return this.enviados
      .filter(
        (e) =>
          e.metodo === 'Input.dispatchMouseEvent' &&
          e.params.type === 'mousePressed',
      )
      .map((e) => ({ x: e.params.x, y: e.params.y }));
  }
}

class NavegadoresFalsos {
  readonly abertos: {
    cdp: CdpFalso;
    opcoes: OpcoesDoChrome;
    sair: (c: number | null) => void;
    fechado: boolean;
  }[] = [];
  /** Respostas padrão dos `Runtime.evaluate` (cada novo CDP recebe esta função). */
  avaliar: (expressao: string) => unknown = () => undefined;

  abrir = async (opcoes: OpcoesDoChrome): Promise<NavegadorAberto> => {
    const cdp = new CdpFalso();
    cdp.avaliar = (e) => this.avaliar(e);
    const saidas: ((c: number | null) => void)[] = [];
    const registro = {
      cdp,
      opcoes,
      sair: (c: number | null) => saidas.splice(0).forEach((f) => f(c)),
      fechado: false,
    };
    this.abertos.push(registro);
    return {
      cdp,
      userAgent: 'Mozilla/5.0 Chrome/140',
      aoSair: (f) => saidas.push(f),
      fechar: async () => {
        registro.fechado = true;
      },
    };
  };

  get ultimo(): CdpFalso {
    const r = this.abertos[this.abertos.length - 1];
    if (!r) throw new Error('nenhum Chrome aberto');
    return r.cdp;
  }
}

const TOKEN = 'token-de-teste-do-motor-whatsapp-web-0123456789';

interface Ambiente {
  motor: ServicoMotorWhatsappWeb;
  base: string;
  dados: string;
  navegadores: NavegadoresFalsos;
  eventos: EventoLigacoesWa[];
  pedir: (
    metodo: string,
    caminho: string,
    corpo?: unknown,
    token?: string,
  ) => Promise<{ status: number; corpo: Record<string, unknown> }>;
}

async function montar(
  opcoes: Partial<
    ConstructorParameters<typeof ServicoMotorWhatsappWeb>[0]
  > = {},
  dadosExistentes?: string,
): Promise<Ambiente> {
  const dados = dadosExistentes ?? mkdtempSync(join(tmpdir(), 'brl-motor-'));
  const navegadores = new NavegadoresFalsos();
  const eventos: EventoLigacoesWa[] = [];
  const falso: typeof fetch = async (_url, init) => {
    eventos.push(JSON.parse(init?.body as string) as EventoLigacoesWa);
    return new Response('{"aplicado":true}', { status: 200 });
  };
  const motor = new ServicoMotorWhatsappWeb({
    token: TOKEN,
    urlApi: 'http://api.falsa',
    dados,
    chrome: { executavel: '/bin/false', sandbox: true },
    abrirNavegador: navegadores.abrir,
    fetch: falso,
    prazoDoQrMs: 500,
    prazoDeLigarMs: 800,
    prazoDeAtenderMs: 800,
    esperasDeReaberturaMs: [20],
    ...opcoes,
  });
  const base = await motor.iniciar();
  const pedir: Ambiente['pedir'] = async (
    metodo,
    caminho,
    corpo,
    token = TOKEN,
  ) => {
    const r = await fetch(`${base}${caminho}`, {
      method: metodo,
      headers: {
        'x-token-interno': token,
        ...(corpo ? { 'content-type': 'application/json' } : {}),
      },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    });
    return {
      status: r.status,
      corpo: (await r.json()) as Record<string, unknown>,
    };
  };
  return { motor, base, dados, navegadores, eventos, pedir };
}

async function conectar(amb: Ambiente, numeroId = 'num-1'): Promise<CdpFalso> {
  const pedido = amb.pedir('POST', `/numeros/${numeroId}/parear`, {});
  await esperarAte(() => amb.navegadores.abertos.length > 0);
  const cdp = amb.navegadores.ultimo;
  cdp.foto({ situacao: 'logado' });
  await pedido;
  await esperarAte(() =>
    amb.eventos.some(
      (e) => e.tipo === 'pareamento' && e.dados?.estado === 'CONECTADO',
    ),
  );
  return cdp;
}

async function abrirAudio(
  base: string,
  idChamada: string,
  token = TOKEN,
): Promise<
  | { status: number }
  | {
      status: 101;
      proxima: (opcode?: number) => Promise<Quadro>;
      enviar: (opcode: number, dados: Buffer) => void;
      fechar: () => void;
    }
> {
  return new Promise((resolver, rejeitar) => {
    const pedido = requestHttp(`${base}/ligacoes/${idChamada}/audio`, {
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        'x-token-interno': token,
      },
    });
    pedido.on('error', rejeitar);
    pedido.on('response', (r) => {
      r.resume();
      resolver({ status: r.statusCode ?? 0 });
    });
    pedido.on('upgrade', (_r, socket: Duplex, cabeca: Buffer) => {
      const leitor = new LeitorDeQuadros();
      const mensagens: Quadro[] = leitor.empurrar(cabeca);
      socket.on('data', (p: Buffer) => mensagens.push(...leitor.empurrar(p)));
      resolver({
        status: 101,
        proxima: async (opcode) => {
          const prazo = Date.now() + 2000;
          for (;;) {
            const i = mensagens.findIndex(
              (m) => opcode === undefined || m.opcode === opcode,
            );
            if (i >= 0) return mensagens.splice(i, 1)[0] as Quadro;
            if (Date.now() > prazo) throw new Error('nenhum quadro chegou');
            await new Promise((r) => setTimeout(r, 10));
          }
        },
        enviar: (opcode, dados) => socket.write(quadro(opcode, dados, true)),
        fechar: () => socket.destroy(),
      });
    });
    pedido.end();
  });
}

// ---------------------------------------------------------------- áudio

describe('R13.31 — motor WhatsApp Web: áudio', () => {
  it('reamostra 48 kHz → 16 kHz mantendo a frequência e o tamanho', () => {
    const r = new Reamostrador(48_000);
    const entrada = tom(1000, 48_000, 300);
    // em pedaços de tamanhos variados (estado entre pedaços)
    const saidas: Int16Array[] = [];
    for (let i = 0; i < entrada.length; i += 1000) {
      saidas.push(r.processar(entrada.subarray(i, i + 1000)));
    }
    const total = Int16Array.from(saidas.flatMap((s) => Array.from(s)));
    expect(Math.abs(total.length - 4800)).toBeLessThanOrEqual(2);
    expect(Math.abs(frequencia(total, 16_000) - 1000)).toBeLessThan(25);
    expect(energia(total)).toBeGreaterThan(5000);
  });

  it('reamostra 44,1 kHz → 16 kHz e passa 16 kHz sem mudar', () => {
    const r = new Reamostrador(44_100);
    const saida = r.processar(tom(440, 44_100, 1000));
    expect(Math.abs(saida.length - 16_000)).toBeLessThanOrEqual(2);
    expect(Math.abs(frequencia(saida, 16_000) - 440)).toBeLessThan(10);
    const igual = new Reamostrador(16_000).processar(
      Int16Array.from([1, 2, 3]),
    );
    expect(Array.from(igual)).toEqual([1, 2, 3]);
  });

  it('corta em quadros de 20 ms (640 bytes) guardando o resto', () => {
    const f = new FatiadorDeQuadros();
    expect(f.empurrar(Buffer.alloc(600))).toHaveLength(0);
    const q = f.empurrar(Buffer.alloc(700));
    expect(q).toHaveLength(2);
    expect(q.every((b) => b.length === BYTES_POR_QUADRO)).toBe(true);
    expect(f.empurrar(Buffer.alloc(620))).toHaveLength(1);
  });

  it('fila de entrada: no máximo 0,5 s, descarta o mais antigo e tira em lotes', () => {
    const fila = new FilaDeEntrada(1000);
    for (let i = 0; i < 4; i++) fila.empurrar(Buffer.alloc(400, i));
    expect(fila.tamanho).toBe(1000);
    expect(fila.descartados).toBe(600);
    const lote = fila.tirar(500);
    expect(lote.length).toBe(500);
    // o mais antigo que sobrou é do terceiro pedaço (valor 1 descartado em parte)
    expect(lote[lote.length - 1]).toBe(2);
    expect(fila.tamanho).toBe(500);
    expect(fila.tirar(10_000).length).toBe(500);
    expect(fila.tirar(10).length).toBe(0);
    fila.empurrar(Buffer.alloc(3));
    expect(fila.tamanho).toBe(2);
  });

  it('lê a mensagem de áudio da página e recusa formato inválido', () => {
    const pcm = amostrasParaPcm([1, -1, 300]);
    expect(lerAudioDaPagina(`c1:48000:${pcm.toString('base64')}`)).toEqual({
      contexto: 'c1',
      taxa: 48_000,
      pcm,
    });
    expect(Array.from(pcmParaAmostras(pcm))).toEqual([1, -1, 300]);
    expect(lerAudioDaPagina('lixo')).toBeNull();
    expect(lerAudioDaPagina('c1:abc:AAAA')).toBeNull();
  });

  it('com dois AudioContexts, manda só o de mais energia', () => {
    let t = 0;
    const s = new SeletorDeContexto(1000, () => t);
    const silencio = new Int16Array(320);
    const voz = tom(300, 16_000, 20);
    expect(s.aceitar('c1', silencio)).toBe(true);
    expect(s.aceitar('c2', voz)).toBe(true);
    expect(s.aceitar('c1', silencio)).toBe(false);
    t = 5000; // c2 parou de mandar
    expect(s.aceitar('c1', silencio)).toBe(true);
    const saida = new SaidaDeAudio(() => 0);
    const quadros = saida.receber(
      'c1',
      48_000,
      amostrasParaPcm(tom(500, 48_000, 60)),
    );
    expect(quadros.length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------- máquina de estados

describe('R13.31 — motor WhatsApp Web: máquina da ligação', () => {
  const base = { idChamada: 'A1', numeroId: 'n1', telefone: '5511977776666' };

  it('recebida atendida pelo CRM e encerrada pelo atendente', () => {
    const m = new MaquinaDaLigacao({ ...base, direcao: 'RECEBIDA', agora: 0 });
    expect(m.eventoRecebida('Maria', '2026-12-04T10:00:00.000Z')).toMatchObject(
      {
        tipo: 'ligacao.recebida',
        idChamada: 'A1',
        dados: { telefone: '5511977776666', nome: 'Maria' },
      },
    );
    expect(m.aplicar(foto({ id: 'A1' }), 100)).toEqual([]);
    const atendida = m.aplicar(
      foto({ id: 'A1', fase: 'em_andamento', estado: 'CallActive' }),
      1000,
    );
    expect(atendida).toEqual([
      expect.objectContaining({
        tipo: 'ligacao.atendida',
        dados: { por: 'crm' },
      }),
    ]);
    expect(m.estadoDoAudio).toBe('em_andamento');
    m.porNos = 'desligar';
    const fim = m.aplicar(
      foto({ id: 'A1', fim: true, fase: 'encerrada', resultado: 'Connected' }),
      31_000,
    );
    expect(fim[0]).toMatchObject({
      tipo: 'ligacao.encerrada',
      dados: {
        motivo: 'encerrada_pelo_atendente',
        atendida: true,
        duracaoSegundos: 30,
        noCelular: false,
      },
    });
    expect(m.ativa).toBe(false);
    expect(m.aplicar(foto({ id: 'A1', fim: true }), 32_000)).toEqual([]);
  });

  it('recebida atendida no celular: atendida {por: celular} e depois encerrada noCelular', () => {
    const m = new MaquinaDaLigacao({ ...base, direcao: 'RECEBIDA', agora: 0 });
    expect(
      m.aplicar(foto({ id: 'A1', fase: 'outro_aparelho' }), 500)[0],
    ).toMatchObject({
      tipo: 'ligacao.atendida',
      dados: { por: 'celular' },
    });
    const fim = m.aplicar(
      foto({ id: 'A1', fim: true, resultado: 'AcceptedElsewhere' }),
      2500,
    );
    expect(fim[0]?.dados).toMatchObject({
      motivo: 'encerrada_pelo_cliente',
      noCelular: true,
      atendida: true,
    });
  });

  it('recebida recusada no celular e feita recusada pelo cliente', () => {
    const r = new MaquinaDaLigacao({ ...base, direcao: 'RECEBIDA', agora: 0 });
    expect(
      r.aplicar(foto({ id: 'A1', fim: true, resultado: 'Declined' }), 10)[0]
        ?.dados?.motivo,
    ).toBe('recusada_no_celular');
    const f = new MaquinaDaLigacao({
      ...base,
      direcao: 'FEITA',
      ligacaoId: 'L1',
      agora: 0,
    });
    const ev = f.aplicar(
      foto({ id: 'X', saida: true, fase: 'tocando_no_cliente' }),
      10,
    );
    expect(ev[0]).toMatchObject({
      tipo: 'ligacao.tocando_no_cliente',
      ligacaoId: 'L1',
    });
    expect(
      f.aplicar(
        foto({ id: 'X', saida: true, fim: true, resultado: 'Declined' }),
        20,
      )[0]?.dados?.motivo,
    ).toBe('recusada_pelo_cliente');
  });

  it('feita: "Calling" parado vira tocando; atendida pelo cliente; falha de mídia', () => {
    const f = new MaquinaDaLigacao({ ...base, direcao: 'FEITA', agora: 0 });
    expect(
      f.aplicar(foto({ id: 'X', saida: true, fase: 'chamando' }), 100),
    ).toEqual([]);
    expect(
      f.aplicar(
        foto({ id: 'X', saida: true, fase: 'chamando' }),
        CHAMANDO_VIRA_TOCANDO_MS,
      )[0]?.tipo,
    ).toBe('ligacao.tocando_no_cliente');
    expect(
      f.aplicar(foto({ id: 'X', saida: true, fase: 'em_andamento' }), 3000)[0],
    ).toMatchObject({
      tipo: 'ligacao.atendida',
      dados: { por: 'cliente' },
    });
    const ev = f.aplicar(
      foto({ id: 'X', saida: true, fim: true, falha: 'relay_binds_failed' }),
      5000,
    );
    expect(ev.map((e) => e.tipo)).toEqual([
      'ligacao.falha_midia',
      'ligacao.encerrada',
    ]);
    expect(ev[1]?.dados?.motivo).toBe('falha');
  });

  it('classifica o fim como o contrato pede', () => {
    const c = (p: Partial<Parameters<typeof classificarFimWeb>[0]>) =>
      classificarFimWeb({
        direcao: 'FEITA',
        atendida: false,
        porNos: '',
        resultado: null,
        falha: null,
        noCelular: false,
        ...p,
      });
    expect(c({ porNos: 'recusar' })).toBe('recusada_pelo_crm');
    expect(c({ resultado: 'Missed' })).toBe('sem_resposta');
    expect(c({ resultado: 'Unavailable' })).toBe('sem_resposta');
    expect(c({ resultado: 'Connected', atendida: true })).toBe(
      'encerrada_pelo_cliente',
    );
    expect(c({ direcao: 'RECEBIDA', resultado: 'Missed' })).toBe(
      'encerrada_pelo_cliente',
    );
  });
});

// ---------------------------------------------------------------- página e Chrome

describe('R13.31 — motor WhatsApp Web: página e Chrome', () => {
  it('o script da página é JavaScript válido e usa os bindings', () => {
    // o script só é analisado (não roda): garante que é JavaScript válido
    // oxlint-disable-next-line no-implied-eval
    expect(() => new Function(SCRIPT_DA_PAGINA)).not.toThrow();
    expect(SCRIPT_DA_PAGINA).toContain(BINDING_AUDIO);
    expect(SCRIPT_DA_PAGINA).toContain(BINDING_EVENTO);
  });

  it('lê a foto da página e recusa lixo', () => {
    expect(lerFotoDaPagina('{"situacao":"x"}')).toBeNull();
    expect(lerFotoDaPagina('nada')).toBeNull();
    const f = lerFotoDaPagina(
      JSON.stringify({
        situacao: 'qr',
        qr: '2@abc',
        chamadas: [{ id: 'a' }, null],
        avisos: ['x', 1],
      }),
    );
    expect(f).toMatchObject({ situacao: 'qr', qr: '2@abc', avisos: ['x'] });
    expect(f?.chamadas).toHaveLength(1);
  });

  it('argumentos do Chrome: headless, mídia, sandbox só desligado quando pedido', () => {
    const a = argumentosDoChrome({
      executavel: 'c',
      perfil: '/p',
      sandbox: true,
    });
    expect(a).toEqual(
      expect.arrayContaining([
        '--headless=new',
        '--user-data-dir=/p',
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-ui-for-media-stream',
        '--remote-debugging-address=127.0.0.1',
      ]),
    );
    expect(a).not.toContain('--no-sandbox');
    expect(
      argumentosDoChrome({ executavel: 'c', perfil: '/p', sandbox: false }),
    ).toContain('--no-sandbox');
  });
});

// ---------------------------------------------------------------- fila de eventos

describe('R13.31 — fila de eventos do ligacoes-wa', () => {
  it('entrega na ordem, tenta de novo no 5xx e desiste do 4xx definitivo', async () => {
    const respostas = [503, 200, 400, 200];
    const vistos: string[] = [];
    const fila = new FilaDeEventosLigacoesWa({
      token: TOKEN,
      urlApi: 'http://api.falsa/',
      esperasMs: [1, 1],
      desistirEm4xx: true,
      fetch: async (url, init) => {
        expect(url as string).toBe(
          'http://api.falsa/api/v1/interno/ligacoes-wa/eventos',
        );
        expect(new Headers(init?.headers).get('x-token-interno')).toBe(TOKEN);
        vistos.push(
          (JSON.parse(init?.body as string) as EventoLigacoesWa).tipo,
        );
        return new Response('{}', { status: respostas.shift() ?? 200 });
      },
    });
    fila.publicar({ tipo: 'pareamento', numeroId: 'n' });
    fila.publicar({ tipo: 'ligacao.recebida', numeroId: 'n' });
    fila.publicar({ tipo: 'ligacao.encerrada', numeroId: 'n' });
    await fila.aguardar();
    expect(vistos).toEqual([
      'pareamento',
      'pareamento',
      'ligacao.recebida',
      'ligacao.encerrada',
    ]);
    expect(fila.entregues.map((e) => e.tipo)).toEqual([
      'pareamento',
      'ligacao.encerrada',
    ]);
    expect(fila.entregues[0]?.id).toMatch(/^[0-9a-f]{24}$/);
  });

  it('sem a URL da API guarda e entrega depois', async () => {
    const vistos: string[] = [];
    const fila = new FilaDeEventosLigacoesWa({
      token: TOKEN,
      fetch: async (_u, init) => {
        vistos.push(init?.body as string);
        return new Response('{}', { status: 200 });
      },
    });
    fila.publicar({ tipo: 'pareamento', numeroId: 'n' });
    expect(fila.pendentes).toBe(1);
    fila.definirUrlApi('http://api');
    await fila.aguardar();
    expect(vistos).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- serviço (CDP falso)

describe('R13.31 — motor WhatsApp Web: serviço com CDP falso', () => {
  let amb: Ambiente;

  afterEach(async () => {
    await amb.motor.fechar();
    rmSync(amb.dados, { recursive: true, force: true });
  });

  it('token: /saude livre, o resto exige X-Token-Interno', async () => {
    amb = await montar();
    expect((await fetch(`${amb.base}/saude`)).status).toBe(200);
    expect(
      (await amb.pedir('GET', '/numeros/n1/estado', undefined, 'errado'))
        .status,
    ).toBe(401);
    expect((await amb.pedir('GET', '/numeros/n1/estado')).corpo).toEqual({
      numeroId: 'n1',
      estado: 'DESCONECTADO',
    });
    expect((await amb.pedir('POST', '/numeros/..%2Fx/parear', {})).status).toBe(
      400,
    );
    expect((await abrirAudio(amb.base, 'x', 'errado')).status).toBe(401);
  });

  it('parear: abre o Chrome configurado, QR → PAREANDO, logado → CONECTADO com telefone e marca a sessão', async () => {
    amb = await montar({ prazoDoQrMs: 2000 });
    const pedido = amb.pedir('POST', '/numeros/num-1/parear', {});
    await esperarAte(() => amb.navegadores.abertos.length === 1);
    const cdp = amb.navegadores.ultimo;
    await esperarAte(() =>
      cdp.enviados.some((e) => e.metodo === 'Page.navigate'),
    );
    const metodos = cdp.enviados.map((e) => e.metodo);
    expect(metodos).toEqual(
      expect.arrayContaining([
        'Network.setUserAgentOverride',
        'Page.enable',
        'Runtime.addBinding',
        'Page.addScriptToEvaluateOnNewDocument',
        'Browser.grantPermissions',
      ]),
    );
    expect(amb.navegadores.abertos[0]?.opcoes.perfil).toBe(
      join(amb.dados, 'numeros', 'num-1'),
    );
    cdp.foto({ situacao: 'qr', qr: '2@primeiro' });
    const r = await pedido;
    expect(r.corpo).toMatchObject({ estado: 'PAREANDO', qr: '2@primeiro' });
    cdp.foto({ situacao: 'qr', qr: '2@segundo' });
    cdp.foto({ situacao: 'logado', telefone: '5511900001111' });
    await esperarAte(
      () => amb.eventos.filter((e) => e.tipo === 'pareamento').length === 3,
    );
    expect(amb.eventos.map((e) => e.dados?.estado)).toEqual([
      'PAREANDO',
      'PAREANDO',
      'CONECTADO',
    ]);
    expect(amb.eventos[1]?.dados?.qr).toBe('2@segundo');
    expect(amb.eventos[2]?.dados?.telefone).toBe('5511900001111');
    const marca = join(amb.dados, 'numeros', 'num-1', 'brl-numero.json');
    await esperarAte(() => existsSync(marca));
    expect(JSON.parse(readFileSync(marca, 'utf8'))).toMatchObject({
      telefone: '5511900001111',
    });
    expect(
      (await amb.pedir('POST', '/numeros/num-1/parear', {})).corpo,
    ).toMatchObject({ estado: 'CONECTADO' });
  });

  it('desconectado no celular: DESCONECTADO desvinculado, fecha o Chrome e apaga o perfil', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    cdp.foto({ situacao: 'qr', qr: '2@novo' });
    await esperarAte(() =>
      amb.eventos.some((e) => e.dados?.desvinculado === true),
    );
    expect(amb.eventos[amb.eventos.length - 1]?.dados).toMatchObject({
      estado: 'DESCONECTADO',
      desvinculado: true,
    });
    await esperarAte(() => !existsSync(join(amb.dados, 'numeros', 'num-1')));
    expect(amb.navegadores.abertos[0]?.fechado).toBe(true);
  });

  it('recebida → atender (clique em Aceitar) → áudio nos dois sentidos → desligar', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    const capturas: string[] = [];
    const entradas: string[] = [];
    amb.navegadores.avaliar = (e) => {
      if (e.includes('.alvo(') && e.includes('Aceitar'))
        return { x: 100, y: 200 };
      if (e.includes('.alvo(') && e.includes('Desligar'))
        return { x: 300, y: 400 };
      if (e.includes('.capturar(')) capturas.push(e);
      if (e.includes('.entrada(')) entradas.push(e);
      return null;
    };
    cdp.avaliar = amb.navegadores.avaliar;
    // vídeo e grupo não vão ao CRM
    cdp.foto({
      chamadas: [
        foto({ id: 'V1', video: true }),
        foto({ id: 'G1', grupo: true }),
      ],
    });
    cdp.foto({ chamadas: [foto({ id: 'CALL1', nome: 'Maria' })] });
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.recebida'),
    );
    expect(amb.eventos.filter((e) => e.tipo === 'ligacao.recebida')).toEqual([
      expect.objectContaining({
        idChamada: 'CALL1',
        dados: expect.objectContaining({
          telefone: '5511977776666',
          nome: 'Maria',
        }),
      }),
    ]);
    const atender = amb.pedir('POST', '/ligacoes/CALL1/atender', {});
    await esperarAte(() => cdp.cliques().length === 1);
    expect(cdp.cliques()[0]).toEqual({ x: 100, y: 200 });
    cdp.foto({
      chamadas: [
        foto({
          id: 'CALL1',
          fase: 'em_andamento',
          estado: 'CallActive',
          conectada: true,
        }),
      ],
      capturando: false,
    });
    expect((await atender).status).toBe(200);
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.atendida'),
    );
    expect(
      amb.eventos.find((e) => e.tipo === 'ligacao.atendida')?.dados,
    ).toEqual({ por: 'crm' });
    await esperarAte(() => capturas.some((c) => c.includes('true')));

    const ws = await abrirAudio(amb.base, 'CALL1');
    if (ws.status !== 101 || !('proxima' in ws)) throw new Error('sem upgrade');
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()),
    ).toEqual({ tipo: 'estado', estado: 'em_andamento' });
    // voz do cliente: 60 ms a 48 kHz → 3 quadros de 640 bytes
    cdp.audio(
      `c1:48000:${amostrasParaPcm(tom(400, 48_000, 60)).toString('base64')}`,
    );
    for (let i = 0; i < 3; i++)
      expect((await ws.proxima(OPCODE.binario)).dados.length).toBe(640);
    // voz do atendente: vai à página em lotes
    ws.enviar(OPCODE.binario, amostrasParaPcm(tom(300, 16_000, 20)));
    await esperarAte(() => entradas.length > 0);
    ws.enviar(OPCODE.texto, Buffer.from('{"tipo":"ping"}'));
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()),
    ).toEqual({ tipo: 'pong' });
    cdp.foto({
      chamadas: [
        foto({
          id: 'CALL1',
          fase: 'em_andamento',
          clienteMudo: true,
          conectada: true,
        }),
      ],
      capturando: true,
    });
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()),
    ).toEqual({ tipo: 'cliente_mudo', mudo: true });

    expect(
      (await amb.pedir('POST', '/ligacoes/CALL1/desligar', {})).status,
    ).toBe(200);
    expect(cdp.cliques()[1]).toEqual({ x: 300, y: 400 });
    cdp.foto({
      chamadas: [
        foto({
          id: 'CALL1',
          fim: true,
          fase: 'encerrada',
          resultado: 'Connected',
          conectada: true,
        }),
      ],
    });
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.encerrada'),
    );
    expect(
      amb.eventos.find((e) => e.tipo === 'ligacao.encerrada')?.dados,
    ).toMatchObject({
      motivo: 'encerrada_pelo_atendente',
      atendida: true,
    });
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()),
    ).toEqual({ tipo: 'estado', estado: 'encerrada' });
    expect((await ws.proxima(OPCODE.fechar)).dados.readUInt16BE(0)).toBe(1000);
    expect(
      (await amb.pedir('POST', '/ligacoes/CALL1/desligar', {})).status,
    ).toBe(404);
    ws.fechar();
  });

  it('atender sem o botão na tela → 409 whatsapp_recusou; segunda recebida é ignorada', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    cdp.foto({ chamadas: [foto({ id: 'C1' })] });
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.recebida'),
    );
    const r = await amb.pedir('POST', '/ligacoes/C1/atender', {});
    expect(r).toMatchObject({
      status: 409,
      corpo: { codigo: 'whatsapp_recusou' },
    });
    cdp.foto({
      chamadas: [
        foto({ id: 'C1' }),
        foto({ id: 'C2', telefone: '5511900002222' }),
      ],
    });
    await new Promise((res) => setTimeout(res, 50));
    expect(
      amb.eventos.filter((e) => e.tipo === 'ligacao.recebida'),
    ).toHaveLength(1);
  });

  it('ligar: sem WhatsApp → 422; ligar → 201, tocando e atendida pelo cliente; ocupado → 409', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    expect(
      (
        await amb.pedir('POST', '/ligacoes', {
          numeroId: 'outro',
          telefone: '5511999998888',
        })
      ).corpo,
    ).toMatchObject({
      codigo: 'nao_conectado',
    });
    cdp.avaliar = (e) =>
      e.includes('.ligar(') ? { erro: 'sem_whatsapp' } : null;
    const sem = await amb.pedir('POST', '/ligacoes', {
      numeroId: 'num-1',
      telefone: '5511999990000',
      ligacaoId: 'L0',
    });
    expect(sem).toMatchObject({
      status: 422,
      corpo: { codigo: 'sem_whatsapp' },
    });

    cdp.avaliar = (e) => (e.includes('.ligar(') ? { ok: true } : null);
    const pedido = amb.pedir('POST', '/ligacoes', {
      numeroId: 'num-1',
      telefone: '5511999998888',
      ligacaoId: 'L1',
    });
    await esperarAte(() =>
      cdp.enviados.some((e) =>
        ((e.params.expression as string | undefined) ?? '').includes(
          '5511999998888',
        ),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    cdp.foto({
      chamadas: [
        foto({
          id: 'WAID',
          saida: true,
          fase: 'tocando_no_cliente',
          estado: 'PreacceptReceived',
          telefone: '5511999998888',
        }),
      ],
    });
    const r = await pedido;
    expect(r.status).toBe(201);
    const idChamada = String(r.corpo.idChamada);
    expect(idChamada).toMatch(/^WW/);
    expect(
      (
        await amb.pedir('POST', '/ligacoes', {
          numeroId: 'num-1',
          telefone: '5511999997777',
        })
      ).status,
    ).toBe(409);
    const ws = await abrirAudio(amb.base, idChamada);
    if (!('proxima' in ws)) throw new Error('sem upgrade');
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()).estado,
    ).toBe('aguardando');
    cdp.foto({
      chamadas: [
        foto({
          id: 'WAID',
          saida: true,
          fase: 'em_andamento',
          conectada: true,
        }),
      ],
    });
    expect(
      JSON.parse((await ws.proxima(OPCODE.texto)).dados.toString()).estado,
    ).toBe('em_andamento');
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.atendida'),
    );
    const doCliente = amb.eventos.filter((e) => e.idChamada === idChamada);
    expect(doCliente.map((e) => e.tipo)).toEqual([
      'ligacao.tocando_no_cliente',
      'ligacao.atendida',
    ]);
    expect(doCliente.every((e) => e.ligacaoId === 'L1')).toBe(true);
    ws.fechar();
  });

  it('ligar: a chamada não aparece na página → 422 whatsapp_recusou', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    cdp.avaliar = (e) => (e.includes('.ligar(') ? { ok: true } : null);
    const r = await amb.pedir('POST', '/ligacoes', {
      numeroId: 'num-1',
      telefone: '5511999998888',
    });
    expect(r).toMatchObject({
      status: 422,
      corpo: { codigo: 'whatsapp_recusou' },
    });
  });

  it('Chrome caiu no meio da ligação: encerrada com falha e reabre o Chrome', async () => {
    amb = await montar();
    const cdp = await conectar(amb);
    cdp.foto({ chamadas: [foto({ id: 'C1' })] });
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.recebida'),
    );
    amb.navegadores.abertos[0]?.sair(137);
    await esperarAte(() =>
      amb.eventos.some((e) => e.tipo === 'ligacao.encerrada'),
    );
    expect(
      amb.eventos.find((e) => e.tipo === 'ligacao.encerrada')?.dados,
    ).toMatchObject({ motivo: 'falha' });
    await esperarAte(() => amb.navegadores.abertos.length === 2);
    expect(amb.navegadores.abertos[0]?.fechado).toBe(true);
  });

  it('reinício: reabre os números com sessão e DELETE fecha e apaga o perfil', async () => {
    amb = await montar();
    await conectar(amb);
    const marca = join(amb.dados, 'numeros', 'num-1', 'brl-numero.json');
    await esperarAte(() => existsSync(marca));
    await amb.motor.fechar();
    const dados = amb.dados;
    amb = await montar({}, dados);
    expect(await amb.motor.reabrirSessoes()).toEqual(['num-1']);
    await esperarAte(() => amb.navegadores.abertos.length === 1);
    expect(
      (await amb.pedir('GET', '/numeros/num-1/estado')).corpo,
    ).toMatchObject({ estado: 'PAREANDO' });
    amb.navegadores.ultimo.foto({ situacao: 'logado' });
    await esperarAte(() =>
      amb.eventos.some((e) => e.dados?.estado === 'CONECTADO'),
    );
    const sair: string[] = [];
    amb.navegadores.ultimo.avaliar = (e) => {
      if (e.includes('logout')) sair.push(e);
      return true;
    };
    expect((await amb.pedir('DELETE', '/numeros/num-1')).corpo).toEqual({
      numeroId: 'num-1',
      estado: 'DESCONECTADO',
    });
    expect(sair).toHaveLength(1);
    expect(existsSync(join(dados, 'numeros', 'num-1'))).toBe(false);
    expect(amb.navegadores.abertos[0]?.fechado).toBe(true);
  });
});
