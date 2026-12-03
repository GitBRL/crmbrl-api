/**
 * O limite diário do **número** de WhatsApp (R13, com o aquecimento) visto pela
 * prospecção pela IA (R31.27): o que o gateway já enviou hoje (atendimento, IA,
 * campanhas), os destinatários de campanha em envio e as mensagens de saída
 * ainda pendentes no canal — a mesma conta dos Disparos
 * (`CanaisDaCampanha.escolher`), mais o que está na fila. No limite, a
 * abertura não sai: o gateway a adiaria para a madrugada.
 */
import {
  dataDoDia,
  diaEmSaoPaulo,
  limiteDoDia,
} from '../canais/whatsapp/protecoes';
import type { Tx } from '../prisma/prisma.service';
import { inicioDoDia } from './prospeccao';

export type BancoDoNumero = Pick<
  Tx,
  'whatsappNumero' | 'whatsappEnvioDiario' | 'campanhaDestinatario' | 'mensagem'
>;

export interface UsoDoNumero {
  limite: number;
  usados: number;
}

/** Uso do número do canal hoje (nulo se o canal não tem número: WhatsApp oficial). */
export async function usoDoNumeroHoje(
  db: BancoDoNumero,
  canalId: string,
  agora: Date,
): Promise<UsoDoNumero | null> {
  const numero = await db.whatsappNumero.findUnique({
    where: { canalId },
    select: {
      id: true,
      limiteDiario: true,
      aquecimentoInicioEm: true,
      aquecimentoDias: true,
    },
  });
  if (!numero) {
    return null;
  }
  const [diario, emCampanha, pendentes] = await Promise.all([
    db.whatsappEnvioDiario.findUnique({
      where: {
        numeroId_dia: {
          numeroId: numero.id,
          dia: dataDoDia(diaEmSaoPaulo(agora)),
        },
      },
      select: { enviados: true },
    }),
    db.campanhaDestinatario.count({ where: { canalId, status: 'ENVIANDO' } }),
    db.mensagem.count({
      where: {
        canalId,
        direcao: 'SAIDA',
        status: 'PENDENTE',
        excluidaEm: null,
        criadoEm: { gte: inicioDoDia(agora) },
      },
    }),
  ]);
  return {
    limite: limiteDoDia(numero, agora),
    usados: (diario?.enviados ?? 0) + emCampanha + pendentes,
  };
}
