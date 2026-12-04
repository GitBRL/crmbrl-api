-- G14 (R13.31): ligações de voz pelo WhatsApp não oficial (serviço ligacoes-wa).

-- 1. Provedor novo. O valor novo não é usado nesta migration (o Postgres só o aceita depois do commit):
--    os índices e a checagem abaixo usam "diferente de TRESC_PLUS".
ALTER TYPE "provedor_ligacao" ADD VALUE IF NOT EXISTS 'WHATSAPP_NAO_OFICIAL';

ALTER TABLE "ligacoes" DROP CONSTRAINT "ligacoes_canal_conforme_provedor_check";
ALTER TABLE "ligacoes"
  ADD CONSTRAINT "ligacoes_canal_conforme_provedor_check"
  CHECK (("provedor" <> 'TRESC_PLUS' AND "canal_id" IS NOT NULL) OR "provedor" = 'TRESC_PLUS');

-- Uma ligação ativa por atendente vale para os dois WhatsApp (oficial e não oficial).
DROP INDEX "ligacoes_uma_ativa_por_atendente_key";
CREATE UNIQUE INDEX "ligacoes_uma_ativa_por_atendente_key" ON "ligacoes"("atendente_id")
  WHERE ((atendente_id IS NOT NULL) AND (provedor <> 'TRESC_PLUS'::provedor_ligacao) AND (estado IN ('CHAMANDO'::estado_ligacao, 'TOCANDO'::estado_ligacao, 'EM_ANDAMENTO'::estado_ligacao)));

-- 2. Aparelho de ligações do número não oficial.
CREATE TYPE "estado_aparelho_ligacoes" AS ENUM ('DESCONECTADO', 'PAREANDO', 'CONECTADO');

ALTER TABLE "whatsapp_numeros"
  ADD COLUMN "ligacoes_estado" "estado_aparelho_ligacoes" NOT NULL DEFAULT 'DESCONECTADO',
  ADD COLUMN "ligacoes_telefone" TEXT,
  ADD COLUMN "ligacoes_conectado_em" TIMESTAMPTZ(3),
  ADD COLUMN "ligacoes_motivo" TEXT;
