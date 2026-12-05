import { createHash } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { horarioDeTrabalhoDe } from '../atividades/agenda';
import {
  AgendaService,
  type BlocoOcupadoGoogle,
  type FonteDeOcupados,
  type OcupadosDoGoogle,
} from '../atividades/agenda.service';
import { inicioDoDia } from '../atividades/fuso-horario';
import { PrismaService } from '../prisma/prisma.service';
import { type EventoDoGoogle, listarEventos } from './cliente-google';
import { ConexaoAgendaGoogleService } from './conexao-agenda-google.service';

/** Cache curto por pessoa e período (R6.13). */
export const VALIDADE_DO_CACHE_MS = 5 * 60_000;
const MAXIMO_NO_CACHE = 500;
/** Quantas agendas consultar ao mesmo tempo. */
const EM_PARALELO = 4;

/** Tipos de evento que não ocupam o horário. */
const TIPOS_LIVRES = new Set(['workingLocation', 'birthday']);

/**
 * Os horários ocupados de um evento do Google, ou `null` se ele não ocupa (R6.13): cancelado,
 * criado pelo CRM (já é atividade), "Disponível" (`transparent`), recusado pela pessoa, local de
 * trabalho/aniversário. Dia inteiro ocupa, salvo quando marcado "Disponível" (o padrão omitido é `opaque`).
 */
export function blocoDoEvento(
  evento: EventoDoGoogle,
  usuarioId: string,
  fuso: string,
): BlocoOcupadoGoogle | null {
  if (
    evento.status === 'cancelled' ||
    evento.crmAtividadeId !== null ||
    evento.transparency === 'transparent' ||
    evento.recusado ||
    (evento.eventType !== null && TIPOS_LIVRES.has(evento.eventType)) ||
    !evento.inicio ||
    !evento.fim
  ) {
    return null;
  }
  const id = `google:${createHash('sha256').update(`${usuarioId}:${evento.id}`).digest('hex').slice(0, 20)}`;
  if (evento.inicio.date || evento.fim.date) {
    // Sem `transparency` o Google quer dizer "opaque" (o padrão é omitido): só "Disponível" não ocupa.
    if (!evento.inicio.date || !evento.fim.date) {
      return null;
    }
    const [a1, m1, d1] = evento.inicio.date.split('-').map(Number);
    const [a2, m2, d2] = evento.fim.date.split('-').map(Number);
    return {
      id,
      usuarioId,
      inicioEm: inicioDoDia(a1, m1, d1, fuso),
      fimEm: inicioDoDia(a2, m2, d2, fuso),
      diaInteiro: true,
      titulo: evento.summary,
    };
  }
  const inicioEm = new Date(evento.inicio.dateTime as string);
  const fimEm = new Date(evento.fim.dateTime as string);
  if (
    Number.isNaN(inicioEm.getTime()) ||
    Number.isNaN(fimEm.getTime()) ||
    fimEm.getTime() <= inicioEm.getTime()
  ) {
    return null;
  }
  return {
    id,
    usuarioId,
    inicioEm,
    fimEm,
    diaInteiro: false,
    titulo: evento.summary,
  };
}

interface Guardado {
  readonly em: number;
  readonly blocos: BlocoOcupadoGoogle[];
}

/**
 * Google → CRM (G11, R6.13): só os horários ocupados das pessoas com a agenda conectada entram na
 * Agenda dos times e na checagem de conflitos (pela `events.list` da agenda principal; o escopo
 * `calendar.events` não dá acesso ao `freeBusy`). Os eventos não viram atividades. Erro do Google
 * nunca derruba a agenda: a pessoa fica sem os ocupados e a resposta diz `googleIndisponivel`.
 */
