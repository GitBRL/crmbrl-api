import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { HorarioDto } from '../../atendimento/dto/canal-atendimento.dto';
import { PaginacaoDto } from '../../comum/paginacao/paginacao';
import {
  AlvoCriterioSdr,
  ModoSdr,
  TipoCriterioSdr,
  TipoDecisaoSdr,
} from '../../generated/prisma/client';
import {
  ACOES_AO_TERMINAR,
  MODOS_DO_FOLLOW_UP,
  TIPOS_DE_HORARIO_DO_FOLLOW_UP,
} from '../follow-up';
import {
  ESFORCOS_DO_SDR,
  LIMITES_DO_SDR as L,
  MODELOS_DO_SDR,
} from '../sdr.constantes';

const aparar = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

function texto(minimo: number, maximo: number) {
  return [
    IsString({ message: 'deve ser um texto' }),
    MinLength(minimo, { message: `deve ter no mínimo ${minimo} caracteres` }),
    MaxLength(maximo, { message: `deve ter no máximo ${maximo} caracteres` }),
    Transform(aparar),
  ];
}

function aplicar(decoradores: PropertyDecorator[]): PropertyDecorator {
  return (alvo, chave) => {
    for (const d of decoradores) {
      d(alvo, chave);
    }
  };
}

function inteiro(minimo: number, maximo: number): PropertyDecorator {
  return aplicar([
    IsInt({ message: 'deve ser um número inteiro' }),
    Min(minimo, { message: `deve ser no mínimo ${minimo}` }),
    Max(maximo, { message: `deve ser no máximo ${maximo}` }),
  ]);
}

// ---------------------------------------------------------------------------
// Configuração geral
// ---------------------------------------------------------------------------

export class RegrasDePassagemDto {
  @ApiPropertyOptional({ description: 'O lead pede uma pessoa.' })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  pedidoHumano?: boolean;

  @ApiPropertyOptional({ description: 'Assunto sensível ou fora do escopo.' })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  assuntoSensivel?: boolean;

  @ApiPropertyOptional({ description: 'A IA sem confiança.' })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  baixaConfianca?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1,
    description:
      'Confiança mínima (0 a 1) para gravar um critério e para qualificar.',
  })
  @IsOptional()
  @IsNumber({}, { message: 'deve ser um número' })
  @Min(0, { message: 'deve ser no mínimo 0' })
  @Max(1, { message: 'deve ser no máximo 1' })
  confiancaMinima?: number;

  @ApiPropertyOptional({ description: 'Limite de mensagens sem avanço.' })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  semAvanco?: boolean;

  @ApiPropertyOptional({ description: 'Reclamação.' })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  reclamacao?: boolean;
}

// ---------------------------------------------------------------------------
// Follow-up (R31.26). As classes abaixo documentam o formato; quem valida é o
// serviço (422 com `detalhes.campos`, por exemplo `followUp.tentativas.0.esperaMinutos`).
// ---------------------------------------------------------------------------

export class TentativaDeFollowUpSdrDto {
  @ApiProperty({
    minimum: L.followUpEsperaMinutos.min,
    maximum: L.followUpEsperaMinutos.max,
    description:
      'Minutos de espera: a 1ª conta da última mensagem da IA sem resposta do lead; cada uma das seguintes, da anterior.',
    example: 60,
  })
  esperaMinutos: number;

  @ApiProperty({
    enum: MODOS_DO_FOLLOW_UP,
    description:
      '`IA` (o Claude escreve seguindo a instrução) ou `TEXTO` (texto fixo, sem tokens).',
  })
  modo: (typeof MODOS_DO_FOLLOW_UP)[number];

  @ApiPropertyOptional({
    minLength: L.followUpInstrucao.min,
    maxLength: L.followUpInstrucao.max,
    description: 'Modo `IA`: o que a IA deve fazer nesta tentativa.',
  })
  instrucao?: string;

