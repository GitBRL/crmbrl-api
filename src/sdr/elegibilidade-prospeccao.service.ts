/**
 * Quem pode ser prospectado pela IA (R31.27), em lote: a prévia, a criação e,
 * de novo, a hora do envio (dentro da transação, com o contato travado). Lê
 * negócios e conversas de todas as áreas: quem chama roda no contexto de
 * sistema do banco (R35.2) — a API já autorizou a prospecção, e a regra precisa
 * enxergar o negócio do Comercial mesmo quando quem prospecta é do Marketing.
 */
import { Injectable } from '@nestjs/common';
import { naoContatarPorWhatsapp } from '../contatos/nao-contatar-whatsapp';
import { PrismaService, type Tx } from '../prisma/prisma.service';
import {
  conversaEsperaAEquipe,
  type ConfiguracaoDeProspeccao,
  type MotivoDeInelegibilidade,
  motivoDeInelegibilidade,
} from './prospeccao';

export type CanalDaProspeccao = 'WHATSAPP' | 'WHATSAPP_OFICIAL';

/** O contato avaliado, com o que a prévia e a lista mostram. */
export interface ContatoAvaliado {
  id: string;
  nome: string;
  telefone: string | null;
  motivo: MotivoDeInelegibilidade | null;
}

/** Tamanho do lote de cada consulta. */
const LOTE = 500;

type Banco = Pick<
  Tx,
  'contato' | 'negocio' | 'conversa' | 'sdrProspeccaoContato'
>;

@Injectable()
export class ElegibilidadeDaProspeccao {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Avalia os contatos (na ordem pedida; os que não existem ficam de fora).
   * `db`: a transação do envio, ou o Prisma (prévia e criação).
   */
  async avaliar(
    canal: CanalDaProspeccao,
    contatoIds: readonly string[],
    config: Pick<ConfiguracaoDeProspeccao, 'intervaloMinimoDias'>,
    opcoes: { db?: Banco; agora?: Date } = {},
  ): Promise<ContatoAvaliado[]> {
    const db = opcoes.db ?? this.prisma;
    const agora = opcoes.agora ?? new Date();
    const saida: ContatoAvaliado[] = [];
    for (let i = 0; i < contatoIds.length; i += LOTE) {
      saida.push(
        ...(await this.lote(
          db,
          canal,
          contatoIds.slice(i, i + LOTE),
          config,
          agora,
        )),
      );
    }
    return saida;
  }

  private async lote(
    db: Banco,
    canal: CanalDaProspeccao,
    ids: readonly string[],
    config: Pick<ConfiguracaoDeProspeccao, 'intervaloMinimoDias'>,
    agora: Date,
  ): Promise<ContatoAvaliado[]> {
    const desde = new Date(
      agora.getTime() - config.intervaloMinimoDias * 24 * 60 * 60_000,
    );
    const lista = [...ids];
    const [contatos, negocios, conversas, recentes] = await Promise.all([
      db.contato.findMany({
        where: { id: { in: lista } },
        select: {
          id: true,
          nome: true,
          telefone: true,
          excluidoEm: true,
          optOutMarketing: true,
          etiquetas: true,
          camposPersonalizados: true,
          identificadores: { select: { tipo: true } },
        },
      }),
      db.negocio.findMany({
        where: {
          contatoId: { in: lista },
          excluidoEm: null,
          OR: [
            { status: 'ABERTO', funil: { area: { in: ['COMERCIAL', 'CS'] } } },
            { status: 'GANHO', funil: { area: 'COMERCIAL' } },
          ],
        },
        select: { contatoId: true, status: true },
      }),
      db.conversa.findMany({
        where: { contatoId: { in: lista }, status: { not: 'RESOLVIDA' } },
        select: {
          contatoId: true,
          canalId: true,
          responsavelId: true,
          aguardandoDesde: true,
          ultimaEntradaEm: true,
          sdr: { select: { situacao: true } },
          mensagens: {
            where: { direcao: 'SAIDA', excluidaEm: null },
            orderBy: { criadoEm: 'desc' },
            take: 1,
            select: { criadoEm: true },
          },
          execucoes: {
            where: {
              tipo: 'CHATBOT',
              teste: false,
              status: { in: ['EM_ANDAMENTO', 'AGUARDANDO'] },
            },
            select: { id: true },
            take: 1,
          },
        },
      }),
      db.sdrProspeccaoContato.findMany({
        where: {
          contatoId: { in: lista },
          status: 'ENVIADO',
          enviadoEm: { gte: desde },
        },
        select: { contatoId: true },
      }),
    ]);
    const clientes = new Set(
      negocios.filter((n) => n.status === 'GANHO').map((n) => n.contatoId),
    );
    const comNegocio = new Set(
      negocios.filter((n) => n.status === 'ABERTO').map((n) => n.contatoId),
    );
    const iaAtende = new Set<string>();
    const comPessoa = new Set<string>();
    const aguardando = new Set<string>();
    for (const c of conversas) {
      if (c.sdr?.situacao === 'ATIVA') {
        iaAtende.add(c.contatoId);
      } else if (
        c.responsavelId ||
        c.sdr ||
        // Um fluxo do chatbot está conversando com o contato.
        c.execucoes.length > 0
      ) {
        // Conversa em aberto com a equipe (em qualquer canal): a IA não se mete.
        comPessoa.add(c.contatoId);
      } else if (
        conversaEsperaAEquipe({
          aguardandoDesde: c.aguardandoDesde,
          ultimaEntradaEm: c.ultimaEntradaEm,
          ultimaSaidaEm: c.mensagens[0]?.criadoEm ?? null,
        })
      ) {
        // Sem responsável, mas o contato escreveu e espera a equipe responder.
        aguardando.add(c.contatoId);
      }
    }
    const prospectados = new Set(recentes.map((r) => r.contatoId));
    const porId = new Map(contatos.map((c) => [c.id, c]));
    return lista.flatMap((id) => {
      const c = porId.get(id);
      if (!c) {
        return [];
      }
      const motivo = motivoDeInelegibilidade(
        canal,
        {
          excluidoEm: c.excluidoEm,
          telefone: c.telefone,
          identificadores: c.identificadores.map((i) => i.tipo),
          optOutMarketing: c.optOutMarketing,
          naoContatarPorWhatsapp: naoContatarPorWhatsapp(c),
        },
        {
          cliente: clientes.has(id),
          negocioAberto: comNegocio.has(id),
          iaAtende: iaAtende.has(id),
          conversaComPessoa: comPessoa.has(id),
          conversaAguardando: aguardando.has(id),
          prospectadoRecentemente: prospectados.has(id),
        },
      );
      return [{ id, nome: c.nome, telefone: c.telefone, motivo }];
    });
  }
}
