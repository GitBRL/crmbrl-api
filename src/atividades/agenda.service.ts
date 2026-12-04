import { Injectable } from '@nestjs/common';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { nomeDoSetor, type Area } from '../comum/dominio/setores';
import { executarComoSistemaNoBanco } from '../comum/contexto/contexto-requisicao';
import { DadosInvalidosException } from '../comum/erros/excecoes';
import {
  type ProblemaDeCampo,
  resumirProblemas,
} from '../comum/validacao/validacao';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { filtroDeVisibilidade as visibilidadeDeUsuarios } from '../usuarios/dominio/visibilidade';
import {
  blocoDaAtividade,
  conflitosEntre,
  DURACAO_DO_BLOCO_MS,
  horarioDeTrabalhoDe,
  problemaDoPeriodo,
} from './agenda';
import type {
  AgendaDto,
  ConflitoDto,
  FiltroAgendaDto,
  FiltroConflitosDto,
  ItemDaAgendaDto,
} from './dto/agenda.dto';
import { lerDataHora } from './dto/transformacoes';
import { filtroDeVisibilidade, podeVerAtividade } from './regras-atividades';

const TITULO_OCULTO = 'Horário ocupado';

function lancar(problemas: ProblemaDeCampo[]): never {
  throw new DadosInvalidosException(resumirProblemas(problemas), {
    campos: problemas,
  });
}

/**
 * Agenda dos times (R6.8–R6.10): leitura por período, pessoas visíveis e
 * conflito de reuniões. Só lê: criar e mover atividades segue pelo serviço de
 * atividades.
 */
@Injectable()
export class AgendaService {
  constructor(private readonly prisma: PrismaService) {}

  /** R6.8, R6.9 — as pessoas que quem pede vê e as atividades delas no período. */
  async agenda(
    usuario: UsuarioAutenticado,
    filtro: FiltroAgendaDto,
  ): Promise<AgendaDto> {
    const de = lerDataHora(filtro.de) as Date;
    const ate = lerDataHora(filtro.ate) as Date;
    const problema = problemaDoPeriodo(de, ate);
    if (problema) {
      lancar([{ campo: 'ate', mensagens: [problema] }]);
    }

    const condicoesDePessoas: Prisma.UsuarioWhereInput[] = [
      visibilidadeDeUsuarios(usuario),
      { ativo: true },
    ];
    if (filtro.usuarioIds && filtro.usuarioIds.length > 0) {
      condicoesDePessoas.push({ id: { in: filtro.usuarioIds } });
    }
    if (filtro.setorId) {
      condicoesDePessoas.push({ area: filtro.setorId });
    }
    const pessoas = await this.prisma.usuario.findMany({
      where: { AND: condicoesDePessoas },
      select: {
        id: true,
        nome: true,
        area: true,
        avatarUrl: true,
        horarioDeTrabalho: true,
      },
      orderBy: [{ nome: 'asc' }, { id: 'asc' }],
    });

    const tipos = (filtro.tipos ?? []).filter((tipo) => tipo !== 'NOTA');
    const umTipoNaoNota = !filtro.tipos || tipos.length > 0;
    const atividades =
      pessoas.length === 0 || !umTipoNaoNota
        ? []
        : await this.prisma.atividade.findMany({
            where: {
              AND: [
                filtroDeVisibilidade(usuario),
                { responsavelId: { in: pessoas.map((p) => p.id) } },
                { status: { in: ['PENDENTE', 'CONCLUIDA'] } },
                tipos.length > 0
                  ? { tipo: { in: tipos } }
                  : { tipo: { not: 'NOTA' } },
                {
                  OR: [
                    {
                      tipo: 'REUNIAO',
                      inicioEm: { lt: ate },
                      fimEm: { gte: de },
                    },
                    {
                      tipo: { notIn: ['REUNIAO', 'NOTA'] },
                      venceEm: {
                        gt: new Date(de.getTime() - DURACAO_DO_BLOCO_MS),
                        lt: ate,
                      },
                    },
                  ],
                },
              ],
            },
            select: {
              id: true,
              tipo: true,
              titulo: true,
              status: true,
              venceEm: true,
              inicioEm: true,
              fimEm: true,
              responsavelId: true,
              contato: { select: { id: true, nome: true } },
              negocio: { select: { id: true, titulo: true } },
            },
            orderBy: [{ venceEm: 'asc' }, { id: 'asc' }],
          });

    const itens: ItemDaAgendaDto[] = [];
    for (const atividade of atividades) {
      const bloco = blocoDaAtividade(atividade);
      if (!bloco) continue;
      itens.push({
        id: atividade.id,
        tipo: atividade.tipo,
        titulo: atividade.titulo,
        status: atividade.status,
        inicioEm: bloco.inicioEm.toISOString(),
        fimEm: bloco.fimEm.toISOString(),
        responsavelId: atividade.responsavelId,
        contato: atividade.contato,
        negocio: atividade.negocio,
      });
    }
    return {
      usuarios: pessoas.map((pessoa) => {
        const setor = (pessoa.area as Area | null) ?? null;
        return {
          id: pessoa.id,
          nome: pessoa.nome,
          setor,
          nomeSetor: setor ? nomeDoSetor(setor) : null,
          avatarUrl: pessoa.avatarUrl,
          horarioDeTrabalho: horarioDeTrabalhoDe(
            pessoa.horarioDeTrabalho,
          ) as unknown as Record<string, unknown>,
        };
      }),
      itens,
    };
  }

