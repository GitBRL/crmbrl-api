import { OPCOES_CHAMADA_CLAUDE } from '../src/bi/analise/chamada-claude.service';
import { CLIENTE_ANTHROPIC } from '../src/bi/analise/cliente-anthropic';
import { LigacaoNaoOficialService } from '../src/atendimento/ligacao-nao-oficial.service';
import { EventosWhatsappService } from '../src/canais/whatsapp/eventos-whatsapp.service';
import { MENSAGEM_LIGACAO_PADRAO } from '../src/canais/whatsapp/protecoes';
import { OPCOES_SDR } from '../src/sdr/opcoes-sdr';
import {
  type CenarioDoAtendimento,
  drenarEnvios,
  montarCenario,
  receberDoContato,
  usarAdaptadorFalso,
} from './atendimento-apoio';
import { SdrAnthropicFalso } from './sdr-apoio';
import {
  type AppTeste,
  criarAppTeste,
  criarCanalWhatsapp,
  criarContato,
  criarFila,
  criarGatewayTeste,
  criarUsuario,
  drenarEventosDoGateway,
  drenarTudo,
  entrarComo,
  type GatewayTeste,
} from './utils';

const CHAVE_FALSA = 'sk-ant-chave-falsa-do-sdr-0123456789';
const TELEFONE = '5511999990000';

/**
 * Ligações no WhatsApp não oficial (R13.30): o canal não transporta o áudio;
 * o CRM registra a ligação na conversa e, com a opção ligada, recusa a chamada
 * e manda um texto ao contato.
 */
