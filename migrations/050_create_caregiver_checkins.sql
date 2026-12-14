-- "E você, como está hoje?": the carer's own check-in. Keyed by the user,
-- never by a child, and PRIVATE: no share, report or care-team path reads it.
-- It leaves with the account (AccountErasureService) and goes out in the
-- user's own data export.
CREATE TABLE IF NOT EXISTS caregiver_checkins (
  id UUID PRIMARY KEY,
  user_id TEXT NOT NULL,
  level SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 5),
  note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 280),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS caregiver_checkins_user_created_idx
  ON caregiver_checkins (user_id, created_at DESC);
