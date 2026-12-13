/**
 * The dashboard SQL against real Postgres: scope gating, "since last visit"
 * and that revoked shares disappear.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { SharedChildDataService } from 'application/services/SharedChildDataService';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const svc = new SharedChildDataService(pool);

const owner = 'owner-' + randomUUID().slice(0, 8);
const proUser = 'pro-' + randomUUID().slice(0, 8);
const profId = randomUUID();
const childA = randomUUID();
const childB = randomUUID();
const childC = randomUUID();

beforeAll(async () => {
  for (const [id, name] of [[childA, 'Ana'], [childB, 'Bia'], [childC, 'Caio']]) {
    await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, $3, '2019-01-01')`, [id, owner, name]);
  }
  await pool.query(`INSERT INTO professionals (id, owner_user_id, name) VALUES ($1, $2, 'Dra. Teste')`, [profId, owner]);
  await pool.query(
    `INSERT INTO child_shares (id, child_id, professional_id, granted_by_user_id, scopes) VALUES
     ($1, $2, $3, $4, ARRAY['daily_logs','medical']), ($5, $6, $3, $4, ARRAY['assessments'])`,
    [randomUUID(), childA, profId, owner, randomUUID(), childB],
  );
  // childC is not shared at all.
  for (let i = 0; i < 4; i++) {
    await pool.query(
      `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at) VALUES ($1, $2, $3, 'abc', NOW() - INTERVAL '1 day')`,
      [randomUUID(), owner, childA],
    );
  }
  await pool.query(
    `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at) VALUES ($1, $2, $3, 'mood', NOW()), ($4, $2, $5, 'mood', NOW())`,
    [randomUUID(), owner, childA, randomUUID(), childC],
  );
  await pool.query(
    `INSERT INTO medical_appointments (id, user_id, child_id, specialty, occurred_at) VALUES ($1, $2, $3, 'Neuro', NOW() + INTERVAL '3 days')`,
    [randomUUID(), owner, childA],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = ANY($1::uuid[])`, [[childA, childB, childC]]);
  await pool.query(`DELETE FROM professionals WHERE id = $1`, [profId]);
  await pool.end();
});

it('summarises only actively shared children, gated by scope', async () => {
  const rows = await svc.getDashboard([profId], proUser);
  expect(rows.map((r) => r.childId).sort()).toEqual([childA, childB].sort());
  const a = rows.find((r) => r.childId === childA)!;
  expect(a).toMatchObject({ newLogs: 5, newCrises: 4, crisesLast7Days: 4, newGoalProgress: null, newDocuments: 0 });
  expect(a.nextAppointment?.label).toBe('Neuro');
  const b = rows.find((r) => r.childId === childB)!;
  expect(b).toMatchObject({ newLogs: null, newDocuments: null, nextAppointment: null });
});

it('counts only what changed after the last visit', async () => {
  await svc.markViewed(proUser, childA);
  await svc.markViewed(proUser, childA); // upsert
  const a = (await svc.getDashboard([profId], proUser)).find((r) => r.childId === childA)!;
  expect(a.lastViewedAt).not.toBeNull();
  expect(a.newLogs).toBe(0);
  expect(a.crisesLast7Days).toBe(4);
});

it('drops a child once the share is revoked', async () => {
  await pool.query(`DELETE FROM child_shares WHERE child_id = $1`, [childB]);
  const rows = await svc.getDashboard([profId], proUser);
  expect(rows.map((r) => r.childId)).toEqual([childA]);
});
