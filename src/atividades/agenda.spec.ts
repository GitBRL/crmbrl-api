import {
  blocoDaAtividade,
  conflitosEntre,
  horarioDeTrabalhoDe,
  HORARIO_DE_TRABALHO_PADRAO,
  problemaDoPeriodo,
  sobrepoe,
  validarHorarioDeTrabalho,
} from './agenda';

const t = (iso: string) => new Date(`2026-12-07T${iso}:00.000Z`);
const bloco = (a: string, b: string) => ({ inicioEm: t(a), fimEm: t(b) });

describe('agenda (R6.8–R6.10)', () => {
  describe('blocoDaAtividade', () => {
    it('R6.8 — reunião ocupa início–fim', () => {
      expect(
        blocoDaAtividade({
          tipo: 'REUNIAO',
          venceEm: t('10:00'),
          inicioEm: t('10:00'),
          fimEm: t('11:15'),
        }),
      ).toEqual(bloco('10:00', '11:15'));
    });
    it('R6.8 — as demais ocupam 30 min a partir do vencimento', () => {
      expect(
        blocoDaAtividade({
          tipo: 'LIGACAO',
          venceEm: t('09:00'),
          inicioEm: null,
          fimEm: null,
        }),
      ).toEqual(bloco('09:00', '09:30'));
    });
    it('R6.8 — nota e atividade sem horário não têm bloco', () => {
      const base = { venceEm: null, inicioEm: null, fimEm: null };
      expect(blocoDaAtividade({ ...base, tipo: 'TAREFA' })).toBeNull();
      expect(
        blocoDaAtividade({ ...base, tipo: 'NOTA', venceEm: t('09:00') }),
      ).toBeNull();
    });
  });

  describe('conflito', () => {
    it('R6.9 — sobrepor conta; encostar não', () => {
      expect(sobrepoe(bloco('10:00', '11:00'), bloco('10:30', '11:30'))).toBe(
        true,
      );
      expect(sobrepoe(bloco('10:00', '11:00'), bloco('11:00', '12:00'))).toBe(
        false,
      );
      expect(sobrepoe(bloco('10:00', '11:00'), bloco('09:00', '10:00'))).toBe(
        false,
      );
      expect(sobrepoe(bloco('10:00', '12:00'), bloco('10:30', '11:00'))).toBe(
        true,
      );
    });
    it('R6.9 — devolve só as que se sobrepõem, em ordem de início', () => {
      const outras = [
        { id: 'c', ...bloco('11:30', '12:30') },
        { id: 'a', ...bloco('10:00', '10:30') },
        { id: 'x', ...bloco('14:00', '15:00') },
      ];
      expect(
        conflitosEntre(bloco('10:15', '12:00'), outras).map((o) => o.id),
      ).toEqual(['a', 'c']);
    });
  });

  describe('período', () => {
    it('R6.8 — no máximo 42 dias e fim depois do início', () => {
      const de = new Date('2026-12-01T00:00:00Z');
      const dias = (n: number) => new Date(de.getTime() + n * 86_400_000);
      expect(problemaDoPeriodo(de, dias(42))).toBeNull();
      expect(problemaDoPeriodo(de, dias(43))).toContain('42 dias');
      expect(problemaDoPeriodo(de, de)).not.toBeNull();
    });
  });

  describe('horário de trabalho', () => {
    it('R6.10 — sem horário (ou quebrado) vale o padrão seg–sex 08–18', () => {
      expect(horarioDeTrabalhoDe(null)).toBe(HORARIO_DE_TRABALHO_PADRAO);
      expect(horarioDeTrabalhoDe({ lixo: 1 })).toBe(HORARIO_DE_TRABALHO_PADRAO);
      expect(HORARIO_DE_TRABALHO_PADRAO.fusoHorario).toBe('America/Sao_Paulo');
      expect(Object.keys(HORARIO_DE_TRABALHO_PADRAO.dias)).toEqual([
        '1',
        '2',
        '3',
        '4',
        '5',
      ]);
    });
    it('R6.10 — valida como a janela do follow-up', () => {
      const bom = {
        fusoHorario: 'America/Manaus',
        dias: { '1': [{ inicio: '09:00', fim: '12:00' }] },
      };
      expect(validarHorarioDeTrabalho(bom)).toEqual({ horario: bom });
      expect(horarioDeTrabalhoDe(bom)).toEqual(bom);
      for (const ruim of [
        { fusoHorario: 'Marte/Olimpo', dias: bom.dias },
        {
          fusoHorario: 'America/Manaus',
          dias: { '1': [{ inicio: '12:00', fim: '09:00' }] },
        },
        {
          fusoHorario: 'America/Manaus',
          dias: { '9': [{ inicio: '09:00', fim: '10:00' }] },
        },
        { fusoHorario: 'America/Manaus', dias: {} },
      ]) {
        expect(validarHorarioDeTrabalho(ruim)).toHaveProperty('erros');
      }
    });
  });
});
