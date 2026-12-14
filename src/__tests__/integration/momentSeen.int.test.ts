/**
 * "Já vi" dos momentos no Postgres real: upsert idempotente, isolamento por
 * visualizador (a vó não apaga o visto do pai) e poda dos registros antigos.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgMomentSeenRepository } from 'infrastructure/repositories/PgMomentSeenRepository';

const repo = new PgMomentSeenRepository(pool);
const owner = `owner-${randomUUID().slice(0, 8)}`;
const grandma = `avo-${randomUUID().slice(0, 8)}`;
const child = randomUUID();

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia', '2019-01-01')`,
    [child, owner],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = $1', [child]);
  await pool.end();
});

beforeEach(async () => {
  await pool.query('DELETE FROM moment_seen WHERE child_id = $1', [child]);
});

describe('moment_seen', () => {
  test('markSeen grava e é idempotente (a repetição só atualiza seen_at)', async () => {
    await repo.markSeen(owner, child, ['goal:a', 'milestone:b']);
    const first = await pool.query('SELECT seen_at FROM moment_seen WHERE user_id = $1 AND moment_key = $2', [owner, 'goal:a']);
    await new Promise((r) => setTimeout(r, 20));
    await repo.markSeen(owner, child, ['goal:a']);
    const again = await pool.query('SELECT seen_at FROM moment_seen WHERE user_id = $1 AND moment_key = $2', [owner, 'goal:a']);
    const count = await pool.query('SELECT count(*)::int AS n FROM moment_seen WHERE child_id = $1', [child]);
    expect(count.rows[0].n).toBe(2);
    expect(new Date(again.rows[0].seen_at) >= new Date(first.rows[0].seen_at)).toBe(true);
    expect([...(await repo.seenKeys(owner, child))].sort()).toEqual(['goal:a', 'milestone:b']);
  });

  test('cada visualizador tem o próprio "já vi"', async () => {
    await repo.markSeen(owner, child, ['goal:a']);
    expect([...(await repo.seenKeys(grandma, child))]).toEqual([]);
    await repo.markSeen(grandma, child, ['calm:x:7']);
    expect([...(await repo.seenKeys(owner, child))]).toEqual(['goal:a']);
    expect([...(await repo.seenKeys(grandma, child))]).toEqual(['calm:x:7']);
  });

  test('pruneOlderThan apaga só o que é mais antigo que o corte', async () => {
    await repo.markSeen(owner, child, ['old:1', 'new:1']);
    await pool.query(
      `UPDATE moment_seen SET seen_at = now() - interval '500 days' WHERE user_id = $1 AND moment_key = 'old:1'`,
      [owner],
    );
    await repo.pruneOlderThan(owner, child, new Date(Date.now() - 400 * 86400000));
    expect([...(await repo.seenKeys(owner, child))]).toEqual(['new:1']);
  });

  test('apagar a criança leva as marcas dela (ON DELETE CASCADE)', async () => {
    const temp = randomUUID();
    await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Temp', '2019-01-01')`, [temp, owner]);
    await repo.markSeen(owner, temp, ['goal:t']);
    await pool.query('DELETE FROM children WHERE id = $1', [temp]);
    expect((await pool.query('SELECT 1 FROM moment_seen WHERE child_id = $1', [temp])).rows).toEqual([]);
  });
});