  @ApiPropertyOptional({
    minLength: L.followUpTexto.min,
    maxLength: L.followUpTexto.max,
    description:
      'Modo `TEXTO`: o texto, com as variáveis das respostas rápidas (`{{contato.primeiroNome}}`…; `usuario.*` = a assistente).',
  })
  texto?: string;
}

export class HorarioDoFollowUpSdrDto {
  @ApiProperty({
    enum: TIPOS_DE_HORARIO_DO_FOLLOW_UP,
    description:
      '`QUALQUER` (a qualquer hora), `CANAL` (o horário de atendimento do canal; sem horário = qualquer hora) ou `PROPRIO` (a `janela`). Fora do horário, a tentativa espera a próxima abertura.',
  })
  tipo: (typeof TIPOS_DE_HORARIO_DO_FOLLOW_UP)[number];

  @ApiPropertyOptional({
    type: HorarioDto,
    description:
      'Obrigatória com `tipo = PROPRIO` (o formato do horário do canal).',
  })
  janela?: HorarioDto;
}

export class AoTerminarDoFollowUpSdrDto {
  @ApiProperty({
    minimum: L.followUpEsperaMinutos.min,
    maximum: L.followUpEsperaMinutos.max,
    description: 'Minutos sem resposta depois da última tentativa.',
  })
  esperaMinutos: number;

  @ApiProperty({
    enum: ACOES_AO_TERMINAR,
    description:
      '`MANTER` (deixar com a IA), `ENCERRAR` (resolver a conversa, sem pesquisa), `PASSAR_EQUIPE` (passar para a equipe, sem mensagem) ou `DESQUALIFICAR`.',
  })
  acao: (typeof ACOES_AO_TERMINAR)[number];
}

export class FollowUpSdrDto {
  @ApiPropertyOptional({
    description:
      'Liga o follow-up (padrão: desligado). Só vale nos canais em modo automático.',
  })
  ativo?: boolean;

  @ApiPropertyOptional({
    type: [TentativaDeFollowUpSdrDto],
    minItems: L.followUpTentativas.min,
    maxItems: L.followUpTentativas.max,
  })
  tentativas?: TentativaDeFollowUpSdrDto[];

  @ApiPropertyOptional({ type: HorarioDoFollowUpSdrDto })
  horario?: HorarioDoFollowUpSdrDto;

  @ApiPropertyOptional({ type: AoTerminarDoFollowUpSdrDto })
  aoTerminar?: AoTerminarDoFollowUpSdrDto;
}

export class VariaveisDoTemplateFollowUpSdrDto {
  @ApiProperty({
    type: [String],
    maxItems: L.templateVariaveis,
    description:
      'Um valor por variável do corpo do template, na ordem; aceita as variáveis `{{contato.primeiroNome}}`…',
  })
  corpo: string[];
}

export class TemplateFollowUpSdrDto {
  @ApiProperty({ description: 'Nome do template aprovado no canal.' })
  nome: string;

  @ApiProperty({ example: 'pt_BR' })
  idioma: string;

  @ApiPropertyOptional({ type: VariaveisDoTemplateFollowUpSdrDto })
  variaveis?: VariaveisDoTemplateFollowUpSdrDto;
}

export class ProspeccaoSdrDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 1000,
    description:
      'Envios por dia em cada canal, somando todas as prospecções (protege o número do WhatsApp).',
  })
  limiteDiarioPorCanal?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 365,
    description:
      'Dias mínimos entre duas prospecções do mesmo contato (0 = pode prospectar de novo no mesmo dia).',
  })
  intervaloMinimoDias?: number;
}

/** `PUT /sdr/configuracao`: parcial. */
export class AtualizarConfiguracaoSdrDto {
  @ApiPropertyOptional({ description: 'Nome da assistente.' })
  @IsOptional()
  @aplicar(texto(L.nomeAssistente.min, L.nomeAssistente.max))
  nomeAssistente?: string;

