/**
 * Prospecção pela IA (G6, R31.27): o SDR inicia a conversa com contatos da
 * base, um a um (individual) ou em lote. Permissões, canais, prévia com os
 * motivos, abertura pela IA e pelo template, limites do dia (prospecção e
 * canal), horário, pausar/retomar/cancelar, elegibilidade que muda antes do
 * envio, a resposta do contato (turno e qualificação), follow-up, sem
 * duplicidade, falhas da IA, individual e BI. O relógio não anda: os testes
 * põem `proximo_envio_em` no passado e chamam a varredura.
 */
import { OPCOES_CHAMADA_CLAUDE } from '../src/bi/analise/chamada-claude.service';
import { CLIENTE_ANTHROPIC } from '../src/bi/analise/cliente-anthropic';
import type { AdaptadorCanal } from '../src/canais/adaptador-canal';
import { RegistroCanais } from '../src/canais/registro-canais';
import { AdaptadorWhatsappOficial } from '../src/canais/whatsapp-oficial/adaptador-whatsapp-oficial';
import { ETIQUETA_NAO_CONTATAR_WHATSAPP } from '../src/financeiro/financeiro.constantes';
import {
  type Canal,
  type Contato,
  Prisma,
} from '../src/generated/prisma/client';
import { AdaptadorWhatsapp } from '../src/canais/whatsapp/adaptador-whatsapp';
import {
  filaDeEnvio,
  type PedidoDeEnvio,
} from '../src/canais/whatsapp/contrato-gateway';
import { dataDoDia, diaEmSaoPaulo } from '../src/canais/whatsapp/protecoes';
import { EnvioDeProspeccaoSdr } from '../src/sdr/envio-prospeccao-sdr.service';
import { MotorSdr } from '../src/sdr/motor-sdr.service';
import { MENSAGEM_DE_SAIDA_DA_PROSPECCAO } from '../src/sdr/prospeccao';
import { OPCOES_SDR } from '../src/sdr/opcoes-sdr';
import {
  AdaptadorFalso,
  type CenarioDoAtendimento,
  drenarEnvios,
  montarCenario,
  receberDoContato,
  usarAdaptadorFalso,
} from './atendimento-apoio';
import { cartao, consultarPainel, linhasDa } from './bi-apoio';
import {
  RESPOSTA_DA_PROSPECCAO_FALSA,
  SdrAnthropicFalso,
  sistemaDoPedido,
  ultimaDoLead,
} from './sdr-apoio';
import { erroDaApi } from './utils/anthropic-falso';
import {
  type AppTeste,
  type ClienteHttp,
  criarAppTeste,
  criarCanal,
  criarCanalWhatsapp,
  criarContato,
  criarConversa,
  criarMensagem,
  criarNegocio,
  criarUsuario,
  drenarTudo,
  entrarComo,
} from './utils';

const CHAVE_FALSA = 'sk-ant-chave-falsa-do-sdr-0123456789';
const API = '/api/v1/sdr';
const MIN = 60_000;

/** Aberto todos os dias, o dia inteiro (os testes rodam a qualquer hora). */
const SEMPRE = {
  fusoHorario: 'America/Sao_Paulo',
  dias: Object.fromEntries(
    ['0', '1', '2', '3', '4', '5', '6'].map((d) => [
      d,
      [{ inicio: '00:00', fim: '24:00' }],
    ]),
  ),
};

/** Um horário fechado agora: todos os dias, de daqui a 2 h por 1 h (São Paulo). */
function horarioFechado(): {
  horario: typeof SEMPRE;
  abertura: Date;
} {
  const agora = new Date();
  const horaSp = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(agora),
  );
  const inicio = (horaSp + 2) % 24;
  const hh = (n: number) => String(n).padStart(2, '0');
  const horario = {
    fusoHorario: 'America/Sao_Paulo',
    dias: Object.fromEntries(
      ['0', '1', '2', '3', '4', '5', '6'].map((d) => [
        d,
        [
          {
            inicio: `${hh(inicio)}:00`,
            fim: inicio === 23 ? '24:00' : `${hh(inicio + 1)}:00`,
          },
        ],
      ]),
    ),
  };
  // A próxima abertura: hoje ou amanhã às `inicio`:00 (UTC−3).
  const dataSp = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
  }).format(agora);
  let abertura = new Date(`${dataSp}T${hh(inicio)}:00:00-03:00`);
  if (abertura.getTime() <= agora.getTime()) {
    abertura = new Date(abertura.getTime() + 24 * 60 * MIN);
  }
  return { horario, abertura };
}

