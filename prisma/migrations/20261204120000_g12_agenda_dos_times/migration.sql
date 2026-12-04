-- G12 (R6.8–R6.10): agenda dos times. Só acréscimos.
--
-- - usuarios.horario_de_trabalho: horário de trabalho da pessoa (mesmo formato da janela do follow-up do
--   SDR: {fusoHorario, dias:{"1":[{inicio,fim}]}}); nulo = padrão (seg–sex 08:00–18:00, America/Sao_Paulo).
-- - índice parcial das reuniões pendentes por responsável e início, para a agenda e a checagem de conflitos.

ALTER TABLE "usuarios" ADD COLUMN "horario_de_trabalho" JSONB;

CREATE INDEX "atividades_reuniao_pendente_idx"
  ON "atividades" ("responsavel_id", "inicio_em")
  WHERE "tipo" = 'REUNIAO' AND "status" = 'PENDENTE';
