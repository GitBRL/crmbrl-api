/**
 * G11 (R6.12) — ponte entre as atividades e o Google Agenda: depois de gravar uma reunião (ou de ela
 * deixar de ser reunião, mudar de responsável, ser cancelada…), marca a sincronização como
 * `PENDENTE` e põe um job na fila, **na mesma transação** (o job só existe se a gravação confirmar).
 * Quem faz o trabalho é o módulo `agenda-google` (que lê o estado atual da atividade e reconcilia
 * com o Google); aqui só se decide se vale pedir. Falha do Google nunca impede salvar a atividade.
 */
import { executarComoSistemaNoBanco } from '../comum/contexto/contexto-requisicao';
import type { FilaService } from '../fila/fila.service';
import type { Prisma } from '../generated/prisma/client';

export const FILA_SINCRONIZAR_REUNIAO_GOOGLE =
  'agenda-google.sincronizar-reuniao';

/** Desligamento (R7.2): revoga e apaga a conexão de quem saiu, depois que as reuniões mudaram de agenda. */
export const FILA_ENCERRAR_AGENDA_GOOGLE = 'agenda-google.encerrar-conexao';
/** Espera antes de encerrar (as sincronizações das reuniões encaminhadas ainda usam o acesso). */
export const ESPERA_PARA_ENCERRAR_SEGUNDOS = 60;

export interface DadosDoEncerramentoGoogle {
  usuarioId: string;
  /** Quantas vezes já esperou as sincronizações pendentes da agenda. */
  esperas?: number;
}

/** Pede, na mesma transação do desligamento, o encerramento da agenda do Google da pessoa. */
export async function pedirEncerramentoDaAgendaGoogle(
  tx: Prisma.TransactionClient,
  fila: FilaService,
  usuarioId: string,
): Promise<void> {
  const conexao = await executarComoSistemaNoBanco(() =>
    tx.conexaoAgendaGoogle.findUnique({
      where: { usuarioId },
      select: { id: true },
    }),
  );
  if (!conexao) return;
  await fila.enviar<DadosDoEncerramentoGoogle>(
    FILA_ENCERRAR_AGENDA_GOOGLE,
    { usuarioId },
    { tx, atrasoSegundos: ESPERA_PARA_ENCERRAR_SEGUNDOS },
  );
}

/**
 * Prioridades na fila: o que a pessoa acabou de salvar passa à frente dos lotes (as reuniões futuras
 * enviadas ao conectar, a troca de conta, as re-sincronizações por contato/negócio e o desligamento).
 */
export const PRIORIDADE_INTERATIVA = 10;
export const PRIORIDADE_DO_LOTE = 0;

export interface DadosDaSincronizacaoGoogle {
  atividadeId: string;
  /** Quantas vezes o Meet já foi conferido enquanto o Google o criava (`pending`). */
  conferenciasDoMeet?: number;
}

/**
 * Pede a sincronização das atividades que têm (ou podem passar a ter) evento no Google: reuniões
 * cujo responsável tem a agenda conectada e qualquer atividade que já tem evento (que pode precisar
 * sair da agenda). Devolve quantas foram pedidas.
 */
export async function pedirSincronizacaoGoogle(
  tx: Prisma.TransactionClient,
  fila: FilaService,
  atividadeIds: readonly string[],
  prioridade: number = PRIORIDADE_INTERATIVA,
): Promise<number> {
  if (atividadeIds.length === 0) {
    return 0;
  }
  // Lido e marcado como sistema: quem gravou pode ter passado a atividade a outra pessoa (R35.2).
  const candidatas = await executarComoSistemaNoBanco(() =>
    tx.atividade.findMany({
      where: { id: { in: [...atividadeIds] } },
      select: {
        id: true,
        tipo: true,
        googleEventoId: true,
        responsavel: { select: { agendaGoogle: { select: { estado: true } } } },
      },
    }),
  );
  const pedir = candidatas
    .filter(
      (atividade) =>
        atividade.googleEventoId !== null ||
        (atividade.tipo === 'REUNIAO' &&
          atividade.responsavel.agendaGoogle?.estado === 'CONECTADA'),
    )
    .map(({ id }) => id);
  if (pedir.length === 0) {
    return 0;
  }
  await executarComoSistemaNoBanco(() =>
    tx.atividade.updateMany({
      where: { id: { in: pedir } },
      data: { googleSincronizacao: 'PENDENTE', googleSincronizacaoErro: null },
    }),
  );
  for (const atividadeId of pedir) {
    await fila.enviar<DadosDaSincronizacaoGoogle>(
      FILA_SINCRONIZAR_REUNIAO_GOOGLE,
      { atividadeId },
      { tx, chaveUnica: atividadeId, prioridade },
    );
  }
  return pedir.length;
}
