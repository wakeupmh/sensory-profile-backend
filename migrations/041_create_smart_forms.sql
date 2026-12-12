-- Vela Smart Forms: reusable AI-parsed form templates (user-scoped) and
-- child-scoped form submissions with smart pre-fill metadata and print layout
-- overrides.

CREATE TABLE smart_form_templates (
  id                 UUID PRIMARY KEY,
  user_id            TEXT NOT NULL,
  title              VARCHAR(255) NOT NULL,
  source_filename    VARCHAR(255) NOT NULL,
  source_mime        VARCHAR(150) NOT NULL,
  source_s3_key      TEXT NOT NULL UNIQUE,
  page_count         SMALLINT NOT NULL DEFAULT 1 CHECK (page_count BETWEEN 1 AND 15),
  page_s3_keys       JSONB NOT NULL DEFAULT '[]'::jsonb,
  parsed_pages_count SMALLINT NOT NULL DEFAULT 0 CHECK (parsed_pages_count >= 0),
  parsing_started_at TIMESTAMPTZ NULL,
  schema_json        JSONB NULL,
  has_acroform       BOOLEAN NOT NULL DEFAULT false,
  status             VARCHAR(20) NOT NULL DEFAULT 'uploading'
                       CHECK (status IN ('uploading', 'parsing', 'ready', 'failed')),
  error_message      TEXT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_smart_form_templates_user_created
  ON smart_form_templates(user_id, created_at DESC);

CREATE OR REPLACE TRIGGER trg_smart_form_templates_updated_at
  BEFORE UPDATE ON smart_form_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE smart_form_templates ENABLE ROW LEVEL SECURITY;

CREATE TABLE smart_form_submissions (
  id                    UUID PRIMARY KEY,
  template_id           UUID NOT NULL REFERENCES smart_form_templates(id) ON DELETE CASCADE,
  child_id              UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  user_id               TEXT NOT NULL,
  author_user_id        TEXT NULL,
  title                 VARCHAR(255) NOT NULL,
  answers_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
  prefill_meta_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  layout_overrides_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_step          INTEGER NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  status                VARCHAR(20) NOT NULL DEFAULT 'draft'
                          CHECK (status IN ('draft', 'completed')),
  completed_at          TIMESTAMPTZ NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_smart_form_submissions_user_child
  ON smart_form_submissions(user_id, child_id, updated_at DESC);
CREATE INDEX idx_smart_form_submissions_template
  ON smart_form_submissions(template_id);
CREATE INDEX idx_smart_form_submissions_author_user_id
  ON smart_form_submissions(author_user_id) WHERE author_user_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trg_smart_form_submissions_updated_at
  BEFORE UPDATE ON smart_form_submissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE smart_form_submissions ENABLE ROW LEVEL SECURITY;
