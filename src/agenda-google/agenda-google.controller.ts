import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiFoundResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AtividadesService } from '../atividades/atividades.service';
import { AtividadeDto } from '../atividades/dto/atividade.dto';
import {
  Papeis,
  Publico,
  SemVerificacaoDeOrigem,
  UsuarioAtual,
} from '../auth/decorators';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { ApiRespostasDeErro } from '../comum/erros/documentacao-erros';
import { ParseIdPipe } from '../comum/validacao/parse-id.pipe';
import {
  ConexaoDaAgendaDto,
  InicioDaConexaoGoogleDto,
  PessoaConectadaDto,
  UsuariosConectadosDto,
} from './agenda-google.dto';
import { ConexaoAgendaGoogleService } from './conexao-agenda-google.service';
import { SincronizacaoReunioesService } from './sincronizacao-reunioes.service';

/**
 * Minha agenda do Google (G11, R6.11): cada pessoa conecta a própria agenda (OAuth em outra janela);
 * o Admin vê quem conectou. O app do Google é o de Configurações > Apps de login.
 */
@ApiTags('Agenda do Google')
@ApiCookieAuth()
@ApiRespostasDeErro(401)
@Controller('agenda-google')
export class AgendaGoogleController {
  constructor(private readonly conexoes: ConexaoAgendaGoogleService) {}

  @Get('conexao')
  @ApiOperation({
    summary: 'A minha agenda do Google',
    description:
      '`estado`: CONECTADA, RECONECTAR (o Google recusou o acesso: conecte de novo; `ultimoErro` explica) ou `null`. `appConfigurado`: o Admin cadastrou o app do Google.',
  })
  @ApiOkResponse({ type: ConexaoDaAgendaDto })
  minha(
    @UsuarioAtual() usuario: UsuarioAutenticado,
  ): Promise<ConexaoDaAgendaDto> {
    return this.conexoes.minha(usuario);
  }

  @Post('conexao/iniciar')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: '"Conectar a agenda do Google": monta a URL do diálogo',
    description:
      'Devolve `urlDialogo` (abrir numa janela) com `state` assinado, de uso único, válido por 10 minutos e vinculado a quem pediu. O Google volta em `GET /publico/agenda-google/oauth/retorno`, que redireciona para `/retorno-login?app=google&resultado=conectado|cancelado|erro[&motivo&mensagem]`. 422 (`detalhes.appNaoCadastrado`) sem o app do Google cadastrado.',
  })
  @ApiCreatedResponse({ type: InicioDaConexaoGoogleDto })
  @ApiRespostasDeErro(422)
  iniciar(
    @UsuarioAtual() usuario: UsuarioAutenticado,
  ): Promise<InicioDaConexaoGoogleDto> {
    return this.conexoes.iniciar(usuario);
  }

  @Delete('conexao')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Desconecta a minha agenda do Google',
    description:
      'Revoga o acesso no Google (melhor esforço) e apaga a conexão. Os eventos já criados ficam na agenda.',
  })
  @ApiNoContentResponse()
  @ApiRespostasDeErro(404)
  desconectar(@UsuarioAtual() usuario: UsuarioAutenticado): Promise<void> {
    return this.conexoes.desconectar(usuario);
  }

  @Get('usuarios-conectados')
  @ApiOperation({
    summary: 'Quem tem a agenda do Google conectada',
    description:
      'Os ids das pessoas ativas com a agenda CONECTADA: a tela mostra as opções do Meet quando o responsável da reunião está na lista.',
  })
  @ApiOkResponse({ type: UsuariosConectadosDto })
  async conectados(): Promise<UsuariosConectadosDto> {
    return { usuarioIds: await this.conexoes.conectados() };
  }

  @Get('conexoes')
  @Papeis('ADMIN')
  @ApiOperation({
    summary: 'Quem conectou a agenda do Google (Admin)',
  })
  @ApiOkResponse({ type: [PessoaConectadaDto] })
  @ApiRespostasDeErro(403)
  listar(): Promise<PessoaConectadaDto[]> {
    return this.conexoes.listar();
  }
}

/** "Tentar de novo" a sincronização de uma reunião com o Google (R6.12). */
@ApiTags('Atividades')
@ApiCookieAuth()
@ApiRespostasDeErro(401)
@Controller('atividades')
export class SincronizacaoGoogleController {
  constructor(
    private readonly atividades: AtividadesService,
    private readonly sincronizacao: SincronizacaoReunioesService,
  ) {}

  @Post(':id/google/sincronizar')
  @HttpCode(HttpStatus.OK)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Sincroniza de novo a reunião com o Google Agenda',
    description:
      'Põe a reunião na fila (`sincronizacao.estado = PENDENTE`). 404 se você não vê a atividade; 422 se não é reunião ou se o responsável não tem a agenda do Google conectada.',
  })
  @ApiOkResponse({ type: AtividadeDto })
  @ApiRespostasDeErro(404, 422)
  async sincronizar(
    @UsuarioAtual() usuario: UsuarioAutenticado,
    @Param('id', ParseIdPipe) id: string,
  ): Promise<AtividadeDto> {
    await this.atividades.detalhar(usuario, id);
    await this.sincronizacao.pedirDeNovo(id);
    return this.atividades.detalhar(usuario, id);
  }
}

/** O retorno do diálogo do Google: o `state` assinado e a sessão da mesma pessoa são a prova. */
@ApiTags('Agenda do Google')
@Publico()
@SemVerificacaoDeOrigem()
@Controller('publico/agenda-google')
export class AgendaGooglePublicoController {
  constructor(private readonly conexoes: ConexaoAgendaGoogleService) {}

  @Get('oauth/retorno')
  @ApiOperation({
    summary: 'Retorno do "Conectar a agenda do Google"',
    description:
      'Confere o `state` e se quem volta é a mesma pessoa logada que pediu (cookie de sessão; senão `motivo=sessao_diferente`), troca o `code`, confere o escopo da agenda, guarda os tokens cifrados e redireciona (302) para `/retorno-login?app=google&resultado=…`. `motivo` em erro: `state_invalido`, `state_vencido`, `state_usado`, `sessao_diferente`, `sem_codigo`, `app_nao_cadastrado`, `escopo_negado`, `servico_recusou`, `servico_indisponivel` ou o `error` do Google (`access_denied`, com `resultado=cancelado`).',
  })
  @ApiQuery({ name: 'code', required: false })
  @ApiQuery({ name: 'state', required: false })
  @ApiQuery({ name: 'error', required: false })
  @ApiFoundResponse({ description: 'Redireciona para o front.' })
  async retorno(
    @Query() consulta: Record<string, unknown>,
    @UsuarioAtual({ opcional: true }) usuario: UsuarioAutenticado | undefined,
    @Res() resposta: Response,
  ): Promise<void> {
    const destino = await this.conexoes.concluir(consulta, usuario?.id ?? null);
    resposta.setHeader('Cache-Control', 'no-store');
    resposta.setHeader('Referrer-Policy', 'no-referrer');
    resposta.redirect(HttpStatus.FOUND, destino);
  }
}