  @ApiPropertyOptional({ description: 'Tom da conversa.' })
  @IsOptional()
  @aplicar(texto(L.tom.min, L.tom.max))
  tom?: string;

  @ApiPropertyOptional({
    description:
      'Apresentação obrigatória como assistente virtual ("Sou a Bia, assistente virtual da BRL").',
  })
  @IsOptional()
  @aplicar(texto(L.apresentacao.min, L.apresentacao.max))
  apresentacao?: string;

  @ApiPropertyOptional({ description: 'Mensagem de passagem para humano.' })
  @IsOptional()
  @aplicar(texto(L.mensagemPassagem.min, L.mensagemPassagem.max))
  mensagemPassagem?: string;

  @ApiPropertyOptional({
    enum: MODELOS_DO_SDR.map((m) => m.id),
    description: 'Modelo do Claude.',
  })
  @IsOptional()
  @IsIn(MODELOS_DO_SDR.map((m) => m.id), { message: 'modelo não aceito' })
  modelo?: string;

  @ApiPropertyOptional({ enum: ESFORCOS_DO_SDR })
  @IsOptional()
  @IsIn([...ESFORCOS_DO_SDR], { message: 'use low, medium ou high' })
  esforco?: string;

  @ApiPropertyOptional({
    description: 'Segundos de espera para agrupar mensagens seguidas do lead.',
  })
  @IsOptional()
  @inteiro(L.esperaAgrupamentoSegundos.min, L.esperaAgrupamentoSegundos.max)
  esperaAgrupamentoSegundos?: number;

  @ApiPropertyOptional({ description: 'Mensagens da IA por conversa.' })
  @IsOptional()
  @inteiro(L.maxMensagensPorConversa.min, L.maxMensagensPorConversa.max)
  maxMensagensPorConversa?: number;

  @ApiPropertyOptional({
    description: 'Mensagens seguidas sem avanço na qualificação.',
  })
  @IsOptional()
  @inteiro(L.maxMensagensSemAvanco.min, L.maxMensagensSemAvanco.max)
  maxMensagensSemAvanco?: number;

  @ApiPropertyOptional({ description: 'Tokens por conversa.' })
  @IsOptional()
  @inteiro(L.maxTokensPorConversa.min, L.maxTokensPorConversa.max)
  maxTokensPorConversa?: number;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Orçamento mensal de tokens. `null` = sem orçamento.',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @inteiro(L.orcamentoMensalTokens.min, L.orcamentoMensalTokens.max)
  orcamentoMensalTokens?: number | null;

  @ApiPropertyOptional({
    description: 'Nota mínima para qualificar (0 a 100).',
  })
  @IsOptional()
  @inteiro(L.nota.min, L.nota.max)
  notaMinimaQualificado?: number;

  @ApiPropertyOptional({
    description: 'Nota a partir da qual o lead é quente.',
  })
  @IsOptional()
  @inteiro(L.nota.min, L.nota.max)
  faixaQuente?: number;

  @ApiPropertyOptional({ description: 'Nota a partir da qual o lead é morno.' })
  @IsOptional()
  @inteiro(L.nota.min, L.nota.max)
  faixaMorno?: number;

