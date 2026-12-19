-- Strictly additive pg_trgm GIN indexes backing SearchService's ILIKE queries.
--
-- Migration 039 originally added pg_trgm indexes for children.name,
-- daily_logs.notes, documents.title, and documents.description. This migration
-- safely re-asserts those (IF NOT EXISTS) and adds an expression index covering
-- the structured text fields in daily_logs.data that SearchService now queries
-- (antecedent, behavior, consequence, location, meal) without indexing JSON keys.
--
-- All statements use IF NOT EXISTS and avoid CONCURRENTLY so they run safely
-- inside runMigrations()'s per-file transaction. Exception guards mirror
-- migration 039 for restricted Postgres roles lacking extension privileges.

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION
  WHEN insufficient_privilege OR undefined_object OR feature_not_supported THEN
    RAISE NOTICE 'Skipping pg_trgm extension creation: %', SQLERRM;
END $$;

DO $$
BEGIN
  CREATE INDEX IF NOT EXISTS idx_children_name_trgm
    ON children USING GIN (name gin_trgm_ops);

  CREATE INDEX IF NOT EXISTS idx_daily_logs_notes_trgm
    ON daily_logs USING GIN (notes gin_trgm_ops);

  -- Matches DAILY_LOG_DATA_TEXT_EXPR in SearchService.ts verbatim.
  CREATE INDEX IF NOT EXISTS idx_daily_logs_data_text_trgm
    ON daily_logs USING GIN (
      (
        COALESCE(data->>'antecedent', '') || ' ' ||
        COALESCE(data->>'behavior', '') || ' ' ||
        COALESCE(data->>'consequence', '') || ' ' ||
        COALESCE(data->>'location', '') || ' ' ||
        COALESCE(data->>'meal', '')
      ) gin_trgm_ops
    );

  CREATE INDEX IF NOT EXISTS idx_documents_title_trgm
    ON documents USING GIN (title gin_trgm_ops);

  CREATE INDEX IF NOT EXISTS idx_documents_description_trgm
    ON documents USING GIN (description gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_object OR feature_not_supported THEN
    RAISE NOTICE 'Skipping pg_trgm GIN indexes: %', SQLERRM;
END $$;
