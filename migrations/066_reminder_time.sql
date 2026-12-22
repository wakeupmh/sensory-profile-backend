-- Lembrete com hora. Até aqui `due_at` guardava só um DIA (meia-noite UTC, ou
-- outra hora do mesmo dia UTC, conforme a tela). Com `has_time = true`, passa
-- a ser um instante de verdade, e a pessoa é avisada naquele minuto.
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS has_time BOOLEAN NOT NULL DEFAULT false;

-- O agendador pergunta "o que vence agora?" a cada minuto, para todas as contas.
CREATE INDEX IF NOT EXISTS idx_reminders_timed_due
  ON reminders (due_at) WHERE status = 'pending' AND has_time;
