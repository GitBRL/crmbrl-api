/**
 * DTOs da prospecção pela IA (R31.27). O formato e os limites simples ficam
 * aqui (400 com `detalhes.campos`); o que depende do banco — canal, template,
 * segmento, horário, elegibilidade — o serviço confere (404/422).
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginacaoDto } from '../../comum/paginacao/paginacao';
import {
  StatusItemProspeccaoSdr,
  StatusProspeccaoSdr,
} from '../../generated/prisma/client';
import { LIMITES_DA_PROSPECCAO as L } from '../prospeccao';

const aparar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class VariaveisDoTemplateDaProspeccaoDto {
  @ApiProperty({
    type: [String],
    description:
      'Um valor por variável do corpo do template, na ordem; aceita `{{contato.primeiroNome}}`, `{{contato.nome}}`, `{{usuario.primeiroNome}}` (a assistente)…',
  })
  corpo: string[];
}

export class TemplateDaProspeccaoDto {
  @ApiProperty({ description: 'Nome do template aprovado no canal.' })
  nome: string;

  @ApiProperty({ example: 'pt_BR' })
  idioma: string;

  @ApiPropertyOptional({ type: VariaveisDoTemplateDaProspeccaoDto })
  variaveis?: VariaveisDoTemplateDaProspeccaoDto;
}

/** Ritmo, horário e início: comuns à prévia e à criação. */
class LimitesDaProspeccaoDto {
  @ApiPropertyOptional({
    minimum: L.limitePorDia.min,
    maximum: L.limitePorDia.max,
    default: 40,
    description: 'Envios por dia nesta prospecção.',
  })
  @IsOptional()
  @IsInt({ message: 'deve ser um número inteiro' })
  @Min(L.limitePorDia.min, {
    message: `deve ser no mínimo ${L.limitePorDia.min}`,
  })
  @Max(L.limitePorDia.max, {
    message: `deve ser no máximo ${L.limitePorDia.max}`,
  })
  limitePorDia?: number;

  @ApiPropertyOptional({
    minimum: L.intervaloSegundos.min,
    maximum: L.intervaloSegundos.max,
    default: 120,
    description: 'Intervalo mínimo entre dois envios, em segundos.',
  })
  @IsOptional()
  @IsInt({ message: 'deve ser um número inteiro' })
  @Min(L.intervaloSegundos.min, {
    message: `deve ser no mínimo ${L.intervaloSegundos.min} segundos`,
  })
  @Max(L.intervaloSegundos.max, {
    message: `deve ser no máximo ${L.intervaloSegundos.max} segundos`,
  })
  intervaloMinimoSegundos?: number;

  @ApiPropertyOptional({
    minimum: L.intervaloSegundos.min,
    maximum: L.intervaloSegundos.max,
    default: 300,
    description:
      'Intervalo máximo entre dois envios, em segundos (o intervalo é sorteado entre o mínimo e o máximo).',
  })
  @IsOptional()
  @IsInt({ message: 'deve ser um número inteiro' })
  @Min(L.intervaloSegundos.min, {
    message: `deve ser no mínimo ${L.intervaloSegundos.min} segundos`,
  })
  @Max(L.intervaloSegundos.max, {
    message: `deve ser no máximo ${L.intervaloSegundos.max} segundos`,
  })
  intervaloMaximoSegundos?: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Horário de envio no formato do horário do canal (`{ fusoHorario, dias: { "1": [{ inicio, fim }] } }`). Padrão: segunda a sexta, das 9h às 18h, em São Paulo.',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  horarioEnvio?: Record<string, unknown>;

  @ApiPropertyOptional({
    format: 'date-time',
    description: `Começar mais tarde (a prospecção fica \`AGENDADA\`); até ${L.inicioEmDias} dias.`,
  })
  @IsOptional()
  @IsDateString({}, { message: 'deve ser uma data e hora ISO 8601' })
  inicioEm?: string;
}

/** `POST /sdr/prospeccoes/previa`: o canal e o público (`contatoIds` ou `segmento`, um dos dois). */
export class PreviaDaProspeccaoDto extends LimitesDaProspeccaoDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'deve ser um UUID' })
  canalId: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    minItems: L.contatos.min,
    maxItems: L.contatos.max,
    description: `A lista de contatos (seleção da lista de contatos): de ${L.contatos.min} a ${L.contatos.max} (repetidos contam uma vez). Informe isto ou \`segmento\`.`,
  })
  @IsOptional()
  @IsArray({ message: 'deve ser uma lista de contatos' })
  @ArrayMinSize(L.contatos.min, { message: 'escolha pelo menos um contato' })
  @ArrayMaxSize(L.contatos.max, {
    message: `escolha no máximo ${L.contatos.max} contatos`,
  })
  @IsUUID('all', { each: true, message: 'cada contato deve ser um UUID' })
  contatoIds?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: `O segmento, no formato dos Disparos, dentro do que quem cria vê (até ${L.segmento} contatos). Informe isto ou \`contatoIds\`.`,
  })
  @IsOptional()
  @IsObject({ message: 'informe o segmento' })
  segmento?: Record<string, unknown>;
}

