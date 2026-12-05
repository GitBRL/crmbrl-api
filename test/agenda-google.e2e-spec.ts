/**
 * G11 — Google Agenda e Meet (R6.11–R6.15): app do Google em Apps de login, conexão da agenda por
 * pessoa, reunião → evento com Meet (fila), ocupados do Google na agenda e nos conflitos, reconectar e
 * saúde. O Google é o falso em processo (`test/utils/google-falso.ts`).
 */
import type { Usuario } from '../src/generated/prisma/client';
import { FILA_SINCRONIZAR_REUNIAO_GOOGLE } from '../src/atividades/sincronizacao-google';
import { OcupadosGoogleService } from '../src/agenda-google/ocupados-google.service';
import {
  APP_GOOGLE,
  type AppTeste,
  type ClienteHttp,
  clienteAnonimo,
  criarAppTeste,
  criarContato,
  criarEquipe,
  criarNegocio,
  criarUsuario,
  drenarFilas,
  drenarTudo,
  entrarComo,
  GoogleFalso,
} from './utils';

const API = '/api/v1';
const APPS = `${API}/configuracoes/apps-de-login`;
const AGENDA_GOOGLE = `${API}/agenda-google`;
const RETORNO = `${API}/publico/agenda-google/oauth/retorno`;
const ATIVIDADES = `${API}/atividades`;
const DIA = (hora: string) => `2026-12-08T${hora}:00.000Z`;
const PERIODO = 'de=2026-12-07T00:00:00.000Z&ate=2026-12-10T00:00:00.000Z';

interface AtividadeResposta {
  id: string;
  gerarMeet: boolean;
  convidarContato: boolean;
  meetLink: string | null;
  googleEventoLink: string | null;
  sincronizacao: { estado: string; erro: string | null } | null;
  conflitos?: { id: string; tipo: string; titulo: string }[];
}

