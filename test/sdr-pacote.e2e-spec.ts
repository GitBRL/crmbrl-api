import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AppTeste,
  type ClienteHttp,
  criarAppTeste,
  criarUsuario,
  entrarComo,
} from './utils';

const API = '/api/v1/sdr';

function fixture(nome: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(__dirname, 'fixtures', nome), 'utf8'),
  ) as Record<string, unknown>;
}

const TEXTO_A = 'Texto do artigo A com preços e prazos.';

function pacoteBase() {
  return {
    configuracao: {
      nomeAssistente: 'Bee',
      tom: 'Direta e respeitosa, de empresário para empresário.',
      notaMinimaQualificado: 65,
    },
    artigos: [
      { titulo: 'Preços', conteudo: TEXTO_A },
      { titulo: 'Prazos', conteudo: 'Texto novo sobre prazos.' },
    ],
    criterios: [
      {
        chave: 'curso',
        rotulo: 'Curso de interesse',
        instrucao: 'Descubra o curso de interesse do lead.',
        tipo: 'TEXTO',
        peso: 20,
        obrigatorio: true,
        ordem: 1,
      },
      {
        chave: 'modalidade_pacote',
        rotulo: 'Modalidade',
        instrucao: 'Descubra a modalidade preferida.',
        tipo: 'OPCAO',
        opcoes: ['Presencial', 'Online'],
        peso: 10,
        ordem: 2,
      },
    ],
    criteriosDoModeloParaInativar: ['cidade', 'nao_existe'],
    artigosParaInativar: ['Rascunho velho'],
  };
}

