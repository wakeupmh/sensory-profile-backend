/** The carer's check-in against real Postgres: keyed by the caller only. */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgCaregiverCheckInRepository } from 'infrastructure/repositories/PgCaregiverCheckInRepository';

const repo = new PgCaregiverCheckInRepository();
const me = 'carer-' + randomUUID().slice(0, 8);
const other = 'other-' + randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.query('DELETE FROM caregiver_checkins WHERE user_id = ANY($1)', [[me, other]]);
  await pool.end();
});

test('another user neither lists nor deletes my check-in', async () => {
  const mine = await repo.create({ id: randomUUID(), userId: me, level: 2, note: 'longo dia' });
  const since = new Date(Date.now() - 86_400_000);
  expect((await repo.listSince(other, since)).map((e) => e.id)).not.toContain(mine.id);
  expect(await repo.deleteOwn(mine.id, other)).toBe(false);
  expect((await repo.listSince(me, since)).map((e) => e.id)).toEqual([mine.id]);
  expect(await repo.deleteOwn(mine.id, me)).toBe(true);
});

test('the level is held to the 1–5 tide', async () => {
  await expect(repo.create({ id: randomUUID(), userId: me, level: 7, note: null })).rejects.toThrow();
});
