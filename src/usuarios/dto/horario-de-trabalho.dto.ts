import { ApiProperty } from '@nestjs/swagger';
import { IsDefined, IsObject, ValidateIf } from 'class-validator';

/** `PATCH /usuarios/:id/horario-de-trabalho` (R6.10). */
export class DefinirHorarioDeTrabalhoDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: {
      fusoHorario: 'America/Sao_Paulo',
      dias: {
        '1': [
          { inicio: '08:00', fim: '12:00' },
          { inicio: '13:00', fim: '18:00' },
        ],
      },
    },
    description:
      'Mesmo formato da janela do follow-up do SDR: `{fusoHorario, dias}` com dias de 0 (domingo) a 6 e intervalos `HH:MM`–`HH:MM` (até 6 por dia, sem sobreposição). `null` volta ao padrão (seg–sex 08:00–18:00, America/Sao_Paulo).',
  })
  @IsDefined({ message: 'é obrigatório (use null para voltar ao padrão)' })
  @ValidateIf((_objeto, valor) => valor !== null)
  @IsObject({ message: 'deve ser um objeto com o fuso e os dias' })
  horarioDeTrabalho: Record<string, unknown> | null;
}

export class HorarioDeTrabalhoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'O horário em vigor (o padrão quando a pessoa não definiu).',
  })
  horarioDeTrabalho: Record<string, unknown>;

  @ApiProperty({ description: 'Falso = usando o padrão.' })
  horarioDeTrabalhoDefinido: boolean;
}
