import { DadosInvalidosException } from '../../comum/erros/excecoes';
import { decidir } from '../maquina-de-estados';
import { decidirAudio } from './audio-ao-vivo.service';
import { lerEvento } from './ligacoes-nao-oficiais.controller';
import { eventoDeFim } from './ligacoes-nao-oficiais.service';
import { classificarFim } from './simulador/servico-simulado';
import {
  aceiteDaChave,
  LeitorDeQuadros,
  OPCODE,
  quadro,
} from './simulador/websocket-minimo';

const NUMERO = '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';

describe('Ligações pelo WhatsApp não oficial (R13.31)', () => {
  describe('lerEvento — formato dos eventos do serviço', () => {
    it('R13.31 — aceita o evento e só os campos conhecidos', () => {
      expect(
        lerEvento({
          tipo: 'ligacao.recebida',
          numeroId: NUMERO,
          idChamada: 'ABC',
          dados: { telefone: '5511999990000' },
          extra: 'ignorado',
        }),
      ).toEqual({
        tipo: 'ligacao.recebida',
        numeroId: NUMERO,
        idChamada: 'ABC',
        ligacaoId: undefined,
        em: undefined,
        id: undefined,
        dados: { telefone: '5511999990000' },
      });
      expect(lerEvento({ tipo: 'pareamento', numeroId: NUMERO }).dados).toEqual(
        {},
      );
    });

    it.each([
      ['corpo não objeto', []],
      ['tipo desconhecido', { tipo: 'outro', numeroId: NUMERO }],
      ['numeroId inválido', { tipo: 'pareamento', numeroId: 'x' }],
      ['sem idChamada', { tipo: 'ligacao.atendida', numeroId: NUMERO }],
      ['dados lista', { tipo: 'pareamento', numeroId: NUMERO, dados: [1] }],
      [
        'idChamada longo',
        {
          tipo: 'ligacao.atendida',
          numeroId: NUMERO,
          idChamada: 'x'.repeat(201),
        },
      ],
    ])('R13.31 — recusa %s', (_nome, corpo) => {
      expect(() => lerEvento(corpo)).toThrow(DadosInvalidosException);
    });
  });

  describe('decidirAudio — quem abre o áudio ao vivo', () => {
    const base = {
      provedor: 'WHATSAPP_NAO_OFICIAL',
      atendenteId: 'u1',
      estado: 'EM_ANDAMENTO',
      direcao: 'RECEBIDA',
      idMeta: 'CH1',
    };
    it('R13.31 — o atendente da ligação em andamento abre', () => {
      expect(decidirAudio(base, 'u1')).toEqual({
        aceito: true,
        idChamada: 'CH1',
      });
      expect(
        decidirAudio({ ...base, direcao: 'FEITA', estado: 'TOCANDO' }, 'u1'),
      ).toMatchObject({ aceito: true });
    });
    it('R13.31 — 404 fora do não oficial, 403 para outro usuário, 409 sem ligação ativa', () => {
      expect(decidirAudio(null, 'u1')).toMatchObject({ status: 404 });
      expect(
        decidirAudio({ ...base, provedor: 'WHATSAPP' }, 'u1'),
      ).toMatchObject({
        status: 404,
      });
      expect(decidirAudio(base, 'u2')).toMatchObject({ status: 403 });
      expect(decidirAudio({ ...base, estado: 'TOCANDO' }, 'u1')).toMatchObject({
        status: 409,
      });
      expect(
        decidirAudio({ ...base, estado: 'ENCERRADA' }, 'u1'),
      ).toMatchObject({ status: 409 });
      expect(decidirAudio({ ...base, idMeta: null }, 'u1')).toMatchObject({
        status: 409,
      });
    });
  });

  describe('eventoDeFim — o fim do serviço na máquina de estados', () => {
    const recebida = {
      direcao: 'RECEBIDA' as const,
      expiraEm: new Date(Date.now() + 30_000),
      encerramentoSolicitadoEm: null,
    };
    it('R13.31 — recusada no celular: PERDIDA com motivo próprio', () => {
      const evento = eventoDeFim(recebida, {
        motivo: 'recusada_no_celular',
        atendida: false,
      });
      expect(decidir('TOCANDO', 'RECEBIDA', evento)).toEqual({
        aplicar: true,
        estado: 'PERDIDA',
        motivo: 'recusada_no_celular',
      });
    });
    it('R13.31 — feita recusada pelo cliente e falha do WhatsApp', () => {
      const feita = { ...recebida, direcao: 'FEITA' as const, expiraEm: null };
      expect(eventoDeFim(feita, { motivo: 'recusada_pelo_cliente' })).toEqual({
        tipo: 'cliente_recusou',
      });
      const falha = eventoDeFim(feita, { motivo: 'falha' });
      expect(falha).toMatchObject({
        tipo: 'encerrada_pela_meta',
        falhou: true,
        motivoDaFalha: 'falha_no_whatsapp',
      });
    });
    it('R13.31 — atendida e encerrada pelo cliente; toque vencido vira tempo esgotado', () => {
      expect(
        decidir(
          'EM_ANDAMENTO',
          'RECEBIDA',
          eventoDeFim(recebida, {
            motivo: 'encerrada_pelo_cliente',
            atendida: true,
          }),
        ),
      ).toMatchObject({ aplicar: true, estado: 'ENCERRADA' });
      const vencida = { ...recebida, expiraEm: new Date(Date.now() - 1) };
      expect(
        decidir(
          'TOCANDO',
          'RECEBIDA',
          eventoDeFim(vencida, { atendida: false }),
        ),
      ).toMatchObject({ estado: 'PERDIDA', motivo: 'tempo_esgotado' });
    });
  });

  it('R13.31 — atendida no celular: só a recebida que toca vai para EM_ANDAMENTO', () => {
    expect(
      decidir('TOCANDO', 'RECEBIDA', { tipo: 'atendida_no_celular' }),
    ).toMatchObject({ aplicar: true, estado: 'EM_ANDAMENTO' });
    expect(
      decidir('EM_ANDAMENTO', 'RECEBIDA', { tipo: 'atendida_no_celular' }),
    ).toMatchObject({ aplicar: false });
    expect(
      decidir('TOCANDO', 'FEITA', { tipo: 'atendida_no_celular' }),
    ).toMatchObject({ aplicar: false });
  });

  it('R13.31 — simulador classifica o fim como o serviço real', () => {
    expect(classificarFim('RECEBIDA', false, 'recusar', '')).toBe(
      'recusada_pelo_crm',
    );
    expect(classificarFim('FEITA', true, 'desligar', '')).toBe(
      'encerrada_pelo_atendente',
    );
    expect(classificarFim('FEITA', false, '', 'rejected')).toBe(
      'recusada_pelo_cliente',
    );
    expect(classificarFim('RECEBIDA', false, '', 'rejected')).toBe(
      'recusada_no_celular',
    );
    expect(classificarFim('FEITA', false, '', 'timeout')).toBe('sem_resposta');
    expect(classificarFim('FEITA', true, '', 'server:500')).toBe('falha');
    expect(classificarFim('RECEBIDA', true, '', '')).toBe(
      'encerrada_pelo_cliente',
    );
  });

  describe('WebSocket mínimo', () => {
    it('aceite da chave (exemplo da RFC 6455)', () => {
      expect(aceiteDaChave('dGhlIHNhbXBsZSBub25jZQ==')).toBe(
        's3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
      );
    });
    it('quadros mascarados e grandes vão e voltam, mesmo partidos', () => {
      const leitor = new LeitorDeQuadros();
      const pequeno = Buffer.from('{"tipo":"ping"}');
      const medio = Buffer.alloc(640, 7);
      const grande = Buffer.alloc(70_000, 3);
      const fluxo = Buffer.concat([
        quadro(OPCODE.texto, pequeno, true),
        quadro(OPCODE.binario, medio),
        quadro(OPCODE.binario, grande, true),
      ]);
      const lidos = [
        ...leitor.empurrar(fluxo.subarray(0, 5)),
        ...leitor.empurrar(fluxo.subarray(5, 700)),
        ...leitor.empurrar(fluxo.subarray(700)),
      ];
      expect(lidos.map((q) => q.opcode)).toEqual([
        OPCODE.texto,
        OPCODE.binario,
        OPCODE.binario,
      ]);
      expect(lidos[0]!.dados.equals(pequeno)).toBe(true);
      expect(lidos[1]!.dados.equals(medio)).toBe(true);
      expect(lidos[2]!.dados.equals(grande)).toBe(true);
    });
  });
});
