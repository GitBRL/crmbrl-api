import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UsuarioAtual } from '../auth/decorators';
import type { UsuarioAutenticado } from '../auth/usuario-autenticado';
import { ApiRespostasDeErro } from '../comum/erros/documentacao-erros';
import { ParseIdPipe } from '../comum/validacao/parse-id.pipe';
import {
  AcaoDaProspeccaoDto,
  CriarProspeccaoDto,
  FiltroItensDaProspeccaoDto,
  FiltroProspeccoesDto,
  PreviaDaProspeccaoDto,
  ProspectarContatoDto,
} from './dto/prospeccao.dto';
import { ProspeccoesSdrService } from './prospeccoes-sdr.service';

/**
 * Prospecção pela IA (R31.27): o SDR inicia a conversa com contatos da base,
 * um a um ou em lote. Criar, pausar, retomar e cancelar: Admin e líderes. Ver:
 * Admin e C-level todas; líder as da área e as próprias. Membro: 403.
 */
@ApiTags('SDR com IA — Prospecção')
@ApiCookieAuth()
@ApiRespostasDeErro(401, 403)
@Controller('sdr')
export class SdrProspeccoesController {
  constructor(private readonly prospeccoes: ProspeccoesSdrService) {}

  @Get('canais-de-prospeccao')
  @ApiOperation({
    summary:
      'Canais que servem para prospectar (WhatsApp conectado ou oficial sem erro, com o SDR automático e a chave da IA), com o quanto sobra do limite de hoje',
  })
  canais(@UsuarioAtual() u: UsuarioAutenticado) {
    return this.prospeccoes.canais(u);
  }

  @Get('canais-de-prospeccao/:canalId/templates')
  @ApiOperation({
    summary:
      'Templates aprovados do canal do WhatsApp oficial para a primeira mensagem (Admin e líderes, mesmo sem o Atendimento)',
  })
  @ApiRespostasDeErro(404)
  templates(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Param('canalId', ParseIdPipe) canalId: string,
  ) {
    return this.prospeccoes.templatesDoCanal(u, canalId);
  }

  @Post('prospeccoes/previa')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Prévia: canal e público → total, elegíveis, ignorados por motivo, amostra de 5 (telefone mascarado) e estimativa de duração',
  })
  @ApiRespostasDeErro(400, 404, 422)
  previa(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Body() dto: PreviaDaProspeccaoDto,
  ) {
    return this.prospeccoes.previa(u, dto);
  }

  @Post('prospeccoes')
  @ApiOperation({
    summary:
      'Cria a prospecção em lote e começa (EM_ANDAMENTO, ou AGENDADA com `inicioEm`); os itens são montados na hora',
  })
  @ApiRespostasDeErro(400, 404, 422)
  criar(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Body() dto: CriarProspeccaoDto,
  ) {
    return this.prospeccoes.criar(u, dto);
  }

  @Post('prospeccoes/contato')
  @ApiOperation({
    summary:
      'Prospecção individual (botão do contato ou do negócio): envia na hora se o horário e o limite do canal deixam; senão, diz quando sai (`previstoPara`). Clique repetido com item pendente do mesmo contato e canal: 200 com esse item (`jaExistia`)',
  })
  @ApiRespostasDeErro(400, 404, 409, 422)
  async contato(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Body() dto: ProspectarContatoDto,
    @Res({ passthrough: true }) resposta: Response,
  ) {
    const resultado = await this.prospeccoes.prospectarContato(u, dto);
    if (resultado.jaExistia) {
      // Clique repetido: nada foi criado, a resposta é o item que já existia.
      resposta.status(HttpStatus.OK);
    }
    return resultado;
  }

  @Get('prospeccoes')
  @ApiOperation({
    summary:
      'Prospecções que a pessoa vê, com as contagens (enviados, pendentes, ignorados, falharam, responderam, qualificados)',
  })
  @ApiRespostasDeErro(400)
  listar(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Query() filtro: FiltroProspeccoesDto,
  ) {
    return this.prospeccoes.listar(u, filtro);
  }

  @Get('prospeccoes/:id')
  @ApiOperation({
    summary:
      'Detalhe da prospecção com os itens paginados (contato, situação, motivo, enviado em, respondeu, situação do SDR, nota, temperatura, conversa)',
  })
  @ApiRespostasDeErro(400, 404)
  detalhe(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Param('id', ParseIdPipe) id: string,
    @Query() filtro: FiltroItensDaProspeccaoDto,
  ) {
    return this.prospeccoes.detalhe(u, id, filtro);
  }

  @Post('prospeccoes/:id/pausar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pausa na hora (o que está sendo escrito não sai)' })
  @ApiRespostasDeErro(404, 409)
  pausar(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Param('id', ParseIdPipe) id: string,
    @Body() dto: AcaoDaProspeccaoDto,
  ) {
    return this.prospeccoes.pausar(u, id, dto);
  }

  @Post('prospeccoes/:id/retomar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Retoma a prospecção pausada (o canal precisa servir de novo)',
  })
  @ApiRespostasDeErro(404, 409, 422)
  retomar(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Param('id', ParseIdPipe) id: string,
  ) {
    return this.prospeccoes.retomar(u, id);
  }

  @Post('prospeccoes/:id/cancelar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancela na hora: os contatos pendentes ficam CANCELADO',
  })
  @ApiRespostasDeErro(404, 409)
  cancelar(
    @UsuarioAtual() u: UsuarioAutenticado,
    @Param('id', ParseIdPipe) id: string,
    @Body() dto: AcaoDaProspeccaoDto,
  ) {
    return this.prospeccoes.cancelar(u, id, dto);
  }
}
