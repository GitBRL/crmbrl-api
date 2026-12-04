import { Injectable } from '@nestjs/common';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { DadosInvalidosException, ErroApi } from '../comum/erros/excecoes';
import type { ProblemaDeCampo } from '../comum/validacao/validacao';
import type { SdrArtigo, SdrCriterio } from '../generated/prisma/client';
import { PrismaService, type Tx } from '../prisma/prisma.service';
import { travarChave } from '../prisma/travas';
import {
  type AtualizarCriterioSdrDto,
  AtualizarConfiguracaoSdrDto,
} from './dto/sdr.dto';
import {
  ConfiguracaoSdrService,
  criterioDe,
  geralDe,
} from './configuracao-sdr.service';
import {
  alteracoesDaConfiguracao,
  chaveDoTitulo,
  lerPacote,
  type PacoteSdr,
  type ResumoDeItens,
  type ResumoDoPacote,
} from './pacote-sdr';
import { normalizarChave } from './qualificacao';
import { REGRA_SDR } from './sdr.constantes';

/** Sinal interno: a prévia roda tudo e desfaz a transação. */
class PreviaConcluida extends Error {
  constructor(readonly resumo: ResumoDoPacote) {
    super('prévia');
  }
}

function itens(): ResumoDeItens {
  return { novos: [], atualizados: [], inativados: [], mantidos: 0 };
}

/**
 * Pacote do SDR com IA (R31.28): aplica configuração, artigos e critérios de
 * uma vez, tudo ou nada, reaproveitando as operações do `ConfiguracaoSdrService`.
 * A prévia executa as mesmas operações e desfaz a transação.
 */