describe('WhatsApp — ligações no canal não oficial (e2e)', () => {
  const falso = new SdrAnthropicFalso();
  let t: AppTeste;
  let gateway: GatewayTeste;

  beforeAll(async () => {
    t = await criarAppTeste({
      variaveis: { ANTHROPIC_API_KEY: CHAVE_FALSA },
      ajustar: (b) =>
        b
          .overrideProvider(CLIENTE_ANTHROPIC)
          .useValue(falso)
          .overrideProvider(OPCOES_CHAMADA_CLAUDE)
          .useValue({ timeoutMs: 400, esperaMs: 5, tentativas: 2 })
          .overrideProvider(OPCOES_SDR)
          .useValue({
            simularDigitacao: false,
            digitandoPorCaractereMs: 0,
            digitandoMinimoMs: 0,
            digitandoMaximoMs: 0,
          }),
    });
  });
  beforeEach(async () => {
    await t.limparBanco();
    falso.limpar();
    gateway = await criarGatewayTeste(t);
  });
  afterEach(() => gateway.fechar());
  afterAll(() => t.fechar());

  /** Número conectado, na fila comercial, com um Admin (que recebe o aviso na falta de responsável). */
  async function numeroConectado() {
    const fila = await criarFila(t, { area: 'COMERCIAL' });
    const admin = await criarUsuario(t, { papel: 'ADMIN' });
    const { canal, numero } = await criarCanalWhatsapp(t, { filaPadrao: fila });
    await gateway.pedir('post', `/numeros/${numero.id}/conectar`).expect(202);
    await gateway.aguardarStatus(numero.id, 'CONECTADO');
    return { canal, numero, fila, admin: await entrarComo(t, admin) };
  }

  async function configurar(
    cliente: Awaited<ReturnType<typeof numeroConectado>>['admin'],
    numeroId: string,
    protecoes: Record<string, unknown>,
  ) {
    return cliente
      .patch(`/api/v1/whatsapp/numeros/${numeroId}`, { protecoes })
      .expect(200);
  }

  async function ligar(
    numeroId: string,
    corpo: {
      video?: boolean;
      offline?: boolean;
      idChamada?: string;
      de?: string;
    } = {},
  ) {
    const resposta = await gateway
      .pedir('post', '/simulador/ligar', {
        numeroId,
        de: TELEFONE,
        nome: 'Maria Ligou',
        ...corpo,
      })
      .expect(202);
    await drenarEventosDoGateway(t);
    return resposta.body as { idChamada: string; rejeitada: boolean };
  }

  const avisos = (canalId: string) =>
    t.prisma.mensagem.findMany({
      where: { canalId, direcao: 'SISTEMA' },
      orderBy: { criadoEm: 'asc' },
    });
  const saidas = (canalId: string) =>
    t.prisma.mensagem.findMany({
      where: { canalId, direcao: 'SAIDA' },
      orderBy: { criadoEm: 'asc' },
    });

  it('cenário 459 — R13.30 — ligação de contato novo cria contato, conversa e aviso de sistema; sem recusa, o celular toca e nada é enviado', async () => {
    const { canal, numero } = await numeroConectado();
    const { rejeitada, idChamada } = await ligar(numero.id);
    expect(rejeitada).toBe(false);

    const contato = await t.prisma.contato.findFirstOrThrow({
      where: { telefone: TELEFONE },
    });
    expect(contato.nome).toContain('Maria');
    const conversa = await t.prisma.conversa.findFirstOrThrow({
      where: { canalId: canal.id, contatoId: contato.id },
    });
    const [aviso] = await avisos(canal.id);
    expect(aviso).toMatchObject({
      conversaId: conversa.id,
      tipo: 'TEXTO',
      autorTipo: 'SISTEMA',
      idExterno: `ligacao:${idChamada}`,
    });
    expect(aviso.texto).toMatch(
      /^Ligação de voz recebida pelo WhatsApp às \d{2}:\d{2}\. O CRM não atende ligações neste canal\.$/,
    );
    expect(aviso.metadados).toEqual({
      ligacaoWhatsapp: { idChamada, video: false, rejeitada: false },
    });
    expect(conversa.ultimaMensagemId).toBe(aviso.id);
    expect(await saidas(canal.id)).toHaveLength(0);
    expect(await t.prisma.ligacao.count()).toBe(0);
    const notificacoes = await t.prisma.notificacao.findMany({
      where: { tipo: 'ligacao.perdida' },
    });
    expect(notificacoes.length).toBeGreaterThan(0);
    expect(notificacoes[0].link).toBe(`/atendimento/${conversa.id}`);
  });

  it('cenário 460 — R13.30 — com a recusa ligada, recusa na hora, avisa "recusada" e manda a mensagem do número', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    const { rejeitada } = await ligar(numero.id);
    expect(rejeitada).toBe(true);

    const [aviso] = await avisos(canal.id);
    expect(aviso.texto).toMatch(/e recusada automaticamente\./);
    expect(aviso.metadados).toMatchObject({
      ligacaoWhatsapp: { rejeitada: true },
    });
    const [saida] = await saidas(canal.id);
    expect(saida).toMatchObject({
      texto: MENSAGEM_LIGACAO_PADRAO,
      autorId: null,
    });
    expect(saida.metadados).toMatchObject({
      ligacaoRecusada: expect.any(String),
    });
    await drenarTudo(t);
    expect(await gateway.drenarEnvios(numero.id)).toBe(1);
    await gateway.gerenciador.aguardarAvisos(numero.id);
    await drenarEventosDoGateway(t);
    const enviada = await t.prisma.mensagem.findUniqueOrThrow({
      where: { id: saida.id },
    });
    expect(enviada.status).not.toBe('PENDENTE');
  });

  it('cenário 461 — R13.30 — mensagem personalizada vai como configurada; texto vazio só recusa e registra', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, {
      recusarLigacoes: true,
      mensagemLigacao: '  Prefiro mensagens, obrigado!  ',
    });
    await ligar(numero.id);
    expect((await saidas(canal.id)).map((m) => m.texto)).toEqual([
      'Prefiro mensagens, obrigado!',
    ]);

    await configurar(admin, numero.id, { mensagemLigacao: null });
    const { rejeitada } = await ligar(numero.id);
    expect(rejeitada).toBe(true);
    expect(await saidas(canal.id)).toHaveLength(1);
    expect(await avisos(canal.id)).toHaveLength(2);
  });

  it('cenário 462 — R13.30 — contato em opt-out recebe só o aviso: sem mensagem automática', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    await criarContato(t, {
      nome: 'Sem contato',
      telefone: TELEFONE,
      email: null,
    });
    await t.prisma.contato.updateMany({
      where: { telefone: TELEFONE },
      data: { optOutMarketing: true, optOutEm: new Date() },
    });
    const { rejeitada } = await ligar(numero.id);
    expect(rejeitada).toBe(true);
    expect(await avisos(canal.id)).toHaveLength(1);
    expect(await saidas(canal.id)).toHaveLength(0);
  });

  it('cenário 463 — R13.30 — o mesmo evento duas vezes não duplica aviso, mensagem nem notificação', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    const evento = {
      tipo: 'ligacao' as const,
      numeroId: numero.id,
      canalId: canal.id,
      idChamada: 'CHAMADA-REPETIDA',
      remetenteJid: `${TELEFONE}@s.whatsapp.net`,
      telefone: TELEFONE,
      nome: 'Maria',
      video: false,
      rejeitada: true,
      ocorridaEm: new Date().toISOString(),
    };
    const eventos = t.get(EventosWhatsappService);
    await eventos.processar(evento);
    const notificacoes = await t.prisma.notificacao.count();
    await Promise.all([eventos.processar(evento), eventos.processar(evento)]);
    expect(await avisos(canal.id)).toHaveLength(1);
    expect(await saidas(canal.id)).toHaveLength(1);
    expect(
      await t.prisma.conversa.count({ where: { canalId: canal.id } }),
    ).toBe(1);
    expect(await t.prisma.notificacao.count()).toBe(notificacoes);

    // Outra chamada do mesmo contato cai na mesma conversa.
    await ligar(numero.id);
    expect(await avisos(canal.id)).toHaveLength(2);
    expect(
      await t.prisma.conversa.count({ where: { canalId: canal.id } }),
    ).toBe(1);
  });

  it('cenário 464 — R13.30 — só o Admin altera a configuração; vai para a auditoria e volta no detalhe', async () => {
    const { numero, admin } = await numeroConectado();
    const membro = await entrarComo(
      t,
      await criarUsuario(t, { papel: 'COMERCIAL' }),
    );
    await membro
      .patch(`/api/v1/whatsapp/numeros/${numero.id}`, {
        protecoes: { recusarLigacoes: true },
      })
      .expect(403);

    const antes = await admin
      .get(`/api/v1/whatsapp/numeros/${numero.id}`)
      .expect(200);
    expect(antes.body.protecoes).toMatchObject({
      recusarLigacoes: false,
      mensagemLigacao: MENSAGEM_LIGACAO_PADRAO,
    });
    const depois = await configurar(admin, numero.id, {
      recusarLigacoes: true,
      mensagemLigacao: 'Me escreva!',
    });
    expect(depois.body.protecoes).toMatchObject({
      recusarLigacoes: true,
      mensagemLigacao: 'Me escreva!',
    });
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'whatsapp.numero_atualizado', entidadeId: numero.id },
      orderBy: { criadoEm: 'desc' },
    });
    expect(JSON.stringify(auditoria.dados)).toContain('recusarLigacoes');
    await admin
      .patch(`/api/v1/whatsapp/numeros/${numero.id}`, {
        protecoes: { mensagemLigacao: 'x'.repeat(1001) },
      })
      .expect(400);
    await admin
      .patch(`/api/v1/whatsapp/numeros/${numero.id}`, {
        protecoes: { recusarLigacoes: 'sim' },
      })
      .expect(400);
  });

  it('cenário 498 — R13.31 — com "ligações pelo CRM" ligadas e o aparelho conectado, a recusa automática não vale e não há aviso da G8; vídeo segue a G8', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    const atual = await t.prisma.whatsappNumero.findUniqueOrThrow({
      where: { id: numero.id },
    });
    await t.prisma.whatsappNumero.update({
      where: { id: numero.id },
      data: {
        configuracao: {
          ...(atual.configuracao as Record<string, unknown>),
          ligacoesAtivas: true,
        },
        ligacoesEstado: 'CONECTADO',
      },
    });
    const { rejeitada } = await ligar(numero.id);
    expect(rejeitada).toBe(false);
    expect(await avisos(canal.id)).toHaveLength(0);
    expect(await saidas(canal.id)).toHaveLength(0);
    // Vídeo não toca no CRM: recusa e avisa como antes.
    const video = await ligar(numero.id, { video: true, idChamada: 'VIDEO-1' });
    expect(video.rejeitada).toBe(true);
    expect(await avisos(canal.id)).toHaveLength(1);
    // Aparelho de ligações desconectado: volta a valer a G8.
    await t.prisma.whatsappNumero.update({
      where: { id: numero.id },
      data: { ligacoesEstado: 'DESCONECTADO' },
    });
    expect((await ligar(numero.id, { idChamada: 'VOZ-2' })).rejeitada).toBe(
      true,
    );
  });

  it('cenário 465 — R13.30 — ligação de vídeo usa "vídeo" no aviso e no metadado', async () => {
    const { canal, numero } = await numeroConectado();
    await ligar(numero.id, { video: true });
    const [aviso] = await avisos(canal.id);
    expect(aviso.texto).toMatch(/^Ligação de vídeo recebida pelo WhatsApp às /);
    expect(aviso.metadados).toMatchObject({
      ligacaoWhatsapp: { video: true },
    });
  });

  it('cenário 468 — R13.30 — ligação offline (reprodução depois da queda) não recusa nem manda texto; o aviso diz que o número estava desconectado', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    const { rejeitada } = await ligar(numero.id, { offline: true });
    expect(rejeitada).toBe(false);
    const [aviso] = await avisos(canal.id);
    expect(aviso.texto).toMatch(
      /^Ligação de voz recebida pelo WhatsApp às \d{2}:\d{2}, enquanto o número estava desconectado\.$/,
    );
    expect(aviso.metadados).toMatchObject({
      ligacaoWhatsapp: { rejeitada: false, offline: true },
    });
    expect(await saidas(canal.id)).toHaveLength(0);
  });

  it('cenário 469 — R13.30 — no máximo uma mensagem de recusa por conversa em 12 h; todo aviso é registrado; a mensagem leva prazo de envio', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    await ligar(numero.id);
    await ligar(numero.id);
    await ligar(numero.id, { video: true });
    expect(await avisos(canal.id)).toHaveLength(3);
    const enviadas = await saidas(canal.id);
    expect(enviadas).toHaveLength(1);
    expect(enviadas[0].metadados).toMatchObject({
      naoEnviarDepoisDe: expect.any(String),
    });
    // Passadas as 12 h, a próxima ligação recusada leva a mensagem de novo.
    await t.prisma.mensagem.update({
      where: { id: enviadas[0].id },
      data: { criadoEm: new Date(Date.now() - 13 * 60 * 60 * 1000) },
    });
    await ligar(numero.id);
    expect(await saidas(canal.id)).toHaveLength(2);
  });

  it('cenário 470 — R13.30 — número pausado: recusa e registra, mas não manda a mensagem automática', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await configurar(admin, numero.id, { recusarLigacoes: true });
    await t.prisma.whatsappNumero.update({
      where: { id: numero.id },
      data: { pausadoEm: new Date(), pausaMotivo: 'teste' },
    });
    const { rejeitada } = await ligar(numero.id);
    expect(rejeitada).toBe(true);
    expect(await avisos(canal.id)).toHaveLength(1);
    expect(await saidas(canal.id)).toHaveLength(0);
  });

  it('cenário 471 — R13.30 — o aviso usa o horário da ligação: bolha, texto "às HH:MM" e ordem da lista concordam', async () => {
    const { canal, numero } = await numeroConectado();
    const quando = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await t.get(EventosWhatsappService).processar({
      tipo: 'ligacao',
      numeroId: numero.id,
      canalId: canal.id,
      idChamada: 'CHAMADA-ANTIGA',
      remetenteJid: `${TELEFONE}@s.whatsapp.net`,
      telefone: TELEFONE,
      video: false,
      rejeitada: false,
      ocorridaEm: quando.toISOString(),
    });
    const [aviso] = await avisos(canal.id);
    expect(aviso.ocorridaEm).toEqual(quando);
    const hora = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(quando);
    expect(aviso.texto).toContain(`às ${hora}`);
    const conversa = await t.prisma.conversa.findFirstOrThrow({
      where: { canalId: canal.id },
    });
    expect(conversa.ultimaMensagemEm).toEqual(quando);
  });

  describe('boas-vindas da automação', () => {
    async function comBoasVindas() {
      const contexto = await numeroConectado();
      const criada = await contexto.admin
        .post('/api/v1/automacoes/modelos-prontos/boas_vindas_lead', {})
        .expect(201);
      await contexto.admin
        .post(`/api/v1/automacoes/${criada.body.id}/ativar`)
        .expect(200);
      return contexto;
    }
    const textos = async (canalId: string) =>
      (await saidas(canalId)).map((m) => m.texto);

    it('cenário 472 — R13.30 — com o texto de recusa saindo, o contato novo não recebe também as boas-vindas', async () => {
      const { canal, numero, admin } = await comBoasVindas();
      await configurar(admin, numero.id, { recusarLigacoes: true });
      await ligar(numero.id);
      await drenarTudo(t);
      expect(await textos(canal.id)).toEqual([MENSAGEM_LIGACAO_PADRAO]);
    });

    it('cenário 473 — R13.30 — sem texto de recusa (recusa desligada, texto vazio ou reprodução offline), as boas-vindas seguem como antes', async () => {
      const { canal, numero, admin } = await comBoasVindas();
      await ligar(numero.id);
      await drenarTudo(t);
      const boasVindas = await textos(canal.id);
      expect(boasVindas).toHaveLength(1);
      expect(boasVindas[0]).toMatch(/nossa equipe retorna por aqui/);

      await configurar(admin, numero.id, {
        recusarLigacoes: true,
        mensagemLigacao: null,
      });
      await ligar(numero.id, { de: '11988887777' });
      await drenarTudo(t);
      expect(await textos(canal.id)).toHaveLength(2);

      await configurar(admin, numero.id, { mensagemLigacao: 'Oi!' });
      await ligar(numero.id, { de: '11977776666', offline: true });
      await drenarTudo(t);
      const finais = await textos(canal.id);
      expect(finais).toHaveLength(3);
      expect(finais).not.toContain('Oi!');
    });
  });

  it('cenário 474 — R13.30 — SDR automático: o lead novo que liga fica com a IA, que responde quando ele escreve', async () => {
    const { canal, numero, admin } = await numeroConectado();
    await admin
      .put('/api/v1/sdr/configuracao')
      .send({ esperaAgrupamentoSegundos: 0 })
      .expect(200);
    await admin
      .put(`/api/v1/sdr/canais/${canal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
    await configurar(admin, numero.id, { recusarLigacoes: true });
    await ligar(numero.id);
    await drenarTudo(t);
    const conversa = await t.prisma.conversa.findFirstOrThrow({
      where: { canalId: canal.id },
    });
    expect(conversa.responsavelId).toBeNull();
    expect(
      await t.prisma.sdrConversa.findUniqueOrThrow({
        where: { conversaId: conversa.id },
      }),
    ).toMatchObject({ situacao: 'ATIVA', modo: 'AUTOMATICO', mensagensIa: 0 });
    expect(falso.chamadas).toHaveLength(0);

    await gateway
      .pedir('post', '/simulador/receber', {
        numeroId: numero.id,
        de: TELEFONE,
        texto: 'Oi, quero saber dos cursos',
      })
      .expect(202);
    await drenarTudo(t);
    expect(
      await t.prisma.mensagem.count({
        where: { conversaId: conversa.id, direcao: 'SAIDA', autorTipo: 'IA' },
      }),
    ).toBe(1);
    expect(
      await t.prisma.sdrConversa.findUniqueOrThrow({
        where: { conversaId: conversa.id },
      }),
    ).toMatchObject({ mensagensIa: 1 });
  });

  it('cenário 466 — R13.30 — número desconectado não aceita a ligação do simulador', async () => {
    const { numero } = await criarCanalWhatsapp(t);
    await gateway
      .pedir('post', '/simulador/ligar', {
        numeroId: numero.id,
        de: TELEFONE,
      })
      .expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
    await gateway
      .pedir('post', '/simulador/ligar', { numeroId: numero.id, de: '12' })
      .expect(400);
  });
});

/** Com o SDR ativo na conversa, a ligação não gera turno da IA nem conta como resposta do lead. */
describe('WhatsApp — ligação com o SDR ativo (e2e)', () => {
  const falso = new SdrAnthropicFalso();
  let t: AppTeste;
  let desfazer: () => void = () => undefined;
  let c: CenarioDoAtendimento;

  beforeAll(async () => {
    t = await criarAppTeste({
      variaveis: { ANTHROPIC_API_KEY: CHAVE_FALSA },
      ajustar: (b) =>
        b
          .overrideProvider(CLIENTE_ANTHROPIC)
          .useValue(falso)
          .overrideProvider(OPCOES_CHAMADA_CLAUDE)
          .useValue({ timeoutMs: 400, esperaMs: 5, tentativas: 2 })
          .overrideProvider(OPCOES_SDR)
          .useValue({
            simularDigitacao: false,
            digitandoPorCaractereMs: 0,
            digitandoMinimoMs: 0,
            digitandoMaximoMs: 0,
          }),
    });
  });
  beforeEach(async () => {
    await t.limparBanco();
    falso.limpar();
    desfazer();
    ({ desfazer } = usarAdaptadorFalso(t, 'WEBCHAT'));
    c = await montarCenario(t);
  });
  afterEach(() => desfazer());
  afterAll(() => t.fechar());

  it('cenário 467 — R13.30 — a ligação não dispara turno da IA nem muda o estado do SDR', async () => {
    const admin = await entrarComo(t, c.admin);
    await admin
      .put('/api/v1/sdr/configuracao')
      .send({ esperaAgrupamentoSegundos: 0 })
      .expect(200);
    await admin
      .put(`/api/v1/sdr/canais/${c.canal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
    const { conversaId } = await receberDoContato(t, c.canal, {
      texto: 'Oi, quero saber dos cursos',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    const estadoAntes = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId },
    });
    expect(estadoAntes).toMatchObject({ situacao: 'ATIVA', mensagensIa: 1 });
    const conversaAntes = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: conversaId },
    });
    const chamadasAntes = falso.chamadas?.length ?? 0;

    expect(
      await t.get(LigacaoNaoOficialService).registrar({
        canalId: c.canal.id,
        idChamada: 'CHAMADA-SDR',
        remetente: { tipo: 'WEBCHAT', valor: 'visitante-1', nome: 'Maria' },
        video: false,
        rejeitada: false,
        mensagemAoContato: null,
        ocorridaEm: new Date(),
      }),
    ).toBe(true);
    await drenarTudo(t);
    await drenarEnvios(t);

    const estadoDepois = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId },
    });
    expect(estadoDepois.mensagensIa).toBe(estadoAntes.mensagensIa);
    expect(estadoDepois.situacao).toBe('ATIVA');
    expect(
      await t.prisma.mensagem.count({
        where: { conversaId, direcao: 'SAIDA', autorTipo: 'IA' },
      }),
    ).toBe(1);
    expect(falso.chamadas?.length ?? 0).toBe(chamadasAntes);
    const conversaDepois = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: conversaId },
    });
    expect(conversaDepois.ultimaEntradaEm).toEqual(
      conversaAntes.ultimaEntradaEm,
    );
    expect(conversaDepois.naoLidas).toBe(conversaAntes.naoLidas);
    expect(
      await t.prisma.mensagem.count({
        where: {
          conversaId,
          direcao: 'SISTEMA',
          idExterno: 'ligacao:CHAMADA-SDR',
        },
      }),
    ).toBe(1);
  });
});
