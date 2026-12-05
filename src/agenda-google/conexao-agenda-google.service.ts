import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { PREFIXO_DAS_ROTAS, VERSAO_PADRAO_DA_API } from '../aplicacao';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import {
  type DadosDoEncerramentoGoogle,
  ESPERA_PARA_ENCERRAR_SEGUNDOS,
  FILA_ENCERRAR_AGENDA_GOOGLE,
  pedirSincronizacaoGoogle,
  PRIORIDADE_DO_LOTE,
} from '../atividades/sincronizacao-google';
import {
  executarComoAtor,
  executarComoSistemaNoBanco,
} from '../comum/contexto/contexto-requisicao';
import { CriptografiaService } from '../comum/criptografia/criptografia.service';
import {
  NaoEncontradoException,
  RegraVioladaException,
} from '../comum/erros/excecoes';
import { AMBIENTE, type Ambiente } from '../config/ambiente';
import { FilaService, type Trabalho } from '../fila/fila.service';
import type {
  ConexaoAgendaGoogle,
  EstadoAgendaGoogle,
} from '../generated/prisma/client';
import { LogsTecnicosService } from '../logs/logs-tecnicos.service';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { TIPOS_NOTIFICACAO } from '../notificacoes/tipos-notificacao';
import { PrismaService } from '../prisma/prisma.service';
import {
  AppsDeLoginService,
  CAMINHO_DO_RETORNO_DO_GOOGLE,
  LINK_DA_AGENDA_GOOGLE,
} from '../webhooks/login/apps-de-login.service';
import {
  assinarState,
  lerState,
  novoNonce,
  VALIDADE_DO_STATE_MS,
} from '../webhooks/login/estado-do-login';
import {
  destinoDoRetorno,
  type ResultadoDoLogin,
} from '../webhooks/login/retorno-de-login';
import {
  type BasesDoGoogle,
  contaDoIdToken,
  contaPeloUserinfo,
  apagarEvento,
  ErroDoGoogle,
  ESCOPO_DA_AGENDA,
  renovarAcesso,
  revogar,
  trocarCodigo,
  urlDoDialogo,
} from './cliente-google';
import type {
  ConexaoDaAgendaDto,
  InicioDaConexaoGoogleDto,
  PessoaConectadaDto,
} from './agenda-google.dto';

const DOMINIO_DO_STATE = 'agenda-google-oauth-state';
/** O token que vence em menos que isso é renovado antes do uso. */
const FOLGA_DA_VALIDADE_MS = 60_000;
/** Ao conectar, as reuniões pendentes futuras da pessoa vão para a agenda (no máximo tantas). */
const REUNIOES_AO_CONECTAR = 200;
/** Quantas vezes o encerramento do desligamento espera as sincronizações pendentes (de minuto em minuto). */
const ESPERAS_DO_ENCERRAMENTO = 10;
/** Quem aparece na auditoria do que o CRM faz sozinho com a agenda (reconectar, desligamento). */
const ATOR_DO_GOOGLE = {
  tipoAtor: 'SISTEMA' as const,
  descricao: 'Agenda do Google',
  bancoComoSistema: true,
};

/**
 * A agenda do Google de cada pessoa (G11, R6.11): "Conectar a agenda do Google" (OAuth do próprio
 * usuário em outra janela, como os logins da H4), tokens cifrados (R10.3), renovação sozinha do
 * acesso e "reconectar" quando o Google recusa (`invalid_grant`, troca do app): estado RECONECTAR,
 * motivo e notificação à pessoa. Só a própria pessoa conecta e desconecta; o Admin vê quem conectou.
 */
@Injectable()
export class ConexaoAgendaGoogleService implements OnModuleInit {
  /** Quem mudou de conexão (para o cache dos ocupados). */
  private readonly ouvintes: ((usuarioId: string) => void)[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly cripto: CriptografiaService,
    private readonly auditoria: AuditoriaService,
    private readonly apps: AppsDeLoginService,
    private readonly notificacoes: NotificacoesService,
    private readonly logs: LogsTecnicosService,
    private readonly fila: FilaService,
    @Inject(AMBIENTE) private readonly ambiente: Ambiente,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.fila.trabalhar<DadosDoEncerramentoGoogle>(
      FILA_ENCERRAR_AGENDA_GOOGLE,
      (trabalho) => this.encerrarDeQuemSaiu(trabalho),
      { tentativas: 3, intervaloEntreTentativasSegundos: 60 },
    );
  }

