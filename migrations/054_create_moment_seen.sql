-- "Pequenas vitórias" e lembranças já vistas, por visualizador. Cada pessoa
-- que enxerga a criança (dono, cuidador delegado, care team) tem as suas:
-- a vó que viu a vitória não a apaga para o pai. Guarda só a chave estável
-- do momento (ex.: "goal:<id>", "milestone:<id>", "memory:<kind>:<id>") e
-- quando foi visto. Sai com a conta do visualizador e vai na exportação dele.
CREATE TABLE IF NOT EXISTS moment_seen (
  user_id TEXT NOT NULL,
  child_id UUID NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  moment_key TEXT NOT NULL CHECK (char_length(moment_key) BETWEEN 1 AND 200),
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, child_id, moment_key)
);
