/**
 * Idempotency-Key reutilizada para OUTRA criança do mesmo dono é conflito,
 * não um reenvio: nunca devolve o registro de outra criança.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { PgDailyLogRepository } from 'infrastructure/repositories/PgDailyLogRepository';
import { ConflictError } from 'infrastructure/utils/errors/CustomErrors';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const repo = new PgDailyLogRepository();

const owner = 'dl-owner-' + randomUUID().slice(0, 8);
const childA = randomUUID();
const childB = randomUUID();
const key = 'key-child-' + randomUUID().slice(0, 8);

const input = (childId: string) => ({
  id: randomUUID(),
  userId: owner,
  childId,
  logType: 'mood' as const,
  occurredAt: new Date(),
  data: { level: 3 as const },
  notes: null,
  clientRequestId: key,
});

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $3, 'A', '2019-01-01'), ($2, $3, 'B', '2019-01-01')`,
    [childA, childB, owner],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE user_id = $1`, [owner]);
  await pool.end();
});

describe('daily log: mesma chave em outra criança', () => {
  it('reenvio para a mesma criança devolve o registro guardado', async () => {
    const first = await repo.save(input(childA));
    const again = await repo.save(input(childA));
    expect(again.getId()).toBe(first.getId());
  });

  it('a mesma chave para outra criança do mesmo dono é 409 e não devolve o registro de A', async () => {
    await expect(repo.save(input(childB))).rejects.toThrow(ConflictError);
    const { rowCount } = await pool.query(`SELECT 1 FROM daily_logs WHERE child_id = $1`, [childB]);
    expect(rowCount).toBe(0);
  });
});
