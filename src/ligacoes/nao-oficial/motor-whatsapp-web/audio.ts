/**
 * Áudio da ponte com o WhatsApp Web (G14, R13.31). Formato do contrato: PCM16 little-endian, mono,
 * 16 kHz; ao navegador do CRM em quadros de 20 ms (640 bytes).
 *
 * - Saída (voz do cliente): a página manda PCM16 mono na taxa do AudioContext do WhatsApp Web
 *   (ex.: 48 kHz); {@link Reamostrador} passa para 16 kHz e {@link FatiadorDeQuadros} corta em 20 ms.
 *   Se a página tiver mais de um AudioContext tocando, {@link SeletorDeContexto} escolhe um só
 *   (o de mais energia recente) para não mandar o dobro de áudio.
 * - Entrada (voz do atendente): o microfone falso da página já é um AudioContext de 16 kHz; o serviço
 *   só enfileira ({@link FilaDeEntrada}, no máximo ~0,5 s) e manda em lotes.
 */

export const TAXA_DO_CONTRATO = 16_000;
/** 20 ms a 16 kHz = 320 amostras = 640 bytes. */
export const BYTES_POR_QUADRO = 640;
/** Teto da fila de entrada: 0,5 s a 16 kHz. */
export const MAXIMO_DA_ENTRADA_BYTES = 16_000;

/** Converte PCM16 LE (Buffer) em amostras Int16. Byte sobrando no fim é ignorado. */
export function pcmParaAmostras(pcm: Buffer): Int16Array {
  const n = Math.floor(pcm.length / 2);
  const saida = new Int16Array(n);
  for (let i = 0; i < n; i++) saida[i] = pcm.readInt16LE(i * 2);
  return saida;
}

export function amostrasParaPcm(amostras: ArrayLike<number>): Buffer {
  const saida = Buffer.alloc(amostras.length * 2);
  for (let i = 0; i < amostras.length; i++) {
    const v = Math.max(-32768, Math.min(32767, Math.round(amostras[i] ?? 0)));
    saida.writeInt16LE(v, i * 2);
  }
  return saida;
}

/**
 * Reamostrador contínuo (guarda o estado entre os pedaços): média móvel como passa-baixas quando a
 * taxa cai (ex.: 48 → 16 kHz) e interpolação linear. Suficiente para voz.
 */
export class Reamostrador {
  private readonly passo: number;
  private readonly janela: number;
  /** Posição da próxima amostra de saída, relativa ao início do próximo pedaço (pode ser -1..0). */
  private posicao = 0;
  private anterior = 0;
  private readonly historico: number[] = [];
  private soma = 0;

  constructor(
    readonly taxaDeEntrada: number,
    readonly taxaDeSaida = TAXA_DO_CONTRATO,
  ) {
    if (!(taxaDeEntrada > 0) || !(taxaDeSaida > 0)) {
      throw new Error('Taxa de amostragem inválida.');
    }
    this.passo = taxaDeEntrada / taxaDeSaida;
    this.janela = this.passo >= 1.5 ? Math.round(this.passo) : 1;
  }

  processar(entrada: ArrayLike<number>): Int16Array {
    const n = entrada.length;
    if (n === 0) return new Int16Array(0);
    // passa-baixas (média móvel causal de `janela` amostras)
    const filtrada = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = entrada[i] ?? 0;
      if (this.janela === 1) {
        filtrada[i] = v;
        continue;
      }
      this.historico.push(v);
      this.soma += v;
      if (this.historico.length > this.janela) {
        this.soma -= this.historico.shift() as number;
      }
      filtrada[i] = this.soma / this.historico.length;
    }
    if (this.passo === 1) {
      this.anterior = filtrada[n - 1] as number;
      return Int16Array.from(filtrada, (v) => Math.round(v));
    }
    const saida: number[] = [];
    let x = this.posicao;
    while (x <= n - 1) {
      const i = Math.floor(x);
      const f = x - i;
      const a = i < 0 ? this.anterior : (filtrada[i] as number);
      const b = filtrada[i + 1] ?? a;
      saida.push(a + (b - a) * f);
      x += this.passo;
    }
    this.posicao = x - n;
    this.anterior = filtrada[n - 1] as number;
    return Int16Array.from(saida, (v) =>
      Math.max(-32768, Math.min(32767, Math.round(v))),
    );
  }
}

/** Junta PCM e devolve quadros inteiros de 20 ms (o resto espera o próximo pedaço). */
export class FatiadorDeQuadros {
  private resto: Buffer = Buffer.alloc(0);

  constructor(private readonly tamanho = BYTES_POR_QUADRO) {}

  empurrar(pcm: Buffer): Buffer[] {
    this.resto = this.resto.length > 0 ? Buffer.concat([this.resto, pcm]) : pcm;
    const quadros: Buffer[] = [];
    let pos = 0;
    while (this.resto.length - pos >= this.tamanho) {
      quadros.push(Buffer.from(this.resto.subarray(pos, pos + this.tamanho)));
      pos += this.tamanho;
    }
    this.resto = Buffer.from(this.resto.subarray(pos));
    return quadros;
  }

  limpar(): void {
    this.resto = Buffer.alloc(0);
  }
}

/**
 * Fila da voz do atendente (navegador do CRM → página). Guarda no máximo `maximo` bytes: o excesso
 * mais antigo é descartado (latência limitada se o navegador mandar rápido demais).
 */
