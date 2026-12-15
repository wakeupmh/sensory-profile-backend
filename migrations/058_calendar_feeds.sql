-- Feed de calendário (.ics) para assinar no Google/Apple/Outlook.
--
-- Uma linha por token emitido. `token` é o segredo da URL pública
-- (/calendar/<token>.ics) e precisa ser recuperável para a tela de
-- configurações mostrar o link de novo, por isso fica em texto. Rotacionar
-- ou revogar só marca `revoked_at`: o token antigo passa a dar 404.
CREATE TABLE IF NOT EXISTS calendar_feeds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ NULL
);

-- No máximo um feed ativo por pessoa.
CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_feeds_one_active_per_user
  ON calendar_feeds(user_id) WHERE revoked_at IS NULL;
