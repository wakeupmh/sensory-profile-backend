-- Two-way notes on a goal: the family, caregivers and the professionals
-- shared on the child can talk about one goal in a single chronological
-- thread, optionally pointing at a progress entry.
--
-- `user_id` is ALWAYS the child's owner (same as goals.user_id), so the row
-- cascades away with the goal / child. `author_user_id` is who wrote it, and
-- is the only person who may edit or delete it. There is no `child_id`: the
-- comment is reached only through its goal, whose access is checked first
-- (same shape as goal_progress_entries).
--
-- author_name / author_specialty are a snapshot taken at write time. There
-- is no users table to join to (auth lives in Supabase), and the comments of
-- someone who erases their account are deleted by AccountErasureService, so
-- the snapshot never outlives its author.
CREATE TABLE IF NOT EXISTS goal_comments (
  id                 UUID PRIMARY KEY,
  user_id            TEXT NOT NULL,
  goal_id            UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  progress_entry_id  UUID NULL REFERENCES goal_progress_entries(id) ON DELETE SET NULL,
  author_user_id     TEXT NOT NULL,
  author_role        VARCHAR(20) NOT NULL CHECK (author_role IN ('family', 'professional')),
  author_name        TEXT NULL,
  author_specialty   TEXT NULL,
  professional_id    UUID NULL REFERENCES professionals(id) ON DELETE SET NULL,
  content            TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_goal_comments_goal_created ON goal_comments(goal_id, created_at);
CREATE INDEX IF NOT EXISTS idx_goal_comments_author ON goal_comments(author_user_id);

CREATE OR REPLACE TRIGGER trg_goal_comments_updated_at
  BEFORE UPDATE ON goal_comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
