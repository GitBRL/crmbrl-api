import { randomBytes } from 'node:crypto';
import { request as requestHttp } from 'node:http';
import type { Duplex } from 'node:stream';
import request from 'supertest';
import type { Canal, WhatsappNumero } from '../src/generated/prisma/client';
import { FILA_TOQUE_ESGOTADO } from '../src/ligacoes/ligacoes.constantes';
import { ServicoLigacoesWaSimulado } from '../src/ligacoes/nao-oficial/simulador/servico-simulado';
import {
  LeitorDeQuadros,
  OPCODE,
  type Quadro,
  quadro,
} from '../src/ligacoes/nao-oficial/simulador/websocket-minimo';
import { type CenarioDoAtendimento, montarCenario } from './atendimento-apoio';
import {
  type AppTeste,
  type ClienteHttp,
  conectarTempoReal,
  criarAppTeste,
  criarCanalWhatsapp,
  criarContato,
  drenarFilas,
  entrarComo,
  esperarEvento,
  fecharSockets,
  ORIGEM_DE_TESTE,
  type SocketDeTeste,
} from './utils';

const TOKEN = 'token-de-teste-do-ligacoes-wa-0123456789abcdef';
const TELEFONE = '5511977776666';

/** Um WebSocket de teste sobre o upgrade cru (cookie e origem como o navegador mandaria). */
async function abrirAudio(
  base: string,
  ligacaoId: string,
  cookie: string | undefined,
): Promise<
  | { status: number }
  | {
      status: 101;
      mensagens: Quadro[];
      proxima: (opcode?: number) => Promise<Quadro>;
      enviar: (opcode: number, dados: Buffer) => void;
      fechar: () => void;
    }
> {
  return new Promise((resolver, rejeitar) => {
    const pedido = requestHttp(
      `${base}/api/v1/ligacoes/${ligacaoId}/audio-ao-vivo`,
      {
        headers: {
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': randomBytes(16).toString('base64'),
          origin: ORIGEM_DE_TESTE,
          ...(cookie ? { cookie } : {}),
        },
      },
    );
    pedido.on('error', rejeitar);
    pedido.on('response', (resposta) => {
      resposta.resume();
      resolver({ status: resposta.statusCode ?? 0 });
    });
    pedido.on('upgrade', (_resposta, socket: Duplex, cabeca: Buffer) => {
      const leitor = new LeitorDeQuadros();
      // O primeiro quadro pode vir colado na resposta 101.
      const mensagens: Quadro[] = leitor.empurrar(cabeca);
      const esperando: Array<() => void> = [];
      socket.on('data', (pedaco: Buffer) => {
        mensagens.push(...leitor.empurrar(pedaco));
        esperando.splice(0).forEach((f) => f());
      });
      socket.on('close', () => esperando.splice(0).forEach((f) => f()));
      const proxima = async (opcode?: number): Promise<Quadro> => {
        const prazo = Date.now() + 3000;
        for (;;) {
          const i = mensagens.findIndex(
            (m) => opcode === undefined || m.opcode === opcode,
          );
          if (i >= 0) {
            return mensagens.splice(i, 1)[0] as Quadro;
          }
          if (Date.now() > prazo) {
            throw new Error(`nenhum quadro ${opcode ?? ''} chegou`);
          }
          await new Promise<void>((r) => {
            esperando.push(r);
            setTimeout(r, 100);
          });
        }
      };
      resolver({
        status: 101,
        mensagens,
        proxima,
        enviar: (opcode, dados) => socket.write(quadro(opcode, dados, true)),
        fechar: () => socket.destroy(),
      });
    });
    pedido.end();
  });
}

/**
 * G14 — ligações de voz pelo WhatsApp não oficial (R13.31), com o serviço `ligacoes-wa` SIMULADO
 * (mesmo contrato HTTP/WS do serviço real): parear, receber→tocar→atender→encerrar, perdida em 45 s,
 * atendida no celular, ligar, idempotência dos eventos e o áudio ao vivo só para o atendente.
 */