describe('Pacote do SDR com IA (e2e, R31.28)', () => {
  let t: AppTeste;
  let admin: ClienteHttp;

  beforeAll(async () => {
    t = await criarAppTeste({});
  });
  afterAll(() => t.fechar());

  beforeEach(async () => {
    await t.limparBanco();
    admin = await entrarComo(t, await criarUsuario(t, { papel: 'ADMIN' }));
    // A configuração e o modelo de captação nascem no primeiro acesso à tela.
    await admin.get(`${API}/configuracao`).expect(200);
    await admin
      .post(`${API}/artigos`)
      .send({ titulo: 'preços ', conteudo: 'Conteúdo antigo dos preços.' })
      .expect(201);
    await admin
      .post(`${API}/artigos`)
      .send({ titulo: 'Rascunho velho', conteudo: 'Texto velho do artigo.' })
      .expect(201);
  });

  async function estado() {
    const [artigos, criterios, versoes, config] = await Promise.all([
      t.prisma.sdrArtigo.findMany({ orderBy: { titulo: 'asc' } }),
      t.prisma.sdrCriterio.findMany({ orderBy: { chave: 'asc' } }),
      t.prisma.sdrArtigoVersao.count(),
      t.prisma.sdrConfiguracao.findFirstOrThrow(),
    ]);
    return JSON.stringify({ artigos, criterios, versoes, config });
  }

  it('cenário 475 — R31.28 — a prévia valida e resume sem gravar nada', async () => {
    const antes = await estado();
    const r = await admin
      .post(`${API}/pacote/previa`)
      .send(pacoteBase())
      .expect(200);
    expect(await estado()).toBe(antes);
    expect(
      r.body.configuracao.alteracoes.map((a: { campo: string }) => a.campo),
    ).toEqual(
      expect.arrayContaining([
        'nomeAssistente',
        'tom',
        'notaMinimaQualificado',
      ]),
    );
    expect(r.body.artigos.novos).toEqual(['Prazos']);
    expect(r.body.artigos.atualizados).toEqual(['Preços']);
    expect(r.body.artigos.inativados).toEqual(['Rascunho velho']);
    expect(r.body.criterios.novos).toEqual(['modalidade_pacote']);
    expect(r.body.criterios.inativados).toEqual(['cidade']);
    expect(r.body.avisos.join(' ')).toContain('nao_existe');
    expect(
      await t.prisma.eventoAuditoria.count({
        where: { acao: 'sdr.pacote-aplicado' },
      }),
    ).toBe(0);
  });

  it('cenário 476 — R31.28 — aplicar cria, atualiza e inativa, com versão, ordem e auditoria', async () => {
    const r = await admin
      .post(`${API}/pacote/aplicar`)
      .send(pacoteBase())
      .expect(200);
    expect(r.body.artigos.novos).toEqual(['Prazos']);

    const config = await t.prisma.sdrConfiguracao.findFirstOrThrow();
    expect(config.nomeAssistente).toBe('Bee');
    expect(config.notaMinimaQualificado).toBe(65);

    const precos = await t.prisma.sdrArtigo.findFirstOrThrow({
      where: { titulo: 'Preços' },
    });
    expect(precos.conteudo).toBe(TEXTO_A);
    expect(precos.ativo).toBe(true);
    expect(precos.versaoAtual).toBe(2);
    const prazos = await t.prisma.sdrArtigo.findFirstOrThrow({
      where: { titulo: 'Prazos' },
    });
    expect(prazos.ativo).toBe(true);
    const velho = await t.prisma.sdrArtigo.findFirstOrThrow({
      where: { titulo: 'Rascunho velho' },
    });
    expect(velho.ativo).toBe(false);
    expect(velho.versaoAtual).toBe(2);

    const curso = await t.prisma.sdrCriterio.findFirstOrThrow({
      where: { chave: 'curso', excluidoEm: null },
    });
    expect(curso).toMatchObject({ peso: 20, obrigatorio: true, ativo: true });
    const cidade = await t.prisma.sdrCriterio.findFirstOrThrow({
      where: { chave: 'cidade', excluidoEm: null },
    });
    expect(cidade.ativo).toBe(false);
    const lista = await admin.get(`${API}/criterios`).expect(200);
    const ordem = (lista.body as { chave: string }[]).map((x) => x.chave);
    expect(ordem.slice(0, 2)).toEqual(['curso', 'modalidade_pacote']);

    const auditoria = await t.prisma.eventoAuditoria.findMany({
      where: { acao: 'sdr.pacote-aplicado' },
    });
    expect(auditoria).toHaveLength(1);
    expect(auditoria[0].resumo).toContain('SDR: pacote aplicado');
    expect(JSON.stringify(auditoria[0].dados)).not.toContain(TEXTO_A);
  });

  it('cenário 477 — R31.28 — aplicar duas vezes é idempotente', async () => {
    await admin.post(`${API}/pacote/aplicar`).send(pacoteBase()).expect(200);
    const depoisDaPrimeira = await estado();
    const r = await admin
      .post(`${API}/pacote/aplicar`)
      .send(pacoteBase())
      .expect(200);
    expect(r.body.configuracao.alteracoes).toEqual([]);
    for (const parte of [r.body.artigos, r.body.criterios]) {
      expect(parte.novos).toEqual([]);
      expect(parte.atualizados).toEqual([]);
      expect(parte.inativados).toEqual([]);
    }
    // Só mudam as marcas de tempo (atualizadoEm) da configuração e dos critérios; nenhum valor muda.
    const normal = (j: string) => {
      const o = JSON.parse(j) as {
        config: Record<string, unknown>;
        criterios: Record<string, unknown>[];
      };
      delete o.config.atualizadoEm;
      o.criterios.forEach((c) => delete c.atualizadoEm);
      return JSON.stringify(o);
    };
    expect(normal(await estado())).toBe(normal(depoisDaPrimeira));
  });

  it('cenário 478 — R31.28 — pacote inválido é 400 com o caminho do erro e nada muda', async () => {
    const antes = await estado();
    const ruim = pacoteBase();
    ruim.criterios[1] = { ...ruim.criterios[1], peso: 0 };
    const r = await admin.post(`${API}/pacote/aplicar`).send(ruim).expect(400);
    expect(r.body.mensagem).toContain('criterios[1].peso');
    expect(await estado()).toBe(antes);
  });

  it('cenário 479 — R31.28 — erro no meio da aplicação desfaz tudo (follow-up inválido)', async () => {
    const antes = await estado();
    const ruim = pacoteBase();
    (ruim.configuracao as Record<string, unknown>).followUp = {
      tentativas: [{ esperaMinutos: -5, modo: 'IA' }],
    };
    const r = await admin.post(`${API}/pacote/aplicar`).send(ruim).expect(400);
    expect(r.body.mensagem).toContain('configuracao.followUp');
    expect(await estado()).toBe(antes);
    // Critério com destino inválido: já passou pela configuração e pelos artigos; tudo volta.
    const ruim2 = pacoteBase();
    ruim2.criterios[0] = {
      ...ruim2.criterios[0],
      alvo: 'CONTATO',
    } as unknown as (typeof ruim2.criterios)[0];
    const r2 = await admin
      .post(`${API}/pacote/aplicar`)
      .send(ruim2)
      .expect(400);
    expect(r2.body.mensagem).toContain('criterios[0].campo');
    expect(await estado()).toBe(antes);
  });

  it('cenário 480 — R31.28 — só o Admin usa; os outros papéis recebem 403 e sem sessão 401', async () => {
    const antes = await estado();
    for (const papel of ['COMERCIAL', 'LIDER_COMERCIAL', 'C_LEVEL'] as const) {
      const cliente = await entrarComo(t, await criarUsuario(t, { papel }));
      await cliente.post(`${API}/pacote/previa`).send(pacoteBase()).expect(403);
      await cliente
        .post(`${API}/pacote/aplicar`)
        .send(pacoteBase())
        .expect(403);
    }
    expect(await estado()).toBe(antes);
  });

  it('cenário 481 — R31.28 — os pacotes reais (Bee e BRL) são aceitos e aplicam sem erro', async () => {
    for (const nome of ['pacote-sdr-bee.json', 'pacote-sdr-brl.json']) {
      const pacote = fixture(nome);
      const previa = await admin.post(`${API}/pacote/previa`).send(pacote);
      expect([nome, previa.status, previa.body.mensagem]).toEqual([
        nome,
        200,
        previa.body.mensagem,
      ]);
      const r = await admin
        .post(`${API}/pacote/aplicar`)
        .send(pacote)
        .expect(200);
      expect(r.body.artigos).toEqual(previa.body.artigos);
      expect(r.body.criterios).toEqual(previa.body.criterios);
      const de = pacote.criterios as { chave: string }[];
      const ativos = await t.prisma.sdrCriterio.findMany({
        where: { excluidoEm: null, ativo: true },
      });
      for (const c of de) {
        expect(ativos.map((a) => a.chave)).toContain(c.chave);
      }
      // Segunda vez: nada novo.
      const de2 = await admin
        .post(`${API}/pacote/aplicar`)
        .send(pacote)
        .expect(200);
      expect(de2.body.artigos.novos).toEqual([]);
      expect(de2.body.criterios.novos).toEqual([]);
      expect(de2.body.configuracao.alteracoes).toEqual([]);
    }
  });
});