/** `POST /sdr/prospeccoes`. */
export class CriarProspeccaoDto extends PreviaDaProspeccaoDto {
  @ApiProperty({ minLength: L.nome.min, maxLength: L.nome.max })
  @IsString({ message: 'deve ser um texto' })
  @MinLength(L.nome.min, {
    message: `deve ter no mínimo ${L.nome.min} caracteres`,
  })
  @MaxLength(L.nome.max, {
    message: `deve ter no máximo ${L.nome.max} caracteres`,
  })
  @Transform(aparar)
  nome: string;

  @ApiProperty({
    minLength: L.objetivo.min,
    maxLength: L.objetivo.max,
    example: 'Convidar para o Salus de 18/12',
    description:
      'O que a IA quer com o contato: ela escreve a primeira mensagem a partir disto (no WhatsApp oficial, vale para a conversa depois do template).',
  })
  @IsString({ message: 'deve ser um texto' })
  @MinLength(L.objetivo.min, {
    message: `deve ter no mínimo ${L.objetivo.min} caracteres`,
  })
  @MaxLength(L.objetivo.max, {
    message: `deve ter no máximo ${L.objetivo.max} caracteres`,
  })
  @Transform(aparar)
  objetivo: string;

  @ApiPropertyOptional({
    enum: ['IA', 'TEMPLATE'],
    description:
      'Como sai a primeira mensagem: `IA` (WhatsApp comum: a IA escreve a partir do objetivo) ou `TEMPLATE` (WhatsApp oficial). Sem ele, vale o do canal; diferente do canal, 422.',
  })
  @IsOptional()
  @IsIn(['IA', 'TEMPLATE'], { message: 'use IA ou TEMPLATE' })
  modoAbertura?: 'IA' | 'TEMPLATE';

  @ApiPropertyOptional({
    type: TemplateDaProspeccaoDto,
    description:
      'Obrigatório no WhatsApp oficial (a primeira mensagem é um template aprovado); proibido no WhatsApp comum.',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  template?: Record<string, unknown>;
}

/** `POST /sdr/prospeccoes/contato`: a prospecção individual (o botão do contato ou do negócio). */
export class ProspectarContatoDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'deve ser um UUID' })
  contatoId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'deve ser um UUID' })
  canalId: string;

  @ApiProperty({
    minLength: L.objetivo.min,
    maxLength: L.objetivo.max,
    example: 'Retomar o contato e oferecer o diagnóstico gratuito',
  })
  @IsString({ message: 'deve ser um texto' })
  @MinLength(L.objetivo.min, {
    message: `deve ter no mínimo ${L.objetivo.min} caracteres`,
  })
  @MaxLength(L.objetivo.max, {
    message: `deve ter no máximo ${L.objetivo.max} caracteres`,
  })
  @Transform(aparar)
  objetivo: string;

  @ApiPropertyOptional({
    type: TemplateDaProspeccaoDto,
    description: 'Obrigatório no WhatsApp oficial.',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  template?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Horário de envio (padrão: segunda a sexta, das 9h às 18h, em São Paulo). Fora dele, a mensagem sai na próxima abertura.',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  horarioEnvio?: Record<string, unknown>;
}

/** `GET /sdr/prospeccoes`. */
export class FiltroProspeccoesDto extends PaginacaoDto {
  @ApiPropertyOptional({
    type: [String],
    enum: StatusProspeccaoSdr,
    description:
      'Situações, separadas por vírgula (`status=EM_ANDAMENTO,PAUSADA`) ou repetidas.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    (Array.isArray(value) ? value : [value])
      .flatMap((v) => String(v).split(','))
      .map((v) => v.trim().toUpperCase())
      .filter(Boolean),
  )
  @IsIn(Object.values(StatusProspeccaoSdr), {
    each: true,
    message: 'situação desconhecida',
  })
  status?: StatusProspeccaoSdr[];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'deve ser um UUID' })
  canalId?: string;
}

/** `GET /sdr/prospeccoes/:id`: os itens paginados. */
export class FiltroItensDaProspeccaoDto extends PaginacaoDto {
  @ApiPropertyOptional({
    enum: StatusItemProspeccaoSdr,
    enumName: 'StatusItemProspeccaoSdr',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @IsIn(Object.values(StatusItemProspeccaoSdr), {
    message: 'situação desconhecida',
  })
  status?: StatusItemProspeccaoSdr;
}

/** `POST /sdr/prospeccoes/:id/pausar|cancelar`: o motivo é opcional. */
export class AcaoDaProspeccaoDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString({ message: 'deve ser um texto' })
  @MaxLength(300, { message: 'deve ter no máximo 300 caracteres' })
  @Transform(aparar)
  motivo?: string;
}
