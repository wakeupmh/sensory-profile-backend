-- "Dei agora": cada dose dada de um medicamento, com a hora.
--
-- Responde a pergunta da troca de turno: "já deram o remédio da tarde?".
-- `user_id` é o dono da criança (como em `medications`); `author_user_id` é
-- quem de fato deu a dose (o próprio dono, um cuidador delegado ou alguém do
-- care team). A dose some com o medicamento ou com a criança (CASCADE).
CREATE TABLE IF NOT EXISTS medication_doses (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  medication_id   UUID NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  author_user_id  TEXT,
  given_at        TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_medication_doses_child_given ON medication_doses(child_id, given_at DESC);
CREATE INDEX IF NOT EXISTS idx_medication_doses_medication ON medication_doses(medication_id, given_at DESC);
CREATE INDEX IF NOT EXISTS idx_medication_doses_user ON medication_doses(user_id);
CREATE INDEX IF NOT EXISTS idx_medication_doses_author ON medication_doses(author_user_id);
