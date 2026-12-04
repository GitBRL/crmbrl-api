/**
 * TUDO o que depende do WhatsApp Web por dentro fica neste arquivo (G14, R13.31): endereço, nomes de
 * módulos internos (`window.require('WAWeb…')`), enumerações, seletores e rótulos (aria-label em
 * pt-BR) e o script injetado na página. Uma atualização do WhatsApp Web pode quebrar qualquer coisa
 * daqui: o script registra em `avisos` (e o serviço no log, com o prefixo "[whatsapp-web]") quando
 * não acha um módulo, um botão ou o telefone do chamador.
 *
 * Levantado em 04/12/2026 na prova (TRABALHO/progresso-g14/whatsapp-web-descobertas.md):
 * - chamadas: `WAWebCallCollection` (activeCall, getModelsArray(), pendingOffers), modelo
 *   `WAWebCallModel` (id, peerJid, isVideo, isGroup, outgoing, getState(), peerMicMuted,
 *   wasEverConnected, callLogResult, callFailedReason), estados em `WAWebVoipWaCallEnums.CallState`;
 * - ligar: `WAWebQueryExistsJob.queryWidExists(wid)` (null = sem WhatsApp) e
 *   `WAWebVoipStartCall.startWAWebVoipCall(wid, video, CALL_FROM_UI, LOBBY_ENTRY_POINT, null, {entryTrust})`;
 *   plano B: abrir a conversa (`WAWebFindChatAction` + `WAWebCmd`) e clicar "Ligação de voz";
 * - telefone do outro lado: `peerJid` pode vir como LID (`…@lid`): `WAWebApiContact.getPhoneNumber(lid)`;
 * - telefone próprio: `WAWebUserPrefsMeUser.getMaybeMePnUser()` ou localStorage `last-wid-md`;
 * - QR: atributo `data-ref` do elemento do QR (renova sozinho; expirado mostra um botão de recarregar);
 * - atender/recusar/desligar: botões "Aceitar", "Recusar", "Desligar" (clique real por CDP).
 * - áudio: a voz do cliente sai pelo WebAudio (`AudioNode.connect(AudioDestinationNode)`), não por
 *   trilha WebRTC; o microfone entra por `navigator.mediaDevices.getUserMedia`.
 */

export const URL_WHATSAPP_WEB = 'https://web.whatsapp.com/';
export const ORIGEM_WHATSAPP_WEB = 'https://web.whatsapp.com';

/** Nomes das funções expostas à página por `Runtime.addBinding`. */
export const BINDING_EVENTO = '__brlEvento';
export const BINDING_AUDIO = '__brlAudio';

/** Rótulos (aria-label) dos botões da ligação no WhatsApp Web em pt-BR. */
export const ROTULOS = {
  aceitar: ['Aceitar', 'Atender'],
  recusar: ['Recusar'],
  desligar: ['Desligar', 'Encerrar ligação'],
  ligacaoDeVoz: ['Ligação de voz'],
} as const;

/** Fase da chamada calculada na página a partir de `CallState`. */
export type FaseNaPagina =
  | 'chamando'
  | 'tocando'
  | 'tocando_no_cliente'
  | 'conectando'
  | 'em_andamento'
  | 'outro_aparelho'
  | 'encerrada'
  | 'desconhecida';

/** Uma chamada como a página a vê (só estrutura da chamada; nada de mensagens). */
export interface FotoDeChamada {
  id: string;
  saida: boolean;
  video: boolean;
  grupo: boolean;
  /** Telefone do outro lado (só dígitos) ou null se não deu para resolver (LID sem mapeamento). */
  telefone: string | null;
  nome: string | null;
  /** Nome do `CallState` (diagnóstico). */
  estado: string;
  fase: FaseNaPagina;
  /** Nome do resultado (`callLogResult`), quando houver. */
  resultado: string | null;
  falha: string | null;
  clienteMudo: boolean;
  conectada: boolean;
  /** A chamada saiu da coleção (acabou). */
  fim: boolean;
}

export type SituacaoDaSessao = 'carregando' | 'qr' | 'logado';

/** O que o script injetado manda pelo binding de eventos. */
export interface FotoDaPagina {
  situacao: SituacaoDaSessao;
  qr: string | null;
  telefone: string | null;
  chamadas: FotoDeChamada[];
  /** Captura da voz do cliente ligada? */
  capturando: boolean;
  /** Módulos/elementos não encontrados (para o log). */
  avisos: string[];
}

