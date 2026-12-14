-- "Passar o turno": quem sai de perto da criança deixa um resumo do que foi
-- registrado desde o turno anterior (ou das últimas 12 horas) e um recado.
--
-- `user_id` é SEMPRE o dono da criança (como em daily_logs), para que a linha
-- saia junto com a criança. `author_user_id` é quem passou o turno: a única
-- pessoa que pode apagar o próprio turno. `author_name` é um snapshot do nome
-- de exibição no momento da escrita (mesma fonte de goal_comments); nunca sai
-- do e-mail. `summary` é o resumo montado pelo servidor, não pelo cliente.
CREATE TABLE IF NOT EXISTS care_handoffs (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  author_user_id  TEXT NOT NULL,
  author_name     TEXT NULL,
  period_start    TIMESTAMPTZ NOT NULL,
  period_end      TIMESTAMPTZ NOT NULL,
  summary         JSONB NOT NULL DEFAULT '{}'::jsonb,
  note            TEXT NULL CHECK (note IS NULL OR char_length(note) <= 1000),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_care_handoffs_child_created
  ON care_handoffs (child_id, created_at DESC);