  @ApiPropertyOptional({ type: RegrasDePassagemDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RegrasDePassagemDto)
  regrasPassagem?: RegrasDePassagemDto;

  @ApiPropertyOptional({
    type: FollowUpSdrDto,
    description:
      'Follow-up (R31.26). Cada parte enviada (`ativo`, `tentativas`, `horario`, `aoTerminar`) substitui a atual; validação no serviço (422 com os campos).',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  followUp?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: ProspeccaoSdrDto,
    description:
      'Prospecção pela IA (R31.27): `limiteDiarioPorCanal` (1 a 1000, padrão 60) e `intervaloMinimoDias` (0 a 365, padrão 30; 0 = sem intervalo). Cada campo enviado substitui o atual; validação no serviço (422 com os campos).',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  prospeccao?: Record<string, unknown>;
}

/** `PUT /sdr/canais/:canalId`: o modo e/ou o template do follow-up (pelo menos um). */
export class AtualizarCanalSdrDto {
  @ApiPropertyOptional({
    enum: ModoSdr,
    enumName: 'ModoSdr',
    description:
      '`DESLIGADO`, `AUTOMATICO` (a IA responde sozinha) ou `SUGESTAO` (só propõe a resposta ao atendente).',
  })
  @IsOptional()
  @IsEnum(ModoSdr, { message: 'use DESLIGADO, AUTOMATICO ou SUGESTAO' })
  modo?: ModoSdr;

  @ApiPropertyOptional({
    type: TemplateFollowUpSdrDto,
    nullable: true,
    description:
      'Só no WhatsApp oficial: template aprovado enviado como follow-up quando a janela de 24 h fechou (R31.26). `null` remove.',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsObject({ message: 'deve ser um objeto' })
  templateFollowUp?: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// Base de conhecimento
// ---------------------------------------------------------------------------

export class CriarArtigoSdrDto {
  @ApiProperty()
  @aplicar(texto(L.artigoTitulo.min, L.artigoTitulo.max))
  titulo: string;

  @ApiProperty({ description: 'Texto do artigo (preços, prazos, FAQ…).' })
  @aplicar(texto(L.artigoConteudo.min, L.artigoConteudo.max))
  conteudo: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  ativo?: boolean;

  @ApiPropertyOptional({ description: 'Ordem no prompt (menor primeiro).' })
  @IsOptional()
  @inteiro(0, 10_000)
  ordem?: number;
}

export class AtualizarArtigoSdrDto {
  @ApiPropertyOptional()
  @IsOptional()
  @aplicar(texto(L.artigoTitulo.min, L.artigoTitulo.max))
  titulo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @aplicar(texto(L.artigoConteudo.min, L.artigoConteudo.max))
  conteudo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  ativo?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @inteiro(0, 10_000)
  ordem?: number;
}

// ---------------------------------------------------------------------------
// Critérios
// ---------------------------------------------------------------------------

export class CriarCriterioSdrDto {
  @ApiProperty({
    description:
      'Identificador estável (minúsculas, números e `_`; começa com letra). Vai no prompt e na saída da IA.',
    example: 'curso',
  })
  @aplicar(texto(L.criterioChave.min, L.criterioChave.max))
  chave: string;

  @ApiProperty({ example: 'Curso de interesse' })
  @aplicar(texto(L.criterioRotulo.min, L.criterioRotulo.max))
  rotulo: string;

  @ApiProperty({ description: 'O que a IA deve descobrir e como entender.' })
  @aplicar(texto(L.criterioInstrucao.min, L.criterioInstrucao.max))
  instrucao: string;

  @ApiPropertyOptional({
    enum: TipoCriterioSdr,
    enumName: 'TipoCriterioSdr',
    default: 'TEXTO',
  })
  @IsOptional()
  @IsEnum(TipoCriterioSdr, {
    message: 'use TEXTO, OPCAO, NUMERO, DATA ou SIM_NAO',
  })
  tipo?: TipoCriterioSdr;

  @ApiPropertyOptional({
    type: [String],
    description: 'Obrigatório (2 a 20) quando o tipo é `OPCAO`.',
  })
  @IsOptional()
  @IsArray({ message: 'deve ser uma lista' })
  @ArrayMaxSize(L.criterioOpcoes, {
    message: `deve ter no máximo ${L.criterioOpcoes} opções`,
  })
  @IsString({ each: true, message: 'cada opção deve ser um texto' })
  @MaxLength(L.criterioOpcao, {
    each: true,
    message: `cada opção deve ter no máximo ${L.criterioOpcao} caracteres`,
  })
  opcoes?: string[];

  @ApiPropertyOptional({
    enum: AlvoCriterioSdr,
    enumName: 'AlvoCriterioSdr',
    default: 'NENHUM',
    description:
      'Onde gravar o valor: no contato, no negócio ou só na qualificação.',
  })
  @IsOptional()
  @IsEnum(AlvoCriterioSdr, { message: 'use NENHUM, CONTATO ou NEGOCIO' })
  alvo?: AlvoCriterioSdr;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Campo de destino: `nome`, `cargo` ou `campos.<chave>` (contato); `campos.<chave>` (negócio). Veja `GET /sdr/campos-disponiveis`.',
    example: 'campos.curso',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString({ message: 'deve ser um texto' })
  @MaxLength(110, { message: 'deve ter no máximo 110 caracteres' })
  @Transform(aparar)
  campo?: string | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @inteiro(L.peso.min, L.peso.max)
  peso?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  obrigatorio?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @inteiro(0, 10_000)
  ordem?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  ativo?: boolean;
}

/** `PUT /sdr/criterios/:id`: parcial (a chave não muda). */
export class AtualizarCriterioSdrDto {
  @ApiPropertyOptional()
  @IsOptional()
  @aplicar(texto(L.criterioRotulo.min, L.criterioRotulo.max))
  rotulo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @aplicar(texto(L.criterioInstrucao.min, L.criterioInstrucao.max))
  instrucao?: string;

  @ApiPropertyOptional({ enum: TipoCriterioSdr, enumName: 'TipoCriterioSdr' })
  @IsOptional()
  @IsEnum(TipoCriterioSdr, {
    message: 'use TEXTO, OPCAO, NUMERO, DATA ou SIM_NAO',
  })
  tipo?: TipoCriterioSdr;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray({ message: 'deve ser uma lista' })
  @ArrayMaxSize(L.criterioOpcoes, {
    message: `deve ter no máximo ${L.criterioOpcoes} opções`,
  })
  @IsString({ each: true, message: 'cada opção deve ser um texto' })
  @MaxLength(L.criterioOpcao, {
    each: true,
    message: `cada opção deve ter no máximo ${L.criterioOpcao} caracteres`,
  })
  opcoes?: string[];

  @ApiPropertyOptional({ enum: AlvoCriterioSdr, enumName: 'AlvoCriterioSdr' })
  @IsOptional()
  @IsEnum(AlvoCriterioSdr, { message: 'use NENHUM, CONTATO ou NEGOCIO' })
  alvo?: AlvoCriterioSdr;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString({ message: 'deve ser um texto' })
  @MaxLength(110, { message: 'deve ter no máximo 110 caracteres' })
  @Transform(aparar)
  campo?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @inteiro(L.peso.min, L.peso.max)
  peso?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  obrigatorio?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @inteiro(0, 10_000)
  ordem?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean({ message: 'deve ser verdadeiro ou falso' })
  ativo?: boolean;
}

export class ReordenarCriteriosSdrDto {
  @ApiProperty({
    type: [String],
    description: 'Ids dos critérios na nova ordem.',
  })
  @IsArray({ message: 'deve ser uma lista' })
  @ArrayMaxSize(L.criterios, {
    message: `deve ter no máximo ${L.criterios} ids`,
  })
  @IsUUID('all', { each: true, message: 'cada id deve ser um UUID' })
  ids: string[];
}

// ---------------------------------------------------------------------------
// Simulador
// ---------------------------------------------------------------------------

export class MensagemDoSimuladorSdrDto {
  @ApiProperty({ enum: ['lead', 'ia'] })
  @IsIn(['lead', 'ia'], { message: 'use lead ou ia' })
  papel: 'lead' | 'ia';

  @ApiProperty()
  @aplicar(texto(1, 2000))
  texto: string;
}

export class ValorDoSimuladorSdrDto {
  @ApiProperty()
  @aplicar(texto(1, 40))
  chave: string;

  @ApiPropertyOptional({
    description: 'Ignorado (a tela pode devolver o item como veio).',
  })
  @IsOptional()
  @IsString({ message: 'deve ser um texto' })
  rotulo?: string;

  @ApiProperty({
    description: 'Texto, número ou sim/não, como o turno anterior devolveu.',
  })
  @aplicar(texto(1, 300))
  valor: string;

  @ApiProperty({ minimum: 0, maximum: 1 })
  @IsNumber({}, { message: 'deve ser um número' })
  @Min(0, { message: 'deve ser no mínimo 0' })
  @Max(1, { message: 'deve ser no máximo 1' })
  confianca: number;
}

export class FollowUpDoSimuladorSdrDto {
  @ApiProperty({
    minimum: 1,
    maximum: L.followUpTentativas.max,
    description: 'Qual tentativa simular (1 = a primeira).',
  })
  @inteiro(1, L.followUpTentativas.max)
  tentativa: number;

  @ApiPropertyOptional({
    type: FollowUpSdrDto,
    description:
      'Configuração para testar antes de salvar (as partes ausentes vêm da salva). `ativo` não importa no simulador.',
  })
  @IsOptional()
  @IsObject({ message: 'deve ser um objeto' })
  configuracaoFollowUp?: Record<string, unknown>;
}

/** `POST /sdr/simulador/turno`: a conversa até aqui (sem estado no servidor). */
export class TurnoDoSimuladorSdrDto {
  @ApiProperty({
    type: [MensagemDoSimuladorSdrDto],
    description:
      'A conversa até agora, em ordem; a última precisa ser do lead. Máximo de 40 mensagens.',
  })
  @IsArray({ message: 'deve ser uma lista' })
  @ArrayMaxSize(40, { message: 'deve ter no máximo 40 mensagens' })
  @ValidateNested({ each: true })
  @Type(() => MensagemDoSimuladorSdrDto)
  mensagens: MensagemDoSimuladorSdrDto[];

  @ApiPropertyOptional({
    type: [ValorDoSimuladorSdrDto],
    description:
      'Os critérios descobertos nos turnos anteriores (devolvidos em `valores` pelo turno anterior).',
  })
  @IsOptional()
  @IsArray({ message: 'deve ser uma lista' })
  @ArrayMaxSize(L.criterios, {
    message: `deve ter no máximo ${L.criterios} valores`,
  })
  @ValidateNested({ each: true })
  @Type(() => ValorDoSimuladorSdrDto)
  valores?: ValorDoSimuladorSdrDto[];

  @ApiPropertyOptional({
    description:
      'Quantas respostas da IA já houve (padrão: contadas nas mensagens).',
  })
  @IsOptional()
  @inteiro(0, 1000)
  mensagensDaIa?: number;

  @ApiPropertyOptional({
    type: FollowUpDoSimuladorSdrDto,
    description:
      'Simula um follow-up (R31.26): o lead não respondeu; a última mensagem precisa ser da IA.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => FollowUpDoSimuladorSdrDto)
  followUp?: FollowUpDoSimuladorSdrDto;
}

// ---------------------------------------------------------------------------
// Conversas e sugestões
// ---------------------------------------------------------------------------

export class AprovarSugestaoSdrDto {
  @ApiPropertyOptional({
    description:
      'O texto a enviar, se o atendente editou a sugestão. Sem ele, vai o texto sugerido.',
  })
  @IsOptional()
  @aplicar(texto(1, 4000))
  texto?: string;
}

export class FiltroDecisoesSdrDto extends PaginacaoDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all', { message: 'deve ser um UUID' })
  conversaId?: string;

  @ApiPropertyOptional({ enum: TipoDecisaoSdr, enumName: 'TipoDecisaoSdr' })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @IsEnum(TipoDecisaoSdr, { message: 'tipo de decisão desconhecido' })
  tipo?: TipoDecisaoSdr;
}
