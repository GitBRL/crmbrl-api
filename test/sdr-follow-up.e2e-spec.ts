/**
 * Follow-up configurável do SDR com IA (G4, R31.26): agendamento depois da
 * resposta da IA, varredura atômica, tentativas por IA e por texto fixo,
 * horário, "ao terminar", janela de 24 h com e sem template, bloqueios,
 * descarte, simulador, estado na conversa e BI. O relógio não anda: os testes
 * põem `follow_up_proximo_em` no passado e chamam a varredura.
 */
import { OPCOES_CHAMADA_CLAUDE } from '../src/bi/analise/chamada-claude.service';
import { CLIENTE_ANTHROPIC } from '../src/bi/analise/cliente-anthropic';
import type { AdaptadorCanal } from '../src/canais/adaptador-canal';
import { RegistroCanais } from '../src/canais/registro-canais';
import { AdaptadorWhatsappOficial } from '../src/canais/whatsapp-oficial/adaptador-whatsapp-oficial';
import { type Canal, Prisma } from '../src/generated/prisma/client';
import { MotorSdr, type PedidoDoTurno } from '../src/sdr/motor-sdr.service';
import { OPCOES_SDR } from '../src/sdr/opcoes-sdr';
import { FILA_TURNO_SDR } from '../src/sdr/sdr.constantes';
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
  RESPOSTA_DO_FOLLOW_UP_FALSO,
  SdrAnthropicFalso,
  sistemaDoPedido,
} from './sdr-apoio';
import { erroDaApi } from './utils/anthropic-falso';
import {
  type AppTeste,
  type ClienteHttp,
  criarAppTeste,
  criarCanal,
  drenarTudo,
  entrarComo,
  processarEventos,
} from './utils';

const CHAVE_FALSA = 'sk-ant-chave-falsa-do-sdr-0123456789';
const API = '/api/v1/sdr';
const MIN = 60_000;

const TENTATIVAS = [
  {
    esperaMinutos: 60,
    modo: 'IA',
    instrucao: 'Retome a conversa lembrando o curso de interesse.',
  },
  {
    esperaMinutos: 120,
    modo: 'TEXTO',
    texto:
      'Oi, {{contato.primeiroNome}}! Aqui é a {{usuario.primeiroNome}}. Posso ajudar?',
  },
];

const JANELA_FECHADA = {
  pode: false,
  motivo: 'A janela de 24 h da Meta fechou: só template.',
  apenasTemplate: true,
};

/** Dia da semana (0–6) e data `AAAA-MM-DD` de hoje + `dias` em São Paulo. */
function diaEmSaoPaulo(dias: number): { semana: string; data: string } {
  const alvo = new Date(Date.now() + dias * 24 * 60 * MIN);
  const data = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
  }).format(alvo);
  const semana = new Date(`${data}T12:00:00-03:00`).getUTCDay();
  return { semana: String(semana), data };
}