@Injectable()
export class OcupadosGoogleService implements OnModuleInit, FonteDeOcupados {
  private readonly cache = new Map<string, Guardado>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly conexoes: ConexaoAgendaGoogleService,
    private readonly agenda: AgendaService,
  ) {}

  onModuleInit(): void {
    this.agenda.registrarFonteDeOcupados(this);
    this.conexoes.aoMudar((usuarioId) => this.esquecer(usuarioId));
  }

  /** Esquece o que está guardado da pessoa (conectou, desconectou, caiu). */
  esquecer(usuarioId: string): void {
    for (const chave of this.cache.keys()) {
      if (chave.startsWith(`${usuarioId}|`)) this.cache.delete(chave);
    }
  }

  limparCache(): void {
    this.cache.clear();
  }

  estados(usuarioIds: readonly string[]) {
    return this.conexoes.estados(usuarioIds);
  }

  async ocupados(
    usuarioIds: readonly string[],
    de: Date,
    ate: Date,
  ): Promise<OcupadosDoGoogle> {
    const estados = await this.conexoes.estados(usuarioIds);
    const conectados = usuarioIds.filter(
      (id) => estados.get(id) === 'CONECTADA',
    );
    if (conectados.length === 0) {
      return { blocos: [], indisponivel: false };
    }
    const pessoas = await this.prisma.usuario.findMany({
      where: { id: { in: conectados } },
      select: { id: true, horarioDeTrabalho: true },
    });
    const fusoDe = new Map(
      pessoas.map((p) => [
        p.id,
        horarioDeTrabalhoDe(p.horarioDeTrabalho).fusoHorario,
      ]),
    );
    const blocos: BlocoOcupadoGoogle[] = [];
    let indisponivel = false;
    for (let i = 0; i < conectados.length; i += EM_PARALELO) {
      const lote = conectados.slice(i, i + EM_PARALELO);
      const resultados = await Promise.all(
        lote.map((usuarioId) =>
          this.daPessoa(
            usuarioId,
            fusoDe.get(usuarioId) ?? 'America/Sao_Paulo',
            de,
            ate,
          ),
        ),
      );
      for (const resultado of resultados) {
        if (resultado === null) indisponivel = true;
        else blocos.push(...resultado);
      }
    }
    blocos.sort(
      (a, b) =>
        a.inicioEm.getTime() - b.inicioEm.getTime() ||
        a.usuarioId.localeCompare(b.usuarioId),
    );
    return { blocos, indisponivel };
  }

  /** Os ocupados de uma pessoa (com cache), ou `null` se o Google falhou. */
  private async daPessoa(
    usuarioId: string,
    fuso: string,
    de: Date,
    ate: Date,
  ): Promise<BlocoOcupadoGoogle[] | null> {
    const chave = `${usuarioId}|${de.toISOString()}|${ate.toISOString()}`;
    const agora = Date.now();
    const guardado = this.cache.get(chave);
    if (guardado && agora - guardado.em < VALIDADE_DO_CACHE_MS) {
      return guardado.blocos;
    }
    try {
      const eventos = await this.conexoes.comAcesso(usuarioId, (acesso) =>
        listarEventos(
          this.conexoes.bases(),
          this.conexoes.buscar(),
          acesso,
          de,
          ate,
        ),
      );
      const blocos = eventos
        .map((evento) => blocoDoEvento(evento, usuarioId, fuso))
        .filter((bloco): bloco is BlocoOcupadoGoogle => bloco !== null)
        .filter(
          (bloco) =>
            bloco.inicioEm.getTime() < ate.getTime() &&
            bloco.fimEm.getTime() > de.getTime(),
        );
      this.guardar(chave, { em: agora, blocos });
      return blocos;
    } catch {
      return null;
    }
  }

  private guardar(chave: string, valor: Guardado): void {
    if (this.cache.size >= MAXIMO_NO_CACHE) {
      const agora = Date.now();
      for (const [k, v] of this.cache) {
        if (agora - v.em >= VALIDADE_DO_CACHE_MS) this.cache.delete(k);
      }
      if (this.cache.size >= MAXIMO_NO_CACHE) {
        const primeira = this.cache.keys().next().value;
        if (primeira !== undefined) this.cache.delete(primeira);
      }
    }
    this.cache.set(chave, valor);
  }
}
