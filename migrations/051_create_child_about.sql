-- "Quem eu sou": uma página por criança, na voz da criança, para entregar à
-- escola ou a um novo cuidador. Seções são listas curtas guardadas em JSONB.
CREATE TABLE child_about_pages (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  author_user_id  TEXT NULL,
  child_id        UUID NOT NULL UNIQUE REFERENCES children(id) ON DELETE CASCADE,
  content         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_child_about_pages_user_child ON child_about_pages(user_id, child_id);

CREATE OR REPLACE TRIGGER trg_child_about_pages_updated_at
  BEFORE UPDATE ON child_about_pages
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE child_about_pages ENABLE ROW LEVEL SECURITY;

-- Link somente leitura, com token, revogável (apagar a linha) e com validade
-- opcional. Mesmo formato de report_shares.
CREATE TABLE about_shares (
  id          UUID PRIMARY KEY,
  user_id     TEXT NOT NULL,
  child_id    UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  token       UUID NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX about_shares_user_id_child_id_idx ON about_shares(user_id, child_id);

ALTER TABLE about_shares ENABLE ROW LEVEL SECURITY;
