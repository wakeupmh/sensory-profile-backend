-- Additive tables for AI response caching and distributed Lambda rate limiting.
-- Both tables are strictly additive and safe inside runMigrations()'s per-file
-- transaction. Neither stores user_id or raw client identifiers.

-- Ephemeral cache for generated AI summaries and consultation briefs.
-- Keyed by (child_id, kind, period_days) with context_hash invalidating on any
-- change to the underlying ConsolidatedSummary or model ID.
-- Cascades automatically when the child/account is deleted (LGPD Art. 18 VI).
CREATE TABLE IF NOT EXISTS ai_response_cache (
  child_id      UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('summary', 'consultation_brief')),
  period_days   INTEGER NOT NULL,
  context_hash  TEXT NOT NULL,
  response_json JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (child_id, kind, period_days)
);

CREATE INDEX IF NOT EXISTS idx_ai_response_cache_expires_at
  ON ai_response_cache(expires_at);

-- Fixed-window distributed rate-limit counters shared across AWS Lambda
-- containers and cold starts. bucket_key holds a SHA-256 digest of the raw
-- user/IP key so no raw identifiers are persisted.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  limiter_key   TEXT NOT NULL,
  bucket_key    TEXT NOT NULL,
  window_start  BIGINT NOT NULL,
  hit_count     INTEGER NOT NULL DEFAULT 1,
  expires_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (limiter_key, bucket_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expires_at
  ON rate_limit_buckets(expires_at);

-- Defense-in-depth for Supabase PostgREST: enable RLS with no public policies
-- (backend pg owner role bypasses RLS). Matches migrations 040/041/045/051/057.
ALTER TABLE ai_response_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_buckets ENABLE ROW LEVEL SECURITY;
