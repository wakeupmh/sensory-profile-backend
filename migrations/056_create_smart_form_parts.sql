-- "Pedir a outra pessoa": um link com só algumas perguntas de um formulário.
--
-- A família escolhe perguntas ("isso é com a escola") e manda um link para
-- quem sabe responder. Quem abre o link não tem conta: vê só o título do
-- formulário, o primeiro nome da criança e as perguntas escolhidas — copiadas
-- em `questions` na hora do pedido, para o link nunca expor o resto.
-- Guardamos só o hash do token. As respostas entram no formulário como
-- sugestão a confirmar ("Respondido por …"), nunca como resposta final.
CREATE TABLE IF NOT EXISTS smart_form_parts (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  submission_id   UUID NOT NULL REFERENCES smart_form_submissions(id) ON DELETE CASCADE,
  author_user_id  TEXT,
  token_hash      TEXT NOT NULL UNIQUE,
  recipient_label VARCHAR(80) NOT NULL,
  questions       JSONB NOT NULL,
  answers         JSONB,
  answered_at     TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_smart_form_parts_submission ON smart_form_parts(submission_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_smart_form_parts_child ON smart_form_parts(child_id);
CREATE INDEX IF NOT EXISTS idx_smart_form_parts_user ON smart_form_parts(user_id);
CREATE INDEX IF NOT EXISTS idx_smart_form_parts_author ON smart_form_parts(author_user_id);
