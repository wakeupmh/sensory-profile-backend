-- "Obrigado" em uma nota de meta: um toque de agradecimento de quem leu a nota
-- de OUTRA pessoa (família agradece um profissional, e o contrário).
--
-- Uma linha por (comentário, quem agradeceu). `user_id` é quem agradeceu, não o
-- dono da criança. Quem agradeceu nunca é exposto a quem lê a nota: a API só
-- devolve contagem e se foi "eu". O comentário some junto com a meta ou com a
-- nota (ON DELETE CASCADE).
CREATE TABLE IF NOT EXISTS goal_comment_thanks (
  comment_id  UUID NOT NULL REFERENCES goal_comments(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_goal_comment_thanks_user ON goal_comment_thanks(user_id);