/**
 * Script injetado antes de qualquer script da página (`Page.addScriptToEvaluateOnNewDocument`).
 * Expõe `window.__brl` com: `capturar(bool)`, `entrada(base64 PCM16 16 kHz)`, `alvo(rotulos)`,
 * `ligar(telefone)`, `abrirConversa(telefone)` e o observador (a cada 250 ms) que manda
 * {@link FotoDaPagina} por `__brlEvento` quando algo muda (e a cada 5 s, como sinal de vida).
 */
export const SCRIPT_DA_PAGINA = String.raw`(() => {
  if (window.__brl) return;
  const brl = (window.__brl = { versao: 1, capturando: false, avisos: [] });
  const avisar = (texto) => { if (!brl.avisos.includes(texto)) { brl.avisos.push(texto); if (brl.avisos.length > 30) brl.avisos.shift(); } };
  const modulo = (nome) => { try { return window.require && window.require(nome); } catch (e) { return null; } };
  const ligarNo = AudioNode.prototype.connect;

  // ---------------- saída: voz do cliente (tudo o que vai aos alto-falantes) ----------------
  let proximoContexto = 1;
  const captadores = new WeakMap();
  const paraBase64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
  function captador(ctx) {
    let c = captadores.get(ctx);
    if (c) return c;
    const proc = ctx.createScriptProcessor(1024, 2, 1);
    c = { id: 'c' + proximoContexto++, proc };
    proc.onaudioprocess = (e) => {
      if (!brl.capturando || typeof window.${BINDING_AUDIO} !== 'function') return;
      const ent = e.inputBuffer;
      const a = ent.getChannelData(0);
      const b = ent.numberOfChannels > 1 ? ent.getChannelData(1) : null;
      const pcm = new Int16Array(a.length);
      for (let i = 0; i < a.length; i++) {
        const v = b ? (a[i] + b[i]) / 2 : a[i];
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      }
      window.${BINDING_AUDIO}(c.id + ':' + ctx.sampleRate + ':' + paraBase64(new Uint8Array(pcm.buffer)));
    };
    ligarNo.call(proc, ctx.destination);
    captadores.set(ctx, c);
    return c;
  }
  AudioNode.prototype.connect = function (destino, ...resto) {
    const r = ligarNo.call(this, destino, ...resto);
    try {
      if (destino instanceof AudioDestinationNode && !(this instanceof ScriptProcessorNode && captadores.get(this.context) && captadores.get(this.context).proc === this)) {
        ligarNo.call(this, captador(this.context).proc);
      }
    } catch (e) { avisar('captura da saída: ' + String(e)); }
    return r;
  };
  brl.capturar = (sim) => { brl.capturando = !!sim; return brl.capturando; };

  // ---------------- entrada: voz do atendente (o "microfone" da página) ----------------
  let mic = null;
  function microfone() {
    if (mic) return mic;
    const ctx = new AudioContext({ sampleRate: 16000 });
    const gerador = ctx.createScriptProcessor(256, 1, 1);
    const m = { ctx, gerador, fila: [], total: 0, maximo: 8000 };
    gerador.onaudioprocess = (e) => {
      const saida = e.outputBuffer.getChannelData(0);
      let i = 0;
      while (i < saida.length && m.fila.length > 0) {
        const p = m.fila[0];
        const n = Math.min(p.dados.length - p.pos, saida.length - i);
        saida.set(p.dados.subarray(p.pos, p.pos + n), i);
        i += n; p.pos += n; m.total -= n;
        if (p.pos >= p.dados.length) m.fila.shift();
      }
      if (i < saida.length) saida.fill(0, i);
    };
    const mudo = ctx.createGain(); mudo.gain.value = 0;
    ligarNo.call(gerador, mudo); ligarNo.call(mudo, ctx.destination);
    ctx.resume().catch(() => {});
    mic = m;
    return m;
  }
  brl.entrada = (b64) => {
    const m = microfone();
    if (m.ctx.state !== 'running') m.ctx.resume().catch(() => {});
    const bin = atob(b64);
    const n = bin.length >> 1;
    const dados = new Float32Array(n);
    for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v >= 32768) v -= 65536; dados[i] = v / 32768; }
    m.fila.push({ dados, pos: 0 }); m.total += n;
    while (m.total > m.maximo && m.fila.length > 1) { const p = m.fila.shift(); m.total -= p.dados.length - p.pos; }
    return m.total;
  };
  const gumOriginal = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices) : null;
  if (gumOriginal) {
    navigator.mediaDevices.getUserMedia = async (restricoes) => {
      if (!restricoes || !restricoes.audio) return gumOriginal(restricoes);
      const m = microfone();
      const destino = m.ctx.createMediaStreamDestination();
      ligarNo.call(m.gerador, destino);
      if (restricoes.video) { const v = await gumOriginal({ video: restricoes.video }); v.getVideoTracks().forEach((t) => destino.stream.addTrack(t)); }
      return destino.stream;
    };
  } else { avisar('navigator.mediaDevices.getUserMedia ausente'); }

  // ---------------- cliques: centro do botão visível com o aria-label pedido ----------------
  brl.alvo = (rotulos) => {
    for (const rotulo of rotulos) {
      for (const el of document.querySelectorAll('[aria-label="' + rotulo.replace(/"/g, '') + '"]')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
    }
    return null;
  };

  // ---------------- telefones ----------------
  function telefoneDoWid(wid) {
    if (!wid) return null;
    try {
      if (wid.server === 'lid') {
        const contato = modulo('WAWebApiContact');
        if (!contato || !contato.getPhoneNumber) { avisar('WAWebApiContact.getPhoneNumber ausente'); return null; }
        const pn = contato.getPhoneNumber(wid);
        if (!pn) { avisar('LID sem telefone conhecido (chamador sem mapeamento)'); return null; }
        return String(pn.user || '').replace(/\D/g, '') || null;
      }
      return String(wid.user || '').replace(/\D/g, '') || null;
    } catch (e) { avisar('telefone do wid: ' + String(e)); return null; }
  }
  function nomeDoWid(wid) {
    try {
      const cc = modulo('WAWebContactCollection');
      const c = cc && cc.ContactCollection && cc.ContactCollection.get(wid);
      return (c && (c.name || c.pushname || c.verifiedName)) || null;
    } catch (e) { return null; }
  }
  function meuTelefone() {
    try {
      const me = modulo('WAWebUserPrefsMeUser');
      const u = me && me.getMaybeMePnUser && me.getMaybeMePnUser();
      if (u && u.user) return String(u.user).replace(/\D/g, '');
    } catch (e) { /* tenta o localStorage */ }
    try {
      const v = localStorage.getItem('last-wid-md');
      if (!v) return null;
      return String(JSON.parse(v)).split(/[:@]/)[0].replace(/\D/g, '') || null;
    } catch (e) { return null; }
  }

  // ---------------- ligar ----------------
  function widDoTelefone(telefone) {
    const f = modulo('WAWebWidFactory');
    if (!f || !f.createWid) throw new Error('WAWebWidFactory.createWid ausente');
    return f.createWid(String(telefone).replace(/\D/g, '') + '@c.us');
  }
  brl.existe = async (telefone) => {
    const q = modulo('WAWebQueryExistsJob');
    if (!q || !q.queryWidExists) { avisar('WAWebQueryExistsJob.queryWidExists ausente'); return { erro: 'modulo_ausente' }; }
    const r = await q.queryWidExists(widDoTelefone(telefone));
    if (!r) return { existe: false };
    return { existe: true };
  };
  async function widParaLigar(telefone) {
    const wid = widDoTelefone(telefone);
    const q = modulo('WAWebQueryExistsJob');
    if (!q || !q.queryWidExists) { avisar('WAWebQueryExistsJob.queryWidExists ausente'); return { wid }; }
    const r = await q.queryWidExists(wid);
    if (!r) return { semWhatsapp: true };
    const achado = (r.result && r.result.wid) || r.wid || wid;
    return { wid: achado };
  }
  brl.ligar = async (telefone) => {
    try {
      const alvo = await widParaLigar(telefone);
      if (alvo.semWhatsapp) return { erro: 'sem_whatsapp' };
      const sc = modulo('WAWebVoipStartCall');
      const ui = modulo('WAWebWamEnumCallFromUi');
      const lobby = modulo('WAWebWamEnumLobbyEntryPointType');
      if (!sc || !sc.startWAWebVoipCall) { avisar('WAWebVoipStartCall.startWAWebVoipCall ausente'); return { erro: 'modulo_ausente' }; }
      const deOnde = (ui && ui.CALL_FROM_UI && ui.CALL_FROM_UI.CHAT_LIST) || 27;
      const entrada = (lobby && lobby.LOBBY_ENTRY_POINT_TYPE && lobby.LOBBY_ENTRY_POINT_TYPE.NOT_OPENED);
      const r = await sc.startWAWebVoipCall(alvo.wid, false, deOnde, entrada, null, { entryTrust: 'user_gesture' });
      return { ok: r !== false };
    } catch (e) { avisar('ligar: ' + String(e)); return { erro: 'falhou', detalhe: String(e).slice(0, 200) }; }
  };
  // Plano B: abre a conversa (sem recarregar a página) para o serviço clicar em "Ligação de voz".
  brl.abrirConversa = async (telefone) => {
    try {
      const alvo = await widParaLigar(telefone);
      if (alvo.semWhatsapp) return { erro: 'sem_whatsapp' };
      const fc = modulo('WAWebFindChatAction');
      const cmd = modulo('WAWebCmd');
      if (!fc || !fc.findOrCreateLatestChat || !cmd || !cmd.Cmd) { avisar('WAWebFindChatAction/WAWebCmd ausentes'); return { erro: 'modulo_ausente' }; }
      const r = await fc.findOrCreateLatestChat(alvo.wid);
      const chat = (r && r.chat) || r;
      await cmd.Cmd.openChatBottom({ chat });
      return { ok: true };
    } catch (e) { avisar('abrir conversa: ' + String(e)); return { erro: 'falhou', detalhe: String(e).slice(0, 200) }; }
  };

  // ---------------- observador ----------------
  const conhecidas = new Map();
  const finalizadas = new Set();
  const ausentes = new Map();
  function fase(estado, nome, saida) {
    switch (nome) {
      case 'Calling': case 'PreCalling': case 'CallBCallStarting': return saida ? 'chamando' : 'tocando';
      case 'PreacceptReceived': return saida ? 'tocando_no_cliente' : 'tocando';
      case 'ReceivedCall': case 'ReceivedCallWithoutOffer': case 'Screening': return 'tocando';
      case 'AcceptSent': case 'AcceptReceived': return 'conectando';
      case 'CallActive': case 'Rejoining': case 'ConnectedLonely': return 'em_andamento';
      case 'CallActiveElseWhere': return 'outro_aparelho';
      case 'None': case 'CallStateEnding': return 'encerrada';
      default: return 'desconhecida';
    }
  }
  function nomeDoEnum(en, valor) {
    try { if (en && en.getName) return en.getName(valor) || String(valor); } catch (e) { /* segue */ }
    return valor == null ? null : String(valor);
  }
  function fotos() {
    const C = modulo('WAWebCallCollection');
    const E = modulo('WAWebVoipWaCallEnums');
    if (!C) { avisar('WAWebCallCollection ausente'); return []; }
    const presentes = new Set();
    const juntar = (m) => { if (m && typeof m === 'object' && m.id && typeof m.getState === 'function') presentes.add(m); };
    juntar(C.activeCall);
    try { (C.getModelsArray ? C.getModelsArray() : []).forEach(juntar); } catch (e) { avisar('CallCollection.getModelsArray: ' + String(e)); }
    try { if (C.pendingOffers && typeof C.pendingOffers === 'object') Object.values(C.pendingOffers).forEach(juntar); } catch (e) { /* opcional */ }
    for (const m of presentes) if (!finalizadas.has(m.id) && !conhecidas.has(m.id)) conhecidas.set(m.id, m);
    const saida = [];
    for (const [id, m] of conhecidas) {
      let estadoNum = null;
      try { estadoNum = m.getState(); } catch (e) { estadoNum = m.state; }
      const nome = nomeDoEnum(E && E.CallState, estadoNum) || 'desconhecido';
      const f = fase(estadoNum, nome, !!m.outgoing);
      if (presentes.has(m)) ausentes.delete(id); else ausentes.set(id, (ausentes.get(id) || 0) + 1);
      const fim = (ausentes.get(id) || 0) >= 2 || (f === 'encerrada' && (m.wasEverActive || m.wasEverConnected || (ausentes.get(id) || 0) >= 1));
      if (f === 'desconhecida') avisar('CallState desconhecido: ' + nome);
      const peer = m.peerJid || null;
      saida.push({
        id: String(id), saida: !!m.outgoing, video: !!m.isVideo, grupo: !!m.isGroup,
        telefone: telefoneDoWid(peer), nome: m.outgoing ? null : nomeDoWid(peer),
        estado: nome, fase: fim ? 'encerrada' : f,
        resultado: nomeDoEnum(E && E.CallLogResult, m.callLogResult),
        falha: m.callFailedReason == null ? null : String(m.callFailedReason),
        clienteMudo: !!m.peerMicMuted, conectada: !!m.wasEverConnected, fim,
      });
      if (fim) { conhecidas.delete(id); ausentes.delete(id); finalizadas.add(id); if (finalizadas.size > 200) finalizadas.delete(finalizadas.values().next().value); }
    }
    return saida;
  }
  let ultimoRecarregar = 0;
  function sessao() {
    const el = document.querySelector('[data-ref]');
    const qr = el ? el.getAttribute('data-ref') : null;
    if (qr) return { situacao: 'qr', qr, telefone: null };
    const telefone = meuTelefone();
    const app = document.querySelector('#app');
    if (telefone && window.require && modulo('WAWebCallCollection')) return { situacao: 'logado', qr: null, telefone };
    // QR expirado: a página mostra um botão de recarregar no lugar do QR.
    const recarregar = !telefone && document.querySelector('[data-icon^="refresh"]');
    if (recarregar && Date.now() - ultimoRecarregar > 10000) {
      ultimoRecarregar = Date.now();
      const botao = recarregar.closest('button,[role=button]') || recarregar.parentElement;
      if (botao) botao.click();
    }
    return { situacao: app && !telefone && document.querySelector('canvas') ? 'qr' : 'carregando', qr: null, telefone: null };
  }
  let ultimo = '';
  let ultimoEnvio = 0;
  setInterval(() => {
    if (typeof window.${BINDING_EVENTO} !== 'function') return;
    let foto;
    try {
      const s = sessao();
      foto = { situacao: s.situacao, qr: s.qr, telefone: s.telefone, chamadas: s.situacao === 'logado' ? fotos() : [], capturando: brl.capturando, avisos: brl.avisos.slice() };
    } catch (e) { avisar('observador: ' + String(e)); return; }
    const texto = JSON.stringify(foto);
    const agora = Date.now();
    if (texto !== ultimo || agora - ultimoEnvio > 5000 || foto.chamadas.some((c) => c.fim)) {
      ultimo = texto; ultimoEnvio = agora;
      window.${BINDING_EVENTO}(texto);
    }
  }, 250);
})();`;

