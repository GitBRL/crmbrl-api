-- G11 (revisão): o e-mail do contato convidado no evento do Google, para tirá-lo ao desmarcar
-- "Convidar o contato" ou trocar o contato, e avisá-lo ao cancelar a reunião.
ALTER TABLE "atividades" ADD COLUMN "google_convidado" TEXT;