  /** R6.9 — pré-checagem de conflito (`GET /atividades/conflitos`). */
  async conflitos(
    usuario: UsuarioAutenticado,
    filtro: FiltroConflitosDto,
  ): Promise<{ conflitos: ConflitoDto[] }> {
    const inicioEm = lerDataHora(filtro.inicioEm) as Date;
    const fimEm = lerDataHora(filtro.fimEm) as Date;
    if (fimEm.getTime() < inicioEm.getTime()) {
      lancar([
        {
          campo: 'fimEm',
          mensagens: ['deve ser igual ou posterior ao início'],
        },
      ]);
    }
    return {
      conflitos: await this.conflitosDaReuniao(usuario, {
        responsavelId: filtro.responsavelId,
        inicioEm,
        fimEm,
        ignorarId: filtro.ignorarId,
      }),
    };
  }

  /**
   * R6.9 — as outras reuniões pendentes do responsável que se sobrepõem ao
   * intervalo. Quem pede só vê o título das que a R6.4 deixa ver; das demais, só
   * o horário ocupado.
   */
  async conflitosDaReuniao(
    usuario: UsuarioAutenticado,
    pedido: {
      responsavelId: string;
      inicioEm: Date;
      fimEm: Date;
      ignorarId?: string;
    },
  ): Promise<ConflitoDto[]> {
    // R35.2: o conflito precisa enxergar também a reunião que quem pede não vê (RLS); ela volta mascarada.
    const candidatas = await executarComoSistemaNoBanco(() =>
      this.prisma.atividade.findMany({
        where: {
          tipo: 'REUNIAO',
          status: 'PENDENTE',
          responsavelId: pedido.responsavelId,
          inicioEm: { lt: pedido.fimEm },
          fimEm: { gt: pedido.inicioEm },
          ...(pedido.ignorarId ? { id: { not: pedido.ignorarId } } : {}),
        },
        select: {
          id: true,
          titulo: true,
          inicioEm: true,
          fimEm: true,
          responsavelId: true,
          criadoPorId: true,
          responsavel: { select: { liderId: true } },
        },
        orderBy: [{ inicioEm: 'asc' }, { id: 'asc' }],
      }),
    );
    const blocos = candidatas.flatMap((atividade) =>
      atividade.inicioEm && atividade.fimEm
        ? [
            {
              ...atividade,
              inicioEm: atividade.inicioEm,
              fimEm: atividade.fimEm,
            },
          ]
        : [],
    );
    return conflitosEntre(pedido, blocos).map((reuniao) => ({
      id: reuniao.id,
      titulo: podeVerAtividade(usuario, {
        responsavelId: reuniao.responsavelId,
        criadoPorId: reuniao.criadoPorId,
        liderDoResponsavelId: reuniao.responsavel.liderId,
      })
        ? reuniao.titulo
        : TITULO_OCULTO,
      inicioEm: reuniao.inicioEm.toISOString(),
      fimEm: reuniao.fimEm.toISOString(),
    }));
  }
}