/** Expressões avaliadas na página (`Runtime.evaluate`). */
export const EXPRESSOES = {
  capturar: (sim: boolean) =>
    `window.__brl ? window.__brl.capturar(${sim ? 'true' : 'false'}) : null`,
  entrada: (base64: string) =>
    `window.__brl ? window.__brl.entrada(${JSON.stringify(base64)}) : -1`,
  alvo: (rotulos: readonly string[]) =>
    `window.__brl ? window.__brl.alvo(${JSON.stringify(rotulos)}) : null`,
  ligar: (telefone: string) =>
    `window.__brl ? window.__brl.ligar(${JSON.stringify(telefone)}) : ({ erro: 'script_ausente' })`,
  abrirConversa: (telefone: string) =>
    `window.__brl ? window.__brl.abrirConversa(${JSON.stringify(telefone)}) : ({ erro: 'script_ausente' })`,
  /**
   * Desconecta o aparelho (some da lista "Aparelhos conectados" do celular) antes de apagar o perfil:
   * `WAWebSocketModel.Socket.logout('user_initiated')`. Melhor esforço; não espera mais que 5 s.
   */
  sair: () =>
    `(async () => { try { const s = window.require('WAWebSocketModel'); await Promise.race([s.Socket.logout('user_initiated'), new Promise((r) => setTimeout(r, 5000))]); return true; } catch (e) { return String(e); } })()`,
} as const;

/** Lê (com validação mínima) a foto mandada pelo script. */
export function lerFotoDaPagina(carga: string): FotoDaPagina | null {
  let dados: unknown;
  try {
    dados = JSON.parse(carga);
  } catch {
    return null;
  }
  if (!dados || typeof dados !== 'object') return null;
  const d = dados as Partial<FotoDaPagina>;
  if (
    d.situacao !== 'carregando' &&
    d.situacao !== 'qr' &&
    d.situacao !== 'logado'
  ) {
    return null;
  }
  return {
    situacao: d.situacao,
    qr: typeof d.qr === 'string' && d.qr ? d.qr : null,
    telefone: typeof d.telefone === 'string' && d.telefone ? d.telefone : null,
    chamadas: Array.isArray(d.chamadas)
      ? d.chamadas.filter(
          (c): c is FotoDeChamada =>
            !!c && typeof c === 'object' && typeof c.id === 'string',
        )
      : [],
    capturando: d.capturando === true,
    avisos: Array.isArray(d.avisos)
      ? d.avisos.filter((a): a is string => typeof a === 'string')
      : [],
  };
}
