import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExcludeController,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  Papeis,
  Publico,
  SemVerificacaoDeOrigem,
  UsuarioAtual,
} from '../../auth/decorators';
import type { UsuarioAutenticado } from '../../auth/usuario-autenticado';
import { EstadoLigacoesDoNumeroDto } from '../../canais/whatsapp/dto/numeros-whatsapp.dto';
import { ApiRespostasDeErro } from '../../comum/erros/documentacao-erros';
import {
  DadosInvalidosException,
  NaoAutenticadoException,
} from '../../comum/erros/excecoes';
import { ParseIdPipe } from '../../comum/validacao/parse-id.pipe';
import { ClienteLigacoesWa } from './cliente-ligacoes-wa';
import {
  CABECALHO_TOKEN_LIGACOES_WA,
  type EventoLigacoesWa,
  TIPOS_DE_EVENTO_LIGACOES_WA,
} from './contrato-ligacoes-wa';
import {
  type EstadoLigacoesDoNumero,
  LigacoesNaoOficiaisService,
} from './ligacoes-nao-oficiais.service';

/** "Fazer e atender ligações pelo CRM" no número não oficial (G14, R13.31): só o Admin. */
@ApiTags('Canais — WhatsApp')
@ApiCookieAuth()
@ApiRespostasDeErro(401, 403)
@Papeis('ADMIN')
@Controller('whatsapp/numeros/:id/ligacoes')
export class LigacoesDoNumeroController {
  constructor(private readonly servico: LigacoesNaoOficiaisService) {}

  @Get()
  @ApiOperation({
    summary:
      'Estado do aparelho de ligações do número (com o QR enquanto pareia)',
  })
  @ApiOkResponse({ type: EstadoLigacoesDoNumeroDto })
  @ApiRespostasDeErro(404)
  estado(
    @Param('id', ParseIdPipe) id: string,
  ): Promise<EstadoLigacoesDoNumero> {
    return this.servico.estado(id);
  }

  @Post('parear')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Liga "Fazer e atender ligações pelo CRM" e começa o pareamento',
    description:
      'Conecta um segundo aparelho do número no serviço de ligações: devolve o QR (data URL) para ler em WhatsApp → Aparelhos conectados. O QR renova sozinho (evento `whatsapp.ligacoes` ou este GET). Com a opção ligada, a recusa automática de ligações não vale.',
  })
  @ApiOkResponse({ type: EstadoLigacoesDoNumeroDto })
  @ApiRespostasDeErro(404, 503)
  parear(
    @Param('id', ParseIdPipe) id: string,
    @UsuarioAtual() usuario: UsuarioAutenticado,
  ): Promise<EstadoLigacoesDoNumero> {
    return this.servico.parear(usuario, id);
  }

  @Delete()
  @ApiOperation({
    summary: 'Desliga as ligações pelo CRM e desconecta o aparelho de ligações',
  })
  @ApiOkResponse({ type: EstadoLigacoesDoNumeroDto })
  @ApiRespostasDeErro(404)
  desativar(
    @Param('id', ParseIdPipe) id: string,
    @UsuarioAtual() usuario: UsuarioAutenticado,
  ): Promise<EstadoLigacoesDoNumero> {
    return this.servico.desativar(usuario, id);
  }
}

/**
 * Eventos do serviço `ligacoes-wa` (interno, autenticado pelo `X-Token-Interno`). Responde 2xx quando o
 * evento foi aplicado ou ignorado (repetido, número ou ligação desconhecidos); erro = o serviço tenta de novo.
 */
@ApiExcludeController()
@Publico()
@SemVerificacaoDeOrigem()
@Controller('interno/ligacoes-wa')
export class EventosLigacoesWaController {
  constructor(
    private readonly servico: LigacoesNaoOficiaisService,
    private readonly cliente: ClienteLigacoesWa,
  ) {}

  @Post('eventos')
  @HttpCode(HttpStatus.OK)
  receber(
    @Headers(CABECALHO_TOKEN_LIGACOES_WA) token: string | undefined,
    @Body() corpo: unknown,
  ): Promise<{ aplicado: boolean }> {
    if (!tokenConfere(token, this.cliente.tokenInterno)) {
      throw new NaoAutenticadoException('Token interno ausente ou inválido.');
    }
    return this.servico.processar(lerEvento(corpo));
  }
}

function tokenConfere(recebido: string | undefined, esperado: string): boolean {
  if (!recebido || !esperado) {
    return false;
  }
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Confere o formato do evento (o corpo vem de outro processo; nada além do necessário é aceito). */
export function lerEvento(corpo: unknown): EventoLigacoesWa {
  const invalido = (mensagem: string) =>
    new DadosInvalidosException(`Evento inválido: ${mensagem}.`);
  if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
    throw invalido('o corpo precisa ser um objeto');
  }
  const c = corpo as Record<string, unknown>;
  if (
    typeof c.tipo !== 'string' ||
    !(TIPOS_DE_EVENTO_LIGACOES_WA as readonly string[]).includes(c.tipo)
  ) {
    throw invalido('tipo desconhecido');
  }
  if (typeof c.numeroId !== 'string' || !UUID.test(c.numeroId)) {
    throw invalido('numeroId precisa ser um uuid');
  }
  const opcional = (campo: string, max: number): string | undefined => {
    const v = c[campo];
    if (v === undefined || v === null || v === '') {
      return undefined;
    }
    if (typeof v !== 'string' || v.length > max) {
      throw invalido(`${campo} precisa ser um texto de até ${max} caracteres`);
    }
    return v;
  };
  const dados = c.dados;
  if (
    dados !== undefined &&
    dados !== null &&
    (typeof dados !== 'object' || Array.isArray(dados))
  ) {
    throw invalido('dados precisa ser um objeto');
  }
  const evento: EventoLigacoesWa = {
    tipo: c.tipo as EventoLigacoesWa['tipo'],
    numeroId: c.numeroId,
    idChamada: opcional('idChamada', 200),
    ligacaoId: opcional('ligacaoId', 64),
    em: opcional('em', 64),
    id: opcional('id', 64),
    dados: (dados as Record<string, unknown> | undefined) ?? {},
  };
  if (evento.tipo !== 'pareamento' && !evento.idChamada) {
    throw invalido('idChamada é obrigatório nos eventos de ligação');
  }
  return evento;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
