import {
  type AppTeste,
  criarAtividade,
  criarAppTeste,
  criarContato,
  criarEquipe,
  criarUsuario,
  entrarComo,
} from './utils';

const ATIVIDADES = '/api/v1/atividades';
const DIA = (hora: string) => new Date(`2026-12-08T${hora}:00.000Z`);
const PERIODO = 'de=2026-12-07T00:00:00.000Z&ate=2026-12-09T00:00:00.000Z';

/** G12 — agenda dos times: R6.8 (leitura), R6.9 (pessoas e conflito), R6.10 (horário de trabalho). */
describe('Atividades — agenda dos times (e2e)', () => {
  let t: AppTeste;
  beforeAll(async () => {
    t = await criarAppTeste();
  });
  beforeEach(() => t.limparBanco());
  afterAll(() => t.fechar());

  const agendaDe = async (
    quem: Awaited<ReturnType<typeof entrarComo>>,
    consulta = '',
  ) => {
    const r = await quem
      .get(`${ATIVIDADES}/agenda?${PERIODO}${consulta}`)
      .expect(200);
    return r.body as {
      usuarios: Array<{
        id: string;
        horarioDeTrabalho: {
          fusoHorario: string;
          dias: Record<string, unknown>;
        };
      }>;
      itens: Array<{
        id: string;
        tipo: string;
        inicioEm: string;
        fimEm: string;
        responsavelId: string;
        contato: unknown;
      }>;
    };
  };

  it('cenário 482 — R6.9: o membro só vê a própria agenda', async () => {
    const { membros } = await criarEquipe(t, 'COMERCIAL');
    const [ana, bia] = membros;
    const minha = await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'REUNIAO',
      inicioEm: DIA('13:00'),
      fimEm: DIA('14:00'),
    });
    await criarAtividade(t, {
      responsavel: bia!,
      tipo: 'REUNIAO',
      inicioEm: DIA('13:00'),
      fimEm: DIA('14:00'),
    });
    const cliente = await entrarComo(t, ana!);
    const agenda = await agendaDe(cliente);
    expect(agenda.usuarios.map((u) => u.id)).toEqual([ana!.id]);
    expect(agenda.itens.map((i) => i.id)).toEqual([minha.id]);
    // pedir a colega pelo filtro não amplia o que se vê
    const pedindoBia = await agendaDe(cliente, `&usuarioIds=${bia!.id}`);
    expect(pedindoBia.usuarios).toEqual([]);
    expect(pedindoBia.itens).toEqual([]);
  });

  it('cenário 483 — R6.9, R6.4: o líder vê a própria equipe; C-level e Admin veem todos', async () => {
    const comercial = await criarEquipe(t, 'COMERCIAL', { membros: 2 });
    const suporte = await criarEquipe(t, 'CS', {
      membros: 1,
      cLevel: comercial.cLevel,
    });
    for (const p of [...comercial.membros, ...suporte.membros]) {
      await criarAtividade(t, {
        responsavel: p,
        tipo: 'TAREFA',
        venceEm: DIA('10:00'),
      });
    }
    const lider = await agendaDe(await entrarComo(t, comercial.lider));
    expect(lider.usuarios.map((u) => u.id).sort()).toEqual(
      [comercial.lider.id, ...comercial.membros.map((m) => m.id)].sort(),
    );
    expect(lider.itens).toHaveLength(2);
    expect(
      lider.itens.every((i) => i.responsavelId !== suporte.membros[0]!.id),
    ).toBe(true);

    const admin = await criarUsuario(t, { papel: 'ADMIN' });
    const todos = await agendaDe(await entrarComo(t, admin));
    expect(todos.itens).toHaveLength(3);
    const clevel = await agendaDe(await entrarComo(t, comercial.cLevel));
    expect(clevel.itens).toHaveLength(3);
  });

  it('cenário 484 — R6.8: filtros, blocos de 30 min e o que fica de fora', async () => {
    const { membros, lider } = await criarEquipe(t, 'COMERCIAL', {
      membros: 2,
    });
    const [ana, bia] = membros;
    const contato = await criarContato(t, { responsavel: ana! });
    const ligacao = await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'LIGACAO',
      venceEm: DIA('09:00'),
      contato,
    });
    const reuniao = await criarAtividade(t, {
      responsavel: bia!,
      tipo: 'REUNIAO',
      inicioEm: DIA('10:00'),
      fimEm: DIA('11:30'),
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'TAREFA',
      venceEm: DIA('12:00'),
      status: 'CONCLUIDA',
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'TAREFA',
      venceEm: DIA('12:00'),
      status: 'CANCELADA',
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'NOTA',
      venceEm: DIA('12:00'),
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'TAREFA',
      venceEm: null,
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'TAREFA',
      venceEm: new Date('2026-12-20T10:00:00Z'),
    });
    const cliente = await entrarComo(t, lider);

    const tudo = await agendaDe(cliente);
    expect(tudo.itens.map((i) => i.tipo)).toEqual([
      'LIGACAO',
      'REUNIAO',
      'TAREFA',
    ]);
    const l = tudo.itens[0]!;
    expect(l.id).toBe(ligacao.id);
    expect(new Date(l.fimEm).getTime() - new Date(l.inicioEm).getTime()).toBe(
      30 * 60_000,
    );
    expect(l.contato).toEqual({ id: contato.id, nome: contato.nome });
    expect(tudo.itens[1]!.fimEm).toBe(DIA('11:30').toISOString());

    expect(
      (await agendaDe(cliente, `&tipos=REUNIAO`)).itens.map((i) => i.id),
    ).toEqual([reuniao.id]);
    expect((await agendaDe(cliente, `&tipos=NOTA`)).itens).toEqual([]);
    expect(
      (await agendaDe(cliente, `&usuarioIds=${ana!.id}`)).usuarios.map(
        (u) => u.id,
      ),
    ).toEqual([ana!.id]);
    expect(
      (await agendaDe(cliente, `&usuarioIds=${ana!.id}`)).itens,
    ).toHaveLength(2);
    expect(
      (await agendaDe(cliente, `&setorId=COMERCIAL`)).usuarios,
    ).toHaveLength(3);
    expect((await agendaDe(cliente, `&setorId=SUPORTE`)).usuarios).toEqual([]);
    // atividade que começa antes do período mas invade: reunião 23:30–00:30
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'REUNIAO',
      inicioEm: new Date('2026-12-06T23:30:00Z'),
      fimEm: new Date('2026-12-07T00:30:00Z'),
    });
    expect((await agendaDe(cliente, `&tipos=REUNIAO`)).itens).toHaveLength(2);
  });

  it('cenário 485 — R6.9: criar e mover reunião avisa o conflito sem bloquear', async () => {
    const { membros } = await criarEquipe(t, 'COMERCIAL');
    const ana = membros[0]!;
    const cliente = await entrarComo(t, ana);
    const base = await criarAtividade(t, {
      responsavel: ana,
      tipo: 'REUNIAO',
      titulo: 'Existente',
      inicioEm: DIA('10:00'),
      fimEm: DIA('11:00'),
    });
    const nova = (inicio: string, fim: string) =>
      cliente.post(ATIVIDADES, {
        tipo: 'REUNIAO',
        titulo: 'Nova',
        inicioEm: DIA(inicio).toISOString(),
        fimEm: DIA(fim).toISOString(),
      });

    const sobreposta = await nova('10:30', '11:00').expect(201);
    expect(sobreposta.body.conflitos).toEqual([
      {
        id: base.id,
        titulo: 'Existente',
        tipo: 'REUNIAO',
        inicioEm: DIA('10:00').toISOString(),
        fimEm: DIA('11:00').toISOString(),
      },
    ]);
    const encostada = await nova('11:00', '12:00').expect(201);
    expect(encostada.body.conflitos).toEqual([]);
    expect(await t.prisma.atividade.count({ where: { tipo: 'REUNIAO' } })).toBe(
      3,
    );

    // mover a "Nova" (11:00–12:00) para cima da existente: conflita com ela e com a outra Nova, mas nunca consigo mesma
    const movida = await cliente
      .patch(`${ATIVIDADES}/${encostada.body.id}`, {
        inicioEm: DIA('10:15').toISOString(),
        fimEm: DIA('10:45').toISOString(),
      })
      .expect(200);
    expect(
      movida.body.conflitos.map((c: { id: string }) => c.id).sort(),
    ).toEqual([base.id, sobreposta.body.id].sort());
    expect(movida.body.inicioEm).toBe(DIA('10:15').toISOString());
    // tarefa não leva o campo; reunião concluída/cancelada também não
    const tarefa = await cliente
      .post(ATIVIDADES, {
        tipo: 'TAREFA',
        titulo: 'x',
        venceEm: DIA('10:30').toISOString(),
      })
      .expect(201);
    expect(tarefa.body.conflitos).toBeUndefined();
  });

  it('cenário 486 — R6.9: pré-checagem GET /atividades/conflitos (ignorarId, só pendentes, título oculto)', async () => {
    const { membros, lider } = await criarEquipe(t, 'COMERCIAL', {
      membros: 2,
    });
    const [ana, bia] = membros;
    const existente = await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'REUNIAO',
      titulo: 'Reservada',
      inicioEm: DIA('10:00'),
      fimEm: DIA('11:00'),
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'REUNIAO',
      inicioEm: DIA('10:00'),
      fimEm: DIA('11:00'),
      status: 'CANCELADA',
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'REUNIAO',
      inicioEm: DIA('10:00'),
      fimEm: DIA('11:00'),
      status: 'CONCLUIDA',
    });
    await criarAtividade(t, {
      responsavel: ana!,
      tipo: 'TAREFA',
      venceEm: DIA('10:30'),
    });
    const consulta = (id: string, ini: string, fim: string, extra = '') =>
      `${ATIVIDADES}/conflitos?responsavelId=${id}&inicioEm=${DIA(ini).toISOString()}&fimEm=${DIA(fim).toISOString()}${extra}`;

    const dona = await entrarComo(t, ana!);
    const r1 = await dona.get(consulta(ana!.id, '10:30', '11:30')).expect(200);
    expect(r1.body.conflitos.map((c: { id: string }) => c.id)).toEqual([
      existente.id,
    ]);
    expect(
      (
        await dona
          .get(
            consulta(ana!.id, '10:30', '11:30', `&ignorarId=${existente.id}`),
          )
          .expect(200)
      ).body.conflitos,
    ).toEqual([]);
    expect(
      (await dona.get(consulta(ana!.id, '11:00', '12:00')).expect(200)).body
        .conflitos,
    ).toEqual([]);
    expect(
      (await dona.get(consulta(bia!.id, '10:30', '11:30')).expect(200)).body
        .conflitos,
    ).toEqual([]);

    // a colega marca com Ana, mas não vê a reunião dela: só o horário ocupado
    const colega = await entrarComo(t, bia!);
    const oculto = await colega
      .get(consulta(ana!.id, '10:30', '11:30'))
      .expect(200);
    expect(oculto.body.conflitos).toEqual([
      {
        id: existente.id,
        titulo: 'Horário ocupado',
        tipo: 'REUNIAO',
        inicioEm: DIA('10:00').toISOString(),
        fimEm: DIA('11:00').toISOString(),
      },
    ]);
    // a líder vê o título (R6.4)
    const visivel = await (
      await entrarComo(t, lider)
    )
      .get(consulta(ana!.id, '10:30', '11:30'))
      .expect(200);
    expect(visivel.body.conflitos[0].titulo).toBe('Reservada');

    await dona
      .get(`${ATIVIDADES}/conflitos?responsavelId=${ana!.id}`)
      .expect(400);
    await dona.get(consulta(ana!.id, '11:00', '10:00')).expect(400);
  });

  it('cenário 487 — R6.8: período maior que 42 dias, invertido ou ausente → 400', async () => {
    const { membros } = await criarEquipe(t, 'COMERCIAL');
    const cliente = await entrarComo(t, membros[0]!);
    const r = await cliente
      .get(
        `${ATIVIDADES}/agenda?de=2026-12-01T00:00:00.000Z&ate=2027-01-13T00:00:00.000Z`,
      )
      .expect(400);
    expect(JSON.stringify(r.body.detalhes)).toContain('42 dias');
    await cliente
      .get(
        `${ATIVIDADES}/agenda?de=2026-12-01T00:00:00.000Z&ate=2027-01-12T00:00:00.000Z`,
      )
      .expect(200);
    await cliente
      .get(
        `${ATIVIDADES}/agenda?de=2026-12-09T00:00:00.000Z&ate=2026-12-01T00:00:00.000Z`,
      )
      .expect(400);
    await cliente
      .get(`${ATIVIDADES}/agenda?de=2026-12-01T00:00:00.000Z`)
      .expect(400);
    await cliente.get(`${ATIVIDADES}/agenda?${PERIODO}&tipos=XYZ`).expect(400);
  });

  it('cenário 488 — R6.10: horário de trabalho — padrão, próprio, Admin, terceiros e validação', async () => {
    const { membros } = await criarEquipe(t, 'COMERCIAL');
    const [ana, bia] = membros;
    const admin = await criarUsuario(t, { papel: 'ADMIN' });
    const cliente = await entrarComo(t, ana!);
    const rota = (id: string) => `/api/v1/usuarios/${id}/horario-de-trabalho`;

    const padrao = (await agendaDe(cliente)).usuarios[0]!.horarioDeTrabalho;
    expect(padrao.fusoHorario).toBe('America/Sao_Paulo');
    expect(Object.keys(padrao.dias)).toEqual(['1', '2', '3', '4', '5']);
    const eu = await cliente.get('/api/v1/auth/eu').expect(200);
    expect(eu.body.usuario.horarioDeTrabalhoDefinido).toBe(false);

    const meu = {
      fusoHorario: 'America/Manaus',
      dias: {
        '1': [
          { inicio: '09:00', fim: '12:00' },
          { inicio: '13:00', fim: '17:00' },
        ],
      },
    };
    const ok = await cliente
      .patch(rota(ana!.id), { horarioDeTrabalho: meu })
      .expect(200);
    expect(ok.body).toEqual({
      id: ana!.id,
      horarioDeTrabalho: meu,
      horarioDeTrabalhoDefinido: true,
    });
    expect((await agendaDe(cliente)).usuarios[0]!.horarioDeTrabalho).toEqual(
      meu,
    );
    expect(
      (await cliente.get('/api/v1/auth/eu').expect(200)).body.usuario
        .horarioDeTrabalho,
    ).toEqual(meu);

    await cliente.patch(rota(bia!.id), { horarioDeTrabalho: meu }).expect(403);
    const doAdmin = await (
      await entrarComo(t, admin)
    )
      .patch(rota(bia!.id), { horarioDeTrabalho: meu })
      .expect(200);
    expect(doAdmin.body.horarioDeTrabalhoDefinido).toBe(true);
    await (
      await entrarComo(t, admin)
    )
      .patch(rota('00000000-0000-4000-8000-000000000000'), {
        horarioDeTrabalho: meu,
      })
      .expect(404);

    for (const ruim of [
      { fusoHorario: 'Marte/Olimpo', dias: meu.dias },
      {
        fusoHorario: 'America/Manaus',
        dias: { '1': [{ inicio: '12:00', fim: '09:00' }] },
      },
      {
        fusoHorario: 'America/Manaus',
        dias: {
          '1': [
            { inicio: '09:00', fim: '12:00' },
            { inicio: '11:00', fim: '13:00' },
          ],
        },
      },
      {},
      'texto',
    ]) {
      const r = await cliente
        .patch(rota(ana!.id), { horarioDeTrabalho: ruim })
        .expect(400);
      expect(r.body.detalhes).toBeDefined();
    }
    await cliente.patch(rota(ana!.id), {}).expect(400);
    expect((await agendaDe(cliente)).usuarios[0]!.horarioDeTrabalho).toEqual(
      meu,
    );

    const volta = await cliente
      .patch(rota(ana!.id), { horarioDeTrabalho: null })
      .expect(200);
    expect(volta.body.horarioDeTrabalhoDefinido).toBe(false);
    expect(volta.body.horarioDeTrabalho.fusoHorario).toBe('America/Sao_Paulo');
    expect(
      await t.prisma.eventoAuditoria.count({
        where: { acao: 'usuario.atualizado', entidadeId: ana!.id },
      }),
    ).toBe(2);
  });

  it('cenário 489 — R6.4: a agenda só mostra o que a R6.4 deixa ver (liderado de outro líder, criada por outra pessoa)', async () => {
    const a = await criarEquipe(t, 'COMERCIAL', { membros: 1 });
    const b = await criarEquipe(t, 'COMERCIAL', {
      membros: 1,
      cLevel: a.cLevel,
    });
    const deB = await criarAtividade(t, {
      responsavel: b.membros[0]!,
      tipo: 'TAREFA',
      venceEm: DIA('10:00'),
    });
    const cliente = await entrarComo(t, a.lider);
    const r = await agendaDe(cliente, `&usuarioIds=${b.membros[0]!.id}`);
    expect(r.usuarios).toEqual([]);
    expect(r.itens).toEqual([]);
    // a líder criou uma tarefa para a pessoa da outra equipe: vê só essa (R6.4: quem criou), mas a pessoa não está na sua lista
    const criada = await criarAtividade(t, {
      responsavel: b.membros[0]!,
      tipo: 'TAREFA',
      venceEm: DIA('11:00'),
      criadoPor: a.lider,
    });
    const doMembro = await agendaDe(await entrarComo(t, b.membros[0]!));
    expect(doMembro.itens.map((i) => i.id).sort()).toEqual(
      [deB.id, criada.id].sort(),
    );
    const daLider = await agendaDe(cliente);
    expect(daLider.itens.map((i) => i.id)).not.toContain(deB.id);
  });
});
