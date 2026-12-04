import type { MensagemEmail } from './email.service';

const MARCA = 'BRL CRM';

const FONTE =
  "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const FONTE_MONO =
  "ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace";

const COR = {
  tela: '#f5f5f7',
  cartao: '#ffffff',
  borda: '#e8e8ed',
  titulo: '#1d1d1f',
  corpo: '#424245',
  sutil: '#6e6e73',
  rodape: '#86868b',
  acento: '#1d1d1f',
  acentoTexto: '#ffffff',
  caixa: '#f5f5f7',
} as const;

interface CorpoEmail {
  preHeader: string;
  titulo: string;
  paragrafos: string[];
  botao: { texto: string; link: string };
  selo?: string;
  rodape: string[];
}

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatarDataHora(data: Date): string {
  return data.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] || nome;
}

function montarHtml(corpo: CorpoEmail): string {
  const paragrafos = corpo.paragrafos
    .map(
      (paragrafo, indice) =>
        `<p class="corpo" style="margin:${indice === 0 ? '0' : '14px'} 0 0;font:400 16px/1.65 ${FONTE};color:${COR.corpo};">${escaparHtml(paragrafo)}</p>`,
    )
    .join('\n                  ');

  const selo = corpo.selo
    ? `
              <tr>
                <td class="recheio" style="padding:26px 44px 0;">
                  <span class="selo" style="display:inline-block;padding:8px 14px;border-radius:999px;background:${COR.caixa};border:1px solid ${COR.borda};font:500 13px/1 ${FONTE};color:${COR.sutil};">${escaparHtml(corpo.selo)}</span>
                </td>
              </tr>`
    : '';

  const rodape = corpo.rodape
    .map(
      (linha) =>
        `<p class="rodape" style="margin:0 0 6px;font:400 12px/1.6 ${FONTE};color:${COR.rodape};">${escaparHtml(linha)}</p>`,
    )
    .join('\n            ');

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escaparHtml(corpo.titulo)}</title>
<style>
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  body { margin:0; padding:0; width:100% !important; -webkit-text-size-adjust:100%; }
  a { text-decoration:none; }
  img { border:0; line-height:100%; }
  @media (prefers-color-scheme: dark) {
    .tela { background:#000000 !important; }
    .cartao { background:#1c1c1e !important; border-color:#2c2c2e !important; }
    .titulo { color:#f5f5f7 !important; }
    .corpo { color:#aeaeb2 !important; }
    .marca, .rodape, .sutil { color:#8e8e93 !important; }
    .selo, .caixa { background:#2c2c2e !important; border-color:#3a3a3c !important; color:#aeaeb2 !important; }
    .endereco { color:#aeaeb2 !important; }
    .linha { background:#2c2c2e !important; }
    .botao { background:#f5f5f7 !important; }
    .botao-texto { color:#1d1d1f !important; }
  }
  @media only screen and (max-width: 600px) {
    .recheio { padding-left:28px !important; padding-right:28px !important; }
    .titulo { font-size:25px !important; }
    .botao-texto { display:block !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${COR.tela};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escaparHtml(corpo.preHeader)}</div>
<table class="tela" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COR.tela};">
  <tr>
    <td align="center" style="padding:40px 16px 48px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto;">
        <tr>
          <td align="center" style="padding:0 0 22px;">
            <span class="marca" style="font:600 12px/1 ${FONTE};letter-spacing:0.16em;text-transform:uppercase;color:${COR.rodape};">${escaparHtml(MARCA)}</span>
          </td>
        </tr>
        <tr>
          <td class="cartao" style="background:${COR.cartao};border:1px solid ${COR.borda};border-radius:20px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td class="recheio" style="padding:44px 44px 0;">
                  <h1 class="titulo" style="margin:0;font:600 28px/1.25 ${FONTE};letter-spacing:-0.022em;color:${COR.titulo};">${escaparHtml(corpo.titulo)}</h1>
                </td>
              </tr>
              <tr>
                <td class="recheio" style="padding:18px 44px 0;">
                  ${paragrafos}
                </td>
              </tr>
              <tr>
                <td class="recheio" style="padding:30px 44px 0;">
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td class="botao" align="center" bgcolor="${COR.acento}" style="border-radius:999px;background:${COR.acento};">
                        <a class="botao-texto" href="${escaparHtml(corpo.botao.link)}" style="display:inline-block;padding:15px 34px;border-radius:999px;font:500 16px/1 ${FONTE};letter-spacing:-0.01em;color:${COR.acentoTexto};">${escaparHtml(corpo.botao.texto)}</a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>${selo}
              <tr>
                <td class="recheio" style="padding:34px 44px 0;">
                  <div class="linha" style="height:1px;background:${COR.borda};font-size:0;line-height:1px;">&nbsp;</div>
                </td>
              </tr>
              <tr>
                <td class="recheio" style="padding:22px 44px 40px;">
                  <p class="sutil" style="margin:0 0 10px;font:400 13px/1.6 ${FONTE};color:${COR.sutil};">Se o botão não abrir, copie este endereço no navegador:</p>
                  <div class="caixa" style="padding:12px 14px;border-radius:12px;background:${COR.caixa};border:1px solid ${COR.borda};">
                    <span class="endereco" style="font:400 12px/1.6 ${FONTE_MONO};color:${COR.sutil};word-break:break-all;">${escaparHtml(corpo.botao.link)}</span>
                  </div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td align="center" style="padding:24px 12px 0;">
            ${rodape}
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

function montarTexto(corpo: CorpoEmail): string {
  const linhas = [
    corpo.titulo,
    '',
    ...corpo.paragrafos,
    '',
    `${corpo.botao.texto}:`,
    corpo.botao.link,
  ];
  if (corpo.selo) {
    linhas.push('', corpo.selo);
  }
  linhas.push('', '--', ...corpo.rodape);
  return linhas.join('\n');
}

function montarMensagem(para: string, corpo: CorpoEmail): MensagemEmail {
  return {
    para,
    assunto: corpo.titulo,
    texto: montarTexto(corpo),
    html: montarHtml(corpo),
  };
}

/** Convite para definir a primeira senha (R2.8). */
export function modeloConvite(dados: {
  para: string;
  nome: string;
  link: string;
  expiraEm: Date;
}): MensagemEmail {
  return montarMensagem(dados.para, {
    preHeader: `${primeiroNome(dados.nome)}, defina sua senha para entrar no ${MARCA}.`,
    titulo: 'Seu acesso ao BRL CRM',
    paragrafos: [
      `Olá, ${dados.nome}.`,
      `Sua conta no ${MARCA} está criada. Falta só definir uma senha para você entrar.`,
    ],
    botao: { texto: 'Definir minha senha', link: dados.link },
    selo: `Válido até ${formatarDataHora(dados.expiraEm)} · uso único`,
    rodape: [
      `${MARCA} · mensagem automática, não é preciso responder.`,
      'Se você não esperava este convite, ignore este e-mail.',
    ],
  });
}

/** Redefinição de senha ("esqueci minha senha", R2.8). */
export function modeloRedefinicao(dados: {
  para: string;
  nome: string;
  link: string;
  expiraEm: Date;
}): MensagemEmail {
  return montarMensagem(dados.para, {
    preHeader: `${primeiroNome(dados.nome)}, crie uma nova senha para o ${MARCA}.`,
    titulo: 'Redefinição de senha do BRL CRM',
    paragrafos: [
      `Olá, ${dados.nome}.`,
      'Recebemos um pedido para redefinir a sua senha. Use o botão abaixo para criar uma nova.',
      'Se não foi você, ignore este e-mail: sua senha continua a mesma.',
    ],
    botao: { texto: 'Redefinir minha senha', link: dados.link },
    selo: `Válido até ${formatarDataHora(dados.expiraEm)} · uso único`,
    rodape: [
      `${MARCA} · mensagem automática, não é preciso responder.`,
      'Nunca compartilhe este link com outras pessoas.',
    ],
  });
}
