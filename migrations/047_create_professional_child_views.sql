-- When a professional last opened a shared child, so the multi-patient
-- dashboard can show "what changed since your last visit". Keyed by the
-- professional's user id (one person may hold several professional
-- identities); rows go away with the child.
CREATE TABLE IF NOT EXISTS professional_child_views (
  viewer_user_id  TEXT NOT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  last_viewed_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (viewer_user_id, child_id)
);

CREATE INDEX IF NOT EXISTS idx_professional_child_views_child ON professional_child_views(child_id);
