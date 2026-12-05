/**
 * Serviço de ligações do WhatsApp não oficial com o motor REAL (WhatsApp Web num Chrome headless por
 * número, G14, R13.31), como processo próprio: `node dist/ligacoes/nao-oficial/motor-whatsapp-web/main.js`
 * (na imagem: comando `ligacoes-wa`). Variáveis:
 * - `LIGACOES_WA_TOKEN_INTERNO` (obrigatório em produção, o mesmo da API), `LIGACOES_WA_URL_API`
 *   (base da API, ex.: `http://api:3000`), `LIGACOES_WA_PORTA` (3300), `LIGACOES_WA_HOST` (0.0.0.0);
 * - `LIGACOES_WA_DADOS` (/dados: perfis do Chrome, um por número; use volume persistente);
 * - `LIGACOES_WA_CHROME` (executável; padrão: o Chromium/Chrome instalado),
 *   `LIGACOES_WA_CHROME_SANDBOX` (true; false só onde o sandbox não funciona, ver README),
 *   `LIGACOES_WA_MAXIMO_NUMEROS` (5; cada Chrome usa ~300–500 MB).
 */
import { TOKEN_LIGACOES_WA_DESENVOLVIMENTO } from '../../../config/ambiente';
import { localizarChrome } from './chrome';
import { ServicoMotorWhatsappWeb } from './servico-motor';

const TAMANHO_MINIMO_DO_TOKEN = 32;

function numero(nome: string, padrao: number): number {
  const valor = Number(process.env[nome] ?? padrao);
  return Number.isFinite(valor) && valor >= 0 ? valor : padrao;
}

function falhar(mensagem: string): never {
  console.error(`[ligacoes-wa] ${mensagem}`);
  process.exit(1);
}

async function principal(): Promise<void> {
  const producao = process.env.NODE_ENV === 'production';
  let token = process.env.LIGACOES_WA_TOKEN_INTERNO?.trim() ?? '';
  if (!token) {
    if (producao)
      falhar('LIGACOES_WA_TOKEN_INTERNO não definido (o mesmo da API).');
    token = TOKEN_LIGACOES_WA_DESENVOLVIMENTO;
    console.warn('[ligacoes-wa] usando o token público de desenvolvimento.');
  } else if (token.length < TAMANHO_MINIMO_DO_TOKEN) {
    falhar(
      `LIGACOES_WA_TOKEN_INTERNO precisa ter pelo menos ${TAMANHO_MINIMO_DO_TOKEN} caracteres.`,
    );
  } else if (producao && token === TOKEN_LIGACOES_WA_DESENVOLVIMENTO) {
    falhar('LIGACOES_WA_TOKEN_INTERNO é o token público de desenvolvimento.');
  }
  const urlApi = process.env.LIGACOES_WA_URL_API?.trim();
  if (!urlApi)
    falhar('LIGACOES_WA_URL_API não definido (ex.: http://api:3000).');
  try {
    new URL(urlApi);
  } catch {
    falhar('LIGACOES_WA_URL_API inválido.');
  }
  const executavel = localizarChrome(process.env.LIGACOES_WA_CHROME);
  if (!executavel) {
    falhar('Chrome/Chromium não encontrado: defina LIGACOES_WA_CHROME.');
  }
  const sandbox =
    (process.env.LIGACOES_WA_CHROME_SANDBOX ?? 'true').trim().toLowerCase() !==
    'false';
  const motor = new ServicoMotorWhatsappWeb({
    token,
    urlApi,
    dados: process.env.LIGACOES_WA_DADOS?.trim() || '/dados',
    chrome: { executavel, sandbox },
    maximoDeNumeros: numero('LIGACOES_WA_MAXIMO_NUMEROS', 5),
    log: (texto) => console.log(texto),
  });
  const endereco = await motor.iniciar(
    numero('LIGACOES_WA_PORTA', 3300),
    process.env.LIGACOES_WA_HOST?.trim() || '0.0.0.0',
  );
  console.log(
    `[ligacoes-wa] motor WhatsApp Web no ar em ${endereco} (Chrome: ${executavel}${sandbox ? '' : ', sem sandbox'})`,
  );
  const reabertos = await motor.reabrirSessoes();
  if (reabertos.length > 0) {
    console.log(
      `[ligacoes-wa] reabrindo ${reabertos.length} número(s) com sessão`,
    );
  }
  let parando = false;
  const parar = () => {
    if (parando) return;
    parando = true;
    void motor
      .fechar()
      .then(() => motor.eventos.aguardar())
      .finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', parar);
  process.on('SIGINT', parar);
  // Uma falha solta de um número (ex.: apagar perfil, Chrome que caiu) não derruba os outros números.
  process.on('unhandledRejection', (erro) => {
    console.error(
      `[ligacoes-wa] erro não tratado (o serviço continua): ${erro instanceof Error ? erro.message : String(erro)}`,
    );
  });
}

void principal();