describe('Google Agenda e Meet (e2e, R6.11 a R6.15)', () => {
  let t: AppTeste;
  let admin: ClienteHttp;
  let adminUsuario: Usuario;
  const google = new GoogleFalso();

  beforeAll(async () => {
    await google.iniciar();
    t = await criarAppTeste({
      variaveis: {
        GOOGLE_OAUTH_URL: 'http://dialogo.google.teste',
        GOOGLE_TOKEN_URL: google.url,
        GOOGLE_API_URL: google.url,
      },
    });
  });

  beforeEach(async () => {
    await t.limparBanco();
    google.limpar();
    t.get(OcupadosGoogleService).limparCache();
    adminUsuario = await criarUsuario(t, { papel: 'ADMIN', nome: 'Admin' });
    admin = await entrarComo(t, adminUsuario);
  });

  afterAll(async () => {
    await t.fechar();
    await google.parar();
  });

  // -------------------------------------------------------------------------
  // Apoio
  // -------------------------------------------------------------------------

  const cadastrarApp = () =>
    admin
      .put(`${APPS}/GOOGLE`, {
        clientId: APP_GOOGLE.id,
        segredo: APP_GOOGLE.segredo,
      })
      .expect(200);

  /** Inicia, "aprova" no diálogo (o code falso) e volta: devolve o destino do front. */
  const conectar = async (
    cliente: ClienteHttp,
    email: string,
    opcoes: { semAgenda?: boolean; semRefresh?: boolean; error?: string } = {},
  ) => {
    const { body } = await cliente
      .post(`${AGENDA_GOOGLE}/conexao/iniciar`, {})
      .expect(201);
    const dialogo = new URL((body as { urlDialogo: string }).urlDialogo);
    const state = dialogo.searchParams.get('state') ?? '';
    const consulta = new URLSearchParams({ state });
    if (opcoes.error) consulta.set('error', opcoes.error);
    else consulta.set('code', google.novoCodigo(email, opcoes));
    // O navegador que volta do Google é o de quem pediu (leva o cookie da sessão).
    const retorno = await cliente
      .get(`${RETORNO}?${consulta.toString()}`)
      .expect(302);
    const destino = new URL(retorno.headers.location as string);
    return { dialogo, state, destino, consulta };
  };

  const reuniao = async (
    cliente: ClienteHttp,
    dados: Record<string, unknown>,
  ): Promise<AtividadeResposta> =>
    (
      await cliente
        .post(ATIVIDADES, {
          tipo: 'REUNIAO',
          titulo: 'Apresentação da proposta',
          inicioEm: DIA('13:00'),
          fimEm: DIA('14:00'),
          ...dados,
        })
        .expect(201)
    ).body as AtividadeResposta;

  const detalhe = async (cliente: ClienteHttp, id: string) =>
    (await cliente.get(`${ATIVIDADES}/${id}`).expect(200))
      .body as AtividadeResposta;

  const sincronizar = () => drenarFilas(t, FILA_SINCRONIZAR_REUNIAO_GOOGLE);

  // -------------------------------------------------------------------------

  it('cenário 499 (R6.11, R32.22) — o app do Google em Apps de login: ID validado, escopos e endereço de retorno; sem ele, conectar dá 422 e a tela sabe', async () => {
    const lista = (await admin.get(APPS).expect(200)).body as {
      aplicativo: string;
    }[];
    expect(lista.map((a) => a.aplicativo)).toEqual([
      'META',
      'TYPEFORM',
      'RD_STATION',
      'GOOGLE',
    ]);
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    expect(
      (await cliente.get(`${AGENDA_GOOGLE}/conexao`).expect(200)).body,
    ).toMatchObject({ appConfigurado: false, conectada: false, estado: null });
    const semApp = await cliente
      .post(`${AGENDA_GOOGLE}/conexao/iniciar`, {})
      .expect(422);
    expect(semApp.body.detalhes).toMatchObject({
      regra: 'R6.11',
      appNaoCadastrado: true,
    });

    const invalido = await admin
      .put(`${APPS}/GOOGLE`, { clientId: '12345', segredo: 'x' })
      .expect(400);
    expect(invalido.body.detalhes.campos[0].campo).toBe('clientId');

    const app = (await cadastrarApp()).body as {
      configurado: boolean;
      segredoMascarado: string;
      enderecoDeRetorno: string;
      escopos: string[];
      emUso: { conexoes: number };
    };
    expect(app.configurado).toBe(true);
    expect(app.segredoMascarado).not.toContain(APP_GOOGLE.segredo);
    expect(app.enderecoDeRetorno).toMatch(
      /\/api\/v1\/publico\/agenda-google\/oauth\/retorno$/,
    );
    expect(app.escopos).toContain(
      'https://www.googleapis.com/auth/calendar.events',
    );
    expect(app.emUso.conexoes).toBe(0);
    expect(
      (await cliente.get(`${AGENDA_GOOGLE}/conexao`).expect(200)).body,
    ).toMatchObject({ appConfigurado: true });
  });

  it('cenário 500 (R6.11) — conectar a agenda: diálogo offline com consentimento, retorno em /retorno-login, tokens cifrados; state de uso único; cancelar e escopo negado não conectam', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);

    const cancelado = await conectar(cliente, 'ana@gmail.test', {
      error: 'access_denied',
    });
    expect(cancelado.destino.pathname).toBe('/retorno-login');
    expect(cancelado.destino.searchParams.get('resultado')).toBe('cancelado');

    const negado = await conectar(cliente, 'ana@gmail.test', {
      semAgenda: true,
    });
    expect(Object.fromEntries(negado.destino.searchParams)).toMatchObject({
      app: 'google',
      resultado: 'erro',
      motivo: 'escopo_negado',
    });
    expect(google.revogados).toHaveLength(1);
    expect(
      (await cliente.get(`${AGENDA_GOOGLE}/conexao`).expect(200)).body,
    ).toMatchObject({ conectada: false });

    const ok = await conectar(cliente, 'ana@gmail.test');
    const p = ok.dialogo.searchParams;
    expect(ok.dialogo.origin + ok.dialogo.pathname).toBe(
      'http://dialogo.google.teste/o/oauth2/v2/auth',
    );
    expect(p.get('client_id')).toBe(APP_GOOGLE.id);
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('scope')).toContain('calendar.events');
    expect(p.get('redirect_uri')).toMatch(
      /publico\/agenda-google\/oauth\/retorno$/,
    );
    expect(Object.fromEntries(ok.destino.searchParams)).toEqual({
      app: 'google',
      resultado: 'conectado',
    });
    const minha = (await cliente.get(`${AGENDA_GOOGLE}/conexao`).expect(200))
      .body as Record<string, unknown>;
    expect(minha).toMatchObject({
      conectada: true,
      estado: 'CONECTADA',
      email: 'ana@gmail.test',
    });
    const linha = await t.prisma.conexaoAgendaGoogle.findUniqueOrThrow({
      where: { usuarioId: ana.id },
    });
    expect(linha.refreshCifrado).not.toMatch(/g-refresh/);
    expect(linha.acessoCifrado).not.toMatch(/g-acesso/);

    // o mesmo state de novo: usado
    const usado = await cliente
      .get(`${RETORNO}?${ok.consulta.toString()}`)
      .expect(302);
    expect(
      new URL(usado.headers.location as string).searchParams.get('motivo'),
    ).toBe('state_usado');

    // quem tem a agenda e a lista do Admin
    expect(
      (await cliente.get(`${AGENDA_GOOGLE}/usuarios-conectados`).expect(200))
        .body,
    ).toEqual({ usuarioIds: [ana.id] });
    await cliente.get(`${AGENDA_GOOGLE}/conexoes`).expect(403);
    const conexoes = (await admin.get(`${AGENDA_GOOGLE}/conexoes`).expect(200))
      .body as { usuario: { id: string }; email: string; estado: string }[];
    expect(conexoes).toEqual([
      expect.objectContaining({
        usuario: expect.objectContaining({ id: ana.id }),
        email: 'ana@gmail.test',
        estado: 'CONECTADA',
      }),
    ]);
    const auditoria = await t.prisma.eventoAuditoria.findMany({
      where: { acao: 'agenda_google.conectada' },
    });
    expect(auditoria).toHaveLength(1);
    expect(
      JSON.stringify(auditoria.map((a) => [a.resumo, a.dados])),
    ).not.toMatch(/g-refresh|g-acesso/);
  });

  it('cenário 501 (R6.12) — reunião com Meet e convite: evento na agenda do responsável com id próprio, crmAtividadeId e convidado; sem responsável conectado, nada vai ao Google', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);
    const contato = await criarContato(t, {
      nome: 'Maria',
      email: 'maria@cliente.test',
      responsavel: ana,
    });

    // sem agenda conectada: sincronização nula, nenhum pedido
    const antes = await reuniao(cliente, { contatoId: contato.id });
    expect(antes.sincronizacao).toBeNull();
    expect(antes.gerarMeet).toBe(true);
    await sincronizar();
    expect(google.pedidos).toHaveLength(0);

    await conectar(cliente, 'ana@gmail.test');
    await sincronizar(); // a reunião futura que já existia vai para a agenda ao conectar
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(1);

    const criada = await reuniao(cliente, {
      contatoId: contato.id,
      convidarContato: true,
      titulo: 'Reunião com Maria',
    });
    expect(criada.sincronizacao).toMatchObject({ estado: 'PENDENTE' });
    await sincronizar();
    const pronta = await detalhe(cliente, criada.id);
    expect(pronta.sincronizacao).toMatchObject({ estado: 'OK', erro: null });
    expect(pronta.meetLink).toMatch(
      /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/,
    );
    expect(pronta.googleEventoLink).toMatch(
      /^https:\/\/www\.google\.com\/calendar/,
    );
    const evento = google
      .eventosDoCrm('ana@gmail.test')
      .find((e) => e.extendedProperties?.private?.crmAtividadeId === criada.id);
    expect(evento).toBeDefined();
    expect(evento!.id).toMatch(/^[a-v0-9]{5,1024}$/);
    expect(evento!.summary).toBe('Reunião com Maria');
    expect(evento!.attendees).toEqual([{ email: 'maria@cliente.test' }]);
    expect(evento!.description).toContain(`/atividades?atividade=${criada.id}`);
    expect(evento!.start).toEqual({
      dateTime: DIA('13:00'),
      timeZone: 'America/Sao_Paulo',
    });
    const insercao = google
      .quais('POST', '/calendar/v3/calendars/primary/events')
      .at(-1)!;
    expect(insercao.caminho).toContain('conferenceDataVersion=1');
    expect(insercao.caminho).toContain('sendUpdates=all');

    // sem Meet e sem convite
    const simples = await reuniao(cliente, {
      gerarMeet: false,
      inicioEm: DIA('16:00'),
      fimEm: DIA('17:00'),
    });
    await sincronizar();
    const semMeet = await detalhe(cliente, simples.id);
    expect(semMeet.meetLink).toBeNull();
    expect(semMeet.sincronizacao?.estado).toBe('OK');
    expect(
      google.quais('POST', '/calendar/v3/calendars/primary/events').at(-1)!
        .caminho,
    ).toContain('sendUpdates=none');

    // a linha do tempo do contato mostra o link
    const linha = (
      await cliente
        .get(`${API}/contatos/${contato.id}/linha-do-tempo`)
        .expect(200)
    ).body as {
      itens: { atividade: { id: string; meetLink: string | null } | null }[];
    };
    const item = linha.itens.find((i) => i.atividade?.id === criada.id);
    expect(item?.atividade?.meetLink).toBe(pronta.meetLink);
  });

  it('cenário 502 (R6.12) — editar faz patch só quando muda; trocar o responsável move o evento; cancelar apaga; reabrir cria de novo; responsável sem agenda tira o evento', async () => {
    await cadastrarApp();
    const { lider, membros } = await criarEquipe(t, 'COMERCIAL', {
      membros: 2,
    });
    const [ana, bia] = membros as [Usuario, Usuario];
    const clienteAna = await entrarComo(t, ana);
    const clienteBia = await entrarComo(t, bia);
    const clienteLider = await entrarComo(t, lider);
    await conectar(clienteAna, 'ana@gmail.test');
    await conectar(clienteBia, 'bia@gmail.test');

    const r = await reuniao(clienteLider, { responsavelId: ana.id });
    await sincronizar();
    const [evento] = google.eventosDoCrm('ana@gmail.test');
    expect(evento).toBeDefined();
    const meet = (await detalhe(clienteLider, r.id)).meetLink;

    await clienteLider
      .patch(`${ATIVIDADES}/${r.id}`, {
        titulo: 'Proposta (remarcada)',
        inicioEm: DIA('15:00'),
        fimEm: DIA('16:00'),
      })
      .expect(200);
    await sincronizar();
    expect(evento!.summary).toBe('Proposta (remarcada)');
    expect(evento!.start.dateTime).toBe(DIA('15:00'));
    expect((await detalhe(clienteLider, r.id)).meetLink).toBe(meet);
    const patches = google.quais('PATCH', '/calendar/').length;

    // nada que vá ao Google mudou: sem patch
    await clienteLider
      .patch(`${ATIVIDADES}/${r.id}`, { prioridade: 'ALTA' })
      .expect(200);
    await sincronizar();
    expect(google.quais('PATCH', '/calendar/')).toHaveLength(patches);

    // trocar o responsável: sai da agenda da Ana e entra na da Bia
    await clienteLider
      .patch(`${ATIVIDADES}/${r.id}`, { responsavelId: bia.id })
      .expect(200);
    await sincronizar();
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(0);
    expect(google.eventosDoCrm('bia@gmail.test')).toHaveLength(1);
    const naBia = await t.prisma.atividade.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(naBia.googleUsuarioId).toBe(bia.id);
    expect(naBia.googleSincronizacao).toBe('OK');

    // cancelar apaga; reabrir cria de novo (outro id)
    await clienteLider.post(`${ATIVIDADES}/${r.id}/cancelar`).expect(200);
    await sincronizar();
    expect(google.eventosDoCrm('bia@gmail.test')).toHaveLength(0);
    expect((await detalhe(clienteLider, r.id)).meetLink).toBeNull();
    await clienteLider.post(`${ATIVIDADES}/${r.id}/reabrir`).expect(200);
    await sincronizar();
    const recriados = google.eventosDoCrm('bia@gmail.test');
    expect(recriados).toHaveLength(1);
    expect(recriados[0]!.id).not.toBe(naBia.googleEventoId);

    // passar para quem não tem agenda: o evento sai e a sincronização some
    await clienteLider
      .patch(`${ATIVIDADES}/${r.id}`, { responsavelId: lider.id })
      .expect(200);
    await sincronizar();
    expect(google.eventosDoCrm('bia@gmail.test')).toHaveLength(0);
    expect((await detalhe(clienteLider, r.id)).sincronizacao).toBeNull();
  });

  it('cenário 503 (R6.12) — falha do Google não impede salvar: passageira fica PENDENTE e tenta de novo; recusa vira ERRO; "tentar de novo" sincroniza; 422 fora de reunião', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');

    const r = await reuniao(cliente, {});
    google.falhar(503, 1); // depois da checagem de conflitos (que também lê a agenda)
    await sincronizar();
    const passageira = await detalhe(cliente, r.id);
    expect(passageira.sincronizacao?.estado).toBe('PENDENTE');
    expect(passageira.sincronizacao?.erro).toMatch(/tentar de novo/);
    // a retentativa (agendada) dá certo
    await drenarFilas(t, FILA_SINCRONIZAR_REUNIAO_GOOGLE, {
      incluirAgendados: true,
    });
    expect((await detalhe(cliente, r.id)).sincronizacao?.estado).toBe('OK');

    const outra = await reuniao(cliente, {
      inicioEm: DIA('18:00'),
      fimEm: DIA('19:00'),
    });
    google.falhar(400, 1, 'badRequest');
    await sincronizar();
    const erro = await detalhe(cliente, outra.id);
    expect(erro.sincronizacao?.estado).toBe('ERRO');
    expect(erro.sincronizacao?.erro).toMatch(/recusou/);
    const denovo = (
      await cliente
        .post(`${ATIVIDADES}/${outra.id}/google/sincronizar`)
        .expect(200)
    ).body as AtividadeResposta;
    expect(denovo.sincronizacao?.estado).toBe('PENDENTE');
    await sincronizar();
    expect((await detalhe(cliente, outra.id)).sincronizacao?.estado).toBe('OK');

    const tarefa = (
      await cliente
        .post(ATIVIDADES, { tipo: 'TAREFA', titulo: 'Ligar' })
        .expect(201)
    ).body as { id: string };
    const naoReuniao = await cliente
      .post(`${ATIVIDADES}/${tarefa.id}/google/sincronizar`)
      .expect(422);
    expect(naoReuniao.body.detalhes.regra).toBe('R6.12');

    const bia = await criarUsuario(t, { papel: 'COMERCIAL' });
    await (
      await entrarComo(t, bia)
    )
      .post(`${ATIVIDADES}/${outra.id}/google/sincronizar`)
      .expect(404);
  });

  it('cenário 504 (R6.11, R6.15) — o Google recusa a renovação: RECONECTAR, notificação, reunião em ERRO e alerta na saúde; reconectar volta a sincronizar', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');

    google.vencerAcessos();
    google.recusarRenovacao = true;
    const r = await reuniao(cliente, {});
    await sincronizar();
    const minha = (await cliente.get(`${AGENDA_GOOGLE}/conexao`).expect(200))
      .body as { estado: string; ultimoErro: string };
    expect(minha.estado).toBe('RECONECTAR');
    expect(minha.ultimoErro).toMatch(/conecte de novo/);
    expect((await detalhe(cliente, r.id)).sincronizacao?.estado).toBe('ERRO');
    const notificacoes = await t.prisma.notificacao.findMany({
      where: { usuarioId: ana.id, tipo: 'agenda_google.reconectar' },
    });
    expect(notificacoes).toHaveLength(1);
    expect(notificacoes[0]!.link).toBe('/configuracoes/agenda-google');
    // não sai da lista de quem tem agenda? sai: só CONECTADA conta
    expect(
      (await cliente.get(`${AGENDA_GOOGLE}/usuarios-conectados`).expect(200))
        .body,
    ).toEqual({ usuarioIds: [] });

    const saude = (
      await admin.get(`${API}/administracao/saude-do-sistema`).expect(200)
    ).body as {
      google: {
        reconectar: number;
        errosDeSincronizacao: number;
        appConfigurado: boolean;
      };
      alertas: { codigo: string }[];
    };
    expect(saude.google).toMatchObject({
      appConfigurado: true,
      reconectar: 1,
      errosDeSincronizacao: 1,
    });
    expect(saude.alertas.map((a) => a.codigo)).toContain('google_reconectar');

    google.recusarRenovacao = false;
    await conectar(cliente, 'ana@gmail.test');
    await sincronizar();
    expect((await detalhe(cliente, r.id)).sincronizacao?.estado).toBe('OK');
  });

  it('cenário 505 (R6.13) — ocupados do Google na agenda e nos conflitos: só o que ocupa (dia inteiro sem transparency ocupa), título só para o dono; Google fora não derruba a agenda', async () => {
    await cadastrarApp();
    const { lider, membros } = await criarEquipe(t, 'COMERCIAL', {
      membros: 1,
    });
    const [ana] = membros as [Usuario];
    const clienteAna = await entrarComo(t, ana);
    const clienteLider = await entrarComo(t, lider);
    await conectar(clienteAna, 'ana@gmail.test');
    const email = 'ana@gmail.test';
    google.adicionarEvento(email, {
      summary: 'Dentista',
      start: { dateTime: DIA('13:00') },
      end: { dateTime: DIA('14:00') },
    });
    google.adicionarEvento(email, {
      summary: 'Livre',
      transparency: 'transparent',
      start: { dateTime: DIA('15:00') },
      end: { dateTime: DIA('16:00') },
    });
    google.adicionarEvento(email, {
      summary: 'Cancelado',
      status: 'cancelled',
      start: { dateTime: DIA('16:00') },
      end: { dateTime: DIA('17:00') },
    });
    google.adicionarEvento(email, {
      summary: 'Recusado',
      attendees: [{ email, self: true, responseStatus: 'declined' }],
      start: { dateTime: DIA('17:00') },
      end: { dateTime: DIA('18:00') },
    });
    // Dia inteiro sem `transparency`: o Google omite o padrão "opaque" — ocupa.
    google.adicionarEvento(email, {
      summary: 'Feriado ocupado',
      start: { date: '2026-12-09' },
      end: { date: '2026-12-10' },
    });
    google.adicionarEvento(email, {
      summary: 'Aniversário (dia inteiro livre)',
      transparency: 'transparent',
      start: { date: '2026-12-07' },
      end: { date: '2026-12-08' },
    });
    // a reunião do CRM na agenda dela não volta como ocupado (já é item)
    await reuniao(clienteAna, { inicioEm: DIA('19:00'), fimEm: DIA('20:00') });
    await sincronizar();

    type Agenda = {
      ocupados: {
        usuarioId: string;
        inicioEm: string;
        fimEm: string;
        diaInteiro: boolean;
        titulo: string | null;
      }[];
      googleIndisponivel: boolean;
      usuarios: { id: string; agendaGoogle: string | null }[];
      itens: { meetLink: string | null }[];
    };
    const daAna = (
      await clienteAna.get(`${ATIVIDADES}/agenda?${PERIODO}`).expect(200)
    ).body as Agenda;
    expect(daAna.googleIndisponivel).toBe(false);
    expect(daAna.ocupados).toEqual([
      {
        tipo: 'OCUPADO_GOOGLE',
        usuarioId: ana.id,
        inicioEm: DIA('13:00'),
        fimEm: DIA('14:00'),
        diaInteiro: false,
        titulo: 'Dentista',
      },
      {
        tipo: 'OCUPADO_GOOGLE',
        usuarioId: ana.id,
        inicioEm: '2026-12-09T03:00:00.000Z',
        fimEm: '2026-12-10T03:00:00.000Z',
        diaInteiro: true,
        titulo: 'Feriado ocupado',
      },
    ]);
    expect(daAna.usuarios[0]!.agendaGoogle).toBe('CONECTADA');
    expect(daAna.itens[0]!.meetLink).toMatch(/meet\.google\.com/);

    const doLider = (
      await clienteLider.get(`${ATIVIDADES}/agenda?${PERIODO}`).expect(200)
    ).body as Agenda;
    expect(doLider.ocupados.map((o) => o.titulo)).toEqual([null, null]);
    expect(
      doLider.usuarios.find((u) => u.id === lider.id)?.agendaGoogle,
    ).toBeNull();

    // conflitos: pré-checagem e na criação
    const pre = (
      await clienteLider
        .get(
          `${ATIVIDADES}/conflitos?responsavelId=${ana.id}&inicioEm=${DIA('13:30')}&fimEm=${DIA('14:30')}`,
        )
        .expect(200)
    ).body as {
      conflitos: { id: string; tipo: string; titulo: string }[];
      googleIndisponivel: boolean;
    };
    expect(pre.googleIndisponivel).toBe(false);
    expect(pre.conflitos).toEqual([
      expect.objectContaining({
        tipo: 'OCUPADO_GOOGLE',
        titulo: 'Ocupado (Google)',
        id: expect.stringMatching(/^google:/),
      }),
    ]);
    const criada = await reuniao(clienteAna, {
      inicioEm: DIA('13:30'),
      fimEm: DIA('14:30'),
    });
    expect(criada.conflitos).toEqual([
      expect.objectContaining({ tipo: 'OCUPADO_GOOGLE', titulo: 'Dentista' }),
    ]);

    // Google fora: a agenda vem, sem os ocupados, com o aviso
    t.get(OcupadosGoogleService).limparCache();
    google.falhar(500, 10);
    const fora = (
      await clienteAna.get(`${ATIVIDADES}/agenda?${PERIODO}`).expect(200)
    ).body as Agenda;
    expect(fora.googleIndisponivel).toBe(true);
    expect(fora.ocupados).toEqual([]);
  });

  it('cenário 506 (R6.11, R32.22) — desconectar revoga e apaga (eventos ficam no Google); trocar o ID do app em uso exige confirmação, revoga e pede para reconectar; só agenda funcionando prende o app', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const bia = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Bia' });
    const clienteAna = await entrarComo(t, ana);
    const clienteBia = await entrarComo(t, bia);
    await conectar(clienteAna, 'ana@gmail.test');
    await conectar(clienteBia, 'bia@gmail.test');
    const r = await reuniao(clienteAna, {});
    await sincronizar();

    await clienteAna.delete(`${AGENDA_GOOGLE}/conexao`).expect(204);
    expect(google.revogados.at(-1)).toMatch(/^g-refresh-/);
    await clienteAna.delete(`${AGENDA_GOOGLE}/conexao`).expect(404);
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(1);
    const depois = await detalhe(clienteAna, r.id);
    expect(depois.sincronizacao).toBeNull();
    expect(depois.meetLink).not.toBeNull();

    const emUso = await admin
      .put(`${APPS}/GOOGLE`, {
        clientId: '999999999999-outro.apps.googleusercontent.com',
        segredo: 'outro-segredo',
      })
      .expect(409);
    expect(emUso.body.detalhes.emUso.conexoes).toBe(1);
    // com a agenda da Bia funcionando, o app não sai
    await admin.delete(`${APPS}/GOOGLE`).expect(409);
    const revogadosAntes = google.revogados.length;
    await admin
      .put(`${APPS}/GOOGLE`, {
        clientId: '999999999999-outro.apps.googleusercontent.com',
        segredo: 'outro-segredo',
        confirmarTroca: true,
      })
      .expect(200);
    expect(
      (await clienteBia.get(`${AGENDA_GOOGLE}/conexao`).expect(200)).body,
    ).toMatchObject({ estado: 'RECONECTAR' });
    expect(
      await t.prisma.notificacao.count({
        where: { usuarioId: bia.id, tipo: 'agenda_google.reconectar' },
      }),
    ).toBe(1);
    // R6.11 (revisão): a troca revoga no Google o acesso do app antigo
    expect(google.revogados.slice(revogadosAntes)).toEqual([
      expect.stringMatching(/^g-refresh-/),
    ]);
    // só RECONECTAR (nada funcionando com o app): o Admin pode remover
    await admin.delete(`${APPS}/GOOGLE`).expect(204);
  });

  it('cenário 507 (R6.12) — o Meet que o Google ainda está criando (pending) é conferido de novo até ficar pronto', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    google.meetPendente = true;
    const r = await reuniao(cliente, {});
    await sincronizar();
    const pendente = await detalhe(cliente, r.id);
    expect(pendente.sincronizacao?.estado).toBe('PENDENTE');
    expect(pendente.meetLink).toBeNull();
    await drenarFilas(t, FILA_SINCRONIZAR_REUNIAO_GOOGLE, {
      incluirAgendados: true,
    });
    const pronta = await detalhe(cliente, r.id);
    expect(pronta.sincronizacao?.estado).toBe('OK');
    expect(pronta.meetLink).toMatch(/meet\.google\.com/);
  });

  it('cenário 508 (R6.11, R2.9) — acesso: as rotas pedem login; a lista de conexões é só do Admin; o retorno público não pede sessão e não aceita state adulterado', async () => {
    const anonimo = clienteAnonimo(t);
    await anonimo.get(`${AGENDA_GOOGLE}/conexao`).expect(401);
    await anonimo.post(`${AGENDA_GOOGLE}/conexao/iniciar`, {}).expect(401);
    await anonimo.delete(`${AGENDA_GOOGLE}/conexao`).expect(401);
    await anonimo.get(`${AGENDA_GOOGLE}/usuarios-conectados`).expect(401);
    await anonimo.get(`${AGENDA_GOOGLE}/conexoes`).expect(401);
    for (const papel of ['COMERCIAL', 'LIDER_COMERCIAL', 'C_LEVEL'] as const) {
      const pessoa = await entrarComo(t, await criarUsuario(t, { papel }));
      await pessoa.get(`${AGENDA_GOOGLE}/conexoes`).expect(403);
      await pessoa.get(`${AGENDA_GOOGLE}/conexao`).expect(200);
    }
    const adulterado = await anonimo
      .get(`${RETORNO}?state=abc.def.123.xyz&code=x`)
      .expect(302);
    expect(
      Object.fromEntries(
        new URL(adulterado.headers.location as string).searchParams,
      ),
    ).toEqual({ app: 'google', resultado: 'erro', motivo: 'state_invalido' });
  });
  // -------------------------------------------------------------------------
  // Revisão independente da G11
  // -------------------------------------------------------------------------

  it('cenário 509 (R6.11) — o retorno do Google só vale no navegador da mesma pessoa logada: o link do diálogo nas mãos de outra pessoa não grava a agenda dela na conexão de quem pediu', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const bia = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Bia' });
    const clienteAna = await entrarComo(t, ana);
    const clienteBia = await entrarComo(t, bia);
    const { body } = await clienteAna
      .post(`${AGENDA_GOOGLE}/conexao/iniciar`, {})
      .expect(201);
    const state =
      new URL((body as { urlDialogo: string }).urlDialogo).searchParams.get(
        'state',
      ) ?? '';
    const voltar = async (cliente: ClienteHttp, email: string) => {
      const consulta = new URLSearchParams({
        state,
        code: google.novoCodigo(email),
      });
      const resposta = await cliente
        .get(`${RETORNO}?${consulta.toString()}`)
        .expect(302);
      return Object.fromEntries(
        new URL(resposta.headers.location as string).searchParams,
      );
    };
    // a Bia aprovou com a conta dela no link da Ana
    expect(await voltar(clienteBia, 'bia@gmail.test')).toMatchObject({
      resultado: 'erro',
      motivo: 'sessao_diferente',
    });
    // sem sessão também não
    expect(await voltar(clienteAnonimo(t), 'bia@gmail.test')).toMatchObject({
      motivo: 'sessao_diferente',
    });
    expect(
      (await clienteAna.get(`${AGENDA_GOOGLE}/conexao`).expect(200)).body,
    ).toMatchObject({ conectada: false });
    expect(google.quais('POST', '/token')).toHaveLength(0);
    // a própria Ana, com o mesmo state, conecta
    expect(await voltar(clienteAna, 'ana@gmail.test')).toMatchObject({
      resultado: 'conectado',
    });
  });

  it('cenário 510 (R7.2, R6.11) — desligar quem tem a agenda: as reuniões saem da agenda dela e, depois, a conexão é revogada e apagada; inativos somem das listas e da saúde', async () => {
    await cadastrarApp();
    const { lider, membros } = await criarEquipe(t, 'COMERCIAL', {
      membros: 1,
    });
    const [ana] = membros as [Usuario];
    const clienteAna = await entrarComo(t, ana);
    await conectar(clienteAna, 'ana@gmail.test');
    const r = await reuniao(clienteAna, {});
    await sincronizar();
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(1);

    await admin.post(`${API}/usuarios/${ana.id}/desligar`, {}).expect(200);
    // já fora das listas antes de o job rodar
    expect(
      (await admin.get(`${AGENDA_GOOGLE}/conexoes`).expect(200)).body,
    ).toEqual([]);
    await drenarTudo(t, { incluirAgendados: true });

    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(0);
    expect(
      await t.prisma.conexaoAgendaGoogle.count({
        where: { usuarioId: ana.id },
      }),
    ).toBe(0);
    expect(google.revogados).toEqual([expect.stringMatching(/^g-refresh-/)]);
    const encaminhada = await t.prisma.atividade.findUniqueOrThrow({
      where: { id: r.id },
    });
    expect(encaminhada.responsavelId).toBe(lider.id);
    expect(encaminhada.googleEventoId).toBeNull();
    const auditoria = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'agenda_google.desconectada', entidadeId: ana.id },
    });
    expect(auditoria.tipoAtor).toBe('SISTEMA');
  });

  it('cenário 511 (R6.9, R6.13) — pré-checagem de conflito: período limitado e o Google só é consultado para quem quem pede vê', async () => {
    await cadastrarApp();
    const { lider, membros } = await criarEquipe(t, 'COMERCIAL', {
      membros: 2,
    });
    const [ana, bia] = membros as [Usuario, Usuario];
    const clienteAna = await entrarComo(t, ana);
    const clienteBia = await entrarComo(t, bia);
    const clienteLider = await entrarComo(t, lider);
    await conectar(clienteAna, 'ana@gmail.test');
    google.adicionarEvento('ana@gmail.test', {
      summary: 'Dentista',
      start: { dateTime: DIA('13:00') },
      end: { dateTime: DIA('14:00') },
    });
    const consulta = (inicio: string, fim: string) =>
      `${ATIVIDADES}/conflitos?responsavelId=${ana.id}&inicioEm=${inicio}&fimEm=${fim}`;
    const listagens = () =>
      google.quais('GET', '/calendar/v3/calendars/primary/events').length;

    // período longo demais: 400, sem ir ao Google
    await clienteLider
      .get(consulta('2026-12-01T00:00:00.000Z', '2027-02-01T00:00:00.000Z'))
      .expect(400);
    expect(listagens()).toBe(0);

    // a Bia (membro) não vê a Ana: nada do Google
    const daBia = (
      await clienteBia.get(consulta(DIA('12:00'), DIA('15:00'))).expect(200)
    ).body as { conflitos: unknown[] };
    expect(daBia.conflitos).toEqual([]);
    expect(listagens()).toBe(0);

    // o líder vê: o Google é consultado e o ocupado aparece
    const doLider = (
      await clienteLider.get(consulta(DIA('12:00'), DIA('15:00'))).expect(200)
    ).body as { conflitos: { tipo: string }[] };
    expect(doLider.conflitos).toEqual([
      expect.objectContaining({ tipo: 'OCUPADO_GOOGLE' }),
    ]);
    expect(listagens()).toBe(1);
  });

  it('cenário 512 (R4.6, R6.12) — anonimizar o contato ou mudar o nome dele e o título do negócio atualiza a reunião no Google (descrição e convidado)', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    const contato = await criarContato(t, {
      nome: 'Maria Souza',
      email: 'maria@cliente.test',
      responsavel: ana,
    });
    const negocio = await criarNegocio(t, {
      contato,
      responsavel: ana,
      titulo: 'Plano anual',
    });
    const r = await reuniao(cliente, {
      contatoId: contato.id,
      negocioId: negocio.id,
      convidarContato: true,
      titulo: 'Conversa',
    });
    await sincronizar();
    const evento = () =>
      google
        .eventosDoCrm('ana@gmail.test')
        .find((e) => e.extendedProperties?.private?.crmAtividadeId === r.id)!;
    expect(evento().description).toContain('Negócio: Plano anual');

    await cliente
      .patch(`${API}/negocios/${negocio.id}`, { titulo: 'Plano bienal' })
      .expect(200);
    await cliente
      .patch(`${API}/contatos/${contato.id}`, { nome: 'Maria S. Lima' })
      .expect(200);
    await drenarTudo(t);
    expect(evento().description).toContain('Negócio: Plano bienal');
    expect(evento().description).toContain('Contato: Maria S. Lima');

    await admin
      .post(`${API}/contatos/${contato.id}/anonimizar`, {
        motivo: 'Pedido do titular',
      })
      .expect(204);
    await drenarTudo(t);
    expect(evento().description).not.toContain('Maria');
    expect(evento().description).not.toContain('maria@cliente.test');
    expect((evento().attendees ?? []).map((a) => a.email)).not.toContain(
      'maria@cliente.test',
    );
  });

  it('cenário 513 (R6.12) — convite: desmarcar tira só o contato (com aviso), quem a pessoa pôs no Google fica; cancelar avisa o convidado', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    const contato = await criarContato(t, {
      nome: 'Maria',
      email: 'maria@cliente.test',
      responsavel: ana,
    });
    const r = await reuniao(cliente, {
      contatoId: contato.id,
      convidarContato: true,
    });
    await sincronizar();
    const evento = () =>
      google
        .eventosDoCrm('ana@gmail.test')
        .find((e) => e.extendedProperties?.private?.crmAtividadeId === r.id)!;
    // a Ana pôs o sócio no Google e a Maria aceitou
    evento().attendees = [
      { email: 'maria@cliente.test', responseStatus: 'accepted' },
      { email: 'socio@empresa.test' },
    ];
    const ultimoPatch = () =>
      google.quais('PATCH', '/calendar/v3/calendars/primary/events').at(-1)!;

    // mudar só o título não mexe nos convidados
    await cliente
      .patch(`${ATIVIDADES}/${r.id}`, { titulo: 'Novo' })
      .expect(200);
    await sincronizar();
    expect(ultimoPatch().corpo).not.toHaveProperty('attendees');
    expect(evento().attendees).toHaveLength(2);

    await cliente
      .patch(`${ATIVIDADES}/${r.id}`, { convidarContato: false })
      .expect(200);
    await sincronizar();
    expect(evento().attendees).toEqual([{ email: 'socio@empresa.test' }]);
    expect(ultimoPatch().caminho).toContain('sendUpdates=all');

    await cliente
      .patch(`${ATIVIDADES}/${r.id}`, { convidarContato: true })
      .expect(200);
    await sincronizar();
    expect(evento().attendees?.map((a) => a.email)).toEqual([
      'socio@empresa.test',
      'maria@cliente.test',
    ]);

    await cliente.post(`${ATIVIDADES}/${r.id}/cancelar`, {}).expect(200);
    await sincronizar();
    expect(
      google.quais('DELETE', '/calendar/v3/calendars/primary/events').at(-1)!
        .caminho,
    ).toContain('sendUpdates=all');
  });

  it('cenário 514 (R6.11) — reconectar com outra conta Google: os eventos saem da conta antiga, o acesso antigo é revogado e não é reaproveitado', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL', nome: 'Ana' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    const r = await reuniao(cliente, {});
    await sincronizar();
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(1);

    // outra conta sem refresh: não pode usar o refresh da conta antiga
    const semRefresh = await conectar(cliente, 'ana@empresa.test', {
      semRefresh: true,
    });
    expect(semRefresh.destino.searchParams.get('motivo')).toBe(
      'servico_recusou',
    );

    const revogadosAntes = google.revogados.length;
    const ok = await conectar(cliente, 'ana@empresa.test');
    expect(ok.destino.searchParams.get('resultado')).toBe('conectado');
    await sincronizar();
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(0);
    expect(google.revogados.slice(revogadosAntes)).toHaveLength(1);
    const nova = google.eventosDoCrm('ana@empresa.test');
    expect(nova).toHaveLength(1);
    expect(nova[0]!.extendedProperties?.private?.crmAtividadeId).toBe(r.id);
  });

  it('cenário 515 (R6.12) — evento apagado na agenda do Google (volta como cancelled) é restaurado na próxima alteração', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    const r = await reuniao(cliente, {});
    await sincronizar();
    const [evento] = google.eventosDoCrm('ana@gmail.test');
    google.apagarNaAgenda('ana@gmail.test', evento!.id);
    expect(google.eventosDoCrm('ana@gmail.test')).toHaveLength(0);

    await cliente
      .patch(`${ATIVIDADES}/${r.id}`, { titulo: 'Remarcada' })
      .expect(200);
    await sincronizar();
    const [restaurado] = google.eventosDoCrm('ana@gmail.test');
    expect(restaurado).toMatchObject({
      id: evento!.id,
      status: 'confirmed',
      summary: 'Remarcada',
    });
    expect((await detalhe(cliente, r.id)).sincronizacao?.estado).toBe('OK');
  });

  it('cenário 516 (R6.12) — editar enquanto o Google cria o Meet não pede outro Meet', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    await conectar(cliente, 'ana@gmail.test');
    google.meetPendente = true;
    const r = await reuniao(cliente, {});
    await sincronizar(); // insere com o Meet pendente (a conferência fica agendada)
    await cliente
      .patch(`${ATIVIDADES}/${r.id}`, { titulo: 'Outro título' })
      .expect(200);
    await sincronizar();
    await drenarFilas(t, FILA_SINCRONIZAR_REUNIAO_GOOGLE, {
      incluirAgendados: true,
    });
    const [evento] = google.eventosDoCrm('ana@gmail.test');
    expect(evento!.requestIds).toHaveLength(1);
    expect(evento!.summary).toBe('Outro título');
    expect((await detalhe(cliente, r.id)).meetLink).toMatch(
      /meet\.google\.com/,
    );
  });

  it('cenário 517 (R6.11) — a queda da agenda percebida na agenda do líder é registrada pelo sistema, não pelo líder', async () => {
    await cadastrarApp();
    const { lider, membros } = await criarEquipe(t, 'COMERCIAL', {
      membros: 1,
    });
    const [ana] = membros as [Usuario];
    await conectar(await entrarComo(t, ana), 'ana@gmail.test');
    google.recusarRenovacao = true;
    google.vencerAcessos();
    await t.prisma.conexaoAgendaGoogle.update({
      where: { usuarioId: ana.id },
      data: { acessoExpiraEm: new Date(0) },
    });
    const clienteLider = await entrarComo(t, lider);
    await clienteLider.get(`${ATIVIDADES}/agenda?${PERIODO}`).expect(200);
    const registro = await t.prisma.eventoAuditoria.findFirstOrThrow({
      where: { acao: 'agenda_google.reconectar', entidadeId: ana.id },
    });
    expect(registro.tipoAtor).toBe('SISTEMA');
    expect(registro.usuarioId).not.toBe(lider.id);
  });

  it('cenário 518 (R6.12) — a reunião que a pessoa acabou de salvar passa à frente do lote de reuniões enviado ao conectar', async () => {
    await cadastrarApp();
    const ana = await criarUsuario(t, { papel: 'COMERCIAL' });
    const cliente = await entrarComo(t, ana);
    for (const hora of ['08', '09', '10', '11']) {
      await reuniao(cliente, {
        titulo: `Antiga ${hora}`,
        inicioEm: DIA(`${hora}:00`),
        fimEm: DIA(`${hora}:30`),
      });
    }
    await conectar(cliente, 'ana@gmail.test'); // lote: as 4 reuniões futuras
    const agora = await reuniao(cliente, {
      titulo: 'Recém-criada',
      inicioEm: DIA('15:00'),
      fimEm: DIA('16:00'),
    });
    await sincronizar();
    const insercoes = google
      .quais('POST', '/calendar/v3/calendars/primary/events')
      .map((p) => p.corpo?.summary);
    expect(insercoes).toHaveLength(5);
    expect(insercoes[0]).toBe('Recém-criada');
    expect((await detalhe(cliente, agora.id)).sincronizacao?.estado).toBe('OK');
  });
});