describe('WhatsApp não oficial — ligações pelo CRM (e2e)', () => {
  let t: AppTeste;
  let simulado: ServicoLigacoesWaSimulado;
  let urlSimulado: string;
  let base: string;
  let cenario: CenarioDoAtendimento;
  let admin: ClienteHttp;
  let ana: ClienteHttp;
  let bruno: ClienteHttp;
  let canal: Canal;
  let numero: WhatsappNumero;
  let sockets: SocketDeTeste[] = [];

  beforeAll(async () => {
    simulado = new ServicoLigacoesWaSimulado({
      token: TOKEN,
      esperaPareamentoMs: 0,
      atenderMs: 0,
      esperasMs: [50, 100, 200],
    });
    urlSimulado = await simulado.iniciar();
    t = await criarAppTeste({
      variaveis: {
        LIGACOES_WA_URL_INTERNA: urlSimulado,
        LIGACOES_WA_TOKEN_INTERNO: TOKEN,
      },
    });
    base = await t.escutar();
    simulado.definirUrlApi(base);
  });
  beforeEach(async () => {
    await t.limparBanco();
    simulado.limpar();
    cenario = await montarCenario(t, { membros: 2 });
    admin = await entrarComo(t, cenario.admin);
    ana = await entrarComo(t, cenario.comercial.membros[0]!);
    bruno = await entrarComo(t, cenario.comercial.membros[1]!);
    ({ canal, numero } = await criarCanalWhatsapp(t, {
      filaPadrao: cenario.fila,
      status: 'CONECTADO',
      telefone: '5511900001111',
    }));
    // Sem responsável (fila manual): a ligação toca para todos os atendentes livres da fila.
    await t.prisma.filaAtendimento.update({
      where: { id: cenario.fila.id },
      data: { estrategia: 'MANUAL' },
    });
  });
  afterEach(() => {
    fecharSockets(...sockets);
    sockets = [];
  });
  afterAll(async () => {
    await t.fechar();
    await simulado.fechar();
  });

  async function conectar(cliente: ClienteHttp): Promise<SocketDeTeste> {
    const socket = await conectarTempoReal(t, cliente);
    sockets.push(socket);
    return socket;
  }

  async function simular(caminho: string, corpo: object = {}): Promise<any> {
    const resposta = await fetch(`${urlSimulado}${caminho}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-token-interno': TOKEN },
      body: JSON.stringify(corpo),
    });
    expect(resposta.status).toBeLessThan(300);
    const dados = (await resposta.json()) as unknown;
    await simulado.aguardarEventos();
    return dados;
  }

  /** Liga a opção e conclui o pareamento (QR lido). */
  async function habilitar(): Promise<void> {
    await admin
      .post(`/api/v1/whatsapp/numeros/${numero.id}/ligacoes/parear`)
      .expect(200);
    await simular(`/simulador/numeros/${numero.id}/ler-qr`);
  }

  async function receber(socket: SocketDeTeste, telefone = TELEFONE) {
    const tocando = esperarEvento<any>(socket, 'ligacao.tocando');
    const { idChamada } = (await simular('/simulador/receber', {
      numeroId: numero.id,
      telefone,
      nome: 'Maria Ligou',
    })) as { idChamada: string };
    return { idChamada, tocando: await tocando };
  }

  const ligacao = (id: string) =>
    t.prisma.ligacao.findUniqueOrThrow({ where: { id } });

  it('cenário 490 — R13.31 — Admin liga as ligações pelo CRM: QR (data URL e tempo real), conecta, aparece em "Ligar" e desliga', async () => {
    const socketAdmin = await conectar(admin);
    const qrAoVivo = esperarEvento<any>(socketAdmin, 'whatsapp.ligacoes');
    await ana
      .post(`/api/v1/whatsapp/numeros/${numero.id}/ligacoes/parear`)
      .expect(403);
    const pareando = await admin
      .post(`/api/v1/whatsapp/numeros/${numero.id}/ligacoes/parear`)
      .expect(200);
    expect(pareando.body).toMatchObject({
      numeroId: numero.id,
      canalId: canal.id,
      ativas: true,
      estado: 'PAREANDO',
      qr: expect.stringMatching(/^data:image\/png;base64,/),
      qrExpiraEm: expect.any(String),
    });
    expect(await qrAoVivo).toMatchObject({
      numeroId: numero.id,
      estado: 'PAREANDO',
    });
    // O QR pode renovar antes: guarda todos e confere o último.
    const estados: any[] = [];
    socketAdmin.on('whatsapp.ligacoes', (carga: any) => estados.push(carga));
    await simular(`/simulador/numeros/${numero.id}/ler-qr`);
    for (let i = 0; i < 30 && estados.at(-1)?.estado !== 'CONECTADO'; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(estados.at(-1)).toMatchObject({
      estado: 'CONECTADO',
      ativas: true,
      telefone: '5511900001111',
      qr: null,
    });
    const detalhe = await admin
      .get(`/api/v1/whatsapp/numeros/${numero.id}`)
      .expect(200);
    expect(detalhe.body.ligacoes).toMatchObject({
      ativas: true,
      estado: 'CONECTADO',
      telefone: '5511900001111',
      conectadoEm: expect.any(String),
    });
    const canais = await ana.get('/api/v1/ligacoes/canais').expect(200);
    expect(canais.body).toEqual([
      {
        id: canal.id,
        nome: canal.nome,
        botaoVisivel: true,
        provedor: 'WHATSAPP_NAO_OFICIAL',
        numeroId: numero.id,
      },
    ]);
    // Desligar: some de "Ligar", apaga a sessão no serviço e vai para a auditoria.
    const desligado = await admin
      .delete(`/api/v1/whatsapp/numeros/${numero.id}/ligacoes`)
      .expect(200);
    expect(desligado.body).toMatchObject({
      ativas: false,
      estado: 'DESCONECTADO',
    });
    expect((await ana.get('/api/v1/ligacoes/canais').expect(200)).body).toEqual(
      [],
    );
    const estado = await fetch(`${urlSimulado}/numeros/${numero.id}/estado`, {
      headers: { 'x-token-interno': TOKEN },
    });
    expect(await estado.json()).toMatchObject({ estado: 'DESCONECTADO' });
    const acoes = await t.prisma.eventoAuditoria.findMany({
      where: { entidade: 'whatsapp_numero', entidadeId: numero.id },
      select: { acao: true },
    });
    expect(acoes.map((a: { acao: string }) => a.acao)).toEqual(
      expect.arrayContaining([
        'whatsapp.ligacoes_ativadas',
        'whatsapp.ligacoes_desativadas',
      ]),
    );
  });

  it('cenário 491 — R13.31 — recebida toca para a fila (45 s), o primeiro leva, o outro para de tocar; encerrar desliga no WhatsApp e fecha com duração', async () => {
    await habilitar();
    const socketAna = await conectar(ana);
    const socketBruno = await conectar(bruno);
    const tocandoBruno = esperarEvento<any>(socketBruno, 'ligacao.tocando');
    const { idChamada, tocando } = await receber(socketAna);
    await tocandoBruno;
    expect(tocando).toMatchObject({
      provedor: 'WHATSAPP_NAO_OFICIAL',
      ofertaSdp: null,
      canal: { id: canal.id },
      contato: { telefone: TELEFONE },
    });
    const criada = await ligacao(tocando.ligacaoId);
    expect(criada).toMatchObject({
      provedor: 'WHATSAPP_NAO_OFICIAL',
      direcao: 'RECEBIDA',
      estado: 'TOCANDO',
      idMeta: idChamada,
      canalId: canal.id,
    });
    const toque = criada.expiraEm!.getTime() - Date.now();
    expect(toque).toBeGreaterThan(40_000);
    expect(toque).toBeLessThanOrEqual(45_000);

    const deixouBruno = esperarEvento<any>(
      socketBruno,
      'ligacao.deixou_de_tocar',
    );
    const atendida = await ana
      .post(`/api/v1/ligacoes/${tocando.ligacaoId}/atender`, {})
      .expect(200);
    expect(atendida.body).toMatchObject({
      estado: 'EM_ANDAMENTO',
      provedor: 'WHATSAPP_NAO_OFICIAL',
    });
    expect(await deixouBruno).toMatchObject({ motivo: 'atendida_por_outro' });
    const segundo = await bruno
      .post(`/api/v1/ligacoes/${tocando.ligacaoId}/atender`, {})
      .expect(409);
    expect(segundo.body.detalhes).toMatchObject({
      motivo: 'ligacao_encerrada',
    });
    await simulado.aguardarEventos();
    expect(
      simulado.entregues.filter((e) => e.tipo === 'ligacao.atendida'),
    ).toEqual([expect.objectContaining({ idChamada, dados: { por: 'crm' } })]);
    // Atual: a ligação em curso da Ana inclui o não oficial.
    const ativas = await ana.get('/api/v1/ligacoes/ativas').expect(200);
    expect(ativas.body.emAndamento).toMatchObject({ id: tocando.ligacaoId });

    const encerrada = esperarEvento<any>(socketAna, 'ligacao.encerrada');
    await ana
      .post(`/api/v1/ligacoes/${tocando.ligacaoId}/encerrar`)
      .expect(200);
    await simulado.aguardarEventos();
    expect(await encerrada).toMatchObject({
      ligacaoId: tocando.ligacaoId,
      estado: 'ENCERRADA',
      motivo: 'encerrada_pelo_atendente',
    });
    const fim = await ligacao(tocando.ligacaoId);
    expect(fim).toMatchObject({
      estado: 'ENCERRADA',
      atendenteId: cenario.comercial.membros[0]!.id,
    });
    expect(fim.duracaoSegundos).not.toBeNull();
    // Atividade de ligação concluída e aviso na conversa, como as outras ligações.
    const atividade = await t.prisma.atividade.findUniqueOrThrow({
      where: { id: fim.atividadeId! },
    });
    expect(atividade).toMatchObject({ tipo: 'LIGACAO', status: 'CONCLUIDA' });
    const avisos = await t.prisma.mensagem.findMany({
      where: { conversaId: fim.conversaId!, direcao: 'SISTEMA' },
    });
    expect(avisos.length).toBeGreaterThan(0);
  });

  it('cenário 492 — R13.31 — ninguém atende em 45 s: PERDIDA, recusa no WhatsApp, retorno e notificação, sem mensagem automática', async () => {
    await habilitar();
    await criarContato(t, {
      nome: 'Maria da Silva',
      telefone: TELEFONE,
      responsavel: cenario.comercial.membros[0]!.id,
    });
    const socketAna = await conectar(ana);
    const { idChamada, tocando } = await receber(socketAna);
    expect(tocando.contato.nome).toBe('Maria da Silva');
    const deixou = esperarEvento<any>(socketAna, 'ligacao.deixou_de_tocar');
    await drenarFilas(t, FILA_TOQUE_ESGOTADO, { incluirAgendados: true });
    expect(await deixou).toMatchObject({ motivo: 'tempo_esgotado' });
    await simulado.aguardarEventos();
    const perdida = await ligacao(tocando.ligacaoId);
    expect(perdida).toMatchObject({
      estado: 'PERDIDA',
      motivo: 'tempo_esgotado',
    });
    // A recusa foi ao WhatsApp (o fim que o serviço mandou depois não muda nada).
    expect(simulado.entregues).toContainEqual(
      expect.objectContaining({
        tipo: 'ligacao.encerrada',
        idChamada,
        dados: expect.objectContaining({ motivo: 'recusada_pelo_crm' }),
      }),
    );
    expect(
      await t.prisma.atividade.findUniqueOrThrow({
        where: { id: perdida.atividadeId! },
      }),
    ).toMatchObject({
      tipo: 'LIGACAO',
      status: 'PENDENTE',
      responsavelId: cenario.comercial.membros[0]!.id,
    });
    expect(
      await t.prisma.notificacao.count({ where: { tipo: 'ligacao.perdida' } }),
    ).toBeGreaterThan(0);
    expect(
      await t.prisma.mensagem.count({
        where: { conversaId: perdida.conversaId!, direcao: 'SAIDA' },
      }),
    ).toBe(0);
  });

  it('cenário 493 — R13.31 — atendida no celular: para de tocar no CRM, fica em andamento sem atendente e fecha atendida', async () => {
    await habilitar();
    const socketAna = await conectar(ana);
    const { idChamada, tocando } = await receber(socketAna);
    const deixou = esperarEvento<any>(socketAna, 'ligacao.deixou_de_tocar');
    await simular(`/simulador/ligacoes/${idChamada}/atender-no-celular`);
    expect(await deixou).toMatchObject({ motivo: 'atendida_no_celular' });
    expect(await ligacao(tocando.ligacaoId)).toMatchObject({
      estado: 'EM_ANDAMENTO',
      atendenteId: null,
    });
    await ana
      .post(`/api/v1/ligacoes/${tocando.ligacaoId}/atender`, {})
      .expect(409);
    await simular(`/simulador/ligacoes/${idChamada}/cliente-desliga`);
    const fim = await ligacao(tocando.ligacaoId);
    expect(fim).toMatchObject({
      estado: 'ENCERRADA',
      motivo: 'encerrada_pelo_cliente',
    });
    expect(fim.atendidaEm).not.toBeNull();
  });

  it('cenário 494 — R13.31 — sem ninguém livre: PERDIDA na hora sem recusar (o celular continua tocando); recusa de todos recusa no WhatsApp', async () => {
    await habilitar();
    const { idChamada } = (await simular('/simulador/receber', {
      numeroId: numero.id,
      telefone: TELEFONE,
    })) as { idChamada: string };
    const semNinguem = await t.prisma.ligacao.findFirstOrThrow({
      where: { idMeta: idChamada },
    });
    expect(semNinguem).toMatchObject({
      estado: 'PERDIDA',
      motivo: 'sem_atendente',
    });
    expect(
      simulado.entregues.some(
        (e) => e.tipo === 'ligacao.encerrada' && e.idChamada === idChamada,
      ),
    ).toBe(false);

    const socketAna = await conectar(ana);
    const socketBruno = await conectar(bruno);
    const outra = esperarEvento<any>(socketBruno, 'ligacao.tocando');
    const { idChamada: id2, tocando } = await receber(
      socketAna,
      '5511966665555',
    );
    await outra;
    await ana.post(`/api/v1/ligacoes/${tocando.ligacaoId}/recusar`).expect(200);
    await bruno
      .post(`/api/v1/ligacoes/${tocando.ligacaoId}/recusar`)
      .expect(200);
    await simulado.aguardarEventos();
    expect(await ligacao(tocando.ligacaoId)).toMatchObject({
      estado: 'PERDIDA',
      motivo: 'recusada_pelos_atendentes',
    });
    expect(simulado.entregues).toContainEqual(
      expect.objectContaining({ tipo: 'ligacao.encerrada', idChamada: id2 }),
    );
  });

  it('cenário 495 — R13.31 — ligar pelo número: sem SDP, toca no cliente, ele atende e desliga; sem WhatsApp, sem permissão e sem ligações ativas', async () => {
    await habilitar();
    const contato = await criarContato(t, {
      nome: 'Carla',
      telefone: '5511955554444',
    });
    const socketAna = await conectar(ana);
    const criada = await ana
      .post('/api/v1/ligacoes', { contatoId: contato.id, canalId: canal.id })
      .expect(201);
    expect(criada.body).toMatchObject({
      provedor: 'WHATSAPP_NAO_OFICIAL',
      direcao: 'FEITA',
      estado: 'CHAMANDO',
    });
    const id = criada.body.id as string;
    await new Promise((r) => setTimeout(r, 400)); // o simulador toca no cliente em 300 ms
    await simulado.aguardarEventos();
    const linha = await ligacao(id);
    expect(linha.estado).toBe('TOCANDO');
    const emAndamento = esperarEvento<any>(socketAna, 'ligacao.estado');
    await simular(`/simulador/ligacoes/${linha.idMeta}/cliente-atende`);
    expect(await emAndamento).toMatchObject({
      ligacaoId: id,
      estado: 'EM_ANDAMENTO',
    });
    await simular(`/simulador/ligacoes/${linha.idMeta}/cliente-desliga`);
    expect(await ligacao(id)).toMatchObject({
      estado: 'ENCERRADA',
      motivo: 'encerrada_pelo_cliente',
    });

    // Sem WhatsApp (o simulador recusa 0000): 422 e a ligação fica FALHOU.
    const semWhats = await criarContato(t, {
      nome: 'Sem',
      telefone: '5511955550000',
    });
    const r = await ana
      .post('/api/v1/ligacoes', { contatoId: semWhats.id, canalId: canal.id })
      .expect(422);
    expect(r.body.detalhes).toMatchObject({
      motivo: 'sem_whatsapp',
      regra: 'R13.31',
    });
    expect(
      await t.prisma.ligacao.findFirstOrThrow({
        where: { contatoId: semWhats.id },
      }),
    ).toMatchObject({ estado: 'FALHOU', motivo: 'sem_whatsapp' });
    // Marketing não usa o Atendimento.
    const marketing = await entrarComo(t, cenario.marketing);
    await marketing
      .post('/api/v1/ligacoes', { contatoId: contato.id, canalId: canal.id })
      .expect(403);
    // Oficial continua exigindo o SDP.
    const semSdp = await ana
      .post('/api/v1/ligacoes', { contatoId: contato.id })
      .expect(400);
    expect(semSdp.body.mensagem).toContain('SDP');
    // Opção desligada: 422.
    await admin
      .delete(`/api/v1/whatsapp/numeros/${numero.id}/ligacoes`)
      .expect(200);
    const inativa = await ana
      .post('/api/v1/ligacoes', { contatoId: contato.id, canalId: canal.id })
      .expect(422);
    expect(inativa.body.detalhes).toMatchObject({
      motivo: 'ligacoes_inativas',
    });
  });

  it('cenário 496 — R13.31 — eventos internos: token obrigatório, formato conferido e o mesmo evento duas vezes vale uma', async () => {
    await habilitar();
    const evento = {
      tipo: 'ligacao.recebida',
      numeroId: numero.id,
      idChamada: 'CHAMADA-REPETIDA',
      dados: { telefone: TELEFONE },
    };
    const postar = (corpo: object, token = TOKEN) =>
      request(t.servidor)
        .post('/api/v1/interno/ligacoes-wa/eventos')
        .set('x-token-interno', token)
        .send(corpo);
    await postar(evento, 'token-errado-token-errado-token-errado').expect(401);
    await request(t.servidor)
      .post('/api/v1/interno/ligacoes-wa/eventos')
      .send(evento)
      .expect(401);
    await postar({ ...evento, tipo: 'outro' }).expect(400);
    await postar({ ...evento, idChamada: undefined }).expect(400);
    expect((await postar(evento).expect(200)).body).toEqual({ aplicado: true });
    expect((await postar(evento).expect(200)).body).toEqual({
      aplicado: false,
    });
    expect(
      await t.prisma.ligacao.count({ where: { idMeta: 'CHAMADA-REPETIDA' } }),
    ).toBe(1);
    // Número desconhecido e ligação desconhecida: ignorados com 200 (o serviço não insiste).
    await postar({
      ...evento,
      numeroId: '00000000-0000-4000-8000-000000000000',
    }).expect(200);
    expect(
      (
        await postar({
          tipo: 'ligacao.atendida',
          numeroId: numero.id,
          idChamada: 'NAO-EXISTE',
          dados: { por: 'crm' },
        }).expect(200)
      ).body,
    ).toEqual({ aplicado: false });
  });

  it('cenário 497 — R13.31 — áudio ao vivo: só o atendente abre o WebSocket; os bytes vão e voltam pelo serviço', async () => {
    await habilitar();
    const socketAna = await conectar(ana);
    await conectar(bruno);
    const { tocando } = await receber(socketAna);
    const id = tocando.ligacaoId as string;
    // Antes de atender, ninguém é o atendente: sem áudio.
    expect((await abrirAudio(base, id, ana.cookie)).status).toBe(403);
    await ana.post(`/api/v1/ligacoes/${id}/atender`, {}).expect(200);
    expect((await abrirAudio(base, id, undefined)).status).toBe(401);
    expect((await abrirAudio(base, id, bruno.cookie)).status).toBe(403);
    expect(
      (
        await abrirAudio(
          base,
          '00000000-0000-4000-8000-000000000000',
          ana.cookie,
        )
      ).status,
    ).toBe(404);

    const ws = await abrirAudio(base, id, ana.cookie);
    if (ws.status !== 101 || !('proxima' in ws)) {
      throw new Error(`upgrade recusado: ${ws.status}`);
    }
    const estado = await ws.proxima(OPCODE.texto);
    expect(JSON.parse(estado.dados.toString())).toEqual({
      tipo: 'estado',
      estado: 'em_andamento',
    });
    const fala = Buffer.alloc(640);
    for (let i = 0; i < 320; i++) fala.writeInt16LE(i * 10, i * 2);
    ws.enviar(OPCODE.binario, fala);
    let eco: Quadro | null = null;
    for (let i = 0; i < 20 && !eco; i++) {
      const q = await ws.proxima(OPCODE.binario);
      if (q.dados.equals(fala)) eco = q;
    }
    expect(eco?.dados.length).toBe(640);
    ws.enviar(OPCODE.texto, Buffer.from('{"tipo":"ping"}'));
    const pong = await ws.proxima(OPCODE.texto);
    expect(JSON.parse(pong.dados.toString())).toEqual({ tipo: 'pong' });
    // Fim da ligação: o serviço fecha o WebSocket com 1000.
    await ana.post(`/api/v1/ligacoes/${id}/encerrar`).expect(200);
    const fechamento = await ws.proxima(OPCODE.fechar);
    expect(fechamento.dados.readUInt16BE(0)).toBe(1000);
    ws.fechar();
  });
});
