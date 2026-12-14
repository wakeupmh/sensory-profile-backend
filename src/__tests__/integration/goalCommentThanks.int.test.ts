/**
 * "Obrigado" em notas de metas, contra Postgres real: a contagem não expõe
 * quem agradeceu, agradecer é idempotente, e a nota some com o agradecimento.
 */
import { randomUUID } from 'crypto';
import { PgGoalCommentRepository } from 'infrastructure/repositories/PgGoalCommentRepository';
import pool from 'infrastructure/database/connection';

const family = randomUUID();
const pro = randomUUID();
const child = randomUUID();
const goal = randomUUID();
const commentFamily = randomUUID();
const commentPro = randomUUID();
const repo = new PgGoalCommentRepository();

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name) VALUES ($1, $2, 'Criança')`, [child, family]);
  await pool.query(`INSERT INTO goals (id, user_id, child_id, domain, title) VALUES ($1, $2, $3, 'motor', 'Meta')`, [
    goal,
    family,
    child,
  ]);
  await pool.query(
    `INSERT INTO goal_comments (id, user_id, goal_id, author_user_id, author_role, content)
     VALUES ($1, $3, $4, $3, 'family', 'nota da família'), ($2, $3, $4, $5, 'professional', 'nota da profissional')`,
    [commentFamily, commentPro, family, goal, pro],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = $1`, [child]);
  await pool.end();
});

describe('goal comment thanks', () => {
  test('a thank counts for the note, and the viewer sees only mine', async () => {
    await repo.addThank(commentPro, family);
    await repo.addThank(commentPro, randomUUID());

    const summary = await repo.thanksSummary(goal, family);
    expect(summary.get(commentPro)).toEqual({ count: 2, mine: true });
    expect(summary.get(commentFamily)).toBeUndefined();

    const other = await repo.thanksSummary(goal, randomUUID());
    expect(other.get(commentPro)).toEqual({ count: 2, mine: false });
  });

  test('thanking twice does not duplicate the row', async () => {
    await repo.addThank(commentPro, family);
    await repo.addThank(commentPro, family);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM goal_comment_thanks WHERE comment_id = $1 AND user_id = $2`,
      [commentPro, family],
    );
    expect(rows[0].n).toBe(1);
  });

  test('removeThank undoes only the caller\'s thank', async () => {
    await repo.addThank(commentFamily, pro);
    await repo.addThank(commentFamily, family);
    await repo.removeThank(commentFamily, pro);
    const summary = await repo.thanksSummary(goal, pro);
    expect(summary.get(commentFamily)).toEqual({ count: 1, mine: false });
  });

  test('findComment only finds a note of the given goal', async () => {
    expect(await repo.findComment(commentPro, goal)).toEqual({ id: commentPro, authorUserId: pro });
    expect(await repo.findComment(commentPro, randomUUID())).toBeNull();
  });

  test('deleting the note cascades its thanks', async () => {
    const tmp = randomUUID();
    await pool.query(
      `INSERT INTO goal_comments (id, user_id, goal_id, author_user_id, author_role, content)
       VALUES ($1, $2, $3, $2, 'family', 'temporária')`,
      [tmp, family, goal],
    );
    await repo.addThank(tmp, pro);
    await pool.query(`DELETE FROM goal_comments WHERE id = $1`, [tmp]);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM goal_comment_thanks WHERE comment_id = $1`, [tmp]);
    expect(rows[0].n).toBe(0);
  });
});
