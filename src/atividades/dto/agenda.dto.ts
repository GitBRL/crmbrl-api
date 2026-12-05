import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
} from 'class-validator';
import { StatusAtividade, TipoAtividade } from '../../generated/prisma/client';
import { FORMATO_DA_CHAVE_DE_SETOR } from '../../comum/validacao/setor';
import { MENSAGEM_UUID } from './criar-atividade.dto';
import {
  IsDataHoraComFuso,
  MENSAGEM_DATA_HORA,
  mensagemDeValores,
  minusculas,
  paraLista,
} from './transformacoes';

const idsEmMinusculas = ({ value }: { value: unknown }): unknown =>
  Array.isArray(value)
    ? value.map((v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v))
    : value;

/** `GET /atividades/agenda` (R6.8). */
export class FiltroAgendaDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Início do período (inclusive), com fuso.',
  })
  @IsDefined({ message: 'é obrigatório' })
  @IsDataHoraComFuso({ message: MENSAGEM_DATA_HORA })
  de: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description:
      'Fim do período (exclusivo), com fuso: no máximo 42 dias depois de `de`.',
  })
  @IsDefined({ message: 'é obrigatório' })
  @IsDataHoraComFuso({ message: MENSAGEM_DATA_HORA })
  ate: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Pessoas (repetido ou separado por vírgula). Só entram as que quem pede pode ver (R6.9); sem o filtro, todas as visíveis.',
  })
  @IsOptional()
  @Transform(paraLista)
  @Transform(idsEmMinusculas)
  @IsArray({ message: 'deve ser uma lista' })
  @IsUUID('all', { each: true, message: `(cada item) ${MENSAGEM_UUID}` })
  usuarioIds?: string[];

  @ApiPropertyOptional({ description: 'Chave do setor (área).' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString({ message: 'deve ser um texto' })
  @Matches(FORMATO_DA_CHAVE_DE_SETOR, {
    message: 'deve ser a chave de um setor',
  })
  setorId?: string;

  @ApiPropertyOptional({
    enum: TipoAtividade,
    enumName: 'TipoAtividade',
    isArray: true,
  })
  @IsOptional()
  @Transform(paraLista)
  @IsArray({ message: 'deve ser uma lista' })
  @IsEnum(TipoAtividade, {
    each: true,
    message: `(cada item) ${mensagemDeValores(Object.values(TipoAtividade))}`,
  })
  tipos?: TipoAtividade[];
}

/** `GET /atividades/conflitos` (R6.9). */
export class FiltroConflitosDto {
  @ApiProperty({ format: 'uuid' })
  @IsDefined({ message: 'é obrigatório' })
  @Transform(minusculas)
  @IsUUID('all', { message: MENSAGEM_UUID })
  responsavelId: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsDefined({ message: 'é obrigatório' })
  @IsDataHoraComFuso({ message: MENSAGEM_DATA_HORA })
  inicioEm: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @IsDefined({ message: 'é obrigatório' })
  @IsDataHoraComFuso({ message: MENSAGEM_DATA_HORA })
  fimEm: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Reunião a desconsiderar (a que está sendo editada).',
  })
  @IsOptional()
  @Transform(minusculas)
  @IsUUID('all', { message: MENSAGEM_UUID })
  ignorarId?: string;
}

export class ConflitoDto {
  @ApiProperty({
    description:
      'Reunião: o id da atividade (uuid). Ocupado do Google: `google:<hash>` (não abre nada).',
  })
  id: string;

  @ApiProperty({
    enum: ['REUNIAO', 'OCUPADO_GOOGLE'],
    description:
      'R6.13 — `OCUPADO_GOOGLE`: um horário ocupado na agenda do Google do responsável.',
  })
  tipo: 'REUNIAO' | 'OCUPADO_GOOGLE';

  @ApiProperty({
    description:
      '"Horário ocupado" quando quem pede não pode ver a reunião (R6.4); "Ocupado (Google)" no ocupado do Google de outra pessoa (R6.13).',
  })
  titulo: string;

  @ApiProperty({ type: String, format: 'date-time' })
  inicioEm: string;

  @ApiProperty({ type: String, format: 'date-time' })
  fimEm: string;
}

export class ConflitosDto {
  @ApiProperty({ type: [ConflitoDto] })
  conflitos: ConflitoDto[];

  @ApiProperty({
    description:
      'R6.13 — o Google do responsável não respondeu: os ocupados dele ficaram de fora.',
  })
  googleIndisponivel: boolean;
}

export class UsuarioDaAgendaDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  nome: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Chave do setor.',
  })
  setor: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  nomeSetor: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  avatarUrl: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '`{fusoHorario, dias:{"1":[{inicio,fim}]}}` (0 = domingo); o padrão quando a pessoa não definiu.',
  })
  horarioDeTrabalho: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: ['CONECTADA', 'RECONECTAR'],
    nullable: true,
    description: 'R6.11 — a agenda do Google da pessoa.',
  })
  agendaGoogle: 'CONECTADA' | 'RECONECTAR' | null;
}

export class ItemDaAgendaDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: TipoAtividade, enumName: 'TipoAtividade' })
  tipo: TipoAtividade;

  @ApiProperty()
  titulo: string;

  @ApiProperty({ enum: StatusAtividade, enumName: 'StatusAtividade' })
  status: StatusAtividade;

  @ApiProperty({ type: String, format: 'date-time' })
  inicioEm: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Reunião: o fim; as demais, vencimento + 30 minutos.',
  })
  fimEm: string;

  @ApiProperty({ format: 'uuid' })
  responsavelId: string;

  @ApiPropertyOptional({ nullable: true, type: Object })
  contato: { id: string; nome: string } | null;

  @ApiPropertyOptional({ nullable: true, type: Object })
  negocio: { id: string; titulo: string } | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'R6.12 — o link do Google Meet da reunião.',
  })
  meetLink: string | null;
}

/** R6.13 — um horário ocupado na agenda do Google de uma pessoa. */
export class OcupadoGoogleDto {
  @ApiProperty({ enum: ['OCUPADO_GOOGLE'] })
  tipo: 'OCUPADO_GOOGLE';

  @ApiProperty({ format: 'uuid' })
  usuarioId: string;

  @ApiProperty({ type: String, format: 'date-time' })
  inicioEm: string;

  @ApiProperty({ type: String, format: 'date-time' })
  fimEm: string;

  @ApiProperty({
    description:
      'Dia inteiro marcado como ocupado (do início ao fim do dia no fuso da pessoa).',
  })
  diaInteiro: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'O título do evento: só para o próprio dono da agenda.',
  })
  titulo: string | null;
}

export class AgendaDto {
  @ApiProperty({ type: [UsuarioDaAgendaDto] })
  usuarios: UsuarioDaAgendaDto[];

  @ApiProperty({ type: [ItemDaAgendaDto] })
  itens: ItemDaAgendaDto[];

  @ApiProperty({ type: [OcupadoGoogleDto] })
  ocupados: OcupadoGoogleDto[];

  @ApiProperty({
    description:
      'R6.13 — o Google de alguma pessoa não respondeu (os ocupados dela ficaram de fora).',
  })
  googleIndisponivel: boolean;
}
