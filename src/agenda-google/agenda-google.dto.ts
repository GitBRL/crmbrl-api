import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** `GET /agenda-google/conexao` (R6.11). */
export class ConexaoDaAgendaDto {
  @ApiProperty({
    description:
      'O Admin cadastrou o app do Google em Configurações > Apps de login.',
  })
  appConfigurado: boolean;

  @ApiProperty({ description: 'Há conexão (CONECTADA ou RECONECTAR).' })
  conectada: boolean;

  @ApiPropertyOptional({
    enum: ['CONECTADA', 'RECONECTAR'],
    nullable: true,
    description:
      'RECONECTAR: o Google recusou o acesso (revogado, senha trocada, app mudou) — conecte de novo.',
  })
  estado: 'CONECTADA' | 'RECONECTAR' | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  email: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  conectadaEm: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  ultimoErro: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  ultimoErroEm: string | null;
}

/** `POST /agenda-google/conexao/iniciar` (R6.11). */
export class InicioDaConexaoGoogleDto {
  @ApiProperty({
    description:
      'Endereço do diálogo do Google (abrir numa janela). Leva o `state` assinado, de uso único, válido por 10 minutos.',
  })
  urlDialogo: string;

  @ApiProperty({ format: 'date-time' })
  expiraEm: string;

  @ApiProperty({
    description:
      'O endereço de retorno cadastrado no app do Google (para conferência).',
  })
  enderecoDeRetorno: string;
}

export class UsuarioConectadoDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty()
  nome: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  avatarUrl: string | null;
}

/** `GET /agenda-google/conexoes` (só Admin, R6.11). */
export class PessoaConectadaDto {
  @ApiProperty({ type: UsuarioConectadoDto })
  usuario: UsuarioConectadoDto;

  @ApiPropertyOptional({ nullable: true, type: String })
  email: string | null;

  @ApiProperty({ enum: ['CONECTADA', 'RECONECTAR'] })
  estado: 'CONECTADA' | 'RECONECTAR';

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  conectadaEm: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  ultimoErro: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  ultimoErroEm: string | null;
}

/** `GET /agenda-google/usuarios-conectados`. */
export class UsuariosConectadosDto {
  @ApiProperty({
    type: [String],
    description: 'Pessoas ativas com a agenda do Google CONECTADA.',
  })
  usuarioIds: string[];
}
