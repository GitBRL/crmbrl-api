/**
 * Serviço de ligações do WhatsApp não oficial SIMULADO (G14), como processo próprio:
 * `node dist/ligacoes/nao-oficial/simulador/main.js`. Para o ambiente dos agentes e demonstrações;
 * nunca com número real. Variáveis: `LIGACOES_WA_PORTA` (3300), `LIGACOES_WA_TOKEN_INTERNO`,
 * `LIGACOES_WA_URL_API` (base da API, ex.: `http://api:3000`), `LIGACOES_WA_SIMULADO_PAREAR_MS` (5000)
 * e `LIGACOES_WA_SIMULADO_ATENDER_MS` (2000).
 */
import { TOKEN_LIGACOES_WA_DESENVOLVIMENTO } from '../../../config/ambiente';
import { ServicoLigacoesWaSimulado } from './servico-simulado';

function numero(nome: string, padrao: number): number {
  const valor = Number(process.env[nome] ?? padrao);
  return Number.isFinite(valor) && valor >= 0 ? valor : padrao;
}

async function principal(): Promise<void> {
  const token =
    process.env.LIGACOES_WA_TOKEN_INTERNO?.trim() ||
    TOKEN_LIGACOES_WA_DESENVOLVIMENTO;
  const simulado = new ServicoLigacoesWaSimulado({
    token,
    urlApi: process.env.LIGACOES_WA_URL_API ?? 'http://localhost:3000',
    esperaPareamentoMs: numero('LIGACOES_WA_SIMULADO_PAREAR_MS', 5000),
    atenderMs: numero('LIGACOES_WA_SIMULADO_ATENDER_MS', 2000),
    log: (texto) => console.log(texto),
  });
  const endereco = await simulado.iniciar(
    numero('LIGACOES_WA_PORTA', 3300),
    '0.0.0.0',
  );
  console.log(
    `[ligacoes-wa simulado] no ar em ${endereco} (SIMULADO: nada vai ao WhatsApp)`,
  );
  const parar = () => {
    void simulado.fechar().then(() => process.exit(0));
  };
  process.on('SIGTERM', parar);
  process.on('SIGINT', parar);
}

void principal();
