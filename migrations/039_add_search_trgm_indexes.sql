CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_children_name_trgm
  ON children USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_daily_logs_notes_trgm
  ON daily_logs USING GIN (notes gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_documents_title_trgm
  ON documents USING GIN (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_documents_description_trgm
  ON documents USING GIN (description gin_trgm_ops);
