import { Injectable, Logger } from '@nestjs/common';
import { toDataURL } from 'qrcode';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../../auth/usuario-autenticado';
import { SALAS_DE_QUEM_GERENCIA_CANAIS } from '../../canais/whatsapp/eventos-whatsapp.service';
import { lerConfiguracao } from '../../canais/whatsapp/protecoes';
import { executarComoAtor } from '../../comum/contexto/contexto-requisicao';
import {
  NaoEncontradoException,
  ServicoIndisponivelException,
} from '../../comum/erros/excecoes';
import type {
  EstadoAparelhoLigacoes,
  Prisma,
  WhatsappNumero,
} from '../../generated/prisma/client';
import { PrismaService, type Tx } from '../../prisma/prisma.service';
import { salas } from '../../tempo-real/catalogo';
import { TempoRealService } from '../../tempo-real/tempo-real.service';
import type { ContextoDaLigacao } from '../contexto-da-ligacao';
import { registrarChaveDeDedupe } from '../contexto-da-ligacao';
import { type LigacaoCompleta } from '../ligacao-dto';
import { LigacoesRecebidasService } from '../ligacoes-recebidas.service';
import { LigacoesService } from '../ligacoes.service';
import type { EventoDaLigacao } from '../maquina-de-estados';
import { ClienteLigacoesWa, ErroLigacoesWa } from './cliente-ligacoes-wa';
import type {
  EstadoDoAparelho,
  EventoLigacoesWa,
  FimLigacoesWa,
} from './contrato-ligacoes-wa';
import { REGRA_NAO_OFICIAL } from './regra';

/** Estado das ligações de um número para a tela (`/whatsapp/numeros/:id/ligacoes`). */
export interface EstadoLigacoesDoNumero {
  numeroId: string;
  canalId: string;
  ativas: boolean;
  estado: EstadoAparelhoLigacoes;
  qr: string | null;
  qrExpiraEm: string | null;
  telefone: string | null;
  conectadoEm: string | null;
  motivo: string | null;
}

const ATOR_DO_SERVICO = {
  tipoAtor: 'SISTEMA' as const,
  descricao: 'WhatsApp (ligações)',
  bancoComoSistema: true,
};

/**
 * Ligações de voz pelo WhatsApp não oficial (G14, R13.31), independentes do motor:
 *
 * - a opção "Fazer e atender ligações pelo CRM" do número (Admin): parear o aparelho de ligações
 *   (QR), estado e desligar;
 * - os eventos do serviço `ligacoes-wa` (`POST /interno/ligacoes-wa/eventos`), idempotentes por
 *   (idChamada, tipo) com a mesma chave de dedupe dos webhooks de ligação, aplicados pela máquina de
 *   estados de R29 (as linhas ficam em `ligacoes`, como as demais).
 */