export class FilaDeEntrada {
  private pedacos: Buffer[] = [];
  private total = 0;
  descartados = 0;

  constructor(private readonly maximo = MAXIMO_DA_ENTRADA_BYTES) {}

  get tamanho(): number {
    return this.total;
  }

  empurrar(pcm: Buffer): void {
    const par = pcm.length - (pcm.length % 2);
    if (par <= 0) return;
    this.pedacos.push(Buffer.from(pcm.subarray(0, par)));
    this.total += par;
    while (this.total > this.maximo) {
      const excesso = this.total - this.maximo;
      const primeiro = this.pedacos[0] as Buffer;
      if (primeiro.length <= excesso) {
        this.pedacos.shift();
        this.total -= primeiro.length;
        this.descartados += primeiro.length;
      } else {
        const corte = excesso + (excesso % 2);
        this.pedacos[0] = primeiro.subarray(corte);
        this.total -= corte;
        this.descartados += corte;
      }
    }
  }

  /** Tira até `bytes` (par) do começo da fila. */
  tirar(bytes: number): Buffer {
    const pedidos = Math.min(bytes - (bytes % 2), this.total);
    if (pedidos <= 0) return Buffer.alloc(0);
    const partes: Buffer[] = [];
    let falta = pedidos;
    while (falta > 0) {
      const primeiro = this.pedacos[0] as Buffer;
      if (primeiro.length <= falta) {
        partes.push(primeiro);
        this.pedacos.shift();
        falta -= primeiro.length;
      } else {
        partes.push(primeiro.subarray(0, falta));
        this.pedacos[0] = primeiro.subarray(falta);
        falta = 0;
      }
    }
    this.total -= pedidos;
    return Buffer.concat(partes);
  }

  limpar(): void {
    this.pedacos = [];
    this.total = 0;
  }
}

/** Energia média (RMS) de PCM16, 0..32768. */
export function energia(amostras: Int16Array): number {
  if (amostras.length === 0) return 0;
  let soma = 0;
  for (const v of amostras) soma += v * v;
  return Math.sqrt(soma / amostras.length);
}

/**
 * Escolhe o AudioContext da página cuja saída vai ao CRM: o de maior energia na última janela
 * (~1 s). Troca só quando outro contexto passa a ter mais energia (evita alternar no silêncio).
 */
export class SeletorDeContexto {
  private readonly energias = new Map<string, { valor: number; em: number }>();
  private atual: string | null = null;

  constructor(
    private readonly janelaMs = 1000,
    private readonly agora: () => number = Date.now,
  ) {}

  /** Registra um pedaço do contexto e diz se ele deve ser mandado ao CRM. */
  aceitar(contexto: string, amostras: Int16Array): boolean {
    const t = this.agora();
    const e = energia(amostras);
    const antes = this.energias.get(contexto);
    // média exponencial da energia (constante ~janela)
    const valor =
      antes && t - antes.em < this.janelaMs ? antes.valor * 0.8 + e * 0.2 : e;
    this.energias.set(contexto, { valor, em: t });
    for (const [id, info] of this.energias) {
      if (t - info.em > this.janelaMs) this.energias.delete(id);
    }
    if (this.atual === null || !this.energias.has(this.atual)) {
      this.atual = contexto;
    } else if (this.atual !== contexto) {
      const doAtual = this.energias.get(this.atual)?.valor ?? 0;
      if (valor > doAtual * 1.5 && valor > 50) this.atual = contexto;
    }
    return this.atual === contexto;
  }

  limpar(): void {
    this.energias.clear();
    this.atual = null;
  }
}

/**
 * Saída de uma ligação: recebe os pedaços da página (por contexto), reamostra para 16 kHz e devolve
 * quadros de 20 ms prontos para o WebSocket.
 */
export class SaidaDeAudio {
  private readonly reamostradores = new Map<string, Reamostrador>();
  private readonly fatiador = new FatiadorDeQuadros();
  private readonly seletor: SeletorDeContexto;

  constructor(agora?: () => number) {
    this.seletor = new SeletorDeContexto(1000, agora);
  }

  receber(contexto: string, taxa: number, pcm: Buffer): Buffer[] {
    let r = this.reamostradores.get(contexto);
    if (!r || r.taxaDeEntrada !== taxa) {
      r = new Reamostrador(taxa);
      this.reamostradores.set(contexto, r);
    }
    const em16k = r.processar(pcmParaAmostras(pcm));
    if (!this.seletor.aceitar(contexto, em16k)) return [];
    return this.fatiador.empurrar(amostrasParaPcm(em16k));
  }

  limpar(): void {
    this.reamostradores.clear();
    this.fatiador.limpar();
    this.seletor.limpar();
  }
}

/** Lê a mensagem de áudio da página: `"<contexto>:<taxa>:<base64 PCM16 LE mono>"`. */
export function lerAudioDaPagina(
  carga: string,
): { contexto: string; taxa: number; pcm: Buffer } | null {
  const a = carga.indexOf(':');
  const b = a < 0 ? -1 : carga.indexOf(':', a + 1);
  if (a <= 0 || b < 0) return null;
  const taxa = Number(carga.slice(a + 1, b));
  if (!Number.isFinite(taxa) || taxa < 3000 || taxa > 384_000) return null;
  const pcm = Buffer.from(carga.slice(b + 1), 'base64');
  return { contexto: carga.slice(0, a), taxa, pcm };
}
