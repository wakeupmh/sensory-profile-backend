-- Idempotent log creation: the app's offline outbox resends a log with the
-- same Idempotency-Key when a response was lost. The key is stored per owner
-- so a resend returns the existing row instead of creating a duplicate.
ALTER TABLE daily_logs ADD COLUMN IF NOT EXISTS client_request_id TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS daily_logs_user_client_request_uidx
  ON daily_logs (user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