@Injectable()
export class LigacoesNaoOficiaisService {
  private readonly logger = new Logger('LigacoesWa');

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly tempoReal: TempoRealService,
    private readonly cliente: ClienteLigacoesWa,
    private readonly nucleo: LigacoesService,
    private readonly recebidas: LigacoesRecebidasService,
  ) {}

  // -------------------------------------------------------------------------
  // Aparelho de ligações do número (Admin)
  // -------------------------------------------------------------------------

  private async numero(numeroId: string): Promise<WhatsappNumero> {
    const numero = await this.prisma.whatsappNumero.findUnique({
      where: { id: numeroId },
    });
    if (!numero) {
      throw new NaoEncontradoException('Número de WhatsApp não encontrado.');
    }
    return numero;
  }

  /** Estado atual; com o serviço no ar, confere com ele (o serviço pode ter reiniciado) e traz o QR. */
  async estado(numeroId: string): Promise<EstadoLigacoesDoNumero> {
    let numero = await this.numero(numeroId);
    const ativas = lerConfiguracao(numero.configuracao).ligacoesAtivas;
    let doServico: EstadoDoAparelho | null = null;
    if (ativas) {
      try {
        doServico = await this.cliente.estado(numeroId);
      } catch {
        doServico = null;
      }
      if (doServico && doServico.estado !== numero.ligacoesEstado) {
        numero = await this.gravarEstado(numero, doServico);
      }
    }
    return this.paraDto(numero, doServico);
  }

  async parear(
    usuario: UsuarioAutenticado,
    numeroId: string,
  ): Promise<EstadoLigacoesDoNumero> {
    const numero = await this.numero(numeroId);
    const config = lerConfiguracao(numero.configuracao);
    if (!config.ligacoesAtivas) {
      await this.prisma.$transaction(async (tx) => {
        await tx.whatsappNumero.update({
          where: { id: numeroId },
          data: {
            configuracao: {
              ...objetoDe(numero.configuracao),
              ligacoesAtivas: true,
            } as Prisma.InputJsonObject,
          },
        });
        await this.auditoria.registrar(tx, {
          acao: 'whatsapp.ligacoes_ativadas',
          entidade: 'whatsapp_numero',
          entidadeId: numeroId,
          resumo: `${usuario.nome} ligou "Fazer e atender ligações pelo CRM" no número "${numero.nome}"`,
          dados: { canalId: numero.canalId, regra: REGRA_NAO_OFICIAL },
        });
      });
    }
    let doServico: EstadoDoAparelho;
    try {
      doServico = await this.cliente.parear(numeroId, numero.telefone);
    } catch (erro) {
      throw indisponivel(erro);
    }
    const atualizado = await this.gravarEstado(
      await this.numero(numeroId),
      doServico,
    );
    const dto = await this.paraDto(atualizado, doServico);
    this.emitir(dto);
    return dto;
  }

  async desativar(
    usuario: UsuarioAutenticado,
    numeroId: string,
  ): Promise<EstadoLigacoesDoNumero> {
    const numero = await this.numero(numeroId);
    try {
      await this.cliente.remover(numeroId);
    } catch (erro) {
      // Desligar vale mesmo com o serviço fora do ar: ao voltar, os eventos de um número sem a opção são ignorados.
      this.logger.warn(
        `Serviço de ligações não removeu a sessão do número ${numeroId}: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
    }
    const atualizado = await this.prisma.$transaction(async (tx) => {
      const salvo = await tx.whatsappNumero.update({
        where: { id: numeroId },
        data: {
          configuracao: {
            ...objetoDe(numero.configuracao),
            ligacoesAtivas: false,
          } as Prisma.InputJsonObject,
          ligacoesEstado: 'DESCONECTADO',
          ligacoesTelefone: null,
          ligacoesConectadoEm: null,
          ligacoesMotivo: null,
        },
      });
      await this.auditoria.registrar(tx, {
        acao: 'whatsapp.ligacoes_desativadas',
        entidade: 'whatsapp_numero',
        entidadeId: numeroId,
        resumo: `${usuario.nome} desligou "Fazer e atender ligações pelo CRM" no número "${numero.nome}"`,
        dados: { canalId: numero.canalId, regra: REGRA_NAO_OFICIAL },
      });
      return salvo;
    });
    const dto = await this.paraDto(atualizado, null);
    this.emitir(dto);
    return dto;
  }

  private async gravarEstado(
    numero: WhatsappNumero,
    e: {
      estado: EstadoAparelhoLigacoes;
      telefone?: string | null;
      motivo?: string | null;
    },
    desvinculado = false,
  ): Promise<WhatsappNumero> {
    const ativas = lerConfiguracao(numero.configuracao).ligacoesAtivas;
    const estado: EstadoAparelhoLigacoes = ativas ? e.estado : 'DESCONECTADO';
    return this.prisma.whatsappNumero.update({
      where: { id: numero.id },
      data: {
        ligacoesEstado: estado,
        ligacoesMotivo: estado === 'CONECTADO' ? null : (e.motivo ?? null),
        ...(e.telefone ? { ligacoesTelefone: e.telefone } : {}),
        ...(desvinculado ? { ligacoesTelefone: null } : {}),
        ...(estado === 'CONECTADO' && numero.ligacoesEstado !== 'CONECTADO'
          ? { ligacoesConectadoEm: new Date() }
          : {}),
        ...(estado !== 'CONECTADO' ? { ligacoesConectadoEm: null } : {}),
      },
    });
  }

  private async paraDto(
    numero: WhatsappNumero,
    doServico: EstadoDoAparelho | null,
  ): Promise<EstadoLigacoesDoNumero> {
    const qrTexto =
      numero.ligacoesEstado === 'PAREANDO' ? (doServico?.qr ?? null) : null;
    return {
      numeroId: numero.id,
      canalId: numero.canalId,
      ativas: lerConfiguracao(numero.configuracao).ligacoesAtivas,
      estado: numero.ligacoesEstado,
      qr: qrTexto ? await toDataURL(qrTexto, { margin: 1, width: 320 }) : null,
      qrExpiraEm: qrTexto ? (doServico?.qrExpiraEm ?? null) : null,
      telefone: numero.ligacoesTelefone,
      conectadoEm: numero.ligacoesConectadoEm?.toISOString() ?? null,
      motivo: numero.ligacoesMotivo,
    };
  }

  private emitir(dto: EstadoLigacoesDoNumero): void {
    this.tempoReal.emitir(SALAS_DE_QUEM_GERENCIA_CANAIS, 'whatsapp.ligacoes', {
      numeroId: dto.numeroId,
      canalId: dto.canalId,
      ativas: dto.ativas,
      estado: dto.estado,
      qr: dto.qr,
      qrExpiraEm: dto.qrExpiraEm,
      telefone: dto.telefone,
      motivo: dto.motivo,
    });
  }

  // -------------------------------------------------------------------------
  // Eventos do serviço
  // -------------------------------------------------------------------------

  /** Aplica um evento do serviço. Número desconhecido ou ligação desconhecida: ignorado (200). */
  async processar(evento: EventoLigacoesWa): Promise<{ aplicado: boolean }> {
    return executarComoAtor(ATOR_DO_SERVICO, async () => {
      const numero = await this.prisma.whatsappNumero.findUnique({
        where: { id: evento.numeroId },
      });
      if (!numero) {
        this.logger.warn(
          `Evento ${evento.tipo} de número desconhecido (${evento.numeroId}): ignorado.`,
        );
        return { aplicado: false };
      }
      if (evento.tipo === 'pareamento') {
        await this.aoPareamento(numero, evento.dados ?? {});
        return { aplicado: true };
      }
      if (!evento.idChamada) {
        return { aplicado: false };
      }
      const idChamada = evento.idChamada;
      return this.nucleo.executar(async (tx, ctx) => {
        if (
          !(await registrarChaveDeDedupe(
            tx,
            `ligacoes-wa:${numero.id}:${idChamada}:${evento.tipo}`,
          ))
        ) {
          return { aplicado: false };
        }
        const aplicado = await this.aplicar(tx, ctx, numero, evento, idChamada);
        return { aplicado };
      });
    });
  }

  private async aoPareamento(
    numero: WhatsappNumero,
    dados: Record<string, unknown>,
  ): Promise<void> {
    const estado = (
      ['DESCONECTADO', 'PAREANDO', 'CONECTADO'].includes(String(dados.estado))
        ? dados.estado
        : 'DESCONECTADO'
    ) as EstadoAparelhoLigacoes;
    const atualizado = await this.gravarEstado(
      numero,
      {
        estado,
        telefone: texto(dados.telefone),
        motivo: texto(dados.motivo),
      },
      dados.desvinculado === true,
    );
    const qr = texto(dados.qr);
    const dto = await this.paraDto(
      atualizado,
      qr
        ? {
            numeroId: numero.id,
            estado,
            qr,
            qrExpiraEm: texto(dados.qrExpiraEm),
          }
        : null,
    );
    this.emitir(dto);
  }

  private async acharLigacao(
    tx: Tx,
    numero: WhatsappNumero,
    idChamada: string,
    ligacaoId: string | undefined,
  ): Promise<LigacaoCompleta | null> {
    const pelaChamada = await tx.ligacao.findUnique({
      where: {
        canalId_idMeta: { canalId: numero.canalId, idMeta: idChamada },
      },
      select: { id: true },
    });
    const id =
      pelaChamada?.id ??
      (ligacaoId && UUID.test(ligacaoId)
        ? (
            await tx.ligacao.findFirst({
              where: {
                id: ligacaoId,
                canalId: numero.canalId,
                provedor: 'WHATSAPP_NAO_OFICIAL',
              },
              select: { id: true },
            })
          )?.id
        : undefined);
    if (!id) {
      return null;
    }
    if (!pelaChamada) {
      // A feita: o evento chegou antes de o `POST /ligacoes` gravar o id da chamada.
      await tx.ligacao.updateMany({
        where: { id, idMeta: null },
        data: { idMeta: idChamada },
      });
    }
    return this.nucleo.carregar(tx, id);
  }

  private async aplicar(
    tx: Tx,
    ctx: ContextoDaLigacao,
    numero: WhatsappNumero,
    evento: EventoLigacoesWa,
    idChamada: string,
  ): Promise<boolean> {
    const dados = evento.dados ?? {};
    if (evento.tipo === 'ligacao.recebida') {
      if (!lerConfiguracao(numero.configuracao).ligacoesAtivas) {
        this.logger.warn(
          `Ligação ${idChamada} recebida num número sem "ligações pelo CRM": ignorada.`,
        );
        return false;
      }
      const telefone = (texto(dados.telefone) ?? '').replace(/\D/g, '');
      if (telefone.length < 8) {
        this.logger.warn(`Ligação ${idChamada} sem telefone: ignorada.`);
        return false;
      }
      const canal = await tx.canal.findUnique({
        where: { id: numero.canalId },
      });
      if (!canal) {
        return false;
      }
      const ocorridaEm =
        data(dados.ocorridaEm) ?? data(evento.em) ?? new Date();
      await this.recebidas.receberNaoOficial(tx, ctx, canal, {
        idChamada,
        telefone,
        nome: texto(dados.nome),
        ocorridaEm,
      });
      return true;
    }

    const ligacao = await this.acharLigacao(
      tx,
      numero,
      idChamada,
      evento.ligacaoId,
    );
    if (!ligacao) {
      this.logger.warn(
        `Evento ${evento.tipo} de ligação desconhecida (${idChamada}): ignorado.`,
      );
      return false;
    }
    switch (evento.tipo) {
      case 'ligacao.tocando_no_cliente':
        return (
          await this.nucleo.transicionar(tx, ctx, ligacao.id, {
            tipo: 'tocando_no_cliente',
          })
        ).aplicada;
      case 'ligacao.atendida':
        return this.aoAtender(tx, ctx, ligacao, texto(dados.por));
      case 'ligacao.encerrada':
        return (
          await this.nucleo.transicionar(
            tx,
            ctx,
            ligacao.id,
            eventoDeFim(ligacao, dados),
            {
              duracaoSegundos:
                typeof dados.duracaoSegundos === 'number' &&
                dados.atendida === true
                  ? Math.max(0, Math.round(dados.duracaoSegundos))
                  : undefined,
            },
          )
        ).aplicada;
      case 'ligacao.falha_midia':
        await tx.ligacao.update({
          where: { id: ligacao.id },
          data: {
            erroMensagem:
              `Falha no áudio: ${texto(dados.erro) ?? 'sem detalhe'}`.slice(
                0,
                500,
              ),
          },
        });
        return true;
      default:
        return false;
    }
  }

  private async aoAtender(
    tx: Tx,
    ctx: ContextoDaLigacao,
    ligacao: LigacaoCompleta,
    por: string | null,
  ): Promise<boolean> {
    if (ligacao.direcao === 'FEITA') {
      return (
        await this.nucleo.transicionar(tx, ctx, ligacao.id, {
          tipo: 'cliente_atendeu',
        })
      ).aplicada;
    }
    if (por === 'celular') {
      const r = await this.nucleo.transicionar(tx, ctx, ligacao.id, {
        tipo: 'atendida_no_celular',
      });
      if (r.aplicada) {
        for (const usuarioId of ligacao.tocouPara) {
          ctx.emitir(salas.usuario(usuarioId), 'ligacao.deixou_de_tocar', {
            ligacaoId: ligacao.id,
            motivo: 'atendida_no_celular',
          });
        }
        await this.nucleo.limparAvisosDeToque(
          tx,
          ctx,
          ligacao.id,
          ligacao.tocouPara,
        );
      }
      return r.aplicada;
    }
    // Atendida pelo CRM: o `POST /ligacoes/:id/atender` já pôs em andamento (aqui só se ele caiu no meio).
    if (!ligacao.atendenteId) {
      return false;
    }
    return (
      await this.nucleo.transicionar(tx, ctx, ligacao.id, {
        tipo: 'atendida_pelo_atendente',
      })
    ).aplicada;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O fim mandado pelo serviço vira um evento da máquina de estados (R29.1). */
export function eventoDeFim(
  ligacao: Pick<
    LigacaoCompleta,
    'direcao' | 'expiraEm' | 'encerramentoSolicitadoEm'
  >,
  dados: Record<string, unknown>,
): EventoDaLigacao {
  const motivo = texto(dados.motivo) as FimLigacoesWa | null;
  const atendida = dados.atendida === true;
  if (motivo === 'recusada_pelo_cliente' && ligacao.direcao === 'FEITA') {
    return { tipo: 'cliente_recusou' };
  }
  return {
    tipo: 'encerrada_pela_meta',
    atendida,
    falhou: motivo === 'falha',
    canceladaPorNos:
      motivo === 'encerrada_pelo_atendente' ||
      motivo === 'recusada_pelo_crm' ||
      ligacao.encerramentoSolicitadoEm !== null,
    toqueVencido:
      ligacao.direcao === 'RECEBIDA' &&
      !!ligacao.expiraEm &&
      ligacao.expiraEm.getTime() <= Date.now(),
    ...(motivo === 'falha'
      ? { motivoDaFalha: 'falha_no_whatsapp' as const }
      : {}),
    ...(motivo === 'recusada_no_celular'
      ? { motivoSemAtender: 'recusada_no_celular' as const }
      : {}),
  };
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

function data(valor: unknown): Date | null {
  if (typeof valor !== 'string') {
    return null;
  }
  const d = new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d;
}

function objetoDe(json: unknown): Record<string, unknown> {
  return json && typeof json === 'object' && !Array.isArray(json)
    ? (json as Record<string, unknown>)
    : {};
}

function indisponivel(erro: unknown): ServicoIndisponivelException {
  const doServico = erro instanceof ErroLigacoesWa ? erro : null;
  return new ServicoIndisponivelException(
    'O serviço de ligações do WhatsApp não está respondendo agora. Tente de novo em instantes.',
    {
      motivo: 'servico_ligacoes_indisponivel',
      ...(doServico?.codigo ? { codigo: doServico.codigo } : {}),
    },
  );
}
