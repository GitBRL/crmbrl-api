-- G6 (R31.27): prospecção pela IA — o SDR inicia a conversa com contatos da base. Só acréscimos.
--
-- - sdr_prospeccoes: a prospecção (canal, objetivo, abertura pela IA ou por template, público, limites,
--   horário e situação), com o índice da varredura (situação + próximo envio);
-- - sdr_prospeccoes_contatos: um item por contato (único por prospecção), com os índices da reivindicação
--   (prospecção + situação + ordem), dos limites do dia (situação + enviado em) e da recuperação
--   (situação + reivindicado em);
-- - sdr_conversas.prospeccao_id: a prospecção que abriu a conversa (origem `prospeccao`);
-- - sdr_configuracoes.prospeccao: limite diário por canal e intervalo mínimo entre duas prospecções;
-- - enums de situação da prospecção e do item e o modo de abertura.
-- As tabelas sdr_* não estão na RLS da U1 (20261112150000_u1_rls): nada a acrescentar.

CREATE TYPE "status_prospeccao_sdr" AS ENUM ('AGENDADA', 'EM_ANDAMENTO', 'PAUSADA', 'CONCLUIDA', 'CANCELADA');

CREATE TYPE "status_item_prospeccao_sdr" AS ENUM ('PENDENTE', 'ENVIANDO', 'ENVIADO', 'IGNORADO', 'FALHOU', 'CANCELADO');

CREATE TYPE "abertura_prospeccao_sdr" AS ENUM ('IA', 'TEMPLATE');

ALTER TABLE "sdr_configuracoes"
  ADD COLUMN "prospeccao" JSONB NOT NULL DEFAULT '{"limiteDiarioPorCanal": 60, "intervaloMinimoDias": 30}';

ALTER TABLE "sdr_conversas" ADD COLUMN "prospeccao_id" UUID;

CREATE INDEX "sdr_conversas_prospeccao_id_idx" ON "sdr_conversas"("prospeccao_id");

CREATE TABLE "sdr_prospeccoes" (
    "id" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "canal_id" UUID NOT NULL,
    "objetivo" TEXT NOT NULL,
    "abertura" "abertura_prospeccao_sdr" NOT NULL,
    "template" JSONB,
    "tipo_publico" TEXT NOT NULL DEFAULT 'CONTATOS',
    "segmento" JSONB,
    "limite_por_dia" INTEGER NOT NULL DEFAULT 40,
    "intervalo_minimo_segundos" INTEGER NOT NULL DEFAULT 120,
    "intervalo_maximo_segundos" INTEGER NOT NULL DEFAULT 300,
    "horario" JSONB NOT NULL,
    "status" "status_prospeccao_sdr" NOT NULL DEFAULT 'EM_ANDAMENTO',
    "area" TEXT,
    "criado_por_id" UUID,
    "inicio_em" TIMESTAMPTZ(3),
    "proximo_envio_em" TIMESTAMPTZ(3),
    "pausada_em" TIMESTAMPTZ(3),
    "pausa_motivo" TEXT,
    "concluida_em" TIMESTAMPTZ(3),
    "cancelada_em" TIMESTAMPTZ(3),
    "total" INTEGER NOT NULL DEFAULT 0,
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sdr_prospeccoes_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "sdr_prospeccoes_contatos" (
    "id" UUID NOT NULL,
    "prospeccao_id" UUID NOT NULL,
    "contato_id" UUID NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "status" "status_item_prospeccao_sdr" NOT NULL DEFAULT 'PENDENTE',
    "motivo" TEXT,
    "detalhe" TEXT,
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "reivindicado_em" TIMESTAMPTZ(3),
    "proxima_tentativa_em" TIMESTAMPTZ(3),
    "enviado_em" TIMESTAMPTZ(3),
    "conversa_id" UUID,
    "mensagem_id" UUID,
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sdr_prospeccoes_contatos_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sdr_prospeccoes_status_proximo_envio_em_idx" ON "sdr_prospeccoes"("status", "proximo_envio_em");

CREATE INDEX "sdr_prospeccoes_area_idx" ON "sdr_prospeccoes"("area");

CREATE INDEX "sdr_prospeccoes_criado_por_id_idx" ON "sdr_prospeccoes"("criado_por_id");

CREATE INDEX "sdr_prospeccoes_criado_em_idx" ON "sdr_prospeccoes"("criado_em");

CREATE UNIQUE INDEX "sdr_prospeccoes_contatos_prospeccao_id_contato_id_key" ON "sdr_prospeccoes_contatos"("prospeccao_id", "contato_id");

CREATE INDEX "sdr_prospeccoes_contatos_prospeccao_id_status_ordem_idx" ON "sdr_prospeccoes_contatos"("prospeccao_id", "status", "ordem");

CREATE INDEX "sdr_prospeccoes_contatos_contato_id_status_enviado_em_idx" ON "sdr_prospeccoes_contatos"("contato_id", "status", "enviado_em");

CREATE INDEX "sdr_prospeccoes_contatos_status_enviado_em_idx" ON "sdr_prospeccoes_contatos"("status", "enviado_em");

CREATE INDEX "sdr_prospeccoes_contatos_status_reivindicado_em_idx" ON "sdr_prospeccoes_contatos"("status", "reivindicado_em");

ALTER TABLE "sdr_prospeccoes" ADD CONSTRAINT "sdr_prospeccoes_canal_id_fkey" FOREIGN KEY ("canal_id") REFERENCES "canais"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "sdr_prospeccoes_contatos" ADD CONSTRAINT "sdr_prospeccoes_contatos_prospeccao_id_fkey" FOREIGN KEY ("prospeccao_id") REFERENCES "sdr_prospeccoes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sdr_prospeccoes_contatos" ADD CONSTRAINT "sdr_prospeccoes_contatos_contato_id_fkey" FOREIGN KEY ("contato_id") REFERENCES "contatos"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
