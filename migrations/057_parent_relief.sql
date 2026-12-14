-- "Alívio para os pais": três coisas pequenas que tiram peso da rotina.
--
-- 1. "Quem cuida disso": um lembrete pode ter um responsável (o dono da
--    criança ou um cuidador com convite aceito). `assignee_name` é o nome
--    que o responsável tinha na hora, para o lembrete continuar legível
--    mesmo se a pessoa sair da equipe. Zerados na eliminação da conta de quem
--    foi atribuído (ver AccountErasureService).
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS assignee_user_id TEXT NULL;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS assignee_name VARCHAR(80) NULL;

CREATE INDEX IF NOT EXISTS idx_reminders_assignee_user_id
  ON reminders(assignee_user_id) WHERE assignee_user_id IS NOT NULL;

-- 2. "Dia difícil": até quando os avisos ficam em silêncio. Enquanto
--    `calm_until` estiver no futuro, o resumo diário manda só o que é de
--    remédio.
ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS calm_until TIMESTAMPTZ NULL;

-- 3. "Negativas do plano de saúde": cada negativa de cobertura de uma
--    criança, para acompanhar o protocolo e o recurso. `user_id` é o dono da
--    criança; `author_user_id` é quem registrou (um cuidador ou profissional
--    sob concessão). Some com a criança (CASCADE).
CREATE TABLE IF NOT EXISTS insurance_denials (
  id              UUID PRIMARY KEY,
  user_id         TEXT NOT NULL,
  author_user_id  TEXT NULL,
  child_id        UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  denied_on       DATE NOT NULL,
  insurer         VARCHAR(120) NULL,
  item            VARCHAR(200) NOT NULL,
  protocol        VARCHAR(80) NULL,
  reason          TEXT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'appealed', 'resolved')),
  notes           TEXT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_insurance_denials_child ON insurance_denials(child_id, denied_on DESC);
CREATE INDEX IF NOT EXISTS idx_insurance_denials_user ON insurance_denials(user_id);
CREATE INDEX IF NOT EXISTS idx_insurance_denials_author ON insurance_denials(author_user_id);

CREATE OR REPLACE TRIGGER trg_insurance_denials_updated_at
  BEFORE UPDATE ON insurance_denials
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE insurance_denials ENABLE ROW LEVEL SECURITY;
