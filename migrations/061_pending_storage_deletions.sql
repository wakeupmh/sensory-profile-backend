-- Arquivos que deveriam ter saído do S3 e não saíram.
--
-- Apagar uma conta ou uma criança remove as linhas na hora, mas o arquivo no
-- bucket depende de uma chamada ao S3 depois do COMMIT. Antes, uma falha ali
-- só deixava de ser contada: o arquivo ficava órfão para sempre, sem nenhuma
-- linha apontando para ele. Agora a chave que falhou entra nesta fila e a
-- limpeza agendada (RetentionCleanupService) tenta de novo até sair.
--
-- Sem user_id de propósito: a conta já não existe quando a chave chega aqui,
-- e a linha some assim que o arquivo some.
CREATE TABLE IF NOT EXISTS pending_storage_deletions (
  storage_key  TEXT PRIMARY KEY,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_tried_at TIMESTAMPTZ NULL
);
