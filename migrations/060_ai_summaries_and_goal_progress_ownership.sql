-- Dono x autor para resumos de IA e progresso de metas.
--
-- Antes, os dois gravavam `user_id` = quem CHAMOU. Quando quem chamava era um
-- membro do care team, o dado ficava preso ao `sub` dele: o dono não via, e a
-- concessão revogada não o tirava da listagem (que filtrava por `user_id`).
--
-- Agora `user_id` é sempre o DONO da criança/meta e `author_user_id` é quem
-- escreveu. Esta migration:
--   1. acrescenta `author_user_id` em ai_summaries (goal_progress_entries já
--      tem, migration 036);
--   2. move as linhas antigas gravadas por um membro: a autoria vai para
--      `author_user_id` e `user_id` passa a ser o dono. Linhas do próprio dono
--      não casam com o WHERE e ficam intactas.

ALTER TABLE ai_summaries ADD COLUMN IF NOT EXISTS author_user_id TEXT NULL;

-- O SET usa os valores ANTIGOS da linha: author_user_id recebe o user_id
-- antigo (o membro) antes de user_id receber o do dono.
UPDATE ai_summaries s
   SET author_user_id = s.user_id,
       user_id = c.user_id
  FROM children c
 WHERE c.id = s.child_id
   AND s.user_id <> c.user_id;

UPDATE goal_progress_entries e
   SET author_user_id = COALESCE(e.author_user_id, e.user_id),
       user_id = g.user_id
  FROM goals g
 WHERE g.id = e.goal_id
   AND e.user_id <> g.user_id;