@Injectable()
export class PacoteSdrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configuracao: ConfiguracaoSdrService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async previa(
    usuario: UsuarioAutenticado,
    corpo: unknown,
  ): Promise<ResumoDoPacote> {
    return this.executar(usuario, corpo, false);
  }

  async aplicar(
    usuario: UsuarioAutenticado,
    corpo: unknown,
  ): Promise<ResumoDoPacote> {
    return this.executar(usuario, corpo, true);
  }

  private async executar(
    usuario: UsuarioAutenticado,
    corpo: unknown,
    gravar: boolean,
  ): Promise<ResumoDoPacote> {
    const { pacote, avisos } = await lerPacote(corpo);
    await this.configuracao.garantir();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const resumo = await this.aplicarNaTx(tx, usuario, pacote, avisos);
        if (!gravar) {
          throw new PreviaConcluida(resumo);
        }
        return resumo;
      });
    } catch (erro) {
      if (erro instanceof PreviaConcluida) {
        return erro.resumo;
      }
      throw erro;
    }
  }

  private async aplicarNaTx(
    tx: Tx,
    usuario: UsuarioAutenticado,
    pacote: PacoteSdr,
    avisos: string[],
  ): Promise<ResumoDoPacote> {
    const resumo: ResumoDoPacote = {
      configuracao: { alteracoes: [] },
      artigos: itens(),
      criterios: itens(),
      avisos: [...avisos],
    };
    const config = await tx.sdrConfiguracao.findUniqueOrThrow({
      where: { chave: 'padrao' },
    });

    // Configuração
    if (Object.keys(pacote.configuracao).length > 0) {
      const antes = geralDe(config);
      const depois = await this.dentroDe('configuracao', () =>
        this.configuracao.atualizarNaTx(
          tx,
          usuario,
          Object.assign(new AtualizarConfiguracaoSdrDto(), pacote.configuracao),
        ),
      );
      resumo.configuracao.alteracoes = alteracoesDaConfiguracao(
        antes as unknown as Record<string, unknown>,
        geralDe(depois) as unknown as Record<string, unknown>,
      );
    }

    await this.aplicarArtigos(tx, usuario, pacote, resumo);
    await this.aplicarCriterios(tx, usuario, pacote, resumo);

    await this.auditoria.registrar(tx, {
      acao: 'sdr.pacote-aplicado',
      entidade: 'sdr_configuracao',
      entidadeId: config.id,
      resumo: `SDR: pacote aplicado — ${resumo.configuracao.alteracoes.length} campo(s) da configuração, artigos (${resumo.artigos.novos.length} novos, ${resumo.artigos.atualizados.length} atualizados, ${resumo.artigos.inativados.length} inativados) e critérios (${resumo.criterios.novos.length} novos, ${resumo.criterios.atualizados.length} atualizados, ${resumo.criterios.inativados.length} inativados)`,
      dados: {
        regra: REGRA_SDR,
        camposAlterados: resumo.configuracao.alteracoes.map((a) => a.campo),
        artigos: resumo.artigos,
        criterios: resumo.criterios,
        avisos: resumo.avisos.length,
        porUsuarioId: usuario.id,
      },
    });
    return resumo;
  }

  /** Erros de campo dos serviços (400/422) voltam como 400 com o caminho dentro do pacote. */
  private async dentroDe<T>(prefixo: string, f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (erro) {
      const campos = (erro as ErroApi).detalhes?.campos;
      if (erro instanceof ErroApi && Array.isArray(campos)) {
        const comCaminho = (campos as ProblemaDeCampo[]).map((c) => ({
          ...c,
          campo: `${prefixo}.${c.campo}`,
        }));
        const primeiro = comCaminho[0];
        throw new DadosInvalidosException(
          `Dados inválidos — ${primeiro.campo}: ${(primeiro.mensagens[0] ?? '').replace(/\.$/, '')}${comCaminho.length > 1 ? ` (e mais ${comCaminho.length - 1} campo(s))` : ''}.`,
          { campos: comCaminho },
        );
      }
      throw erro;
    }
  }

  private async aplicarArtigos(
    tx: Tx,
    usuario: UsuarioAutenticado,
    pacote: PacoteSdr,
    resumo: ResumoDoPacote,
  ): Promise<void> {
    if (
      pacote.artigos.length === 0 &&
      pacote.artigosParaInativar.length === 0
    ) {
      resumo.artigos.mantidos = await tx.sdrArtigo.count({
        where: { excluidoEm: null },
      });
      return;
    }
    await travarChave(tx, 'sdr-artigos');
    const existentes = await tx.sdrArtigo.findMany({
      where: { excluidoEm: null },
      orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
    });
    const porTitulo = new Map<string, SdrArtigo>();
    for (const a of existentes) {
      const k = chaveDoTitulo(a.titulo);
      if (!porTitulo.has(k)) {
        porTitulo.set(k, a);
      }
    }
    for (const [i, dto] of pacote.artigos.entries()) {
      const atual = porTitulo.get(chaveDoTitulo(dto.titulo));
      if (!atual) {
        await this.dentroDe(`artigos[${i}]`, () =>
          this.configuracao.criarArtigoNaTx(tx, usuario, dto),
        );
        resumo.artigos.novos.push(dto.titulo);
        continue;
      }
      const depois = await this.dentroDe(`artigos[${i}]`, () =>
        this.configuracao.atualizarArtigoNaTx(tx, usuario, atual.id, {
          titulo: dto.titulo,
          conteudo: dto.conteudo,
          ativo: dto.ativo ?? true,
          ordem: dto.ordem ?? atual.ordem,
        }),
      );
      if (
        depois.titulo !== atual.titulo ||
        depois.conteudo !== atual.conteudo ||
        depois.ativo !== atual.ativo ||
        depois.ordem !== atual.ordem
      ) {
        resumo.artigos.atualizados.push(dto.titulo);
      }
    }
    for (const [i, titulo] of pacote.artigosParaInativar.entries()) {
      const atual = porTitulo.get(chaveDoTitulo(titulo));
      if (!atual) {
        resumo.avisos.push(
          `artigosParaInativar[${i}]: não há artigo "${titulo}"; ignorado.`,
        );
        continue;
      }
      if (atual.ativo) {
        await this.configuracao.atualizarArtigoNaTx(tx, usuario, atual.id, {
          ativo: false,
        });
        resumo.artigos.inativados.push(atual.titulo);
      }
    }
    // Mantidos = artigos existentes que o pacote não mexeu em nada.
    resumo.artigos.mantidos =
      existentes.length -
      resumo.artigos.atualizados.length -
      resumo.artigos.inativados.length;
  }

  private async aplicarCriterios(
    tx: Tx,
    usuario: UsuarioAutenticado,
    pacote: PacoteSdr,
    resumo: ResumoDoPacote,
  ): Promise<void> {
    if (
      pacote.criterios.length === 0 &&
      pacote.criteriosParaInativar.length === 0
    ) {
      resumo.criterios.mantidos = await tx.sdrCriterio.count({
        where: { excluidoEm: null },
      });
      return;
    }
    await travarChave(tx, 'sdr-criterios');
    const existentes = await tx.sdrCriterio.findMany({
      where: { excluidoEm: null },
      orderBy: [{ ordem: 'asc' }, { rotulo: 'asc' }, { id: 'asc' }],
    });
    const porChave = new Map<string, SdrCriterio>(
      existentes.map((c) => [c.chave, c]),
    );
    // Ordem final: a do pacote (empates pela posição na lista), depois os demais como estavam.
    const doPacote = pacote.criterios
      .map((dto, i) => ({ dto, i }))
      .sort((a, b) => (a.dto.ordem ?? a.i) - (b.dto.ordem ?? b.i) || a.i - b.i);
    const posicao = new Map(doPacote.map((x, p) => [x.i, p]));
    const chavesDoPacote = new Set(
      pacote.criterios.map((c) => normalizarChave(c.chave)),
    );

    for (const [i, dto] of pacote.criterios.entries()) {
      const chave = normalizarChave(dto.chave);
      const ordem = posicao.get(i) ?? i;
      const atual = porChave.get(chave);
      if (!atual) {
        await this.dentroDe(`criterios[${i}]`, () =>
          this.configuracao.criarCriterioNaTx(tx, usuario, { ...dto, ordem }),
        );
        resumo.criterios.novos.push(chave);
        continue;
      }
      const alteracao: AtualizarCriterioSdrDto = {
        rotulo: dto.rotulo,
        instrucao: dto.instrucao,
        tipo: dto.tipo ?? 'TEXTO',
        opcoes: dto.opcoes ?? [],
        alvo: dto.alvo ?? 'NENHUM',
        campo: dto.campo ?? null,
        peso: dto.peso ?? 10,
        obrigatorio: dto.obrigatorio ?? false,
        ordem,
        ativo: dto.ativo ?? true,
      };
      const depois = await this.dentroDe(`criterios[${i}]`, () =>
        this.configuracao.atualizarCriterioNaTx(
          tx,
          usuario,
          atual.id,
          alteracao,
        ),
      );
      if (
        JSON.stringify(criterioDe(depois)) !== JSON.stringify(criterioDe(atual))
      ) {
        resumo.criterios.atualizados.push(chave);
      }
    }
    for (const [i, bruta] of pacote.criteriosParaInativar.entries()) {
      const atual = porChave.get(bruta);
      if (!atual) {
        resumo.avisos.push(
          `criteriosDoModeloParaInativar[${i}]: não há critério "${bruta}"; ignorado.`,
        );
        continue;
      }
      if (atual.ativo) {
        await this.configuracao.atualizarCriterioNaTx(tx, usuario, atual.id, {
          ativo: false,
        });
        resumo.criterios.inativados.push(atual.chave);
      }
    }
    // Os demais seguem depois dos do pacote, na ordem em que estavam.
    let proxima = pacote.criterios.length;
    for (const c of existentes) {
      if (chavesDoPacote.has(c.chave)) {
        continue;
      }
      if (c.ordem !== proxima) {
        await tx.sdrCriterio.update({
          where: { id: c.id },
          data: { ordem: proxima },
        });
      }
      proxima++;
    }
    resumo.criterios.mantidos =
      existentes.length -
      resumo.criterios.atualizados.length -
      resumo.criterios.inativados.length;
  }
}
