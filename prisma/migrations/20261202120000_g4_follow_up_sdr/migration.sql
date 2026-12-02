-- G4 (R31.26): follow-up configurável do SDR com IA. Só acréscimos.
--
-- - sdr_configuracoes.follow_up: a configuração (desligada por padrão: manda mensagem a lead real);
-- - sdr_canais.template_follow_up: template aprovado do WhatsApp oficial para fora da janela de 24 h;
-- - sdr_conversas.follow_up_enviados / follow_up_proximo_em: o agendamento de cada conversa, com o
--   índice da varredura (situação + vencimento);
-- - tipo de decisão FOLLOW_UP;
-- - gatilho: toda mudança de situação do SDR (`situacao` ou `situacao_desde`: humano assumiu,
--   passada, qualificada, desqualificada, encerrada, devolvida, chamada pelo fluxo) zera o agendamento.
--   Assim nenhum caminho, atual ou futuro, deixa um follow-up vencido para trás.
-- As tabelas sdr_* não estão na RLS da U1 (20261112150000_u1_rls): nada a acrescentar.

ALTER TYPE "tipo_decisao_sdr" ADD VALUE 'FOLLOW_UP';

ALTER TABLE "sdr_configuracoes"
  ADD COLUMN "follow_up" JSONB NOT NULL DEFAULT '{"ativo": false, "horario": {"tipo": "PROPRIO", "janela": {"dias": {"1": [{"fim": "20:00", "inicio": "08:00"}], "2": [{"fim": "20:00", "inicio": "08:00"}], "3": [{"fim": "20:00", "inicio": "08:00"}], "4": [{"fim": "20:00", "inicio": "08:00"}], "5": [{"fim": "20:00", "inicio": "08:00"}], "6": [{"fim": "14:00", "inicio": "08:00"}]}, "fusoHorario": "America/Sao_Paulo"}}, "aoTerminar": {"acao": "ENCERRAR", "esperaMinutos": 1440}, "tentativas": [{"modo": "IA", "instrucao": "Retome a conversa de forma leve, lembrando o último assunto, e faça uma pergunta simples.", "esperaMinutos": 60}, {"modo": "IA", "instrucao": "Pergunte se ficou alguma dúvida e ofereça ajuda com o próximo passo, sem pressionar.", "esperaMinutos": 1440}, {"modo": "TEXTO", "texto": "Oi, {{contato.primeiroNome}}! Vou encerrar nosso atendimento por aqui, mas é só me chamar quando quiser continuar.", "esperaMinutos": 4320}]}';

ALTER TABLE "sdr_canais" ADD COLUMN "template_follow_up" JSONB;

ALTER TABLE "sdr_conversas"
  ADD COLUMN "follow_up_enviados" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "follow_up_proximo_em" TIMESTAMPTZ(3);

CREATE INDEX "sdr_conversas_situacao_follow_up_proximo_em_idx"
  ON "sdr_conversas"("situacao", "follow_up_proximo_em");

CREATE FUNCTION "sdr_conversas_zerar_follow_up"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."situacao" IS DISTINCT FROM OLD."situacao"
     OR NEW."situacao_desde" IS DISTINCT FROM OLD."situacao_desde" THEN
    NEW."follow_up_proximo_em" := NULL;
    NEW."follow_up_enviados" := 0;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "sdr_conversas_follow_up_zerado"
  BEFORE UPDATE OF "situacao", "situacao_desde" ON "sdr_conversas"
  FOR EACH ROW
  EXECUTE FUNCTION "sdr_conversas_zerar_follow_up"();
