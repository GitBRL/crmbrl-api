import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ClienteCdp, type ConexaoCdp } from './cdp';

/**
 * Abre um Chrome headless por número (G14, R13.31), com perfil persistente, e devolve a conexão CDP
 * da página. Porta do DevTools escolhida pelo próprio Chrome (`--remote-debugging-port=0`, lida do
 * arquivo `DevToolsActivePort` do perfil) e presa ao 127.0.0.1: vários Chromes sem colisão.
 */

export interface NavegadorAberto {
  cdp: ConexaoCdp;
  /** User agent do Chrome sem "HeadlessChrome" (o WhatsApp Web recusa navegador headless). */
  userAgent: string;
  /** Chamado uma vez quando o processo termina. */
  aoSair(ouvinte: (codigo: number | null) => void): void;
  fechar(): Promise<void>;
}

export interface OpcoesDoChrome {
  executavel: string;
  perfil: string;
  /** false só onde o sandbox do Chrome não funciona (alguns containers): ver README. */
  sandbox: boolean;
  largura?: number;
  altura?: number;
  log?: (texto: string) => void;
}

export type AbrirNavegador = (o: OpcoesDoChrome) => Promise<NavegadorAberto>;

const CANDIDATOS = [
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
];

/** `LIGACOES_WA_CHROME` ou o primeiro Chrome/Chromium conhecido instalado. */
export function localizarChrome(configurado?: string): string | null {
  if (configurado?.trim()) return configurado.trim();
  return CANDIDATOS.find((c) => existsSync(c)) ?? null;
}

/** Argumentos do Chrome (os da prova + economia de memória no container). */
export function argumentosDoChrome(o: OpcoesDoChrome): string[] {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${o.perfil}`,
    `--window-size=${o.largura ?? 1280},${o.altura ?? 860}`,
    // mídia: microfone liberado sem diálogo (o script troca o getUserMedia), áudio sem gesto,
    // saída de áudio falsa (o servidor não tem placa de som; o WebAudio continua em tempo real)
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-audio-output',
    // a página continua rodando em tempo real mesmo "em segundo plano"
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    // container: /dev/shm pequeno, sem GPU, menos processos de fundo
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-sync',
    '--metrics-recording-only',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--lang=pt-BR',
    ...(o.sandbox ? [] : ['--no-sandbox']),
    'about:blank',
  ];
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function lerPorta(
  perfil: string,
  processo: ChildProcess,
): Promise<number> {
  const arquivo = join(perfil, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (processo.exitCode !== null) {
      throw new Error(
        `o Chrome terminou ao abrir (código ${processo.exitCode})`,
      );
    }
    try {
      const porta = Number((await readFile(arquivo, 'utf8')).split('\n')[0]);
      if (porta > 0) return porta;
    } catch {
      /* ainda não existe */
    }
    await esperar(100);
  }
  throw new Error('o Chrome não abriu o DevTools em 15 s');
}

export const abrirChrome: AbrirNavegador = async (o) => {
  // A porta do DevTools da última execução não vale mais.
  await rm(join(o.perfil, 'DevToolsActivePort'), { force: true });
  // Trava de perfil deixada por um Chrome morto (container reiniciado) impede a abertura.
  for (const trava of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    await rm(join(o.perfil, trava), { force: true });
  }
  const processo = spawn(o.executavel, argumentosDoChrome(o), {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let ultimoErro = '';
  processo.stderr?.on('data', (b: Buffer) => {
    ultimoErro = (ultimoErro + b.toString('utf8')).slice(-2000);
  });
  const saidas: ((c: number | null) => void)[] = [];
  let saiu = false;
  processo.on('exit', (codigo) => {
    saiu = true;
    for (const s of saidas) s(codigo);
  });
  const matar = () => {
    if (!saiu) processo.kill('SIGKILL');
  };
  try {
    const porta = await lerPorta(o.perfil, processo);
    const base = `http://127.0.0.1:${porta}`;
    const versao = (await (await fetch(`${base}/json/version`)).json()) as {
      'User-Agent'?: string;
    };
    let pagina: { type: string; webSocketDebuggerUrl?: string } | undefined;
    for (let i = 0; i < 50 && !pagina?.webSocketDebuggerUrl; i++) {
      const alvos = (await (await fetch(`${base}/json/list`)).json()) as {
        type: string;
        webSocketDebuggerUrl?: string;
      }[];
      pagina = alvos.find((a) => a.type === 'page');
      if (!pagina) await esperar(100);
    }
    if (!pagina?.webSocketDebuggerUrl) {
      throw new Error('o Chrome abriu sem página');
    }
    const cdp = await ClienteCdp.conectar(pagina.webSocketDebuggerUrl);
    return {
      cdp,
      userAgent: (versao['User-Agent'] ?? '').replace(
        'HeadlessChrome',
        'Chrome',
      ),
      aoSair(ouvinte) {
        if (saiu) ouvinte(processo.exitCode);
        else saidas.push(ouvinte);
      },
      async fechar() {
        cdp.fechar();
        if (saiu) return;
        processo.kill('SIGTERM');
        for (let i = 0; i < 30 && !saiu; i++) await esperar(100);
        matar();
        // Espera o processo sair de fato (os filhos soltam o perfil) antes de quem chamou apagar a pasta.
        for (let i = 0; i < 30 && !saiu; i++) await esperar(100);
      },
    };
  } catch (erro) {
    matar();
    const detalhe = ultimoErro.trim().split('\n').slice(-3).join(' | ');
    throw new Error(
      `${erro instanceof Error ? erro.message : String(erro)}${detalhe ? ` (${detalhe})` : ''}`,
    );
  }
};