  /**
   * Desligamento (R7.2, G11): depois que as reuniões encaminhadas saíram da agenda de quem saiu
   * (espera as sincronizações pendentes, no máximo algumas vezes), revoga o acesso no Google e apaga
   * a conexão. Se a pessoa foi reativada nesse meio-tempo, nada muda.
   */
  private async encerrarDeQuemSaiu(
    trabalho: Trabalho<DadosDoEncerramentoGoogle>,
  ): Promise<void> {
    const { usuarioId } = trabalho.dados;
    const esperas = trabalho.dados.esperas ?? 0;
    const pessoa = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { id: true, nome: true, ativo: true },
    });
    if (!pessoa || pessoa.ativo) return;
    const conexao = await this.prisma.conexaoAgendaGoogle.findUnique({
      where: { usuarioId },
    });
    if (!conexao) return;
    const pendentes = await this.prisma.atividade.count({
      where: { googleUsuarioId: usuarioId, googleSincronizacao: 'PENDENTE' },
    });
    if (pendentes > 0 && esperas < ESPERAS_DO_ENCERRAMENTO) {
      await this.fila.enviar<DadosDoEncerramentoGoogle>(
        FILA_ENCERRAR_AGENDA_GOOGLE,
        { usuarioId, esperas: esperas + 1 },
        { atrasoSegundos: ESPERA_PARA_ENCERRAR_SEGUNDOS },
      );
      return;
    }
    const token = this.lerRefresh(conexao) ?? this.lerAcesso(conexao);
    await executarComoAtor(ATOR_DO_GOOGLE, () =>
      this.prisma.$transaction(async (tx) => {
        await tx.conexaoAgendaGoogle.delete({ where: { id: conexao.id } });
        await tx.atividade.updateMany({
          where: { googleUsuarioId: usuarioId },
          data: { googleSincronizacao: null, googleSincronizacaoErro: null },
        });
        await this.auditoria.registrar(tx, {
          acao: 'agenda_google.desconectada',
          entidade: 'usuario',
          entidadeId: usuarioId,
          resumo: `Agenda do Google de ${pessoa.nome} desconectada no desligamento${conexao.email ? ` (${conexao.email})` : ''}`,
          dados: { email: conexao.email, motivo: 'desligamento' },
        });
      }),
    );
    this.avisarMudanca(usuarioId);
    if (token) {
      await revogar(this.bases(), this.buscar(), token);
    }
  }

  aoMudar(ouvinte: (usuarioId: string) => void): void {
    this.ouvintes.push(ouvinte);
  }

  private avisarMudanca(usuarioId: string): void {
    for (const ouvinte of this.ouvintes) ouvinte(usuarioId);
  }

  bases(): BasesDoGoogle {
    const { integracoes } = this.ambiente;
    return {
      oauthUrl: integracoes.googleOauthUrl,
      tokenUrl: integracoes.googleTokenUrl,
      apiUrl: integracoes.googleApiUrl,
    };
  }

  buscar(): typeof fetch {
    return (...argumentos) => globalThis.fetch(...argumentos);
  }

  enderecoDeRetorno(): string {
    return `${this.ambiente.urlPublica}/${PREFIXO_DAS_ROTAS}/v${VERSAO_PADRAO_DA_API}/${CAMINHO_DO_RETORNO_DO_GOOGLE}`;
  }

  // -------------------------------------------------------------------------
  // Consulta
  // -------------------------------------------------------------------------

  async minha(usuario: UsuarioAutenticado): Promise<ConexaoDaAgendaDto> {
    const [app, conexao] = await Promise.all([
      this.prisma.appDeLogin.findUnique({ where: { aplicativo: 'GOOGLE' } }),
      this.prisma.conexaoAgendaGoogle.findUnique({
        where: { usuarioId: usuario.id },
      }),
    ]);
    const ativa = conexao && conexao.estado !== 'PENDENTE' ? conexao : null;
    return {
      appConfigurado: app !== null,
      conectada: ativa !== null,
      estado: ativa ? (ativa.estado as 'CONECTADA' | 'RECONECTAR') : null,
      email: ativa?.email ?? null,
      conectadaEm: ativa?.conectadaEm?.toISOString() ?? null,
      ultimoErro: ativa?.ultimoErro ?? null,
      ultimoErroEm: ativa?.ultimoErroEm?.toISOString() ?? null,
    };
  }

  /** Só Admin: quem conectou a agenda (CONECTADA ou RECONECTAR). */
  async listar(): Promise<PessoaConectadaDto[]> {
    const conexoes = await this.prisma.conexaoAgendaGoogle.findMany({
      where: {
        estado: { in: ['CONECTADA', 'RECONECTAR'] },
        usuario: { ativo: true },
      },
      include: {
        usuario: { select: { id: true, nome: true, avatarUrl: true } },
      },
      orderBy: [{ usuario: { nome: 'asc' } }, { id: 'asc' }],
    });
    return conexoes.map((conexao) => ({
      usuario: conexao.usuario,
      email: conexao.email,
      estado: conexao.estado as 'CONECTADA' | 'RECONECTAR',
      conectadaEm: conexao.conectadaEm?.toISOString() ?? null,
      ultimoErro: conexao.ultimoErro,
      ultimoErroEm: conexao.ultimoErroEm?.toISOString() ?? null,
    }));
  }

  /** Os ids das pessoas com a agenda CONECTADA (para a tela mostrar as opções do Meet). */
  async conectados(): Promise<string[]> {
    const linhas = await this.prisma.conexaoAgendaGoogle.findMany({
      where: { estado: 'CONECTADA', usuario: { ativo: true } },
      select: { usuarioId: true },
      orderBy: { usuarioId: 'asc' },
    });
    return linhas.map(({ usuarioId }) => usuarioId);
  }

  /** O estado da agenda de cada pessoa pedida (só as que têm conexão ativa). */
  async estados(
    usuarioIds: readonly string[],
  ): Promise<Map<string, 'CONECTADA' | 'RECONECTAR'>> {
    if (usuarioIds.length === 0) return new Map();
    const linhas = await this.prisma.conexaoAgendaGoogle.findMany({
      where: {
        usuarioId: { in: [...usuarioIds] },
        estado: { in: ['CONECTADA', 'RECONECTAR'] },
        usuario: { ativo: true },
      },
      select: { usuarioId: true, estado: true },
    });
    return new Map(
      linhas.map((l) => [l.usuarioId, l.estado as 'CONECTADA' | 'RECONECTAR']),
    );
  }

  // -------------------------------------------------------------------------
  // Conectar
  // -------------------------------------------------------------------------

  async iniciar(
    usuario: UsuarioAutenticado,
  ): Promise<InicioDaConexaoGoogleDto> {
    const app = await this.apps.obter('GOOGLE');
    if (!app) {
      throw new RegraVioladaException(
        'R6.11',
        'O app do Google ainda não foi cadastrado pelo Admin (Configurações > Apps de login). Peça a ele para cadastrar e tente de novo.',
        { aplicativo: 'GOOGLE', appNaoCadastrado: true },
      );
    }
    const nonce = novoNonce(usuario.id, 'janela', 'google');
    const expiraEm = new Date(Date.now() + VALIDADE_DO_STATE_MS);
    const conexao = await this.prisma.conexaoAgendaGoogle.upsert({
      where: { usuarioId: usuario.id },
      create: {
        usuarioId: usuario.id,
        estadoHash: this.cripto.sha256(nonce),
        estadoExpiraEm: expiraEm,
      },
      update: {
        estadoHash: this.cripto.sha256(nonce),
        estadoExpiraEm: expiraEm,
      },
    });
    const state = assinarState(
      this.ambiente.chaveCriptografia,
      DOMINIO_DO_STATE,
      conexao.id,
      nonce,
      Math.floor(expiraEm.getTime() / 1000),
    );
    return {
      urlDialogo: urlDoDialogo(this.bases(), {
        clientId: app.clientId,
        redirectUri: this.enderecoDeRetorno(),
        state,
        loginHint: conexao.email ?? usuario.email ?? null,
      }),
      expiraEm: expiraEm.toISOString(),
      enderecoDeRetorno: this.enderecoDeRetorno(),
    };
  }

  private retorno(
    resultado: ResultadoDoLogin,
    motivo: string | null,
    mensagem?: string,
  ): string {
    return destinoDoRetorno(this.ambiente.urlPublica, 'janela', {
      aplicativo: 'google',
      resultado,
      conexaoId: null,
      motivo,
      mensagem: mensagem ?? null,
    });
  }

  /**
   * O retorno do diálogo (rota pública): nunca lança; devolve o endereço do front. `usuarioDaSessao`
   * é quem está logado no navegador que voltou do Google (cookie de sessão, `SameSite=Lax`, vai no
   * redirecionamento): tem de ser a mesma pessoa que pediu a conexão, senão outra pessoa que recebesse
   * o link do diálogo gravaria a agenda DELA na conexão de quem pediu.
   */
  async concluir(
    consulta: {
      code?: unknown;
      state?: unknown;
      error?: unknown;
    },
    usuarioDaSessao: string | null = null,
  ): Promise<string> {
    const state = lerState(
      this.ambiente.chaveCriptografia,
      DOMINIO_DO_STATE,
      consulta.state,
    );
    if (state === 'invalido' || state === 'vencido') {
      return this.retorno('erro', `state_${state}`);
    }
    const conexao = await this.prisma.conexaoAgendaGoogle.findUnique({
      where: { id: state.conexaoId },
    });
    if (!conexao || conexao.usuarioId !== state.usuarioId) {
      return this.retorno('erro', 'state_invalido');
    }
    if (usuarioDaSessao !== state.usuarioId) {
      return this.retorno(
        'erro',
        'sessao_diferente',
        'Conecte a agenda no mesmo navegador em que você está logado no CRM: entre no CRM e clique em "Conectar a agenda do Google" de novo.',
      );
    }
    // Uso único (atômico): dois retornos com o mesmo state, só um passa.
    const { count } = await this.prisma.conexaoAgendaGoogle.updateMany({
      where: {
        id: conexao.id,
        estadoHash: this.cripto.sha256(state.nonce),
        estadoExpiraEm: { gt: new Date() },
      },
      data: { estadoHash: null, estadoExpiraEm: null },
    });
    if (count === 0) {
      return this.retorno('erro', 'state_usado');
    }
    const pessoa = await this.prisma.usuario.findFirst({
      where: { id: state.usuarioId, ativo: true },
      select: { id: true, nome: true, papel: true },
    });
    if (!pessoa) {
      return this.retorno('erro', 'state_invalido');
    }
    return executarComoAtor(
      { tipoAtor: 'USUARIO', usuario: pessoa },
      async () => {
        if (typeof consulta.error === 'string' && consulta.error) {
          return this.retorno('cancelado', consulta.error.slice(0, 60));
        }
        const codigo =
          typeof consulta.code === 'string' ? consulta.code.trim() : '';
        if (!codigo) {
          return this.retorno('erro', 'sem_codigo');
        }
        const app = await this.apps.obter('GOOGLE');
        if (!app) {
          return this.retorno('erro', 'app_nao_cadastrado');
        }
        try {
          const tokens = await trocarCodigo(
            this.bases(),
            this.buscar(),
            app,
            this.enderecoDeRetorno(),
            codigo,
          );
          if (
            tokens.escopos.length > 0 &&
            !tokens.escopos.includes(ESCOPO_DA_AGENDA)
          ) {
            // Consentimento granular: a pessoa desmarcou a agenda. Sem ela não há o que fazer.
            await revogar(this.bases(), this.buscar(), tokens.acesso);
            return this.retorno(
              'erro',
              'escopo_negado',
              'O acesso à agenda não foi permitido: conecte de novo e marque a opção de ver e editar os eventos da agenda.',
            );
          }
          const conta =
            contaDoIdToken(tokens.idToken) ??
            (await contaPeloUserinfo(
              this.bases(),
              this.buscar(),
              tokens.acesso,
            ));
          // Outra conta Google que a da conexão anterior: o acesso antigo não é reaproveitado.
          const trocouDeConta =
            conexao.googleSub !== null &&
            conta?.sub != null &&
            conta.sub !== conexao.googleSub;
          const refresh =
            tokens.refresh ?? (trocouDeConta ? null : this.lerRefresh(conexao));
          if (!refresh) {
            return this.retorno(
              'erro',
              'servico_recusou',
              'O Google não deu o acesso permanente à agenda: desconecte o CRM na sua conta Google (Segurança > Apps de terceiros) e conecte de novo.',
            );
          }
          const eventosDaContaAntiga = trocouDeConta
            ? await this.limparContaAntiga(conexao, pessoa.id)
            : [];
          await this.prisma.$transaction(async (tx) => {
            if (eventosDaContaAntiga.length > 0) {
              // Os eventos ficaram (ou saíram) da conta antiga: as reuniões são criadas de novo na nova.
              await executarComoSistemaNoBanco(() =>
                tx.atividade.updateMany({
                  where: { id: { in: eventosDaContaAntiga } },
                  data: {
                    googleEventoId: null,
                    googleUsuarioId: null,
                    googleEventoLink: null,
                    meetLink: null,
                    googleConteudo: null,
                    googleConvidado: null,
                  },
                }),
              );
            }
            await tx.conexaoAgendaGoogle.update({
              where: { id: conexao.id },
              data: {
                estado: 'CONECTADA',
                email: conta?.email ?? conexao.email,
                googleSub: conta?.sub ?? conexao.googleSub,
                refreshCifrado: this.cripto.cifrar(refresh),
                acessoCifrado: this.cripto.cifrar(tokens.acesso),
                acessoExpiraEm: new Date(
                  Date.now() + tokens.expiraEmSegundos * 1000,
                ),
                escopos: tokens.escopos,
                conectadaEm: new Date(),
                ultimoErro: null,
                ultimoErroEm: null,
              },
            });
            await this.auditoria.registrar(tx, {
              acao: 'agenda_google.conectada',
              entidade: 'usuario',
              entidadeId: pessoa.id,
              resumo: `${pessoa.nome} conectou a agenda do Google${conta?.email ? ` (${conta.email})` : ''}`,
              dados: { email: conta?.email ?? null },
            });
            // As reuniões pendentes futuras da pessoa vão para a agenda.
            const reunioes = await tx.atividade.findMany({
              where: {
                responsavelId: pessoa.id,
                tipo: 'REUNIAO',
                status: 'PENDENTE',
                fimEm: { gt: new Date() },
              },
              select: { id: true },
              orderBy: { inicioEm: 'asc' },
              take: REUNIOES_AO_CONECTAR,
            });
            await pedirSincronizacaoGoogle(
              tx,
              this.fila,
              [
                ...new Set([
                  ...reunioes.map(({ id }) => id),
                  ...eventosDaContaAntiga,
                ]),
              ],
              PRIORIDADE_DO_LOTE,
            );
          });
          this.avisarMudanca(pessoa.id);
          return this.retorno('conectado', null);
        } catch (erro) {
          if (erro instanceof ErroDoGoogle) {
            await this.logs.aviso(
              'Google',
              `Conexão da agenda do Google de ${pessoa.nome} não concluída: ${erro.message}`,
              { usuarioId: pessoa.id },
            );
            return erro.tipo === 'concessao' || erro.tipo === 'definitiva'
              ? this.retorno(
                  'erro',
                  'servico_recusou',
                  'O Google recusou o login: confira com o Admin o ID, o segredo e o endereço de retorno do app do Google em Configurações > Apps de login.',
                )
              : this.retorno(
                  'erro',
                  'servico_indisponivel',
                  erro.message.slice(0, 300),
                );
          }
          throw erro;
        }
      },
    );
  }

  /**
   * Troca de conta Google na reconexão (R6.11): com o acesso antigo (se ainda vale), tira da conta
   * antiga os eventos que o CRM criou e revoga esse acesso. Devolve as atividades que tinham evento
   * lá (para criar de novo na conta nova).
   */
  private async limparContaAntiga(
    conexao: ConexaoAgendaGoogle,
    usuarioId: string,
  ): Promise<string[]> {
    // Como sistema: a reunião pode ter passado a outra pessoa e sair da visão de quem conecta (R35.2).
    const atividades = await executarComoSistemaNoBanco(() =>
      this.prisma.atividade.findMany({
        where: { googleUsuarioId: usuarioId, googleEventoId: { not: null } },
        select: { id: true, googleEventoId: true, googleConvidado: true },
        orderBy: { inicioEm: 'desc' },
        take: REUNIOES_AO_CONECTAR,
      }),
    );
    const antigo = this.lerRefresh(conexao);
    const app = await this.apps.obter('GOOGLE');
    if (antigo && app) {
      try {
        const { acesso } = await renovarAcesso(
          this.bases(),
          this.buscar(),
          app,
          antigo,
        );
        for (const atividade of atividades) {
          try {
            await apagarEvento(
              this.bases(),
              this.buscar(),
              acesso,
              atividade.googleEventoId as string,
              atividade.googleConvidado ? 'all' : 'none',
            );
          } catch {
            // melhor esforço: o evento fica na conta antiga
          }
        }
      } catch {
        // o acesso antigo já não vale: os eventos ficam na conta antiga
      }
      await revogar(this.bases(), this.buscar(), antigo);
    }
    return atividades.map(({ id }) => id);
  }

  // -------------------------------------------------------------------------
  // Desconectar
  // -------------------------------------------------------------------------

  async desconectar(usuario: UsuarioAutenticado): Promise<void> {
    const conexao = await this.prisma.conexaoAgendaGoogle.findUnique({
      where: { usuarioId: usuario.id },
    });
    if (!conexao || conexao.estado === 'PENDENTE') {
      throw new NaoEncontradoException(
        'Sua agenda do Google não está conectada.',
      );
    }
    const token = this.lerRefresh(conexao) ?? this.lerAcesso(conexao);
    await this.prisma.$transaction(async (tx) => {
      await tx.conexaoAgendaGoogle.delete({ where: { id: conexao.id } });
      // Os eventos já criados continuam na agenda (o CRM perde o acesso); as reuniões param de sincronizar
      // e guardam o id do evento: se a pessoa conectar de novo a mesma conta, o CRM volta a atualizá-los.
      await tx.atividade.updateMany({
        where: { googleUsuarioId: usuario.id },
        data: { googleSincronizacao: null, googleSincronizacaoErro: null },
      });
      await this.auditoria.registrar(tx, {
        acao: 'agenda_google.desconectada',
        entidade: 'usuario',
        entidadeId: usuario.id,
        resumo: `${usuario.nome} desconectou a agenda do Google${conexao.email ? ` (${conexao.email})` : ''}`,
        dados: { email: conexao.email },
      });
    });
    this.avisarMudanca(usuario.id);
    if (token) {
      await revogar(this.bases(), this.buscar(), token);
    }
  }

  // -------------------------------------------------------------------------
  // Uso pelo CRM (sincronização e ocupados)
  // -------------------------------------------------------------------------

  /**
   * Chama o Google com o acesso da pessoa: renova se venceu e, depois de um 401, renova e tenta uma
   * vez mais. Recusa da renovação → RECONECTAR (com notificação) e `ErroDoGoogle` do tipo `concessao`.
   * Sem conexão CONECTADA → `ErroDoGoogle` `concessao` também (quem chama trata como "sem agenda").
   */
  async comAcesso<T>(
    usuarioId: string,
    chamada: (acesso: string) => Promise<T>,
  ): Promise<T> {
    let acesso = await this.acesso(usuarioId, false);
    try {
      return await chamada(acesso);
    } catch (erro) {
      if (!(erro instanceof ErroDoGoogle) || erro.tipo !== 'credencial') {
        throw erro;
      }
      acesso = await this.acesso(usuarioId, true);
      try {
        return await chamada(acesso);
      } catch (segundo) {
        if (segundo instanceof ErroDoGoogle && segundo.tipo === 'credencial') {
          // Acesso novo e recusado de novo: a permissão foi tirada (escopo revogado).
          await this.marcarReconectar(
            usuarioId,
            'O Google recusou o acesso à agenda: conecte de novo.',
          );
          throw new ErroDoGoogle(segundo.message, 'concessao', segundo.status);
        }
        throw segundo;
      }
    }
  }

  private async acesso(usuarioId: string, forcar: boolean): Promise<string> {
    const conexao = await this.prisma.conexaoAgendaGoogle.findUnique({
      where: { usuarioId },
    });
    if (!conexao || conexao.estado !== 'CONECTADA') {
      throw new ErroDoGoogle(
        conexao?.estado === 'RECONECTAR'
          ? (conexao.ultimoErro ??
              'A agenda do Google precisa ser conectada de novo.')
          : 'A agenda do Google não está conectada.',
        'concessao',
      );
    }
    const atual = this.lerAcesso(conexao);
    const vencido =
      !conexao.acessoExpiraEm ||
      conexao.acessoExpiraEm.getTime() - Date.now() < FOLGA_DA_VALIDADE_MS;
    if (atual && !vencido && !forcar) {
      return atual;
    }
    const refresh = this.lerRefresh(conexao);
    const app = await this.apps.obter('GOOGLE');
    if (!refresh || !app) {
      const motivo = !app
        ? 'O app do Google não está mais cadastrado em Configurações > Apps de login.'
        : 'O acesso guardado não pode ser lido: conecte a agenda de novo.';
      await this.marcarReconectar(usuarioId, motivo);
      throw new ErroDoGoogle(motivo, 'concessao');
    }
    try {
      const novos = await renovarAcesso(
        this.bases(),
        this.buscar(),
        app,
        refresh,
      );
      // Só grava se a conexão continua como foi lida (um login novo no meio vale mais).
      await this.prisma.conexaoAgendaGoogle.updateMany({
        where: {
          id: conexao.id,
          estado: 'CONECTADA',
          refreshCifrado: conexao.refreshCifrado,
        },
        data: {
          acessoCifrado: this.cripto.cifrar(novos.acesso),
          acessoExpiraEm: new Date(Date.now() + novos.expiraEmSegundos * 1000),
          ...(novos.refresh
            ? { refreshCifrado: this.cripto.cifrar(novos.refresh) }
            : {}),
        },
      });
      return novos.acesso;
    } catch (erro) {
      if (erro instanceof ErroDoGoogle && erro.tipo === 'concessao') {
        await this.marcarReconectar(usuarioId, erro.message);
      }
      throw erro;
    }
  }

  /** RECONECTAR + motivo + notificação à pessoa (uma vez por queda) + auditoria. */
  async marcarReconectar(usuarioId: string, motivo: string): Promise<void> {
    // Quem dispara pode ser outra pessoa (a agenda do líder leu os ocupados do liderado) ou um job:
    // o registro é do sistema, não de quem estava na requisição.
    await executarComoAtor(ATOR_DO_GOOGLE, () =>
      this.marcarReconectarNoBanco(usuarioId, motivo),
    );
    this.avisarMudanca(usuarioId);
    await this.logs.aviso(
      'Google',
      `Agenda do Google para reconectar: ${motivo}`,
      {
        usuarioId,
      },
    );
  }

  private async marcarReconectarNoBanco(
    usuarioId: string,
    motivo: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.conexaoAgendaGoogle.updateMany({
        where: { usuarioId, estado: 'CONECTADA' },
        data: {
          estado: 'RECONECTAR',
          acessoCifrado: null,
          acessoExpiraEm: null,
          ultimoErro: motivo,
          ultimoErroEm: new Date(),
        },
      });
      if (count === 0) return;
      await this.notificacoes.notificar(tx, usuarioId, {
        tipo: TIPOS_NOTIFICACAO.AGENDA_GOOGLE_RECONECTAR,
        titulo: 'Reconecte sua agenda do Google',
        texto: motivo,
        link: LINK_DA_AGENDA_GOOGLE,
      });
      await this.auditoria.registrar(tx, {
        acao: 'agenda_google.reconectar',
        entidade: 'usuario',
        entidadeId: usuarioId,
        resumo: `A agenda do Google precisa ser conectada de novo: ${motivo}`,
      });
    });
  }

  async estadoDe(usuarioId: string): Promise<EstadoAgendaGoogle | null> {
    return (
      (
        await this.prisma.conexaoAgendaGoogle.findUnique({
          where: { usuarioId },
          select: { estado: true },
        })
      )?.estado ?? null
    );
  }

  private lerRefresh(
    conexao: Pick<ConexaoAgendaGoogle, 'refreshCifrado'>,
  ): string | null {
    if (!conexao.refreshCifrado) return null;
    try {
      return this.cripto.decifrar(conexao.refreshCifrado);
    } catch {
      return null;
    }
  }

  private lerAcesso(
    conexao: Pick<ConexaoAgendaGoogle, 'acessoCifrado'>,
  ): string | null {
    if (!conexao.acessoCifrado) return null;
    try {
      return this.cripto.decifrar(conexao.acessoCifrado);
    } catch {
      return null;
    }
  }
}