describe('SDR com IA — prospecção pela IA (e2e)', () => {
  let t: AppTeste;
  const falso = new SdrAnthropicFalso();
  let desfazer: () => void = () => undefined;
  let adaptador: AdaptadorFalso;
  let c: CenarioDoAtendimento;
  let admin: ClienteHttp;
  let envio: EnvioDeProspeccaoSdr;
  let canal: Canal;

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
    envio = t.get(EnvioDeProspeccaoSdr);
  });
  afterAll(() => t.fechar());

  beforeEach(async () => {
    await t.limparBanco();
    falso.limpar();
    falso.atrasoMs = 0;
    desfazer();
    ({ adaptador, desfazer } = usarAdaptadorFalso(t, 'WHATSAPP'));
    c = await montarCenario(t);
    admin = await entrarComo(t, c.admin);
    ({ canal } = await criarCanalWhatsapp(t, {
      nome: 'WhatsApp Comercial',
      status: 'CONECTADO',
      filaPadrao: c.fila,
    }));
    await admin
      .put(`${API}/configuracao`)
      .send({ esperaAgrupamentoSegundos: 0 })
      .expect(200);
    await admin
      .put(`${API}/canais/${canal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
  });
  afterEach(() => desfazer());

  let sequencia = 0;
  function contato(
    dados: { nome?: string; etiquetas?: string[]; responsavel?: string } = {},
  ): Promise<Contato> {
    sequencia += 1;
    return criarContato(t, {
      nome: dados.nome ?? `Pessoa ${sequencia}`,
      telefone: `+55 11 98${String(100000 + sequencia).padStart(7, '0')}`,
      etiquetas: dados.etiquetas,
      responsavel: dados.responsavel,
    });
  }

  function criar(
    cliente: ClienteHttp,
    corpo: Record<string, unknown>,
    esperado = 201,
  ) {
    return cliente
      .post(`${API}/prospeccoes`)
      .send({
        nome: 'Convite Salus',
        canalId: canal.id,
        objetivo: 'Convidar para o Salus de 18/12',
        horarioEnvio: SEMPRE,
        ...corpo,
      })
      .expect(esperado);
  }

  /** A varredura e as filas (o envio da prospecção, os eventos, o SDR e o envio do canal). */
  async function rodar(): Promise<void> {
    await envio.varrer();
    await drenarTudo(t);
    await drenarEnvios(t);
  }

  /** O intervalo entre envios passou (o relógio não anda). */
  async function liberar(prospeccaoId: string): Promise<void> {
    await t.prisma
      .$executeRaw`UPDATE sdr_prospeccoes SET proximo_envio_em = now() - interval '1 second' WHERE id = ${prospeccaoId}::uuid`;
  }

  const itens = (prospeccaoId: string) =>
    t.prisma.sdrProspeccaoContato.findMany({
      where: { prospeccaoId },
      orderBy: { ordem: 'asc' },
    });

  const prospeccao = (id: string) =>
    t.prisma.sdrProspeccao.findUniqueOrThrow({ where: { id } });

  const pedidosDaProspeccao = () =>
    falso.chamadas.filter((p) => sistemaDoPedido(p).includes('PROSPECÇÃO'));

  /** O WhatsApp oficial com o adaptador falso, mas os templates do adaptador de verdade. */
  async function canalOficial() {
    const oficialCanal = await criarCanal(t, {
      tipo: 'WHATSAPP_OFICIAL',
      nome: 'WhatsApp oficial',
      filaPadrao: c.fila,
    });
    const oficial = new AdaptadorFalso('WHATSAPP_OFICIAL');
    const real = t.get(AdaptadorWhatsappOficial);
    (oficial as AdaptadorCanal).prepararTemplate = (canalX, pedido, op) =>
      real.prepararTemplate(canalX, pedido, op);
    (oficial as AdaptadorCanal).listarTemplates = (canalX, op) =>
      real.listarTemplates(canalX, op);
    const desfazerOficial = t.get(RegistroCanais).substituir(oficial);
    const anterior = desfazer;
    desfazer = () => {
      desfazerOficial();
      anterior();
    };
    const template = (nome: string, status: string, componentes: unknown[]) =>
      t.prisma.whatsappOficialTemplate.create({
        data: {
          canalId: oficialCanal.id,
          nome,
          idioma: 'pt_BR',
          categoria: 'MARKETING',
          status,
          componentes: componentes as Prisma.InputJsonArray,
        },
      });
    await template('convite', 'APPROVED', [
      { type: 'BODY', text: 'Olá {{1}}, posso te contar sobre o Salus?' },
    ]);
    await template('pendente', 'PENDING', [
      { type: 'BODY', text: 'Ainda em análise.' },
    ]);
    await admin
      .put(`${API}/canais/${oficialCanal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
    return { oficialCanal, oficial };
  }

  // -------------------------------------------------------------------------

  it('cenário 437 — R31.27 — só Admin e líderes criam e conduzem; C-level vê tudo; líder vê a área e as próprias; membro 403', async () => {
    const membro = await entrarComo(t, c.comercial.membros[0]);
    const cLevel = await entrarComo(t, c.comercial.cLevel);
    const liderComercial = await entrarComo(t, c.comercial.lider);
    const liderCs = await entrarComo(t, c.cs.lider);
    const pessoa = await contato();

    // Membro: 403 em tudo, com a mensagem em português e o código no detalhe.
    const negado = await membro.get(`${API}/prospeccoes`).expect(403);
    expect(negado.body.mensagem).not.toMatch(/R31/);
    expect(negado.body.detalhes.regra).toBe('R31.27');
    await membro.get(`${API}/canais-de-prospeccao`).expect(403);
    await membro
      .post(`${API}/prospeccoes/previa`)
      .send({ canalId: canal.id, contatoIds: [pessoa.id] })
      .expect(403);
    await criar(membro, { contatoIds: [pessoa.id] }, 403);
    await membro
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: pessoa.id,
        canalId: canal.id,
        objetivo: 'Convidar para o Salus de 18/12',
      })
      .expect(403);

    // C-level vê, mas não cria.
    await criar(cLevel, { contatoIds: [pessoa.id] }, 403);

    // O líder comercial cria: a prospecção é da área dele.
    const criada = await criar(liderComercial, {
      contatoIds: [pessoa.id],
      inicioEm: new Date(Date.now() + 2 * 24 * 60 * MIN).toISOString(),
    });
    expect(criada.body).toMatchObject({
      status: 'AGENDADA',
      area: 'COMERCIAL',
      criadaPor: { id: c.comercial.lider.id },
      total: 1,
      pendentes: 1,
    });
    const id = criada.body.id as string;

    // Quem vê: Admin, C-level e o líder comercial; o líder de CS não (404, não revela).
    for (const quem of [admin, cLevel, liderComercial]) {
      const lista = await quem.get(`${API}/prospeccoes`).expect(200);
      expect(lista.body.itens.map((p: { id: string }) => p.id)).toEqual([id]);
      await quem.get(`${API}/prospeccoes/${id}`).expect(200);
    }
    const doCs = await liderCs.get(`${API}/prospeccoes`).expect(200);
    expect(doCs.body.itens).toHaveLength(0);
    await liderCs.get(`${API}/prospeccoes/${id}`).expect(404);
    await liderCs.post(`${API}/prospeccoes/${id}/pausar`).send({}).expect(404);
    await cLevel.post(`${API}/prospeccoes/${id}/pausar`).send({}).expect(403);

    // A auditoria da criação tem a pessoa como ator.
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'sdr.prospeccao.criada', entidadeId: id },
    });
    expect(auditoria).toMatchObject({
      tipoAtor: 'USUARIO',
      usuarioId: c.comercial.lider.id,
    });
    expect(auditoria.dados).toMatchObject({ regra: 'R31.27', total: 1 });
  });

  it('cenário 438 — R31.27 — só WhatsApp com o SDR automático e conectado serve; fora disso, 422 com o motivo', async () => {
    const pessoa = await contato();
    const { canal: desconectado } = await criarCanalWhatsapp(t, {
      nome: 'WhatsApp desconectado',
      status: 'DESCONECTADO',
      filaPadrao: c.fila,
    });
    await admin
      .put(`${API}/canais/${desconectado.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
    const { canal: sugestao } = await criarCanalWhatsapp(t, {
      nome: 'WhatsApp no modo sugestão',
      status: 'CONECTADO',
      filaPadrao: c.fila,
    });
    await admin
      .put(`${API}/canais/${sugestao.id}`)
      .send({ modo: 'SUGESTAO' })
      .expect(200);
    await admin
      .put(`${API}/canais/${c.canal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);

    // Só o canal que serve aparece, com o que sobra hoje.
    const canais = await admin.get(`${API}/canais-de-prospeccao`).expect(200);
    expect(canais.body).toEqual([
      expect.objectContaining({
        id: canal.id,
        nome: 'WhatsApp Comercial',
        tipo: 'WHATSAPP',
        modoAbertura: 'IA',
        limiteDiario: 60,
        enviadosHoje: 0,
        restanteHoje: 60,
      }),
    ]);

    const tentar = async (canalId: string, trecho: string) => {
      const r = await criar(admin, { canalId, contatoIds: [pessoa.id] }, 422);
      expect(r.body.mensagem).toContain(trecho);
      expect(r.body.mensagem).not.toMatch(/R31/);
      expect(r.body.detalhes).toMatchObject({ regra: 'R31.27' });
      await admin
        .post(`${API}/prospeccoes/previa`)
        .send({ canalId, contatoIds: [pessoa.id] })
        .expect(422);
    };
    await tentar(sugestao.id, 'modo automático');
    await tentar(desconectado.id, 'desconectado');
    // Chat do site (e o e-mail, o Instagram e o Messenger) não iniciam conversa.
    await tentar(c.canal.id, 'só inicia conversa pelo WhatsApp');
    await admin
      .post(`${API}/prospeccoes`)
      .send({
        nome: 'x',
        canalId: canal.id,
        objetivo: 'curto',
        contatoIds: [pessoa.id],
      })
      .expect(400);
    // O template só vale no WhatsApp oficial.
    await criar(
      admin,
      {
        contatoIds: [pessoa.id],
        template: { nome: 'convite', idioma: 'pt_BR' },
      },
      422,
    );
    // Configuração geral: só o Admin, validada (422 com o campo).
    const config = await admin.get(`${API}/configuracao`).expect(200);
    expect(config.body.configuracao.prospeccao).toEqual({
      limiteDiarioPorCanal: 60,
      intervaloMinimoDias: 30,
    });
    const invalida = await admin
      .put(`${API}/configuracao`)
      .send({ prospeccao: { limiteDiarioPorCanal: 0 } })
      .expect(422);
    expect(invalida.body.detalhes.campos[0].campo).toBe(
      'prospeccao.limiteDiarioPorCanal',
    );
    const salva = await admin
      .put(`${API}/configuracao`)
      .send({ prospeccao: { intervaloMinimoDias: 10 } })
      .expect(200);
    expect(salva.body.prospeccao).toEqual({
      limiteDiarioPorCanal: 60,
      intervaloMinimoDias: 10,
    });
    // 0 dias: o mesmo contato pode ser prospectado mais de uma vez no dia.
    const semIntervalo = await admin
      .put(`${API}/configuracao`)
      .send({ prospeccao: { intervaloMinimoDias: 0 } })
      .expect(200);
    expect(semIntervalo.body.prospeccao.intervaloMinimoDias).toBe(0);
    const lider = await entrarComo(t, c.comercial.lider);
    await lider
      .put(`${API}/configuracao`)
      .send({ prospeccao: { intervaloMinimoDias: 5 } })
      .expect(403);
  });

  it('cenário 439 — R31.27 — prévia: elegíveis, ignorados por motivo, amostra com o telefone mascarado e estimativa; o líder do Marketing não prospecta cliente do Comercial', async () => {
    const livre = await contato({ nome: 'Ana Livre', etiquetas: ['livre'] });
    const livre2 = await contato({ nome: 'Bruno Livre', etiquetas: ['livre'] });
    const semTelefone = await criarContato(t, { nome: 'Sem Telefone' });
    const optOut = await contato();
    await t.prisma.contato.update({
      where: { id: optOut.id },
      data: { optOutMarketing: true },
    });
    const naoContatar = await contato({
      etiquetas: [ETIQUETA_NAO_CONTATAR_WHATSAPP],
    });
    const cliente = await contato();
    await criarNegocio(t, {
      contato: cliente,
      area: 'COMERCIAL',
      etapa: 'ganho',
    });
    const comNegocio = await contato();
    await criarNegocio(t, { contato: comNegocio, area: 'CS' });
    const comResponsavel = await contato({
      responsavel: c.comercial.membros[0].id,
    });
    const emConversa = await contato();
    await criarConversa(t, {
      canal: c.canal,
      contato: emConversa,
      fila: c.fila,
      responsavel: c.comercial.membros[1],
    });
    const excluido = await contato();
    await t.prisma.contato.update({
      where: { id: excluido.id },
      data: { excluidoEm: new Date() },
    });
    const todos = [
      livre,
      livre2,
      semTelefone,
      optOut,
      naoContatar,
      cliente,
      comNegocio,
      comResponsavel,
      emConversa,
      excluido,
    ].map((x) => x.id);

    const r = await admin
      .post(`${API}/prospeccoes/previa`)
      .send({
        canalId: canal.id,
        contatoIds: [...todos, livre.id],
        limitePorDia: 1,
        horarioEnvio: SEMPRE,
      })
      .expect(200);
    expect(r.body.total).toBe(10);
    // Ter responsável na equipe não impede a prospecção (decisão de 02/12).
    expect(r.body.elegiveis).toBe(3);
    const porMotivo = Object.fromEntries(
      r.body.ignorados.map((i: { motivo: string; total: number }) => [
        i.motivo,
        i.total,
      ]),
    );
    expect(porMotivo).toEqual({
      sem_telefone: 1,
      opt_out: 1,
      nao_contatar_whatsapp: 1,
      cliente: 1,
      negocio_aberto: 1,
      conversa_com_pessoa: 1,
      excluido: 1,
    });
    expect(
      r.body.ignorados.find((i: { motivo: string }) => i.motivo === 'opt_out')
        .rotulo,
    ).toBe('O contato pediu para não receber mensagens (opt-out).');
    // Amostra de até 5: os elegíveis primeiro, só o nome e o telefone mascarado.
    expect(r.body.amostra).toHaveLength(5);
    expect(r.body.amostra[0]).toEqual({
      id: livre.id,
      nome: 'Ana Livre',
      telefone: expect.stringMatching(/^\+55 11 •••••-\d{4}$/),
      elegivel: true,
      motivo: null,
      rotulo: null,
    });
    expect(JSON.stringify(r.body)).not.toContain(livre.telefone as string);
    // 3 elegíveis com 1 por dia: três dias de envio.
    expect(r.body.estimativa.dias).toBe(3);
    expect(r.body.estimativaMinutos).toBeGreaterThan(0);
    expect(r.body.limites).toMatchObject({
      limitePorDia: 1,
      limiteDiarioPorCanal: 60,
    });

    // Um líder do Marketing (não vê o funil do Comercial) também não prospecta o cliente.
    const liderMarketing = await criarUsuario(t, {
      papel: 'LIDER',
      area: 'MARKETING',
      lider: c.comercial.cLevel,
    });
    const doMarketing = await entrarComo(t, liderMarketing);
    const r2 = await doMarketing
      .post(`${API}/prospeccoes/previa`)
      .send({ canalId: canal.id, contatoIds: [cliente.id, livre.id] })
      .expect(200);
    expect(r2.body.ignorados).toEqual([
      expect.objectContaining({ motivo: 'cliente', total: 1 }),
    ]);

    // Público por segmento (o mesmo dos Disparos), dentro do que o líder vê.
    const r3 = await doMarketing
      .post(`${API}/prospeccoes/previa`)
      .send({
        canalId: canal.id,
        segmento: {
          condicoes: [
            { campo: 'etiquetas', operador: 'contem_alguma', valor: ['livre'] },
          ],
        },
        horarioEnvio: SEMPRE,
      })
      .expect(200);
    expect(r3.body).toMatchObject({ total: 2, elegiveis: 2 });

    // Sem público, ou com os dois: 400.
    await admin
      .post(`${API}/prospeccoes/previa`)
      .send({ canalId: canal.id })
      .expect(400);
  });

  it('cenário 440 — R31.27 — envio pela IA: abre a conversa sem responsável, SDR ativo de origem prospecção, ASSUMIU e TURNO com tokens, um de cada vez no intervalo', async () => {
    const ana = await contato({ nome: 'Ana Souza' });
    const bia = await contato({ nome: 'Bia Lima' });
    const criada = await criar(admin, { contatoIds: [ana.id, bia.id] });
    const id = criada.body.id as string;
    expect(criada.body).toMatchObject({
      status: 'EM_ANDAMENTO',
      modoAbertura: 'IA',
      objetivo: 'Convidar para o Salus de 18/12',
      total: 2,
      pendentes: 2,
    });
    await drenarTudo(t);
    await drenarEnvios(t);

    // A primeira saiu: a IA escreveu a partir do objetivo, com a última mensagem sintética.
    expect(adaptador.textos()).toEqual([RESPOSTA_DA_PROSPECCAO_FALSA]);
    const [pedido] = pedidosDaProspeccao();
    expect(sistemaDoPedido(pedido)).toContain(
      'PROSPECÇÃO: o contato não escreveu; você inicia a conversa. Objetivo: Convidar para o Salus de 18/12.',
    );
    expect(sistemaDoPedido(pedido)).toContain('primeiro nome: Ana');
    expect(sistemaDoPedido(pedido)).not.toContain('Souza');
    expect(ultimaDoLead(pedido)).toContain(
      '[início da prospecção: o contato ainda não escreveu]',
    );
    const [primeiro, segundo] = await itens(id);
    expect(primeiro).toMatchObject({ status: 'ENVIADO', contatoId: ana.id });
    expect(segundo.status).toBe('PENDENTE');
    const conversa = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: primeiro.conversaId as string },
      include: { sdr: true, mensagens: true },
    });
    expect(conversa).toMatchObject({
      canalId: canal.id,
      contatoId: ana.id,
      responsavelId: null,
      filaId: c.fila.id,
    });
    expect(conversa.sdr).toMatchObject({
      situacao: 'ATIVA',
      modo: 'AUTOMATICO',
      origem: 'prospeccao',
      prospeccaoId: id,
      mensagensIa: 1,
    });
    expect(conversa.sdr!.tokensEntrada).toBeGreaterThan(0);
    expect(conversa.mensagens).toEqual([
      expect.objectContaining({
        id: primeiro.mensagemId,
        direcao: 'SAIDA',
        autorTipo: 'IA',
        texto: RESPOSTA_DA_PROSPECCAO_FALSA,
      }),
    ]);
    const decisoes = await t.prisma.sdrDecisao.findMany({
      where: { conversaId: conversa.id },
      orderBy: { criadoEm: 'asc' },
    });
    expect(decisoes.map((d) => [d.tipo, d.titulo])).toEqual([
      ['ASSUMIU', 'A IA iniciou a prospecção'],
      ['TURNO', 'A IA enviou a mensagem de abertura da prospecção'],
    ]);
    expect(decisoes[1].tokensSaida).toBeGreaterThan(0);
    const enviada = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'sdr.prospeccao.enviada', entidadeId: id },
    });
    expect(enviada).toMatchObject({ tipoAtor: 'IA' });
    expect(enviada.dados).toMatchObject({
      regra: 'R31.27',
      conversaId: conversa.id,
    });

    // O intervalo ainda não passou: a varredura não manda a segunda.
    const p = await prospeccao(id);
    expect(p.proximoEnvioEm!.getTime()).toBeGreaterThanOrEqual(
      Date.now() + 100_000,
    );
    await rodar();
    expect(adaptador.textos()).toHaveLength(1);

    // Passou: sai a segunda e a prospecção termina.
    await liberar(id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);
    expect((await prospeccao(id)).status).toBe('CONCLUIDA');

    // O detalhe traz os itens com o telefone mascarado e a situação do SDR.
    const detalhe = await admin.get(`${API}/prospeccoes/${id}`).expect(200);
    expect(detalhe.body).toMatchObject({
      status: 'CONCLUIDA',
      enviados: 2,
      pendentes: 0,
      responderam: 0,
      horarioEnvio: SEMPRE,
      limitePorDia: 40,
      intervaloMinimoSegundos: 120,
      intervaloMaximoSegundos: 300,
    });
    expect(detalhe.body.itens.itens[0]).toMatchObject({
      contato: {
        id: ana.id,
        nome: 'Ana Souza',
        telefone: expect.stringMatching(/•/),
      },
      status: 'ENVIADO',
      respondeu: false,
      situacaoSdr: 'ATIVA',
      conversaId: conversa.id,
    });
  });

  it('cenário 441 — R31.27 — WhatsApp oficial: a primeira mensagem é o template aprovado, sem chamar o Claude; a marcação "não contatar" fica de fora', async () => {
    const { oficialCanal, oficial } = await canalOficial();
    const maria = await contato({ nome: 'Maria Clara' });
    const marcada = await contato({
      etiquetas: [ETIQUETA_NAO_CONTATAR_WHATSAPP],
    });
    // Sem template, ou com um que não está aprovado: 422.
    await criar(
      admin,
      { canalId: oficialCanal.id, contatoIds: [maria.id] },
      422,
    );
    const pendente = await criar(
      admin,
      {
        canalId: oficialCanal.id,
        contatoIds: [maria.id],
        template: { nome: 'pendente', idioma: 'pt_BR' },
      },
      422,
    );
    expect(pendente.body.mensagem).toContain('não está aprovado');
    await criar(
      admin,
      {
        canalId: oficialCanal.id,
        modoAbertura: 'IA',
        contatoIds: [maria.id],
        template: {
          nome: 'convite',
          idioma: 'pt_BR',
          variaveis: { corpo: ['{{contato.primeiroNome}}'] },
        },
      },
      422,
    );
    // Os templates do canal, para o líder (sem o Atendimento).
    const templates = await admin
      .get(`${API}/canais-de-prospeccao/${oficialCanal.id}/templates`)
      .expect(200);
    expect(templates.body.suportado).toBe(true);

    const criada = await criar(admin, {
      canalId: oficialCanal.id,
      modoAbertura: 'TEMPLATE',
      contatoIds: [maria.id, marcada.id],
      template: {
        nome: 'convite',
        idioma: 'pt_BR',
        variaveis: { corpo: ['{{contato.primeiroNome}}'] },
      },
    });
    expect(criada.body).toMatchObject({
      modoAbertura: 'TEMPLATE',
      pendentes: 1,
      ignorados: 1,
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(oficial.textos()).toEqual([
      'Olá Maria, posso te contar sobre o Salus?',
    ]);
    expect(oficial.enviados[0].mensagem.metadados).toMatchObject({
      template: { nome: 'convite' },
      sdrDecisao: 'prospeccao',
    });
    expect(pedidosDaProspeccao()).toHaveLength(0);
    const [item, ignorado] = await itens(criada.body.id);
    expect(item.status).toBe('ENVIADO');
    expect(ignorado).toMatchObject({
      status: 'IGNORADO',
      motivo: 'nao_contatar_whatsapp',
    });
    const estado = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId: item.conversaId as string },
    });
    expect(estado).toMatchObject({
      situacao: 'ATIVA',
      origem: 'prospeccao',
      tokensEntrada: 0,
    });
    expect(
      await t.prisma.sdrDecisao.findFirst({
        where: { conversaId: item.conversaId, tipo: 'TURNO' },
      }),
    ).toMatchObject({
      titulo: 'A IA enviou o template de abertura da prospecção',
    });
  });

  it('cenário 442 — R31.27 — limite por dia da prospecção e por canal (todas as prospecções somadas)', async () => {
    const [a, b, d, e] = await Promise.all([
      contato(),
      contato(),
      contato(),
      contato(),
    ]);
    // Limite da prospecção: 1 por dia.
    const umPorDia = await criar(admin, {
      contatoIds: [a.id, b.id],
      limitePorDia: 1,
    });
    await drenarTudo(t);
    await liberar(umPorDia.body.id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(1);
    const p = await prospeccao(umPorDia.body.id);
    // Volta amanhã (na abertura do horário, com a variação de até 10 min).
    const amanha = new Date(
      `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + 24 * 60 * MIN))}T00:00:00-03:00`,
    );
    expect(p.proximoEnvioEm!.getTime()).toBeGreaterThanOrEqual(
      amanha.getTime(),
    );
    expect((await itens(p.id))[1].status).toBe('PENDENTE');

    // Limite do canal: 2 por dia somando todas.
    await admin
      .put(`${API}/configuracao`)
      .send({ prospeccao: { limiteDiarioPorCanal: 2 } })
      .expect(200);
    const outra = await criar(admin, { contatoIds: [d.id, e.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(2);
    await liberar(outra.body.id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);
    const canais = await admin.get(`${API}/canais-de-prospeccao`).expect(200);
    expect(canais.body[0]).toMatchObject({
      limiteDiario: 2,
      enviadosHoje: 2,
      restanteHoje: 0,
    });
    // A individual também respeita o limite do canal: diz quando sai.
    const f = await contato();
    const individual = await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: f.id,
        canalId: canal.id,
        objetivo: 'Convidar para o Salus de 18/12',
        horarioEnvio: SEMPRE,
      })
      .expect(201);
    expect(individual.body).toMatchObject({
      enviada: false,
      motivoDaEspera: 'limite',
      item: { status: 'PENDENTE' },
    });
    expect(individual.body.aviso).toContain('limite do dia');
    expect(
      new Date(individual.body.previstoPara).getTime(),
    ).toBeGreaterThanOrEqual(amanha.getTime());
    expect(adaptador.textos()).toHaveLength(2);
  });

  it('cenário 443 — R31.27 — fora do horário de envio nada sai; a prospecção espera a próxima abertura', async () => {
    const { horario, abertura } = horarioFechado();
    const a = await contato();
    const criada = await criar(admin, {
      contatoIds: [a.id],
      horarioEnvio: horario,
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(0);
    expect(pedidosDaProspeccao()).toHaveLength(0);
    const p = await prospeccao(criada.body.id);
    expect(p.proximoEnvioEm!.getTime()).toBeGreaterThanOrEqual(
      abertura.getTime(),
    );
    expect(p.proximoEnvioEm!.getTime()).toBeLessThan(
      abertura.getTime() + 10 * MIN,
    );
    // Forçar a varredura não adianta: o horário ainda está fechado.
    await liberar(p.id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(0);
    expect((await itens(p.id))[0].status).toBe('PENDENTE');
    // Horário inválido: 400 com o campo.
    const invalido = await criar(
      admin,
      { contatoIds: [a.id], horarioEnvio: { fusoHorario: 'Lua/Base' } },
      400,
    );
    expect(invalido.body.detalhes.campos[0].campo).toBe('horarioEnvio');
  });

  it('cenário 444 — R31.27 — pausar, retomar e cancelar valem na hora, com auditoria', async () => {
    const [a, b, d] = await Promise.all([contato(), contato(), contato()]);
    const criada = await criar(admin, { contatoIds: [a.id, b.id, d.id] });
    const id = criada.body.id as string;
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(1);

    const pausada = await admin
      .post(`${API}/prospeccoes/${id}/pausar`)
      .send({})
      .expect(200);
    expect(pausada.body).toMatchObject({
      status: 'PAUSADA',
      acoes: { pausar: false, retomar: true, cancelar: true },
    });
    await admin.post(`${API}/prospeccoes/${id}/pausar`).send({}).expect(409);
    await liberar(id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(1);

    await admin.post(`${API}/prospeccoes/${id}/retomar`).send({}).expect(200);
    await liberar(id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);

    const cancelada = await admin
      .post(`${API}/prospeccoes/${id}/cancelar`)
      .send({})
      .expect(200);
    expect(cancelada.body).toMatchObject({
      status: 'CANCELADA',
      enviados: 2,
      cancelados: 1,
      pendentes: 0,
    });
    await admin.post(`${API}/prospeccoes/${id}/retomar`).send({}).expect(409);
    await liberar(id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);
    const acoes = await t.prisma.eventoAuditoria.findMany({
      where: { entidadeId: id, acao: { startsWith: 'sdr.prospeccao.' } },
      orderBy: { criadoEm: 'asc' },
      select: { acao: true, tipoAtor: true },
    });
    expect(acoes.map((a2) => a2.acao)).toEqual([
      'sdr.prospeccao.criada',
      'sdr.prospeccao.enviada',
      'sdr.prospeccao.pausada',
      'sdr.prospeccao.retomada',
      'sdr.prospeccao.enviada',
      'sdr.prospeccao.cancelada',
    ]);

    // Pausar enquanto a IA escreve: o que está sendo escrito não sai.
    const outra = await criar(admin, { contatoIds: [(await contato()).id] });
    const desfazerChamada = duranteAChamada(async () => {
      await admin
        .post(`${API}/prospeccoes/${outra.body.id}/pausar`)
        .send({})
        .expect(200);
    });
    try {
      await drenarTudo(t);
    } finally {
      desfazerChamada();
    }
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(2);
    expect((await itens(outra.body.id))[0].status).toBe('PENDENTE');
  });

  /** Troca a chamada ao Claude do envio uma vez (para agir "enquanto a IA escreve"). */
  function duranteAChamada(antes: () => Promise<void> | void): () => void {
    const chamada = (
      envio as unknown as {
        chamada: { executar: (...a: unknown[]) => Promise<unknown> };
      }
    ).chamada;
    const original = chamada.executar.bind(chamada);
    chamada.executar = async (...args: unknown[]) => {
      chamada.executar = original;
      await antes();
      return original(...args);
    };
    return () => {
      chamada.executar = original;
    };
  }

  it('cenário 445 — R31.27 — quem ficou inelegível entre a prévia e o envio (ou enquanto a IA escrevia) não recebe nada', async () => {
    const [a, b, d] = await Promise.all([contato(), contato(), contato()]);
    const criada = await criar(admin, { contatoIds: [a.id, b.id, d.id] });
    const id = criada.body.id as string;
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(1);

    // Antes do envio: o contato pediu opt-out.
    await t.prisma.contato.update({
      where: { id: b.id },
      data: { optOutMarketing: true },
    });
    // Enquanto a IA escreve: o contato ganhou negócio no CS.
    const desfazerChamada = duranteAChamada(async () => {
      await criarNegocio(t, { contato: d, area: 'CS' });
    });
    try {
      await liberar(id);
      await rodar();
    } finally {
      desfazerChamada();
    }
    expect(adaptador.textos()).toHaveLength(1);
    const [, itemB, itemD] = await itens(id);
    expect(itemB).toMatchObject({ status: 'IGNORADO', motivo: 'opt_out' });
    expect(itemD).toMatchObject({
      status: 'IGNORADO',
      motivo: 'negocio_aberto',
    });
    expect(await t.prisma.conversa.count({ where: { contatoId: d.id } })).toBe(
      0,
    );
    // Os tokens da abertura descartada contam (sem o texto, que é do contato).
    const descartada = await t.prisma.sdrDecisao.findFirstOrThrow({
      where: {
        conversaId: null,
        tipo: 'BLOQUEIO',
        titulo: { contains: 'deixou de poder ser prospectado' },
      },
    });
    expect(descartada.tokensSaida).toBeGreaterThan(0);
    expect(descartada.resposta).toBeNull();
    expect((await prospeccao(id)).status).toBe('CONCLUIDA');

    // Prospectado há menos de 30 dias: outra prospecção ignora o contato.
    const nova = await criar(admin, {
      contatoIds: [a.id, (await contato()).id],
    });
    expect(nova.body.ignorados).toBe(1);
    expect((await itens(nova.body.id))[0]).toMatchObject({
      status: 'IGNORADO',
      motivo: 'ia_ja_atende',
    });
  });

  it('cenário 446 — R31.27 — o contato responde: turno do SDR na mesma conversa e qualificação com a origem prospecção', async () => {
    const ana = await contato({ nome: 'Ana Prospectada' });
    const criada = await criar(admin, { contatoIds: [ana.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    const [item] = await itens(criada.body.id);
    expect(item.status).toBe('ENVIADO');

    await receberDoContato(t, canal, {
      de: ana.telefone as string,
      nome: 'Ana',
      texto: 'Oi! Quero me matricular.',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    // A resposta entrou na conversa da prospecção e a IA respondeu (sem se apresentar de novo).
    expect(
      await t.prisma.conversa.count({ where: { contatoId: ana.id } }),
    ).toBe(1);
    const turno = falso.chamadas.at(-1)!;
    expect(sistemaDoPedido(turno)).not.toContain('PROSPECÇÃO');
    expect(sistemaDoPedido(turno)).toContain(
      'primeira resposta da IA nesta conversa: não',
    );
    expect(sistemaDoPedido(turno)).toContain('a IA iniciou a conversa');
    expect(turno.messages.some((m) => m.role === 'assistant')).toBe(true);
    const estado = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId: item.conversaId as string },
    });
    expect(estado.situacao).toBe('QUALIFICADA');
    const evento = await t.prisma.eventoDominio.findFirstOrThrow({
      where: { tipo: 'sdr.lead_qualificado' },
    });
    expect(evento.dados).toMatchObject({
      origem: 'prospeccao',
      prospeccaoId: criada.body.id,
      contatoId: ana.id,
    });
    const detalhe = await admin
      .get(`${API}/prospeccoes/${criada.body.id}`)
      .expect(200);
    expect(detalhe.body).toMatchObject({ responderam: 1, qualificados: 1 });
    expect(detalhe.body.itens.itens[0]).toMatchObject({
      respondeu: true,
      situacaoSdr: 'QUALIFICADA',
    });

    // LGPD: a exportação do titular traz a prospecção.
    const exportacao = await admin
      .get(`/api/v1/contatos/${ana.id}/dados-pessoais`)
      .expect(200);
    expect(exportacao.body.sdr.prospeccoes).toEqual([
      expect.objectContaining({
        status: 'ENVIADO',
        prospeccao: expect.objectContaining({ nome: 'Convite Salus' }),
      }),
    ]);
  });

  it('cenário 447 — R31.27 — com o follow-up ligado, a abertura agenda a 1ª tentativa (R31.26)', async () => {
    await admin
      .put(`${API}/configuracao`)
      .send({
        followUp: {
          ativo: true,
          tentativas: [
            {
              esperaMinutos: 60,
              modo: 'IA',
              instrucao: 'Retome a conversa sobre o convite.',
            },
          ],
          horario: { tipo: 'QUALQUER' },
          aoTerminar: { esperaMinutos: 60, acao: 'MANTER' },
        },
      })
      .expect(200);
    const a = await contato();
    const criada = await criar(admin, { contatoIds: [a.id] });
    const antes = Date.now();
    await drenarTudo(t);
    const [item] = await itens(criada.body.id);
    const estado = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId: item.conversaId as string },
    });
    expect(estado.followUpEnviados).toBe(0);
    expect(estado.followUpProximoEm!.getTime()).toBeGreaterThanOrEqual(
      antes + 59 * MIN,
    );
    expect(estado.followUpProximoEm!.getTime()).toBeLessThanOrEqual(
      Date.now() + 61 * MIN,
    );
  });

  it('cenário 448 — R31.27 — sem duplicidade: dois jobs da mesma prospecção enviam uma vez; duas prospecções com o mesmo contato, uma vez', async () => {
    const [a, b] = await Promise.all([contato(), contato()]);
    // Agendada para não sair na criação; a varredura a ativa.
    const um = await criar(admin, {
      contatoIds: [a.id, b.id],
      inicioEm: new Date(Date.now() + 60 * MIN).toISOString(),
    });
    await t.prisma.sdrProspeccao.update({
      where: { id: um.body.id },
      data: { inicioEm: new Date(Date.now() - 1000) },
    });
    await envio.varrer();
    await Promise.all([envio.executar(um.body.id), envio.executar(um.body.id)]);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(1);
    expect(
      (await itens(um.body.id)).filter((i) => i.status === 'ENVIADO'),
    ).toHaveLength(1);

    // Duas prospecções, o mesmo contato, ao mesmo tempo: só uma mensagem para ele.
    const comum = await contato();
    const p1 = await criar(admin, {
      contatoIds: [comum.id],
      inicioEm: new Date(Date.now() + 60 * MIN).toISOString(),
    });
    const p2 = await criar(admin, {
      contatoIds: [comum.id],
      inicioEm: new Date(Date.now() + 60 * MIN).toISOString(),
    });
    await t.prisma.sdrProspeccao.updateMany({
      where: { id: { in: [p1.body.id, p2.body.id] } },
      data: { status: 'EM_ANDAMENTO', proximoEnvioEm: null },
    });
    falso.atrasoMs = 30;
    await Promise.all([envio.executar(p1.body.id), envio.executar(p2.body.id)]);
    await drenarEnvios(t);
    const doComum = await t.prisma.mensagem.count({
      where: { conversa: { contatoId: comum.id }, direcao: 'SAIDA' },
    });
    expect(doComum).toBe(1);
    const situacoes = [
      ...(await itens(p1.body.id)),
      ...(await itens(p2.body.id)),
    ].map((i) => i.status);
    expect(situacoes.sort()).toEqual(['ENVIADO', 'IGNORADO']);
  });

  it('cenário 449 — R31.27 — falha passageira da IA tenta de novo (na 3ª, FALHOU); outra ação falha o item; chave recusada pausa e avisa quem criou', async () => {
    const [a, b] = await Promise.all([contato(), contato()]);
    const criada = await criar(admin, { contatoIds: [a.id, b.id] });
    const id = criada.body.id as string;
    const sobrecarga = () =>
      falso.roteiro(
        { tipo: 'erro', erro: erroDaApi(529, 'sobrecarga') },
        { tipo: 'erro', erro: erroDaApi(529, 'sobrecarga') },
      );
    const tentarDeNovo = async () => {
      await t.prisma
        .$executeRaw`UPDATE sdr_prospeccoes_contatos SET proxima_tentativa_em = now() - interval '1 second' WHERE prospeccao_id = ${id}::uuid AND proxima_tentativa_em IS NOT NULL`;
      await liberar(id);
    };
    sobrecarga();
    // O item B ficaria para depois, mas a rodada só pega A agora.
    await drenarTudo(t);
    let [itemA] = await itens(id);
    expect(itemA).toMatchObject({ status: 'PENDENTE', tentativas: 1 });
    expect(itemA.proximaTentativaEm).not.toBeNull();
    // A rodada seguinte envia B (A espera a nova tentativa).
    await liberar(id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(1);
    sobrecarga();
    await tentarDeNovo();
    await rodar();
    sobrecarga();
    await tentarDeNovo();
    await rodar();
    [itemA] = await itens(id);
    expect(itemA).toMatchObject({
      status: 'FALHOU',
      motivo: 'falha_da_ia',
      tentativas: 3,
    });
    expect(itemA.detalhe).toContain('nada foi enviado');
    expect(adaptador.textos()).toHaveLength(1);
    expect((await prospeccao(id)).status).toBe('CONCLUIDA');

    // A IA pede outra ação: nada sai, o item falha com o motivo.
    falso.responder({ acao: 'passar_humano', resposta: 'Vou chamar alguém.' });
    const outra = await criar(admin, { contatoIds: [(await contato()).id] });
    await drenarTudo(t);
    expect((await itens(outra.body.id))[0]).toMatchObject({
      status: 'FALHOU',
      motivo: 'resposta_da_ia',
    });
    expect(adaptador.textos()).toHaveLength(1);

    // Chave recusada: pausa a prospecção, o item volta e quem criou é avisado.
    falso.roteiro({ tipo: 'erro', erro: erroDaApi(401, 'chave inválida') });
    const terceira = await criar(admin, { contatoIds: [(await contato()).id] });
    await drenarTudo(t);
    const p = await prospeccao(terceira.body.id);
    expect(p.status).toBe('PAUSADA');
    expect(p.pausaMotivo).toContain('recusou a chave');
    expect((await itens(p.id))[0].status).toBe('PENDENTE');
    const aviso = await t.prisma.notificacao.findFirstOrThrow({
      where: { usuarioId: c.admin.id, tipo: 'sdr.prospeccao_pausada' },
    });
    expect(aviso.link).toBe(`/prospeccao/${p.id}`);
  });

  it('cenário 450 — R31.27 — individual: envia na hora; contato que não pode ser prospectado dá 422; fora do horário diz quando sai', async () => {
    const ana = await contato({ nome: 'Ana Individual' });
    const r = await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: ana.id,
        canalId: canal.id,
        objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
        horarioEnvio: SEMPRE,
      })
      .expect(201);
    expect(r.body).toMatchObject({
      enviada: true,
      motivoDaEspera: null,
      aviso: 'A IA enviou a mensagem.',
      item: {
        status: 'ENVIADO',
        contato: { id: ana.id, nome: 'Ana Individual' },
        situacaoSdr: 'ATIVA',
      },
      prospeccao: { individual: true, status: 'CONCLUIDA', enviados: 1 },
    });
    expect(r.body.prospeccao.nome).toMatch(
      /^Ana Individual — \d\d\/\d\d\/\d{4}$/,
    );
    expect(r.body.item.conversaId).toBeTruthy();
    expect(r.body.previstoPara).toBe(r.body.item.enviadoEm);
    await drenarEnvios(t);
    expect(adaptador.textos()).toEqual([RESPOSTA_DA_PROSPECCAO_FALSA]);

    // De novo: a IA já atende o contato (422 com o motivo, nada criado).
    const repetida = await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: ana.id,
        canalId: canal.id,
        objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
      })
      .expect(422);
    expect(repetida.body).toMatchObject({
      mensagem: 'A IA já está atendendo este contato em outra conversa.',
      detalhes: { regra: 'R31.27', motivo: 'ia_ja_atende' },
    });
    expect(await t.prisma.sdrProspeccao.count()).toBe(1);
    await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: '00000000-0000-4000-8000-000000000000',
        canalId: canal.id,
        objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
      })
      .expect(404);

    // Fora do horário: fica para a abertura, com o aviso.
    const { horario, abertura } = horarioFechado();
    const bia = await contato();
    const fora = await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: bia.id,
        canalId: canal.id,
        objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
        horarioEnvio: horario,
      })
      .expect(201);
    expect(fora.body).toMatchObject({
      enviada: false,
      motivoDaEspera: 'horario',
      item: { status: 'PENDENTE' },
    });
    expect(fora.body.aviso).toMatch(
      /^A IA vai enviar às \d\d:\d\d de \d\d\/\d\d \(fora do horário de envio\)\.$/,
    );
    const previsto = new Date(fora.body.previstoPara).getTime();
    expect(previsto).toBeGreaterThanOrEqual(abertura.getTime());
    expect(previsto).toBeLessThan(abertura.getTime() + 10 * MIN);
    expect(adaptador.textos()).toHaveLength(1);
  });

  it('cenário 451 — R31.27 — BI do SDR: prospectados, responderam, qualificados e a tabela por prospecção', async () => {
    const [ana, bia] = await Promise.all([
      contato({ nome: 'Ana BI' }),
      contato({ nome: 'Bia BI' }),
    ]);
    const criada = await criar(admin, {
      nome: 'Convite BI',
      contatoIds: [ana.id, bia.id],
    });
    await drenarTudo(t);
    await liberar(criada.body.id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);
    await receberDoContato(t, canal, {
      de: ana.telefone as string,
      texto: 'Quero me matricular!',
    });
    await drenarTudo(t);
    await drenarEnvios(t);

    const painel = await consultarPainel(admin, 'sdr');
    expect(cartao(painel, 'prospectados').valor).toBe(2);
    expect(cartao(painel, 'responderamProspeccao').valor).toBe(1);
    expect(cartao(painel, 'qualificadosProspeccao').valor).toBe(1);
    expect(linhasDa(painel, 'porProspeccao')).toEqual([
      expect.objectContaining({
        id: criada.body.id,
        nome: 'Convite BI',
        enviados: 2,
        responderam: 1,
        qualificados: 1,
        taxaDeResposta: 50,
      }),
    ]);
    // A lista traz as mesmas contagens.
    const lista = await admin
      .get(`${API}/prospeccoes?status=CONCLUIDA,EM_ANDAMENTO`)
      .expect(200);
    expect(lista.body.itens[0]).toMatchObject({
      nome: 'Convite BI',
      enviados: 2,
      responderam: 1,
      qualificados: 1,
      canal: { id: canal.id, tipo: 'WHATSAPP' },
      criadaPor: { id: c.admin.id },
    });
    await admin.get(`${API}/prospeccoes?status=QUALQUER`).expect(400);
  });

  it('cenário 452 — R31.27 — ter responsável não impede a prospecção (o qualificado segue o rodízio); quem espera resposta da equipe fica de fora, também se escrever enquanto a IA escreve', async () => {
    const comDono = await contato({
      nome: 'Com Dono',
      responsavel: c.comercial.membros[0].id,
    });
    // Conversa aberta no canal, sem responsável, em que o contato escreveu por último.
    const esperando = await contato();
    const conversaEsperando = await criarConversa(t, {
      canal,
      contato: esperando,
      fila: c.fila,
    });
    await criarMensagem(t, {
      conversa: conversaEsperando,
      texto: 'Alguém pode me ajudar com o boleto?',
    });
    const previa = await admin
      .post(`${API}/prospeccoes/previa`)
      .send({
        canalId: canal.id,
        contatoIds: [comDono.id, esperando.id],
        horarioEnvio: SEMPRE,
      })
      .expect(200);
    expect(previa.body.elegiveis).toBe(1);
    expect(previa.body.ignorados).toEqual([
      {
        motivo: 'conversa_aguardando',
        rotulo: 'O contato escreveu e está esperando resposta da equipe.',
        total: 1,
      },
    ]);

    // O contato com responsável recebe a abertura e, qualificado, segue a R31.5.
    const criada = await criar(admin, { contatoIds: [comDono.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toEqual([RESPOSTA_DA_PROSPECCAO_FALSA]);
    await receberDoContato(t, canal, {
      de: comDono.telefone as string,
      texto: 'Quero me matricular!',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    const [item] = await itens(criada.body.id);
    const estado = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId: item.conversaId as string },
    });
    expect(estado.situacao).toBe('QUALIFICADA');
    expect(estado.negocioId).not.toBeNull();

    // Conversa reaproveitável, e o contato escreve nela enquanto a IA escreve: nada sai.
    const reaproveitavel = await contato();
    await criarConversa(t, { canal, contato: reaproveitavel, fila: c.fila });
    const antes = adaptador.textos().length;
    const desfazerChamada = duranteAChamada(async () => {
      await receberDoContato(t, canal, {
        de: reaproveitavel.telefone as string,
        texto: 'Oi, ainda estou esperando o retorno de vocês',
      });
    });
    let outraId = '';
    try {
      outraId = (await criar(admin, { contatoIds: [reaproveitavel.id] })).body
        .id as string;
      await drenarTudo(t);
    } finally {
      desfazerChamada();
    }
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(antes);
    expect((await itens(outraId))[0]).toMatchObject({
      status: 'IGNORADO',
      motivo: 'conversa_aguardando',
    });
  });

  it('cenário 453 — R31.27 — número no limite do dia (atendimento, IA e campanhas): a abertura espera o dia seguinte; a que sai leva o prazo da janela de hoje', async () => {
    const a = await contato();
    await criar(admin, { contatoIds: [a.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    const meta = adaptador.enviados[0].mensagem.metadados as Record<
      string,
      unknown
    >;
    const prazo = new Date(meta.naoEnviarDepoisDe as string).getTime();
    const amanha = new Date(
      `${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + 24 * 60 * MIN))}T00:00:00-03:00`,
    ).getTime();
    // Aberto o dia todo: o prazo é a meia-noite de São Paulo.
    expect(prazo).toBe(amanha);
    // O adaptador do WhatsApp leva o prazo ao pedido do gateway.
    const numeroDoCanal = await t.prisma.whatsappNumero.findUniqueOrThrow({
      where: { canalId: canal.id },
    });
    const enviada = adaptador.enviados[0];
    await t
      .get(AdaptadorWhatsapp)
      .enviar(enviada.mensagem, enviada.conversa, enviada.canal);
    const [job] = await t.fila.listarTrabalhos<PedidoDeEnvio>(
      filaDeEnvio(numeroDoCanal.id),
    );
    expect(job.dados.naoEnviarDepoisDe).toBe(meta.naoEnviarDepoisDe);

    // O número chega ao limite do dia (o que o gateway já enviou hoje).
    const numero = await t.prisma.whatsappNumero.findUniqueOrThrow({
      where: { canalId: canal.id },
    });
    await t.prisma.whatsappNumero.update({
      where: { id: numero.id },
      data: { limiteDiario: 5, aquecimentoDias: 0 },
    });
    await t.prisma.whatsappEnvioDiario.create({
      data: {
        numeroId: numero.id,
        dia: dataDoDia(diaEmSaoPaulo(new Date())),
        enviados: 5,
      },
    });
    const b = await contato();
    const outra = await criar(admin, { contatoIds: [b.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(1);
    const p = await prospeccao(outra.body.id);
    expect(p.proximoEnvioEm!.getTime()).toBeGreaterThanOrEqual(amanha);
    expect((await itens(p.id))[0].status).toBe('PENDENTE');
    const canais = await admin.get(`${API}/canais-de-prospeccao`).expect(200);
    expect(canais.body[0]).toMatchObject({
      restanteHoje: 0,
      restanteNoNumero: 0,
      enviadosHoje: 1,
    });
    const individual = await admin
      .post(`${API}/prospeccoes/contato`)
      .send({
        contatoId: (await contato()).id,
        canalId: canal.id,
        objetivo: 'Convidar para o Salus de 18/12',
        horarioEnvio: SEMPRE,
      })
      .expect(201);
    expect(individual.body).toMatchObject({
      enviada: false,
      motivoDaEspera: 'limite',
    });
    expect(adaptador.textos()).toHaveLength(1);
  });

  it('cenário 454 — R31.27 — a abertura que falha no canal: item FALHOU, SDR encerrado sem follow-up e a conversa resolvida sem pesquisa; o follow-up não retoma mensagem que não saiu', async () => {
    await admin
      .put(`${API}/configuracao`)
      .send({
        followUp: {
          ativo: true,
          tentativas: [
            {
              esperaMinutos: 60,
              modo: 'IA',
              instrucao: 'Retome a conversa sobre o convite.',
            },
          ],
          horario: { tipo: 'QUALQUER' },
          aoTerminar: { esperaMinutos: 60, acao: 'MANTER' },
        },
      })
      .expect(200);
    adaptador.modo = 'definitiva';
    const a = await contato();
    const criada = await criar(admin, { contatoIds: [a.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    const [item] = await itens(criada.body.id);
    expect(item).toMatchObject({ status: 'FALHOU', motivo: 'envio' });
    expect(item.detalhe).toContain('O destinatário não existe.');
    const estado = await t.prisma.sdrConversa.findUniqueOrThrow({
      where: { conversaId: item.conversaId as string },
    });
    expect(estado).toMatchObject({
      situacao: 'ENCERRADA',
      followUpProximoEm: null,
      followUpEnviados: 0,
    });
    const conversa = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: item.conversaId as string },
    });
    expect(conversa).toMatchObject({
      status: 'RESOLVIDA',
      satisfacaoSolicitadaEm: null,
    });
    const detalhe = await admin
      .get(`${API}/prospeccoes/${criada.body.id}`)
      .expect(200);
    expect(detalhe.body).toMatchObject({ enviados: 0, falharam: 1 });

    // O follow-up de uma conversa cuja última mensagem da IA não saiu não retoma.
    adaptador.modo = 'sincrono';
    const b = await contato();
    const outra = await criar(admin, { contatoIds: [b.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    const [itemB] = await itens(outra.body.id);
    const conversaB = itemB.conversaId as string;
    await t.prisma.mensagem.update({
      where: { id: itemB.mensagemId as string },
      data: { status: 'FALHOU' },
    });
    await t.prisma
      .$executeRaw`UPDATE mensagens SET criado_em = criado_em - interval '3 hours' WHERE conversa_id = ${conversaB}::uuid`;
    await t.prisma
      .$executeRaw`UPDATE sdr_conversas SET follow_up_proximo_em = now() - interval '1 second', processado_ate = processado_ate - interval '3 hours' WHERE conversa_id = ${conversaB}::uuid`;
    const antes = adaptador.textos().length;
    expect(await t.get(MotorSdr).varrerFollowUps()).toBe(1);
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(antes);
    expect(
      await t.prisma.sdrDecisao.count({
        where: { conversaId: conversaB, tipo: 'FOLLOW_UP' },
      }),
    ).toBe(0);
  });

  it('cenário 455 — R31.27 — o contato pede para não receber mais: opt-out (R4.6) auditado, a IA se despede e para (pela frase ou pela passagem da IA)', async () => {
    const [a, b] = await Promise.all([contato(), contato()]);
    const criada = await criar(admin, { contatoIds: [a.id, b.id] });
    await drenarTudo(t);
    await liberar(criada.body.id);
    await rodar();
    expect(adaptador.textos()).toHaveLength(2);
    const [itemA, itemB] = await itens(criada.body.id);

    // Pela frase: sem chamar a IA.
    const chamadas = falso.chamadas.length;
    await receberDoContato(t, canal, {
      de: a.telefone as string,
      texto: 'Não quero receber mais mensagens',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(adaptador.textos().at(-1)).toBe(MENSAGEM_DE_SAIDA_DA_PROSPECCAO);
    expect(
      (await t.prisma.contato.findUniqueOrThrow({ where: { id: a.id } }))
        .optOutMarketing,
    ).toBe(true);
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'contato.atualizado', entidadeId: a.id },
    });
    expect(auditoria.dados).toMatchObject({
      regra: 'R4.6',
      origem: 'prospeccao',
      alteracoes: { optOutMarketing: { de: false, para: true } },
    });
    expect(
      (
        await t.prisma.sdrConversa.findUniqueOrThrow({
          where: { conversaId: itemA.conversaId as string },
        })
      ).situacao,
    ).toBe('PASSADA_HUMANO');
    expect(
      await t.prisma.sdrDecisao.findFirst({
        where: { conversaId: itemA.conversaId, categoria: 'opt_out' },
      }),
    ).not.toBeNull();

    // Pela passagem da IA ("pediu para parar"): a resposta dela é a despedida.
    falso.responder({
      acao: 'passar_humano',
      motivo: 'pediu para parar',
      resposta: 'Tudo bem, não vou mais te mandar mensagens. Até logo!',
    });
    await receberDoContato(t, canal, {
      de: b.telefone as string,
      texto: 'pode parar com isso, por favor',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos().at(-1)).toBe(
      'Tudo bem, não vou mais te mandar mensagens. Até logo!',
    );
    expect(
      (await t.prisma.contato.findUniqueOrThrow({ where: { id: b.id } }))
        .optOutMarketing,
    ).toBe(true);
    expect(
      await t.prisma.sdrDecisao.findFirst({
        where: { conversaId: itemB.conversaId, categoria: 'opt_out' },
      }),
    ).not.toBeNull();
  });

  it('cenário 456 — R31.27 — BI: a prospecção fica fora da primeira resposta da IA (sem gravá-la na abertura) e os tokens das aberturas descartadas contam no cartão', async () => {
    const [a, d] = await Promise.all([contato(), contato()]);
    const criada = await criar(admin, { contatoIds: [a.id] });
    await drenarTudo(t);
    await drenarEnvios(t);
    const [item] = await itens(criada.body.id);
    expect(
      (
        await t.prisma.sdrConversa.findUniqueOrThrow({
          where: { conversaId: item.conversaId as string },
        })
      ).primeiraRespostaEm,
    ).toBeNull();
    await receberDoContato(t, canal, {
      de: a.telefone as string,
      texto: 'Oi! Me conta mais.',
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    // Abertura descartada (negócio no CS enquanto a IA escrevia): tokens sem conversa.
    const desfazerChamada = duranteAChamada(async () => {
      await criarNegocio(t, { contato: d, area: 'CS' });
    });
    try {
      await criar(admin, { contatoIds: [d.id] });
      await drenarTudo(t);
    } finally {
      desfazerChamada();
    }
    const decisoes = await t.prisma.sdrDecisao.findMany({
      where: { simulador: false },
    });
    const tokens = (x: (typeof decisoes)[number]) =>
      x.tokensEntrada +
      x.tokensSaida +
      x.tokensCacheLeitura +
      x.tokensCacheEscrita;
    const total = decisoes.reduce((s2, x) => s2 + tokens(x), 0);
    const semConversa = decisoes
      .filter((x) => x.conversaId === null)
      .reduce((s2, x) => s2 + tokens(x), 0);
    expect(semConversa).toBeGreaterThan(0);

    const painel = await consultarPainel(admin, 'sdr');
    expect(cartao(painel, 'atendidas').valor).toBe(1);
    expect(cartao(painel, 'primeiraResposta').valor).toBeNull();
    expect(cartao(painel, 'tokens').valor).toBe(total);
    const doCanal = await consultarPainel(admin, 'sdr', { canalId: canal.id });
    expect(cartao(doCanal, 'tokens').valor).toBe(total - semConversa);
  });

  it('cenário 457 — R31.27 — as ações da prospecção seguem o papel de quem consulta: o C-level só vê', async () => {
    const criada = await criar(admin, {
      contatoIds: [(await contato()).id],
      inicioEm: new Date(Date.now() + 60 * MIN).toISOString(),
    });
    const cLevel = await entrarComo(t, c.comercial.cLevel);
    const lista = await cLevel.get(`${API}/prospeccoes`).expect(200);
    expect(lista.body.itens[0].acoes).toEqual({
      pausar: false,
      retomar: false,
      cancelar: false,
    });
    const detalhe = await cLevel
      .get(`${API}/prospeccoes/${criada.body.id}`)
      .expect(200);
    expect(detalhe.body.acoes).toEqual({
      pausar: false,
      retomar: false,
      cancelar: false,
    });
    expect(criada.body.acoes).toEqual({
      pausar: true,
      retomar: false,
      cancelar: true,
    });
  });

  it('cenário 458 — R31.27 — individual com clique repetido devolve o item que já existe (200), sem criar outra prospecção', async () => {
    const { horario } = horarioFechado();
    const a = await contato();
    const corpo = {
      contatoId: a.id,
      canalId: canal.id,
      objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
      horarioEnvio: horario,
    };
    const primeira = await admin
      .post(`${API}/prospeccoes/contato`)
      .send(corpo)
      .expect(201);
    expect(primeira.body).toMatchObject({
      jaExistia: false,
      item: { status: 'PENDENTE' },
    });
    const segunda = await admin
      .post(`${API}/prospeccoes/contato`)
      .send(corpo)
      .expect(200);
    expect(segunda.body).toMatchObject({
      jaExistia: true,
      enviada: false,
      item: { id: primeira.body.item.id, status: 'PENDENTE' },
      prospeccao: { id: primeira.body.prospeccao.id },
    });
    expect(segunda.body.aviso).toContain('já está numa prospecção');
    expect(await t.prisma.sdrProspeccao.count()).toBe(1);

    // Dois cliques ao mesmo tempo: uma prospecção só (o segundo recebe a do primeiro).
    const b = await contato();
    falso.atrasoMs = 30;
    const respostas = await Promise.all(
      [0, 1].map(() =>
        admin.post(`${API}/prospeccoes/contato`).send({
          contatoId: b.id,
          canalId: canal.id,
          objetivo: 'Retomar o contato e oferecer o diagnóstico gratuito',
          horarioEnvio: SEMPRE,
        }),
      ),
    );
    expect(respostas.map((r) => r.status).sort((x, y) => x - y)).toEqual([
      200, 201,
    ]);
    expect(
      await t.prisma.sdrProspeccao.count({
        where: { itens: { some: { contatoId: b.id } } },
      }),
    ).toBe(1);
    await drenarEnvios(t);
    expect(
      await t.prisma.mensagem.count({
        where: { conversa: { contatoId: b.id }, direcao: 'SAIDA' },
      }),
    ).toBe(1);
  });
});
