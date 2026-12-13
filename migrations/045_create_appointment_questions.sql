-- "Preparar a consulta": perguntas que a família quer fazer numa consulta
-- futura. Escopadas pela criança (child_id) e presas à consulta; somem junto
-- com ela. `asked_at` marca a pergunta como feita durante a consulta.

CREATE TABLE appointment_questions (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  author_user_id  TEXT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  appointment_id  UUID NOT NULL REFERENCES medical_appointments(id) ON DELETE CASCADE,
  text            VARCHAR(500) NOT NULL,
  answer          TEXT NULL,
  asked_at        TIMESTAMPTZ NULL,
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_appointment_questions_appointment
  ON appointment_questions(appointment_id, position, created_at);
CREATE INDEX idx_appointment_questions_user_child
  ON appointment_questions(user_id, child_id);
CREATE INDEX idx_appointment_questions_author_user_id
  ON appointment_questions(author_user_id) WHERE author_user_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trg_appointment_questions_updated_at
  BEFORE UPDATE ON appointment_questions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE appointment_questions ENABLE ROW LEVEL SECURITY;
