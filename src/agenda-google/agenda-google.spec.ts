import { alertaDoGoogle } from '../saude/monitoramento/avaliacao';
import {
  contaDoIdToken,
  ErroDoGoogle,
  ESCOPOS_DO_GOOGLE,
  lerEvento,
  motivoDoErro,
  tipoDaFalha,
  urlDoDialogo,
} from './cliente-google';
import { blocoDoEvento } from './ocupados-google.service';
import {
  conteudoDoEvento,
  idDoEvento,
  mesclarConvidados,
  SincronizacaoReunioesService,
} from './sincronizacao-reunioes.service';

const BASES = {
  oauthUrl: 'https://accounts.google.com',
  tokenUrl: 'https://oauth2.googleapis.com',
  apiUrl: 'https://www.googleapis.com',
};

describe('Google Agenda e Meet — regras puras (G11)', () => {
  it('R6.11 — o diálogo pede acesso offline, consentimento e os escopos da agenda', () => {
    const url = new URL(
      urlDoDialogo(BASES, {
        clientId: '1-a.apps.googleusercontent.com',
        redirectUri:
          'https://crm.exemplo/api/v1/publico/agenda-google/oauth/retorno',
        state: 'abc',
        loginHint: 'ana@empresa.com',
      }),
    );
    expect(url.origin + url.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: 'abc',
      login_hint: 'ana@empresa.com',
      scope: ESCOPOS_DO_GOOGLE.join(' '),
    });
    expect(url.search).not.toContain('+');
  });

  it('R6.12 — classifica as falhas: 401 credencial, 429/5xx/limite passageira, o resto definitiva', () => {
    expect(tipoDaFalha(401, null)).toBe('credencial');
    expect(tipoDaFalha(429, 'rateLimitExceeded')).toBe('passageira');
    expect(tipoDaFalha(503, null)).toBe('passageira');
    expect(tipoDaFalha(403, 'userRateLimitExceeded')).toBe('passageira');
    expect(tipoDaFalha(403, 'forbiddenForNonOrganizer')).toBe('definitiva');
    expect(tipoDaFalha(400, 'badRequest')).toBe('definitiva');
    expect(
      motivoDoErro({ error: { errors: [{ reason: 'quotaExceeded' }] } }),
    ).toBe('quotaExceeded');
    expect(motivoDoErro({ error: 'invalid_grant' })).toBe('invalid_grant');
    expect(motivoDoErro(null)).toBeNull();
  });

  it('R6.11 — lê sub e e-mail do id_token; lixo vira null', () => {
    const carga = Buffer.from(
      JSON.stringify({ sub: '123', email: 'a@b.c' }),
    ).toString('base64url');
    expect(contaDoIdToken(`x.${carga}.y`)).toEqual({
      sub: '123',
      email: 'a@b.c',
    });
    expect(contaDoIdToken('nao-e-jwt')).toBeNull();
    expect(contaDoIdToken(null)).toBeNull();
  });

  it('R6.12 — lê o Meet do evento (entryPoint de vídeo ou hangoutLink) e o estado do pedido', () => {
    const evento = lerEvento({
      id: 'ev1',
      htmlLink: 'https://www.google.com/calendar/event?eid=1',
      conferenceData: {
        createRequest: { status: { statusCode: 'success' } },
        entryPoints: [
          { entryPointType: 'phone', uri: 'tel:+1' },
          {
            entryPointType: 'video',
            uri: 'https://meet.google.com/abc-defg-hij',
          },
        ],
      },
      extendedProperties: { private: { crmAtividadeId: 'a1' } },
      attendees: [{ email: 'x@y', self: true, responseStatus: 'declined' }],
      start: { dateTime: '2026-12-08T13:00:00Z' },
      end: { dateTime: '2026-12-08T14:00:00Z' },
    });
    expect(evento).toMatchObject({
      id: 'ev1',
      meetLink: 'https://meet.google.com/abc-defg-hij',
      meetEstado: 'success',
      crmAtividadeId: 'a1',
      recusado: true,
    });
    expect(
      lerEvento({ hangoutLink: 'https://meet.google.com/x' }).meetLink,
    ).toBe('https://meet.google.com/x');
  });

  it('R6.13 — só o que ocupa vira bloco; dia inteiro só marcado ocupado, no fuso da pessoa', () => {
    const base = lerEvento({
      id: 'e',
      summary: 'Dentista',
      start: { dateTime: '2026-12-08T13:00:00Z' },
      end: { dateTime: '2026-12-08T14:00:00Z' },
    });
    const fuso = 'America/Sao_Paulo';
    expect(blocoDoEvento(base, 'u1', fuso)).toMatchObject({
      usuarioId: 'u1',
      diaInteiro: false,
      titulo: 'Dentista',
      id: expect.stringMatching(/^google:[0-9a-f]{20}$/),
    });
    expect(
      blocoDoEvento({ ...base, transparency: 'transparent' }, 'u1', fuso),
    ).toBeNull();
    expect(
      blocoDoEvento({ ...base, status: 'cancelled' }, 'u1', fuso),
    ).toBeNull();
    expect(
      blocoDoEvento({ ...base, crmAtividadeId: 'a' }, 'u1', fuso),
    ).toBeNull();
    expect(blocoDoEvento({ ...base, recusado: true }, 'u1', fuso)).toBeNull();
    expect(
      blocoDoEvento({ ...base, eventType: 'workingLocation' }, 'u1', fuso),
    ).toBeNull();
    const diaInteiro = {
      ...base,
      inicio: { date: '2026-12-09' },
      fim: { date: '2026-12-10' },
    };
    // Sem `transparency` o Google quer dizer "opaque" (padrão omitido): ocupa. Só "Disponível" não.
    expect(
      blocoDoEvento({ ...diaInteiro, transparency: 'transparent' }, 'u1', fuso),
    ).toBeNull();
    expect(blocoDoEvento(diaInteiro, 'u1', fuso)).toMatchObject({
      diaInteiro: true,
    });
    expect(
      blocoDoEvento({ ...diaInteiro, transparency: 'opaque' }, 'u1', fuso),
    ).toMatchObject({
      diaInteiro: true,
      inicioEm: new Date('2026-12-09T03:00:00.000Z'),
      fimEm: new Date('2026-12-10T03:00:00.000Z'),
    });
  });

  it('R6.12 — id do evento em base32hex, estável por versão; conteúdo com contato, link do CRM e convite só com e-mail', () => {
    const id = idDoEvento('0F8E2C4A-1B2C-4D5E-8F90-ABCDEF012345', 3);
    expect(id).toBe('0f8e2c4a1b2c4d5e8f90abcdef012345v3');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
    const reuniao = {
      id: 'a1',
      tipo: 'REUNIAO' as const,
      titulo: 'Proposta',
      descricao: 'Levar o contrato',
      status: 'PENDENTE' as const,
      inicioEm: new Date('2026-12-08T13:00:00Z'),
      fimEm: new Date('2026-12-08T14:00:00Z'),
      responsavelId: 'u1',
      gerarMeet: true,
      convidarContato: true,
      googleEventoId: null,
      googleUsuarioId: null,
      googleEventoLink: null,
      meetLink: null,
      googleVersao: 0,
      googleConteudo: null,
      googleConvidado: null,
      contato: { nome: 'Maria', email: 'maria@x.com' },
      negocio: { titulo: 'Plano anual' },
      responsavel: { nome: 'Ana', horarioDeTrabalho: null },
    };
    const com = conteudoDoEvento(reuniao, 'https://crm.exemplo');
    expect(com.avisos).toBe('all');
    expect(com.convidado).toBe('maria@x.com');
    // Evento apagado na agenda volta como `cancelled`: o patch o confirma de novo.
    expect(com.corpo.status).toBe('confirmed');
    expect(com.corpo.attendees).toEqual([{ email: 'maria@x.com' }]);
    expect(com.corpo.description).toContain('Contato: Maria (maria@x.com)');
    expect(com.corpo.description).toContain('Negócio: Plano anual');
    expect(com.corpo.description).toContain(
      'https://crm.exemplo/atividades?atividade=a1',
    );
    expect(com.corpo.start).toEqual({
      dateTime: '2026-12-08T13:00:00.000Z',
      timeZone: 'America/Sao_Paulo',
    });
    const sem = conteudoDoEvento(
      { ...reuniao, contato: { nome: 'Maria', email: null } },
      'https://crm.exemplo',
    );
    expect(sem.avisos).toBe('none');
    expect(sem.corpo).not.toHaveProperty('attendees');
    expect(sem.resumo).not.toBe(com.resumo);
    expect(conteudoDoEvento(reuniao, 'https://crm.exemplo').resumo).toBe(
      com.resumo,
    );
  });

  it('R6.15 — alerta da saúde só com gente para reconectar', () => {
    expect(alertaDoGoogle(0)).toEqual([]);
    expect(alertaDoGoogle(2)).toEqual([
      expect.objectContaining({
        codigo: 'google_reconectar',
        gravidade: 'aviso',
        titulo: '2 pessoas precisam reconectar a agenda do Google',
      }),
    ]);
  });

  it('R6.12 — convidados: troca o contato convidado sem apagar quem a pessoa pôs no Google', () => {
    const atuais = [
      { email: 'ana@empresa.com', organizer: true, self: true },
      { email: 'Maria@X.com', responseStatus: 'accepted' },
      { email: 'socio@y.com' },
    ];
    // desmarcou o convite: sai só a Maria
    expect(mesclarConvidados(atuais, 'maria@x.com', null)).toEqual([
      atuais[0],
      atuais[2],
    ]);
    // trocou de contato: sai a Maria, entra o João
    expect(mesclarConvidados(atuais, 'maria@x.com', 'joao@z.com')).toEqual([
      atuais[0],
      atuais[2],
      { email: 'joao@z.com' },
    ]);
    // continua a Maria: mantém a resposta dela
    expect(mesclarConvidados(atuais, null, 'maria@x.com')).toEqual([
      atuais[0],
      atuais[2],
      atuais[1],
    ]);
  });

  it('R6.12 — a falha de um job antigo não sobrescreve o OK que um job mais novo gravou enquanto ele esperava', async () => {
    const linha: {
      googleSincronizacao: string;
      googleSincronizadoEm: Date | null;
    } = { googleSincronizacao: 'PENDENTE', googleSincronizadoEm: null };
    type Filtro = { googleSincronizadoEm: null | { lt: Date } };
    const prisma = {
      atividade: {
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { OR?: Filtro[] };
            data: Partial<typeof linha>;
          }) => {
            const vale =
              !where.OR ||
              where.OR.some((filtro) =>
                filtro.googleSincronizadoEm === null
                  ? linha.googleSincronizadoEm === null
                  : linha.googleSincronizadoEm !== null &&
                    linha.googleSincronizadoEm < filtro.googleSincronizadoEm.lt,
              );
            if (vale) Object.assign(linha, data);
            return { count: vale ? 1 : 0 };
          },
        ),
      },
    };
    const servico = new SincronizacaoReunioesService(
      prisma as never,
      {} as never,
      {} as never,
      { aviso: jest.fn() } as never,
      {} as never,
    );
    jest.spyOn(servico, 'sincronizar').mockImplementation(async () => {
      await new Promise((resolver) => setTimeout(resolver, 5));
      // outro job (pedido depois) terminou OK enquanto este esperava o Google
      linha.googleSincronizacao = 'OK';
      linha.googleSincronizadoEm = new Date();
      throw new ErroDoGoogle('recusado', 'definitiva', 400);
    });
    await (
      servico as unknown as {
        executar: (t: unknown) => Promise<void>;
      }
    ).executar({
      id: 'j1',
      fila: 'f',
      dados: { atividadeId: 'a1' },
      tentativa: 1,
    });
    expect(linha.googleSincronizacao).toBe('OK');
  });
});
