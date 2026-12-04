/**
 * Agenda dos times (R6.8–R6.10): regras puras — blocos de tempo das atividades,
 * conflito entre reuniões, período máximo e horário de trabalho. Sem acesso ao
 * banco: o serviço usa estas funções e as consultas fazem o mesmo recorte em SQL.
 */
import {
  type HorarioDeAtendimento,
  lerHorario,
  validarHorario,
} from '../atendimento/horario';
import type { TipoAtividade } from '../generated/prisma/client';

/** Duração do bloco de uma atividade que não é reunião (R6.8). */
export const DURACAO_DO_BLOCO_MINUTOS = 30;
export const DURACAO_DO_BLOCO_MS = DURACAO_DO_BLOCO_MINUTOS * 60_000;

/** Período máximo de uma consulta da agenda (R6.8). */
export const PERIODO_MAXIMO_DA_AGENDA_DIAS = 42;

/** Padrão do horário de trabalho (R6.10): seg–sex 08:00–18:00, America/Sao_Paulo. */
export const HORARIO_DE_TRABALHO_PADRAO: HorarioDeAtendimento = {
  fusoHorario: 'America/Sao_Paulo',
  dias: {
    '1': [{ inicio: '08:00', fim: '18:00' }],
    '2': [{ inicio: '08:00', fim: '18:00' }],
    '3': [{ inicio: '08:00', fim: '18:00' }],
    '4': [{ inicio: '08:00', fim: '18:00' }],
    '5': [{ inicio: '08:00', fim: '18:00' }],
  },
};

/** O horário gravado, ou o padrão quando não há (ou está quebrado). */
export function horarioDeTrabalhoDe(gravado: unknown): HorarioDeAtendimento {
  return lerHorario(gravado) ?? HORARIO_DE_TRABALHO_PADRAO;
}

/** Valida o horário vindo da tela (mesmas regras da janela do follow-up). */
export function validarHorarioDeTrabalho(
  valor: unknown,
): { horario: HorarioDeAtendimento } | { erros: string[] } {
  const lido = validarHorario(valor);
  return lido.erros ? { erros: lido.erros } : { horario: lido.horario };
}

export interface BlocoDeTempo {
  readonly inicioEm: Date;
  readonly fimEm: Date;
}

/**
 * O bloco que a atividade ocupa na agenda: a reunião, do início ao fim; as
 * demais, 30 minutos a partir do vencimento. Sem horário (ou nota) = nulo.
 */
export function blocoDaAtividade(atividade: {
  readonly tipo: TipoAtividade;
  readonly venceEm: Date | null;
  readonly inicioEm: Date | null;
  readonly fimEm: Date | null;
}): BlocoDeTempo | null {
  if (atividade.tipo === 'NOTA') {
    return null;
  }
  if (atividade.tipo === 'REUNIAO') {
    const inicioEm = atividade.inicioEm ?? atividade.venceEm;
    if (!inicioEm) {
      return null;
    }
    return { inicioEm, fimEm: atividade.fimEm ?? inicioEm };
  }
  if (!atividade.venceEm) {
    return null;
  }
  return {
    inicioEm: atividade.venceEm,
    fimEm: new Date(atividade.venceEm.getTime() + DURACAO_DO_BLOCO_MS),
  };
}

/** Dois intervalos se sobrepõem? Encostar (fim = início) não conta. */
export function sobrepoe(a: BlocoDeTempo, b: BlocoDeTempo): boolean {
  return (
    a.inicioEm.getTime() < b.fimEm.getTime() &&
    b.inicioEm.getTime() < a.fimEm.getTime()
  );
}

/** As reuniões (`outras`) que se sobrepõem ao intervalo pedido, em ordem de início. */
export function conflitosEntre<T extends BlocoDeTempo>(
  bloco: BlocoDeTempo,
  outras: readonly T[],
): T[] {
  return outras
    .filter((outra) => sobrepoe(bloco, outra))
    .sort((a, b) => a.inicioEm.getTime() - b.inicioEm.getTime());
}

/** O período da consulta é válido (fim depois do início, no máximo 42 dias)? Devolve a mensagem do problema. */
export function problemaDoPeriodo(de: Date, ate: Date): string | null {
  if (ate.getTime() <= de.getTime()) {
    return 'deve ser depois de `de`';
  }
  if (
    ate.getTime() - de.getTime() >
    PERIODO_MAXIMO_DA_AGENDA_DIAS * 86_400_000
  ) {
    return `o período pode ter no máximo ${PERIODO_MAXIMO_DA_AGENDA_DIAS} dias`;
  }
  return null;
}
