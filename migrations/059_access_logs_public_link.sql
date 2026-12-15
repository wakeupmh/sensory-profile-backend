-- Leituras feitas por link público (sem sessão): página "Quem eu sou", resumo
-- consolidado, formulário de terceiros, anamnese e calendário .ics. Não há um
-- usuário que leu, então `actor_user_id` passa a aceitar NULL, e `via` diz por
-- qual caminho a leitura chegou ('public_link'). O token do link NUNCA entra
-- aqui: `resource_id` guarda o id da linha de compartilhamento.
--
-- Invariante: toda linha tem ou um ator ou um `via`. Linha sem nenhum dos dois
-- seria uma leitura sem autoria, e a trilha perderia o sentido.

ALTER TABLE access_logs ALTER COLUMN actor_user_id DROP NOT NULL;

ALTER TABLE access_logs ADD COLUMN via TEXT NULL;

ALTER TABLE access_logs ADD CONSTRAINT access_logs_via_check
  CHECK (via IS NULL OR via IN ('public_link'));

ALTER TABLE access_logs ADD CONSTRAINT access_logs_actor_or_via_check
  CHECK (actor_user_id IS NOT NULL OR via IS NOT NULL);
