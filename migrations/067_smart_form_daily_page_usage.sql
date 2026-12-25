-- Persistent daily page counter for Smart Form AI reads per user.
-- Keyed by (user_id, usage_day) where usage_day is the São Paulo calendar day
-- ('YYYY-MM-DD'). Deleting or re-parsing a template never resets this counter.
CREATE TABLE IF NOT EXISTS smart_form_daily_page_usage (
  user_id     TEXT NOT NULL,
  usage_day   TEXT NOT NULL,
  pages_read  INTEGER NOT NULL DEFAULT 0,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, usage_day)
);

CREATE INDEX IF NOT EXISTS idx_smart_form_daily_page_usage_day
  ON smart_form_daily_page_usage(usage_day);

ALTER TABLE smart_form_daily_page_usage ENABLE ROW LEVEL SECURITY;
