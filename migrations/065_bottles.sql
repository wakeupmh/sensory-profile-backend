-- "Garrafa ao mar".
--
-- carer_bottles: um momento bom, guardado em uma frase por quem cuida. Como
-- caregiver_checkins, é chaveado pela pessoa, nunca por uma criança, e é
-- PRIVADO: nenhum relatório, compartilhamento ou equipe lê.
CREATE TABLE IF NOT EXISTS carer_bottles (
  id          UUID PRIMARY KEY,
  user_id     TEXT NOT NULL,
  body        TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  opened_at   TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS carer_bottles_user_created_idx
  ON carer_bottles (user_id, created_at DESC);

-- handoff_bottles: um turno passado que vai por link para quem não tem conta
-- e volta com um toque. `lines` é a cópia do que a família escolheu mostrar;
-- crises e anotações dos registros nunca entram. Só o hash do token fica
-- guardado. `seen_at`: quando quem mandou viu a resposta.
CREATE TABLE IF NOT EXISTS handoff_bottles (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  handoff_id      UUID NOT NULL REFERENCES care_handoffs(id) ON DELETE CASCADE,
  author_user_id  TEXT NOT NULL,
  token_hash      TEXT NOT NULL UNIQUE,
  recipient_label VARCHAR(80) NOT NULL,
  lines           JSONB NOT NULL DEFAULT '[]'::jsonb,
  note            TEXT NULL CHECK (note IS NULL OR char_length(note) <= 1000),
  reply           TEXT NULL CHECK (reply IN ('read', 'helped', 'could_not')),
  replied_at      TIMESTAMPTZ NULL,
  seen_at         TIMESTAMPTZ NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_handoff_bottles_child ON handoff_bottles (child_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_handoff_bottles_handoff ON handoff_bottles (handoff_id);
CREATE INDEX IF NOT EXISTS idx_handoff_bottles_author ON handoff_bottles (author_user_id, replied_at DESC);

-- "Pedir a outra pessoa": saber que a resposta chegou. O que já tinha sido
-- respondido antes desta versão conta como visto, para não virar novidade.
ALTER TABLE smart_form_parts ADD COLUMN IF NOT EXISTS seen_at TIMESTAMPTZ NULL;
UPDATE smart_form_parts SET seen_at = answered_at WHERE answered_at IS NOT NULL AND seen_at IS NULL;
