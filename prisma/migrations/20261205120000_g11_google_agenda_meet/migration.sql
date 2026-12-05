-- G11 (R6.11–R6.15): Google Agenda e Meet. Só acréscimos.
--
-- - Provedor GOOGLE nos apps de login (o valor novo não é usado nesta migration).
-- - conexoes_agenda_google: a agenda do Google de cada pessoa (OAuth do próprio usuário), tokens cifrados.
-- - atividades: opções do Meet/convite e o estado do evento no Google (id, links, sincronização).

ALTER TYPE "aplicativo_de_login" ADD VALUE IF NOT EXISTS 'GOOGLE';

CREATE TYPE "sincronizacao_google" AS ENUM ('PENDENTE', 'OK', 'ERRO');
CREATE TYPE "estado_agenda_google" AS ENUM ('PENDENTE', 'CONECTADA', 'RECONECTAR');

CREATE TABLE "conexoes_agenda_google" (
    "id" UUID NOT NULL,
    "usuario_id" UUID NOT NULL,
    "estado" "estado_agenda_google" NOT NULL DEFAULT 'PENDENTE',
    "email" TEXT,
    "google_sub" TEXT,
    "refresh_cifrado" TEXT,
    "acesso_cifrado" TEXT,
    "acesso_expira_em" TIMESTAMPTZ(3),
    "escopos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conectada_em" TIMESTAMPTZ(3),
    "ultimo_erro" TEXT,
    "ultimo_erro_em" TIMESTAMPTZ(3),
    "estado_hash" TEXT,
    "estado_expira_em" TIMESTAMPTZ(3),
    "criado_em" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizado_em" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conexoes_agenda_google_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "conexoes_agenda_google_usuario_id_key" ON "conexoes_agenda_google"("usuario_id");
CREATE INDEX "conexoes_agenda_google_estado_idx" ON "conexoes_agenda_google"("estado");

ALTER TABLE "conexoes_agenda_google"
  ADD CONSTRAINT "conexoes_agenda_google_usuario_id_fkey" FOREIGN KEY ("usuario_id")
  REFERENCES "usuarios"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "atividades"
  ADD COLUMN "gerar_meet" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "convidar_contato" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "google_evento_id" TEXT,
  ADD COLUMN "google_usuario_id" UUID,
  ADD COLUMN "google_evento_link" TEXT,
  ADD COLUMN "meet_link" TEXT,
  ADD COLUMN "google_versao" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "google_conteudo" TEXT,
  ADD COLUMN "google_sincronizacao" "sincronizacao_google",
  ADD COLUMN "google_sincronizacao_erro" TEXT,
  ADD COLUMN "google_sincronizado_em" TIMESTAMPTZ(3);

-- Saúde do sistema: as reuniões com erro de sincronização.
CREATE INDEX "atividades_google_erro_idx" ON "atividades" ("google_sincronizado_em")
  WHERE "google_sincronizacao" = 'ERRO'::"sincronizacao_google";
