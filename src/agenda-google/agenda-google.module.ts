import { Module } from '@nestjs/common';
import { AtividadesModule } from '../atividades/atividades.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import {
  AgendaGoogleController,
  AgendaGooglePublicoController,
  SincronizacaoGoogleController,
} from './agenda-google.controller';
import { ConexaoAgendaGoogleService } from './conexao-agenda-google.service';
import { OcupadosGoogleService } from './ocupados-google.service';
import { SincronizacaoReunioesService } from './sincronizacao-reunioes.service';

/**
 * Google Agenda e Meet (G11, R6.11–R6.15): a agenda de cada pessoa (OAuth próprio, com o app de
 * Configurações > Apps de login), reunião → evento com Meet (fila `agenda-google.sincronizar-reuniao`)
 * e os horários ocupados do Google na Agenda dos times e nos conflitos (registrados no `AgendaService`).
 */
@Module({
  imports: [AtividadesModule, WebhooksModule],
  controllers: [
    AgendaGoogleController,
    AgendaGooglePublicoController,
    SincronizacaoGoogleController,
  ],
  providers: [
    ConexaoAgendaGoogleService,
    SincronizacaoReunioesService,
    OcupadosGoogleService,
  ],
  exports: [ConexaoAgendaGoogleService, OcupadosGoogleService],
})
export class AgendaGoogleModule {}
