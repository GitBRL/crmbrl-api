import { avaliar } from './cdp';
import type { AbrirNavegador, NavegadorAberto, OpcoesDoChrome } from './chrome';
import {
  BINDING_AUDIO,
  BINDING_EVENTO,
  EXPRESSOES,
  type FotoDaPagina,
  lerFotoDaPagina,
  ORIGEM_WHATSAPP_WEB,
  SCRIPT_DA_PAGINA,
  URL_WHATSAPP_WEB,
} from './whatsapp-web';

/**
 * O Chrome de UM número com o WhatsApp Web aberto (G14, R13.31): configura a página (user agent,
 * permissão de microfone, script injetado, bindings), repassa as fotos e o áudio da página e executa
 * as ações (clique real por CDP, avaliação de expressões). Se o Chrome cair sem ter sido fechado,
 * reabre com espera crescente ({@link ESPERAS_DE_REABERTURA_MS}).
 */

export const ESPERAS_DE_REABERTURA_MS = [1000, 3000, 10_000, 30_000, 60_000];

export interface OuvintesDaSessao {
  aoFoto(foto: FotoDaPagina): void;
  aoAudio(carga: string): void;
  /** O Chrome caiu (vai reabrir sozinho); as ligações em curso se perderam. */
  aoCair(motivo: string): void;
}

export interface OpcoesDaSessao {
  numeroId: string;
  chrome: OpcoesDoChrome;
  abrirNavegador: AbrirNavegador;
  ouvintes: OuvintesDaSessao;
  log: (texto: string) => void;
  esperasDeReaberturaMs?: number[];
}

export class SessaoDoNumero {
  private navegador: NavegadorAberto | null = null;
  private fechando = false;
  private tentativas = 0;
  private reabertura: NodeJS.Timeout | null = null;
  private abrindo: Promise<void> | null = null;
  private avisosVistos = new Set<string>();
  ultimaFoto: FotoDaPagina | null = null;

  constructor(private readonly o: OpcoesDaSessao) {}

  get aberta(): boolean {
    return this.navegador !== null;
  }

  /** Abre o Chrome e o WhatsApp Web (idempotente). */
  abrir(): Promise<void> {
    if (this.navegador) return Promise.resolve();
    this.fechando = false;
    this.abrindo ??= this.abrirAgora().finally(() => {
      this.abrindo = null;
    });
    return this.abrindo;
  }

  private async abrirAgora(): Promise<void> {
    const n = await this.o.abrirNavegador(this.o.chrome);
    if (this.fechando) {
      await n.fechar();
      return;
    }
    const { cdp } = n;
    cdp.em('Runtime.bindingCalled', (p) => {
      const carga = typeof p.payload === 'string' ? p.payload : '';
      if (p.name === BINDING_AUDIO) {
        this.o.ouvintes.aoAudio(carga);
      } else if (p.name === BINDING_EVENTO) {
        const foto = lerFotoDaPagina(carga);
        if (!foto) return;
        this.ultimaFoto = foto;
        for (const aviso of foto.avisos) {
          if (!this.avisosVistos.has(aviso)) {
            this.avisosVistos.add(aviso);
            this.o.log(`[whatsapp-web] ${aviso}`);
          }
        }
        this.o.ouvintes.aoFoto(foto);
      }
    });
    try {
      if (n.userAgent) {
        await cdp.enviar('Network.setUserAgentOverride', {
          userAgent: n.userAgent,
          acceptLanguage: 'pt-BR,pt',
        });
      }
      await cdp.enviar('Emulation.setDeviceMetricsOverride', {
        width: this.o.chrome.largura ?? 1280,
        height: this.o.chrome.altura ?? 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await cdp.enviar('Page.enable');
      await cdp.enviar('Runtime.enable');
      await cdp.enviar('Runtime.addBinding', { name: BINDING_EVENTO });
      await cdp.enviar('Runtime.addBinding', { name: BINDING_AUDIO });
      await cdp.enviar('Page.addScriptToEvaluateOnNewDocument', {
        source: SCRIPT_DA_PAGINA,
      });
      await cdp
        .enviar('Browser.grantPermissions', {
          origin: ORIGEM_WHATSAPP_WEB,
          permissions: ['audioCapture', 'notifications'],
        })
        .catch((e: unknown) =>
          this.o.log(
            `permissão de microfone não concedida por CDP (segue com --use-fake-ui-for-media-stream): ${String(e)}`,
          ),
        );
      await cdp.enviar('Page.navigate', { url: URL_WHATSAPP_WEB });
    } catch (erro) {
      await n.fechar();
      throw erro;
    }
    this.navegador = n;
    this.tentativas = 0;
    const aoCair = (motivo: string) => {
      if (this.navegador !== n) return;
      this.navegador = null;
      this.ultimaFoto = null;
      void n.fechar();
      if (this.fechando) return;
      this.o.log(`Chrome do número caiu (${motivo}); reabrindo`);
      this.o.ouvintes.aoCair(motivo);
      this.agendarReabertura();
    };
    n.aoSair((codigo) => aoCair(`processo terminou, código ${codigo}`));
    cdp.aoFechar(() => aoCair('conexão CDP fechada'));
  }

  private agendarReabertura(): void {
    if (this.fechando || this.reabertura) return;
    const esperas = this.o.esperasDeReaberturaMs ?? ESPERAS_DE_REABERTURA_MS;
    const espera =
      esperas[Math.min(this.tentativas, esperas.length - 1)] ?? 60_000;
    this.tentativas++;
    this.reabertura = setTimeout(() => {
      this.reabertura = null;
      this.abrir().catch((e: unknown) => {
        this.o.log(
          `não consegui reabrir o Chrome: ${e instanceof Error ? e.message : String(e)}`,
        );
        this.agendarReabertura();
      });
    }, espera);
  }

  async fechar(): Promise<void> {
    this.fechando = true;
    if (this.reabertura) clearTimeout(this.reabertura);
    this.reabertura = null;
    await this.abrindo?.catch(() => undefined);
    const n = this.navegador;
    this.navegador = null;
    this.ultimaFoto = null;
    await n?.fechar();
  }

  private cdp() {
    if (!this.navegador) throw new Error('o Chrome do número não está aberto');
    return this.navegador.cdp;
  }

  avaliar<T>(expressao: string, aguardar = false): Promise<T | undefined> {
    return avaliar<T>(this.cdp(), expressao, aguardar);
  }

  /** Clique real (Input.dispatchMouseEvent) no centro do botão; false se não achou. */
  async clicar(rotulos: readonly string[]): Promise<boolean> {
    const alvo = await this.avaliar<{ x: number; y: number } | null>(
      EXPRESSOES.alvo(rotulos),
    );
    if (!alvo) {
      this.o.log(`[whatsapp-web] botão não encontrado: ${rotulos.join(' / ')}`);
      return false;
    }
    const cdp = this.cdp();
    await cdp.enviar('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: alvo.x,
      y: alvo.y,
    });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.enviar('Input.dispatchMouseEvent', {
        type,
        x: alvo.x,
        y: alvo.y,
        button: 'left',
        clickCount: 1,
      });
    }
    return true;
  }

  async capturar(sim: boolean): Promise<void> {
    await this.avaliar(EXPRESSOES.capturar(sim));
  }

  async entrada(pcm: Buffer): Promise<void> {
    await this.avaliar(EXPRESSOES.entrada(pcm.toString('base64')));
  }
}
