-- Learnings: structured, reusable knowledge entries of what worked, what failed,
-- triggers, adaptations, and operational/clinical takeaways tied to a child.

CREATE TABLE learnings (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  author_user_id  TEXT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  category        VARCHAR(40) NOT NULL CHECK (category IN (
                    'sensory', 'behavior', 'communication', 'routine',
                    'therapy', 'school', 'medical', 'factory', 'other'
                  )),
  outcome         VARCHAR(20) NOT NULL DEFAULT 'effective' CHECK (outcome IN (
                    'effective', 'ineffective', 'neutral', 'hypothesis'
                  )),
  status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN (
                    'active', 'archived'
                  )),
  source_type     VARCHAR(30) NOT NULL DEFAULT 'manual' CHECK (source_type IN (
                    'manual', 'daily_log', 'therapy_session', 'daily_report', 'ai_extracted', 'system'
                  )),
  source_id       UUID NULL,
  title           VARCHAR(200) NOT NULL,
  summary         TEXT NOT NULL,
  context         TEXT NULL,
  action_taken    TEXT NULL,
  tags            JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence      SMALLINT NULL CHECK (confidence BETWEEN 1 AND 5),
  applied_count   INTEGER NOT NULL DEFAULT 0 CHECK (applied_count >= 0),
  last_applied_at TIMESTAMPTZ NULL,
  learned_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_learnings_user_child_learned
  ON learnings(user_id, child_id, learned_at DESC);
CREATE INDEX idx_learnings_child_category_status
  ON learnings(child_id, category, status);
CREATE INDEX idx_learnings_author_user_id
  ON learnings(author_user_id) WHERE author_user_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trg_learnings_updated_at
  BEFORE UPDATE ON learnings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Defense-in-depth for Supabase PostgREST exposure: enables RLS with no public
-- policies (blocks anon/authenticated Data API roles while backend pg owner role
-- bypasses RLS and enforces domainRouter + queryUtils scoping).
ALTER TABLE learnings ENABLE ROW LEVEL SECURITY;