describe('SDR com IA — follow-up (e2e)', () => {
  let t: AppTeste;
  const falso = new SdrAnthropicFalso();
  let desfazer: () => void = () => undefined;
  let adaptador: AdaptadorFalso;
  let c: CenarioDoAtendimento;
  let admin: ClienteHttp;
  let motor: MotorSdr;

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
    motor = t.get(MotorSdr);
  });
  afterAll(() => t.fechar());

  beforeEach(async () => {
    await t.limparBanco();
    falso.limpar();
    falso.atrasoMs = 0;
    desfazer();
    ({ adaptador, desfazer } = usarAdaptadorFalso(t, 'WEBCHAT'));
    c = await montarCenario(t);
    admin = await entrarComo(t, c.admin);
  });
  afterEach(() => desfazer());

  async function ligar(
    followUp: Record<string, unknown> = {},
    opcoes: { canal?: Canal; modo?: 'AUTOMATICO' | 'SUGESTAO' } = {},
  ) {
    await admin
      .put(`${API}/configuracao`)
      .send({
        esperaAgrupamentoSegundos: 0,
        followUp: {
          ativo: true,
          tentativas: TENTATIVAS,
          horario: { tipo: 'QUALQUER' },
          aoTerminar: { esperaMinutos: 60, acao: 'MANTER' },
          ...followUp,
        },
      })
      .expect(200);
    await admin
      .put(`${API}/canais/${(opcoes.canal ?? c.canal).id}`)
      .send({ modo: opcoes.modo ?? 'AUTOMATICO' })
      .expect(200);
  }

  async function lead(
    texto: string,
    opcoes: { de?: string; nome?: string; canal?: Canal } = {},
  ) {
    const r = await receberDoContato(t, opcoes.canal ?? c.canal, {
      texto,
      ...opcoes,
    });
    await drenarTudo(t);
    await drenarEnvios(t);
    return r;
  }

  const estadoDe = (conversaId: string) =>
    t.prisma.sdrConversa.findUniqueOrThrow({ where: { conversaId } });

  /**
   * O relógio dos testes não anda: recua 3 h as mensagens da conversa (e as
   * tentativas não enviadas, base da sequência) e põe o vencimento no passado.
   * A execução recalcula o vencimento pela configuração (R31.26): sem o recuo,
   * a espera ainda não teria passado.
   */
  async function vencer(conversaId: string): Promise<void> {
    await t.prisma
      .$executeRaw`UPDATE mensagens SET criado_em = criado_em - interval '3 hours' WHERE conversa_id = ${conversaId}::uuid`;
    await t.prisma
      .$executeRaw`UPDATE sdr_decisoes SET criado_em = criado_em - interval '3 hours' WHERE conversa_id = ${conversaId}::uuid AND tipo = 'BLOQUEIO' AND titulo LIKE 'Follow-up %não enviado%'`;
    await t.prisma
      .$executeRaw`UPDATE sdr_conversas SET follow_up_proximo_em = now() - interval '1 second', processado_ate = processado_ate - interval '3 hours' WHERE conversa_id = ${conversaId}::uuid`;
  }

  /** Entre a abertura e a abertura + 10 min (a variação que espalha os envios). */
  function naAbertura(quando: Date | null, abertura: Date): void {
    expect(quando).not.toBeNull();
    expect(quando!.getTime()).toBeGreaterThanOrEqual(abertura.getTime());
    expect(quando!.getTime()).toBeLessThan(abertura.getTime() + 10 * MIN);
  }

  /** Troca a chamada ao Claude do motor uma vez (para agir "enquanto a IA escreve"). */
  function duranteAChamada(antes: () => Promise<void> | void): () => void {
    const chamada = (
      motor as unknown as {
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

  async function varrer(): Promise<number> {
    const n = await motor.varrerFollowUps();
    await drenarTudo(t);
    await drenarEnvios(t);
    return n;
  }

  const decisoes = (conversaId: string, tipo?: 'FOLLOW_UP' | 'BLOQUEIO') =>
    t.prisma.sdrDecisao.findMany({
      where: { conversaId, ...(tipo ? { tipo } : {}) },
      orderBy: [{ criadoEm: 'asc' }, { id: 'asc' }],
    });

  /** O WhatsApp oficial com o adaptador falso, mas os templates do adaptador de verdade. */
  async function canalOficial() {
    const canal = await criarCanal(t, {
      tipo: 'WHATSAPP_OFICIAL',
      nome: 'WhatsApp oficial',
      filaPadrao: c.fila,
    });
    const oficial = new AdaptadorFalso('WHATSAPP_OFICIAL');
    const real = t.get(AdaptadorWhatsappOficial);
    (oficial as AdaptadorCanal).prepararTemplate = (canalX, pedido, op) =>
      real.prepararTemplate(canalX, pedido, op);
    const desfazerOficial = t.get(RegistroCanais).substituir(oficial);
    const anterior = desfazer;
    desfazer = () => {
      desfazerOficial();
      anterior();
    };
    const template = (nome: string, status: string, componentes: unknown[]) =>
      t.prisma.whatsappOficialTemplate.create({
        data: {
          canalId: canal.id,
          nome,
          idioma: 'pt_BR',
          categoria: 'UTILITY',
          status,
          componentes: componentes as Prisma.InputJsonArray,
        },
      });
    await template('retomada', 'APPROVED', [
      {
        type: 'BODY',
        text: 'Olá {{1}}, ainda posso ajudar com a sua matrícula?',
      },
    ]);
    await template('com_imagem', 'APPROVED', [
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'Veja as novidades.' },
    ]);
    await template('pendente', 'PENDING', [
      { type: 'BODY', text: 'Ainda em análise.' },
    ]);
    return { canal, oficial };
  }

  it('cenário 417 — R31.26 — a resposta da IA agenda o follow-up; desligado ou no modo sugestão, nada é agendado', async () => {
    // Desligado (o padrão): a IA responde e nada fica agendado.
    await admin
      .put(`${API}/configuracao`)
      .send({ esperaAgrupamentoSegundos: 0 })
      .expect(200);
    await admin
      .put(`${API}/canais/${c.canal.id}`)
      .send({ modo: 'AUTOMATICO' })
      .expect(200);
    const a = await lead('Oi', { de: 'v-a' });
    expect(adaptador.textos()).toHaveLength(1);
    expect(await estadoDe(a.conversaId)).toMatchObject({
      followUpEnviados: 0,
      followUpProximoEm: null,
    });
    const semAgenda = await admin
      .get(`${API}/conversas/${a.conversaId}`)
      .expect(200);
    expect(semAgenda.body.followUp).toBeNull();

    // Ligado: a 1ª tentativa vence uma espera depois da resposta.
    await ligar();
    const antes = Date.now();
    const b = await lead('Oi, quero saber dos cursos', {
      de: 'v-b',
      nome: 'Bia Souza',
    });
    const eb = await estadoDe(b.conversaId);
    expect(eb.followUpEnviados).toBe(0);
    expect(eb.followUpProximoEm!.getTime()).toBeGreaterThanOrEqual(
      antes + 60 * MIN - 1000,
    );
    expect(eb.followUpProximoEm!.getTime()).toBeLessThanOrEqual(
      Date.now() + 60 * MIN,
    );
    const atendente = await entrarComo(t, c.comercial.membros[0]);
    const detalhe = await atendente
      .get(`${API}/conversas/${b.conversaId}`)
      .expect(200);
    expect(detalhe.body.followUp).toEqual({
      enviados: 0,
      total: 2,
      proximoEm: eb.followUpProximoEm!.toISOString(),
      proximaAcao: 'TENTATIVA',
      aoTerminar: 'MANTER',
    });
    // Ainda não venceu: a varredura não pega nada.
    expect(await motor.varrerFollowUps()).toBe(0);

    // Modo sugestão: nada é agendado, nem com vencimento no passado a varredura pega.
    await admin
      .put(`${API}/canais/${c.canal.id}`)
      .send({ modo: 'SUGESTAO' })
      .expect(200);
    const s = await lead('Oi', { de: 'v-s', nome: 'Sueli' });
    expect(await estadoDe(s.conversaId)).toMatchObject({
      modo: 'SUGESTAO',
      followUpProximoEm: null,
    });
    await vencer(s.conversaId);
    expect(await motor.varrerFollowUps()).toBe(0);
  });

  it('cenário 418 — R31.26 — só o Admin configura o follow-up; validação 422 por campo e auditoria antes/depois', async () => {
    const geral = await admin.get(`${API}/configuracao`).expect(200);
    expect(geral.body.configuracao.followUp).toMatchObject({
      ativo: false,
      horario: { tipo: 'PROPRIO' },
      aoTerminar: { esperaMinutos: 1440, acao: 'ENCERRAR' },
    });
    expect(geral.body.configuracao.followUp.tentativas).toHaveLength(3);

    const membro = await entrarComo(t, c.comercial.membros[0]);
    await membro
      .put(`${API}/configuracao`)
      .send({ followUp: { ativo: true } })
      .expect(403);

    const recusa = async (followUp: unknown, campo: string) => {
      const r = await admin
        .put(`${API}/configuracao`)
        .send({ followUp })
        .expect(422);
      expect(r.body.detalhes.regra).toBe('R31');
      expect(r.body.mensagem).not.toMatch(/R31/);
      expect(
        r.body.detalhes.campos.map((x: { campo: string }) => x.campo),
      ).toContain(campo);
    };
    const ia = { esperaMinutos: 60, modo: 'IA', instrucao: 'Retome.' };
    await recusa(
      { tentativas: [{ ...ia, esperaMinutos: 4 }] },
      'followUp.tentativas.0.esperaMinutos',
    );
    await recusa(
      { tentativas: [ia, { esperaMinutos: 60, modo: 'VOZ' }] },
      'followUp.tentativas.1.modo',
    );
    await recusa(
      { tentativas: [{ ...ia, instrucao: 'x' }] },
      'followUp.tentativas.0.instrucao',
    );
    await recusa(
      {
        tentativas: [
          { esperaMinutos: 60, modo: 'TEXTO', texto: 'Oi {{contato.apelido}}' },
        ],
      },
      'followUp.tentativas.0.texto',
    );
    await recusa({ tentativas: [] }, 'followUp.tentativas');
    await recusa({ horario: { tipo: 'PROPRIO' } }, 'followUp.horario');
    await recusa(
      { aoTerminar: { esperaMinutos: 43_201, acao: 'SUMIR' } },
      'followUp.aoTerminar.esperaMinutos',
    );
    await recusa(
      { aoTerminar: { esperaMinutos: 60, acao: 'SUMIR' } },
      'followUp.aoTerminar.acao',
    );
    await admin
      .put(`${API}/configuracao`)
      .send({ followUp: 'ligado' })
      .expect(400);
    expect(
      await t.prisma.eventoAuditoria.count({
        where: { acao: 'sdr.configuracao-atualizada' },
      }),
    ).toBe(0);

    const salva = await admin
      .put(`${API}/configuracao`)
      .send({
        followUp: {
          ativo: true,
          aoTerminar: { esperaMinutos: 30, acao: 'PASSAR_EQUIPE' },
        },
      })
      .expect(200);
    expect(salva.body.followUp).toMatchObject({
      ativo: true,
      aoTerminar: { esperaMinutos: 30, acao: 'PASSAR_EQUIPE' },
    });
    expect(salva.body.followUp.tentativas).toHaveLength(3);
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'sdr.configuracao-atualizada' },
    });
    expect(auditoria.dados).toMatchObject({
      alteracoes: {
        followUp: {
          antes: { ativo: false, aoTerminar: { acao: 'ENCERRAR' } },
          depois: { ativo: true, aoTerminar: { acao: 'PASSAR_EQUIPE' } },
        },
      },
    });
  });

  it('cenário 419 — R31.26 — a sequência inteira: tentativa pela IA (critérios ignorados), texto fixo com variáveis e o "ao terminar" MANTER', async () => {
    await ligar();
    const { conversaId } = await lead('Oi, quero saber do curso', {
      nome: 'Maria Souza',
    });
    const respostaDaIa = adaptador.textos().at(-1);
    const semAvanco = (await estadoDe(conversaId)).mensagensSemAvanco;

    // Tentativa 1 (IA): a IA devolve critérios; um follow-up não descobre critérios.
    falso.responder({
      resposta: 'Oi, Maria! Ficou alguma dúvida sobre o curso?',
      acao: 'continuar',
      criterios: [{ chave: 'curso', valor: 'Enfermagem', confianca: 0.9 }],
      motivo: 'Retomada.',
    });
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    const pedido = falso.chamadas.at(-1)!;
    expect(sistemaDoPedido(pedido)).toContain('FOLLOW-UP 1 de 2');
    expect(sistemaDoPedido(pedido)).toContain(
      'instrução do Admin: Retome a conversa lembrando o curso de interesse.',
    );
    const mensagens = pedido.messages;
    expect(mensagens.at(-1)).toMatchObject({ role: 'user' });
    expect(JSON.stringify(mensagens.at(-1)!.content)).toContain(
      '[o lead não respondeu à última mensagem]',
    );
    // O que a IA disse e ficou sem resposta está no histórico.
    expect(mensagens.at(-2)).toMatchObject({
      role: 'assistant',
      content: respostaDaIa,
    });
    expect(adaptador.textos().at(-1)).toBe(
      'Oi, Maria! Ficou alguma dúvida sobre o curso?',
    );
    expect(adaptador.enviados.at(-1)!.mensagem.autorTipo).toBe('IA');
    let estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({
      situacao: 'ATIVA',
      mensagensIa: 2,
      // O follow-up conta no limite de mensagens da IA, mas não como "sem avanço".
      mensagensSemAvanco: semAvanco,
      followUpEnviados: 1,
    });
    expect(estado.followUpProximoEm!.getTime()).toBeGreaterThan(
      Date.now() + 119 * MIN,
    );
    expect(estado.negocioId).toBeNull();
    expect(
      await t.prisma.sdrValor.count({ where: { sdrConversaId: estado.id } }),
    ).toBe(0);
    const [primeira] = await decisoes(conversaId, 'FOLLOW_UP');
    expect(primeira).toMatchObject({
      titulo: 'Follow-up 1 de 2 enviado',
      acao: 'CONTINUAR',
      resposta: 'Oi, Maria! Ficou alguma dúvida sobre o curso?',
    });
    expect(primeira.motivo).toContain(
      'os critérios devolvidos foram ignorados',
    );
    expect(primeira.tokensEntrada).toBeGreaterThan(0);
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'sdr.follow-up', entidadeId: conversaId },
    });
    expect(auditoria).toMatchObject({ tipoAtor: 'IA' });
    const atendente = await entrarComo(t, c.comercial.membros[0]);
    const detalhe = await atendente
      .get(`${API}/conversas/${conversaId}`)
      .expect(200);
    expect(detalhe.body.followUp).toMatchObject({
      enviados: 1,
      total: 2,
      proximaAcao: 'TENTATIVA',
    });
    expect(
      detalhe.body.decisoes.some(
        (d: { tipo: string }) => d.tipo === 'FOLLOW_UP',
      ),
    ).toBe(true);

    // Tentativa 2 (TEXTO): variáveis, sem chamar a IA nem gastar tokens.
    const chamadas = falso.chamadas.length;
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(adaptador.textos().at(-1)).toBe(
      'Oi, Maria! Aqui é a Bia. Posso ajudar?',
    );
    estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({ mensagensIa: 3, followUpEnviados: 2 });
    // Depois da última: o "ao terminar" em 60 min, sem horário.
    expect(estado.followUpProximoEm!.getTime()).toBeLessThanOrEqual(
      Date.now() + 60 * MIN,
    );
    const segunda = (await decisoes(conversaId, 'FOLLOW_UP'))[1];
    expect(segunda).toMatchObject({
      titulo: 'Follow-up 2 de 2 enviado',
      tokensEntrada: 0,
      tokensSaida: 0,
    });
    const agora = await atendente
      .get(`${API}/conversas/${conversaId}`)
      .expect(200);
    expect(agora.body.followUp).toMatchObject({
      enviados: 2,
      total: 2,
      proximaAcao: 'AO_TERMINAR',
      aoTerminar: 'MANTER',
    });

    // "Ao terminar" MANTER: nada é enviado e a conversa fica com a IA.
    const enviados = adaptador.enviados.length;
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({
      situacao: 'ATIVA',
      followUpProximoEm: null,
    });
    expect((await decisoes(conversaId, 'FOLLOW_UP')).at(-1)).toMatchObject({
      titulo: 'Sem resposta depois de 2 follow-ups: a conversa fica com a IA',
    });
    // Nada mais agendado: outra varredura não faz nada.
    expect(await varrer()).toBe(0);

    // O lead volta: a IA responde e a sequência recomeça do zero.
    await lead('Voltei! Ainda tenho interesse.', { nome: 'Maria Souza' });
    estado = await estadoDe(conversaId);
    expect(estado.followUpEnviados).toBe(0);
    expect(estado.followUpProximoEm).not.toBeNull();
  });

  it('cenário 420 — R31.26 — horário próprio e do canal: fora dele a tentativa espera a próxima abertura', async () => {
    // Uma janela que só abre daqui a 2 dias, das 10h às 11h (São Paulo).
    const alvo = diaEmSaoPaulo(2);
    const janela = {
      fusoHorario: 'America/Sao_Paulo',
      dias: { [alvo.semana]: [{ inicio: '10:00', fim: '11:00' }] },
    };
    const abertura = new Date(`${alvo.data}T10:00:00-03:00`);
    await ligar({ horario: { tipo: 'PROPRIO', janela } });
    const a = await lead('Oi', { de: 'v-a' });
    naAbertura((await estadoDe(a.conversaId)).followUpProximoEm, abertura);

    // Vencida fora do horário: não envia e espera a abertura.
    const enviados = adaptador.enviados.length;
    await vencer(a.conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    const depois = await estadoDe(a.conversaId);
    expect(depois.followUpEnviados).toBe(0);
    naAbertura(depois.followUpProximoEm, abertura);

    // O horário do canal: o mesmo efeito; canal sem horário = qualquer hora.
    await t.prisma.canal.update({
      where: { id: c.canal.id },
      data: { horarioAtendimento: janela },
    });
    await ligar({ horario: { tipo: 'CANAL' } });
    await vencer(a.conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    naAbertura((await estadoDe(a.conversaId)).followUpProximoEm, abertura);
    await t.prisma.canal.update({
      where: { id: c.canal.id },
      data: { horarioAtendimento: Prisma.DbNull },
    });
    await vencer(a.conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados + 1);
    expect(adaptador.textos().at(-1)).toBe(RESPOSTA_DO_FOLLOW_UP_FALSO);
    expect((await estadoDe(a.conversaId)).followUpEnviados).toBe(1);
  });

  it('cenário 421 — R31.26 — o lead responde: a tentativa reivindicada não sai e a sequência recomeça depois da resposta da IA', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    await vencer(conversaId);
    // A varredura reivindica, mas o lead escreve antes de o job rodar.
    expect(await motor.varrerFollowUps()).toBe(1);
    await receberDoContato(t, c.canal, { texto: 'Desculpa a demora!' });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(0);
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    // A IA respondeu ao lead: a sequência recomeça.
    expect(adaptador.textos()).toHaveLength(2);
    const estado = await estadoDe(conversaId);
    expect(estado.followUpEnviados).toBe(0);
    expect(estado.followUpProximoEm!.getTime()).toBeGreaterThan(
      Date.now() + 59 * MIN,
    );
  });

  it('cenário 422 — R31.26 — uma pessoa assume, Devolver e qualquer mudança de situação zeram o agendamento', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    expect((await estadoDe(conversaId)).followUpProximoEm).not.toBeNull();
    const atendente = await entrarComo(t, c.comercial.membros[0]);
    await atendente.post(`${API}/conversas/${conversaId}/assumir`).expect(200);
    await processarEventos(t);
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'HUMANO',
      followUpEnviados: 0,
      followUpProximoEm: null,
    });
    // Um agendamento vencido deixado à mão some com a devolução (gatilho do banco).
    await t.prisma.sdrConversa.update({
      where: { conversaId },
      data: {
        followUpProximoEm: new Date(Date.now() - 1000),
        followUpEnviados: 1,
      },
    });
    await atendente.post(`${API}/conversas/${conversaId}/devolver`).expect(200);
    await processarEventos(t);
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'ATIVA',
      followUpEnviados: 0,
      followUpProximoEm: null,
    });
    const enviados = adaptador.enviados.length;
    expect(await varrer()).toBe(0);
    expect(adaptador.enviados).toHaveLength(enviados);

    // Uma pessoa que escreve depois da reivindicação: o follow-up não sai e a IA para.
    await lead('Oi de novo');
    await vencer(conversaId);
    expect(await motor.varrerFollowUps()).toBe(1);
    await atendente
      .post(`/api/v1/atendimento/conversas/${conversaId}/mensagens`)
      .send({ texto: 'Oi, aqui é da equipe.' })
      .expect(201);
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'HUMANO',
      followUpProximoEm: null,
    });
  });

  it('cenário 423 — R31.26 — "ao terminar" ENCERRAR resolve a conversa como sistema, sem pesquisa, e a IA atende a conversa nova', async () => {
    await t.prisma.canal.update({
      where: { id: c.canal.id },
      data: { pesquisaSatisfacao: true },
    });
    await ligar({
      tentativas: [TENTATIVAS[1]],
      aoTerminar: { esperaMinutos: 30, acao: 'ENCERRAR' },
    });
    const { conversaId } = await lead('Oi', { nome: 'Maria Souza' });
    await vencer(conversaId);
    await varrer();
    expect((await estadoDe(conversaId)).followUpEnviados).toBe(1);
    const enviados = adaptador.enviados.length;
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    // Nada ao lead: nem mensagem, nem pesquisa de satisfação.
    expect(adaptador.enviados).toHaveLength(enviados);
    const conversa = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: conversaId },
    });
    expect(conversa).toMatchObject({
      status: 'RESOLVIDA',
      resolvidaPorId: null,
      satisfacaoSolicitadaEm: null,
    });
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'ENCERRADA',
      followUpProximoEm: null,
    });
    expect(
      await t.prisma.mensagem.count({
        where: {
          conversaId,
          direcao: 'SISTEMA',
          texto:
            'Conversa resolvida pela IA: o lead não respondeu ao follow-up.',
        },
      }),
    ).toBe(1);
    expect(
      await t.prisma.eventoDominio.count({
        where: { tipo: 'conversa.resolvida' },
      }),
    ).toBe(1);
    const resolvida = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'conversa.resolvida', entidadeId: conversaId },
    });
    expect(resolvida).toMatchObject({ tipoAtor: 'IA' });
    expect((await decisoes(conversaId, 'FOLLOW_UP')).at(-1)).toMatchObject({
      titulo: 'Sem resposta depois de 1 follow-up: conversa resolvida',
    });

    // O lead volta: conversa nova, e a IA assume (R31.1).
    const nova = await lead('Oi, voltei', { nome: 'Maria Souza' });
    expect(nova.conversaId).not.toBe(conversaId);
    expect(await estadoDe(nova.conversaId)).toMatchObject({
      situacao: 'ATIVA',
      origem: 'novo',
    });
    expect(adaptador.enviados.length).toBe(enviados + 1);
  });

  it('cenário 424 — R31.26 — "ao terminar" PASSAR_EQUIPE (sem mensagem, motivo sem_resposta) e DESQUALIFICAR (com o evento)', async () => {
    await ligar({
      tentativas: [TENTATIVAS[1]],
      aoTerminar: { esperaMinutos: 30, acao: 'PASSAR_EQUIPE' },
    });
    const a = await lead('Oi', { de: 'v-a' });
    await vencer(a.conversaId);
    await varrer();
    const enviados = adaptador.enviados.length;
    await vencer(a.conversaId);
    await varrer();
    expect(adaptador.enviados).toHaveLength(enviados);
    expect(await estadoDe(a.conversaId)).toMatchObject({
      situacao: 'PASSADA_HUMANO',
      motivo: 'O lead não respondeu ao follow-up.',
    });
    const passou = await t.prisma.sdrDecisao.findFirstOrThrow({
      where: { conversaId: a.conversaId, tipo: 'PASSOU_HUMANO' },
    });
    expect(passou).toMatchObject({
      categoria: 'sem_resposta',
      titulo: 'Sem resposta depois de 1 follow-up: passada para a equipe',
    });
    const conversaA = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: a.conversaId },
    });
    expect(conversaA.responsavelId).not.toBeNull();

    await ligar({
      tentativas: [TENTATIVAS[1]],
      aoTerminar: { esperaMinutos: 30, acao: 'DESQUALIFICAR' },
    });
    const b = await lead('Oi', { de: 'v-b', nome: 'Bia' });
    await vencer(b.conversaId);
    await varrer();
    const antes = adaptador.enviados.length;
    await vencer(b.conversaId);
    await varrer();
    expect(adaptador.enviados).toHaveLength(antes);
    expect(await estadoDe(b.conversaId)).toMatchObject({
      situacao: 'DESQUALIFICADA',
      motivo: 'O lead não respondeu ao follow-up.',
    });
    expect(
      await t.prisma.eventoDominio.count({
        where: { tipo: 'sdr.lead_desqualificado' },
      }),
    ).toBe(1);
  });

  it('cenário 425 — R31.26 — janela de 24 h fechada: no oficial com template vai o template (última tentativa); sem template não envia e aplica o "ao terminar"', async () => {
    const { canal, oficial } = await canalOficial();
    // O template do canal: validações e gravação.
    const salvar = (templateFollowUp: unknown) =>
      admin.put(`${API}/canais/${canal.id}`).send({ templateFollowUp });
    let r = await salvar({ nome: 'nao_existe', idioma: 'pt_BR' }).expect(422);
    expect(r.body.detalhes.campos[0].campo).toBe('templateFollowUp.nome');
    expect(r.body.mensagem).toContain('não existe');
    r = await salvar({ nome: 'pendente', idioma: 'pt_BR' }).expect(422);
    expect(r.body.mensagem).toContain('não está aprovado');
    await salvar({ nome: 'com_imagem', idioma: 'pt_BR' }).expect(422);
    r = await salvar({ nome: 'retomada', idioma: 'pt_BR' }).expect(422);
    expect(r.body.detalhes.campos[0].campo).toBe(
      'templateFollowUp.variaveis.corpo',
    );
    r = await salvar({
      nome: 'retomada',
      idioma: 'pt_BR',
      variaveis: { corpo: ['{{contato.apelido}}'] },
    }).expect(422);
    expect(r.body.detalhes.campos[0].campo).toBe(
      'templateFollowUp.variaveis.corpo.0',
    );
    // Outro tipo de canal: 422.
    r = await admin
      .put(`${API}/canais/${c.canal.id}`)
      .send({ templateFollowUp: { nome: 'retomada', idioma: 'pt_BR' } })
      .expect(422);
    expect(r.body.mensagem).toContain('só vale no WhatsApp oficial');
    const ok = await salvar({
      nome: 'retomada',
      idioma: 'pt_BR',
      variaveis: { corpo: ['{{contato.primeiroNome}}'] },
    }).expect(200);
    expect(ok.body).toMatchObject({
      modo: 'DESLIGADO',
      templateFollowUp: {
        nome: 'retomada',
        idioma: 'pt_BR',
        variaveis: { corpo: ['{{contato.primeiroNome}}'] },
      },
    });
    const lista = await admin.get(`${API}/canais`).expect(200);
    expect(
      lista.body.find((x: { canalId: string }) => x.canalId === c.canal.id)
        .templateFollowUp,
    ).toBeNull();

    // Com template: vai como template, autor IA, sem chamar a IA, e conta como a última.
    await ligar(
      { aoTerminar: { esperaMinutos: 30, acao: 'MANTER' } },
      { canal },
    );
    const a = await lead('Oi', {
      canal,
      de: '5511988887777',
      nome: 'Maria Souza',
    });
    expect(oficial.enviados).toHaveLength(1);
    oficial.bloqueio = JANELA_FECHADA;
    const chamadas = falso.chamadas.length;
    await vencer(a.conversaId);
    expect(await varrer()).toBe(1);
    expect(falso.chamadas).toHaveLength(chamadas);
    const enviada = oficial.enviados.at(-1)!.mensagem;
    expect(enviada).toMatchObject({
      autorTipo: 'IA',
      texto: 'Olá Maria, ainda posso ajudar com a sua matrícula?',
    });
    expect(enviada.metadados).toMatchObject({
      template: { nome: 'retomada', variaveis: { corpo: ['Maria'] } },
      sdrDecisao: 'follow_up',
    });
    const estadoA = await estadoDe(a.conversaId);
    expect(estadoA).toMatchObject({ followUpEnviados: 2, mensagensIa: 2 });
    expect(estadoA.followUpProximoEm!.getTime()).toBeLessThanOrEqual(
      Date.now() + 30 * MIN,
    );
    expect((await decisoes(a.conversaId, 'FOLLOW_UP'))[0].titulo).toBe(
      'Follow-up 1 de 2 enviado como template',
    );

    // Sem template (o chat do site com a janela fechada): não envia, registra e aplica o "ao terminar" na hora.
    adaptador.bloqueio = JANELA_FECHADA;
    await ligar({ aoTerminar: { esperaMinutos: 30, acao: 'PASSAR_EQUIPE' } });
    adaptador.bloqueio = null;
    const b = await lead('Oi', { de: 'v-b', nome: 'Bia' });
    adaptador.bloqueio = JANELA_FECHADA;
    const enviados = adaptador.enviados.length;
    await vencer(b.conversaId);
    // Salvar o follow-up fez o agendamento de A vencer na hora: ela só é recalculada (o "ao terminar" ainda não chegou).
    expect(await varrer()).toBe(2);
    expect(adaptador.enviados).toHaveLength(enviados);
    expect(await estadoDe(a.conversaId)).toMatchObject({
      situacao: 'ATIVA',
      followUpEnviados: 2,
    });
    expect(
      (await estadoDe(a.conversaId)).followUpProximoEm!.getTime(),
    ).toBeGreaterThan(Date.now());
    const bloqueio = (await decisoes(b.conversaId, 'BLOQUEIO')).at(-1)!;
    expect(bloqueio.titulo).toBe(
      'Follow-up não enviado: fora da janela de resposta do canal (24 h)',
    );
    expect(await estadoDe(b.conversaId)).toMatchObject({
      situacao: 'PASSADA_HUMANO',
    });
    expect(
      (
        await t.prisma.sdrDecisao.findFirstOrThrow({
          where: { conversaId: b.conversaId, tipo: 'PASSOU_HUMANO' },
        })
      ).titulo,
    ).toBe('Follow-up encerrado sem envio: passada para a equipe');
  });

  it('cenário 426 — R31.26 — opt-out passa para a equipe sem mensagem; orçamento esgotado não envia e aplica o "ao terminar"', async () => {
    await ligar();
    const a = await lead('Oi', { de: 'v-a' });
    const conversaA = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: a.conversaId },
    });
    await t.prisma.contato.update({
      where: { id: conversaA.contatoId },
      data: { optOutMarketing: true, optOutEm: new Date() },
    });
    const enviados = adaptador.enviados.length;
    await vencer(a.conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    expect(await estadoDe(a.conversaId)).toMatchObject({
      situacao: 'PASSADA_HUMANO',
    });
    const passou = await t.prisma.sdrDecisao.findFirstOrThrow({
      where: { conversaId: a.conversaId, tipo: 'BLOQUEIO' },
      orderBy: { criadoEm: 'desc' },
    });
    expect(passou.titulo).toContain('Follow-up não enviado: o contato pediu');
    expect(passou.categoria).toBe('opt_out');

    // Orçamento esgotado: nada é enviado e vale o "ao terminar" (MANTER).
    const b = await lead('Oi', { de: 'v-b', nome: 'Bia' });
    await admin
      .put(`${API}/configuracao`)
      .send({ orcamentoMensalTokens: 100_000 })
      .expect(200);
    await t.prisma.sdrDecisao.create({
      data: {
        tipo: 'TURNO',
        titulo: 'Gasto de teste',
        tokensEntrada: 200_000,
        simulador: true,
      },
    });
    const antes = adaptador.enviados.length;
    const chamadas = falso.chamadas.length;
    await vencer(b.conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(antes);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(await estadoDe(b.conversaId)).toMatchObject({
      situacao: 'ATIVA',
      followUpProximoEm: null,
    });
    expect((await decisoes(b.conversaId, 'BLOQUEIO')).at(-1)!.titulo).toBe(
      'Follow-up não enviado: orçamento mensal de tokens esgotado',
    );
  });

  it('cenário 427 — R31.26 — o lead escreve enquanto a IA escreve o follow-up: a retomada é descartada (tokens contados) e a IA responde ao lead', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    await vencer(conversaId);
    expect(await motor.varrerFollowUps()).toBe(1);
    falso.atrasoMs = 50;
    const chamadas = falso.chamadas.length;
    const followUp = drenarTudo(t);
    for (let i = 0; i < 100 && falso.chamadas.length === chamadas; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(falso.chamadas).toHaveLength(chamadas + 1);
    await receberDoContato(t, c.canal, { texto: 'Ah, oi! Ainda quero sim.' });
    await followUp;
    falso.atrasoMs = 0;
    await drenarTudo(t, { incluirAgendados: true });
    await drenarEnvios(t);
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    const descarte = (await decisoes(conversaId, 'BLOQUEIO')).at(-1)!;
    expect(descarte.titulo).toBe(
      'Follow-up descartado: o lead escreveu enquanto a IA escrevia',
    );
    expect(descarte.tokensEntrada).toBeGreaterThan(0);
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(0);
    // A IA respondeu ao lead e a sequência recomeçou.
    expect(adaptador.textos()).toHaveLength(2);
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'ATIVA',
      followUpEnviados: 0,
    });
    expect((await estadoDe(conversaId)).followUpProximoEm).not.toBeNull();
  });

  it('cenário 428 — R31.26 — a varredura não duplica: duas ao mesmo tempo reivindicam uma vez e o job repetido não envia de novo', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    await vencer(conversaId);
    const [x, y] = await Promise.all([
      motor.varrerFollowUps(),
      motor.varrerFollowUps(),
    ]);
    expect(x + y).toBe(1);
    const jobs = (
      await t.fila.listarTrabalhos<PedidoDoTurno>(FILA_TURNO_SDR)
    ).filter((j) => j.dados.followUp);
    expect(jobs).toHaveLength(1);
    const dados = jobs[0].dados;
    expect(dados.followUp).toMatchObject({ tentativa: 1 });
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(
      adaptador.textos().filter((x) => x === RESPOSTA_DO_FOLLOW_UP_FALSO),
    ).toHaveLength(1);
    // O mesmo job de novo (retentativa do pg-boss) e um job velho de outra tentativa: nada sai.
    const chamadas = falso.chamadas.length;
    for (const pedido of [
      dados,
      { ...dados, followUp: { ...dados.followUp!, tentativa: 2 } },
      { ...dados, followUp: { ...dados.followUp!, tentativa: 3 } },
    ]) {
      await motor.executarTurno({
        id: 'repetido',
        fila: FILA_TURNO_SDR,
        dados: pedido,
        tentativa: 1,
      });
    }
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(
      adaptador.textos().filter((x) => x === RESPOSTA_DO_FOLLOW_UP_FALSO),
    ).toHaveLength(1);
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(1);
    expect((await estadoDe(conversaId)).followUpEnviados).toBe(1);
  });

  it('cenário 429 — R31.26 — simulador: follow-up pela IA e por texto fixo, com a configuração da tela; só o Admin', async () => {
    await ligar();
    const conversa = [
      { papel: 'lead', texto: 'Oi, quero saber do curso' },
      { papel: 'ia', texto: 'Olá! Qual curso?' },
    ];
    const ia = await admin
      .post(`${API}/simulador/turno`)
      .send({ mensagens: conversa, followUp: { tentativa: 1 } })
      .expect(200);
    expect(ia.body).toMatchObject({
      resposta: RESPOSTA_DO_FOLLOW_UP_FALSO,
      acao: 'continuar',
      followUp: { tentativa: 1, total: 2, modo: 'IA' },
    });
    expect(ia.body.tokens.total).toBeGreaterThan(0);
    expect(sistemaDoPedido(falso.chamadas.at(-1)!)).toContain(
      'FOLLOW-UP 1 de 2',
    );
    expect(
      await t.prisma.sdrDecisao.count({
        where: { simulador: true, tipo: 'FOLLOW_UP' },
      }),
    ).toBe(1);

    const chamadas = falso.chamadas.length;
    const texto = await admin
      .post(`${API}/simulador/turno`)
      .send({ mensagens: conversa, followUp: { tentativa: 2 } })
      .expect(200);
    expect(texto.body).toMatchObject({
      resposta: 'Oi, Maria! Aqui é a Bia. Posso ajudar?',
      followUp: { tentativa: 2, total: 2, modo: 'TEXTO' },
      tokens: { total: 0 },
    });
    expect(falso.chamadas).toHaveLength(chamadas);

    // A configuração da tela, antes de salvar (com 1 tentativa só).
    const tela = await admin
      .post(`${API}/simulador/turno`)
      .send({
        mensagens: conversa,
        followUp: {
          tentativa: 1,
          configuracaoFollowUp: {
            tentativas: [
              {
                esperaMinutos: 30,
                modo: 'TEXTO',
                texto: 'Tudo bem, {{contato.nome}}?',
              },
            ],
          },
        },
      })
      .expect(200);
    expect(tela.body).toMatchObject({
      resposta: 'Tudo bem, Maria Silva?',
      followUp: { tentativa: 1, total: 1, modo: 'TEXTO' },
    });
    const alem = await admin
      .post(`${API}/simulador/turno`)
      .send({ mensagens: conversa, followUp: { tentativa: 3 } })
      .expect(422);
    expect(alem.body.detalhes.campos[0].campo).toBe('followUp.tentativa');
    await admin
      .post(`${API}/simulador/turno`)
      .send({
        mensagens: conversa,
        followUp: {
          tentativa: 1,
          configuracaoFollowUp: { tentativas: [{ esperaMinutos: 1 }] },
        },
      })
      .expect(422);
    // No follow-up, a última mensagem é da IA.
    await admin
      .post(`${API}/simulador/turno`)
      .send({ mensagens: conversa.slice(0, 1), followUp: { tentativa: 1 } })
      .expect(400);
    const membro = await entrarComo(t, c.comercial.membros[0]);
    await membro
      .post(`${API}/simulador/turno`)
      .send({ mensagens: conversa, followUp: { tentativa: 1 } })
      .expect(403);
    await membro
      .put(`${API}/canais/${c.canal.id}`)
      .send({ templateFollowUp: null })
      .expect(403);
  });

  it('cenário 430 — R31.26 — BI: follow-ups enviados, leads que responderam e "Sem resposta ao follow-up"; a anonimização apaga o texto dos follow-ups', async () => {
    await ligar({
      tentativas: [TENTATIVAS[1]],
      aoTerminar: { esperaMinutos: 30, acao: 'PASSAR_EQUIPE' },
    });
    // A: recebe o follow-up e responde.
    const a = await lead('Oi', { de: 'v-a', nome: 'Ana' });
    await vencer(a.conversaId);
    await varrer();
    await lead('Oi! Voltei.', { de: 'v-a', nome: 'Ana' });
    // B: recebe o follow-up e some (passa para a equipe).
    const b = await lead('Oi', { de: 'v-b', nome: 'Bia' });
    await vencer(b.conversaId);
    await varrer();
    await vencer(b.conversaId);
    await varrer();
    expect((await estadoDe(b.conversaId)).situacao).toBe('PASSADA_HUMANO');

    const painel = await consultarPainel(admin, 'sdr');
    expect(cartao(painel, 'followUpsEnviados').valor).toBe(2);
    expect(cartao(painel, 'responderamAoFollowUp').valor).toBe(1);
    expect(linhasDa(painel, 'passagensPorMotivo')).toEqual([
      expect.objectContaining({
        categoria: 'sem_resposta',
        motivo: 'Sem resposta ao follow-up',
        total: 1,
      }),
    ]);

    // LGPD: anonimizar o contato apaga o texto das decisões de follow-up.
    const conversaA = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: a.conversaId },
    });
    await admin
      .post(`/api/v1/contatos/${conversaA.contatoId}/anonimizar`)
      .send({ motivo: 'Pedido do titular' })
      .expect(204);
    const [followUpA] = await decisoes(a.conversaId, 'FOLLOW_UP');
    expect(followUpA.resposta).toBeNull();
    expect(followUpA.titulo).toBe('Follow-up 1 de 1 enviado');
  });

  it('cenário 431 — R31.26 — um job antigo não envia depois de "Devolver" nem depois que uma pessoa escreveu', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    await vencer(conversaId);
    // A tentativa 1 fica na fila; antes de rodar, uma pessoa assume e devolve.
    expect(await motor.varrerFollowUps()).toBe(1);
    const atendente = await entrarComo(t, c.comercial.membros[0]);
    await atendente.post(`${API}/conversas/${conversaId}/assumir`).expect(200);
    await processarEventos(t);
    await atendente.post(`${API}/conversas/${conversaId}/devolver`).expect(200);
    await processarEventos(t);
    // O estado ficou igual ao da reivindicação (nada agendado, nenhum enviado), mas a situação é outra.
    expect(await estadoDe(conversaId)).toMatchObject({
      situacao: 'ATIVA',
      followUpEnviados: 0,
      followUpProximoEm: null,
    });
    const chamadas = falso.chamadas.length;
    const enviados = adaptador.enviados.length;
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(adaptador.enviados).toHaveLength(enviados);

    // Uma pessoa escreveu depois da última mensagem da IA e sobrou um agendamento depois de devolver: não sai.
    await atendente.post(`${API}/conversas/${conversaId}/assumir`).expect(200);
    await processarEventos(t);
    await atendente
      .post(`/api/v1/atendimento/conversas/${conversaId}/mensagens`)
      .send({ texto: 'Oi, aqui é da equipe.' })
      .expect(201);
    await drenarTudo(t);
    await drenarEnvios(t);
    await atendente.post(`${API}/conversas/${conversaId}/devolver`).expect(200);
    await processarEventos(t);
    await t.prisma.sdrConversa.update({
      where: { conversaId },
      data: { followUpProximoEm: new Date(Date.now() - 1000) },
    });
    expect(await motor.varrerFollowUps()).toBe(1);
    await drenarTudo(t);
    await drenarEnvios(t);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(0);
  });

  it('cenário 432 — R31.26 — falha passageira no follow-up enquanto o lead escreve: o job deixa o turno comum na fila e a IA responde ao lead', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    await vencer(conversaId);
    expect(await motor.varrerFollowUps()).toBe(1);
    // As duas tentativas da chamada falham por sobrecarga (falha passageira: o job será refeito).
    falso.roteiro(
      { tipo: 'erro', erro: erroDaApi(529, 'sobrecarga') },
      { tipo: 'erro', erro: erroDaApi(529, 'sobrecarga') },
    );
    const desfazerChamada = duranteAChamada(async () => {
      // O lead escreve enquanto a IA tenta escrever o follow-up (o evento ainda não foi tratado).
      await receberDoContato(t, c.canal, { texto: 'Voltei! Ainda quero.' });
    });
    try {
      // Só a fila do SDR, sem tratar os eventos: quem responde ao lead é o turno que o job deixou.
      await t.fila.drenar(FILA_TURNO_SDR);
    } finally {
      desfazerChamada();
    }
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(2);
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    const falhas = await t.prisma.sdrDecisao.findMany({
      where: { conversaId, tipo: 'FALHA' },
    });
    expect(falhas.map((d) => d.titulo)).toContain(
      'A IA não conseguiu escrever o follow-up agora: nova tentativa em instantes',
    );
    const estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({ situacao: 'ATIVA', followUpEnviados: 0 });
    expect(estado.followUpProximoEm).not.toBeNull();
    // O job refeito não envia: a IA já respondeu e a sequência recomeçou.
    await drenarTudo(t, { incluirAgendados: true });
    await drenarEnvios(t);
    expect(adaptador.textos()).toHaveLength(2);
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(0);
  });

  it('cenário 433 — R31.26 — a IA pede outra ação ou repete o pedido: a tentativa não sai, conta como usada e a próxima segue', async () => {
    const instrucaoLonga =
      'Pergunte com calma se o lead ainda tem interesse no curso e ofereça ajuda com a matrícula.';
    await ligar({
      tentativas: [
        TENTATIVAS[0],
        { esperaMinutos: 90, modo: 'IA', instrucao: instrucaoLonga },
        TENTATIVAS[1],
      ],
    });
    const { conversaId } = await lead('Oi', { nome: 'Maria Souza' });
    const enviados = adaptador.enviados.length;

    // 1: um texto escrito para passar à equipe não serve de retomada.
    falso.responder({
      resposta: 'Vou chamar uma pessoa da equipe para continuar.',
      acao: 'passar_humano',
      motivo: 'O lead sumiu.',
    });
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    let estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({
      situacao: 'ATIVA',
      followUpEnviados: 1,
      mensagensIa: 1,
    });
    expect(estado.followUpProximoEm!.getTime()).toBeGreaterThan(
      Date.now() + 89 * MIN,
    );
    let naoEnviada = (await decisoes(conversaId, 'BLOQUEIO')).at(-1)!;
    expect(naoEnviada.titulo).toBe(
      'Follow-up 1 não enviado: a IA pediu outra ação (passar_humano)',
    );
    expect(naoEnviada.tokensEntrada).toBeGreaterThan(0);

    // 2: a resposta repete a instrução da tentativa (R31.9).
    falso.responder({
      resposta:
        'Pergunte com calma se o lead ainda tem interesse no curso e ofereça ajuda.',
    });
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.enviados).toHaveLength(enviados);
    naoEnviada = (await decisoes(conversaId, 'BLOQUEIO')).at(-1)!;
    expect(naoEnviada.titulo).toBe(
      'Follow-up 2 não enviado: a resposta repetia as instruções internas',
    );
    expect((await estadoDe(conversaId)).followUpEnviados).toBe(2);

    // 3: o texto fixo sai normalmente; depois dele, o "ao terminar".
    await vencer(conversaId);
    expect(await varrer()).toBe(1);
    expect(adaptador.textos().at(-1)).toBe(
      'Oi, Maria! Aqui é a Bia. Posso ajudar?',
    );
    estado = await estadoDe(conversaId);
    expect(estado).toMatchObject({ followUpEnviados: 3, mensagensIa: 2 });
    expect(await decisoes(conversaId, 'FOLLOW_UP')).toHaveLength(1);

    // O simulador também confere a frase fixa do pedido de follow-up.
    falso.responder({
      resposta:
        'Escreva só a mensagem de retomada: curta, sem repetir a última mensagem, sem pressionar.',
    });
    const sim = await admin
      .post(`${API}/simulador/turno`)
      .send({
        mensagens: [
          { papel: 'lead', texto: 'Oi' },
          { papel: 'ia', texto: 'Olá! Qual curso?' },
        ],
        followUp: { tentativa: 1 },
      })
      .expect(200);
    expect(sim.body.resposta).not.toContain('Escreva só a mensagem');
  });

  it('cenário 434 — R31.26 — o turno do lead passa na frente dos follow-ups na fila', async () => {
    await ligar();
    const a = await lead('Oi', { de: 'v-a', nome: 'Ana' });
    await vencer(a.conversaId);
    // O follow-up de A entra na fila primeiro; depois, a mensagem de B gera o turno dela.
    expect(await motor.varrerFollowUps()).toBe(1);
    await receberDoContato(t, c.canal, {
      de: 'v-b',
      nome: 'Bia',
      texto: 'Oi, quero saber do curso',
    });
    await processarEventos(t);
    const jobs = await t.prisma.$queryRaw<
      { priority: number; dados: PedidoDoTurno }[]
    >`SELECT priority, data->'__dados' AS dados FROM pgboss.job WHERE name = ${FILA_TURNO_SDR} AND state = 'created'`;
    expect(jobs).toHaveLength(2);
    const prioridadeDo = (followUp: boolean) =>
      jobs.find((j) => Boolean(j.dados.followUp) === followUp)!.priority;
    expect(prioridadeDo(false)).toBeGreaterThan(prioridadeDo(true));
    const chamadas = falso.chamadas.length;
    await t.fila.drenar(FILA_TURNO_SDR);
    const novas = falso.chamadas.slice(chamadas);
    expect(novas).toHaveLength(2);
    expect(sistemaDoPedido(novas[0])).not.toContain('FOLLOW-UP');
    expect(sistemaDoPedido(novas[1])).toContain('FOLLOW-UP 1 de 2');
  });

  it('cenário 435 — R31.26 — mudar as esperas vale para o que já está marcado', async () => {
    await ligar();
    const { conversaId } = await lead('Oi');
    const ultimaDaIa = (
      await t.prisma.mensagem.findFirstOrThrow({
        where: { conversaId, direcao: 'SAIDA', autorTipo: 'IA' },
        orderBy: { criadoEm: 'desc' },
      })
    ).criadoEm;
    // Espera maior: ao salvar, o agendamento vence na hora e a execução só o recalcula.
    await admin
      .put(`${API}/configuracao`)
      .send({
        followUp: {
          tentativas: [{ ...TENTATIVAS[0], esperaMinutos: 600 }, TENTATIVAS[1]],
        },
      })
      .expect(200);
    expect(
      (await estadoDe(conversaId)).followUpProximoEm!.getTime(),
    ).toBeLessThanOrEqual(Date.now());
    const chamadas = falso.chamadas.length;
    const enviados = adaptador.enviados.length;
    expect(await varrer()).toBe(1);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect(adaptador.enviados).toHaveLength(enviados);
    expect(await estadoDe(conversaId)).toMatchObject({
      followUpEnviados: 0,
      followUpProximoEm: new Date(ultimaDaIa.getTime() + 600 * MIN),
    });
    // Espera menor, já passada: sai na varredura seguinte.
    await admin
      .put(`${API}/configuracao`)
      .send({
        followUp: {
          tentativas: [{ ...TENTATIVAS[0], esperaMinutos: 5 }, TENTATIVAS[1]],
        },
      })
      .expect(200);
    await t.prisma
      .$executeRaw`UPDATE mensagens SET criado_em = criado_em - interval '10 minutes' WHERE conversa_id = ${conversaId}::uuid`;
    expect(await varrer()).toBe(1);
    expect(adaptador.textos().at(-1)).toBe(RESPOSTA_DO_FOLLOW_UP_FALSO);
    expect((await estadoDe(conversaId)).followUpEnviados).toBe(1);
  });

  it('cenário 436 — R31.26 — o que muda enquanto a IA escreve: follow-up desligado, janela fechada; e o template respeita "não contatar por WhatsApp"', async () => {
    await ligar();
    // 1) O Admin desliga o follow-up durante a chamada: descarta, com os tokens contados.
    const a = await lead('Oi', { de: 'v-a' });
    const desfazerA = duranteAChamada(async () => {
      const linha = await t.prisma.sdrConfiguracao.findUniqueOrThrow({
        where: { chave: 'padrao' },
      });
      await t.prisma.sdrConfiguracao.update({
        where: { chave: 'padrao' },
        data: {
          followUp: {
            ...(linha.followUp as Prisma.JsonObject),
            ativo: false,
          },
        },
      });
    });
    try {
      await vencer(a.conversaId);
      expect(await varrer()).toBe(1);
    } finally {
      desfazerA();
    }
    expect(adaptador.textos()).not.toContain(RESPOSTA_DO_FOLLOW_UP_FALSO);
    let descarte = (await decisoes(a.conversaId, 'BLOQUEIO')).at(-1)!;
    expect(descarte.titulo).toBe(
      'Follow-up descartado: o follow-up foi desligado',
    );
    expect(descarte.tokensEntrada).toBeGreaterThan(0);
    expect(await decisoes(a.conversaId, 'FOLLOW_UP')).toHaveLength(0);

    // 2) A janela do canal fecha durante a chamada: descarta e a varredura reavalia na hora.
    await ligar();
    const b = await lead('Oi', { de: 'v-b', nome: 'Bia' });
    const desfazerB = duranteAChamada(() => {
      adaptador.bloqueio = JANELA_FECHADA;
    });
    try {
      await vencer(b.conversaId);
      expect(await varrer()).toBe(1);
    } finally {
      desfazerB();
    }
    descarte = (await decisoes(b.conversaId, 'BLOQUEIO')).at(-1)!;
    expect(descarte.titulo).toBe(
      'Follow-up descartado: o canal ou o contato não aceita a mensagem agora',
    );
    expect(
      (await estadoDe(b.conversaId)).followUpProximoEm!.getTime(),
    ).toBeLessThanOrEqual(Date.now());
    const chamadas = falso.chamadas.length;
    expect(await varrer()).toBe(1);
    expect(falso.chamadas).toHaveLength(chamadas);
    expect((await decisoes(b.conversaId, 'BLOQUEIO')).at(-1)!.titulo).toBe(
      'Follow-up não enviado: fora da janela de resposta do canal (24 h)',
    );
    expect((await decisoes(b.conversaId, 'FOLLOW_UP')).at(-1)!.titulo).toBe(
      'Follow-up encerrado sem envio: a conversa fica com a IA',
    );
    adaptador.bloqueio = null;

    // 3) Template no oficial com o contato marcado "não contatar por WhatsApp": não sai.
    const { canal, oficial } = await canalOficial();
    await admin
      .put(`${API}/canais/${canal.id}`)
      .send({
        templateFollowUp: {
          nome: 'retomada',
          idioma: 'pt_BR',
          variaveis: { corpo: ['{{contato.primeiroNome}}'] },
        },
      })
      .expect(200);
    await ligar({}, { canal });
    const o = await lead('Oi', {
      canal,
      de: '5511977776666',
      nome: 'Olga Lima',
    });
    const conversaO = await t.prisma.conversa.findUniqueOrThrow({
      where: { id: o.conversaId },
    });
    await t.prisma.contato.update({
      where: { id: conversaO.contatoId },
      data: { etiquetas: ['nao-contatar-whatsapp'] },
    });
    oficial.bloqueio = JANELA_FECHADA;
    const enviadosOficial = oficial.enviados.length;
    await vencer(o.conversaId);
    expect(await varrer()).toBe(1);
    expect(oficial.enviados).toHaveLength(enviadosOficial);
    expect((await decisoes(o.conversaId, 'BLOQUEIO')).at(-1)!.titulo).toBe(
      'Follow-up não enviado: fora da janela de resposta do canal (24 h)',
    );
  });
});
