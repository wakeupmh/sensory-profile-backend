/**
 * Real Postgres: a resend with the same Idempotency-Key returns the stored
 * log instead of creating a second one; the shared (professional) domain
 * endpoints read the columns they name and return the report's shapes.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { PgDailyLogRepository } from 'infrastructure/repositories/PgDailyLogRepository';
import { SharedChildDataService } from 'application/services/SharedChildDataService';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const repo = new PgDailyLogRepository();
const shared = new SharedChildDataService(pool);

const owner = 'owner-' + randomUUID().slice(0, 8);
const other = 'other-' + randomUUID().slice(0, 8);
const child = randomUUID();
const otherChild = randomUUID();

const input = (userId: string, childId: string, clientRequestId?: string) => ({
  id: randomUUID(),
  userId,
  childId,
  logType: 'mood' as const,
  occurredAt: new Date(),
  data: { level: 4 as const },
  notes: null,
  clientRequestId,
});

const count = async (childId: string) =>
  Number((await pool.query(`SELECT COUNT(*) FROM daily_logs WHERE child_id = $1`, [childId])).rows[0].count);

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Ana', '2019-01-01'), ($3, $4, 'Bia', '2019-01-01')`,
    [child, owner, otherChild, other],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = ANY($1::uuid[])`, [[child, otherChild]]);
  await pool.end();
});

describe('daily log Idempotency-Key', () => {
  it('a resend with the same key returns the first log and stores nothing new', async () => {
    const first = await repo.save(input(owner, child, 'key-aaaa-1111'));
    const again = await repo.save(input(owner, child, 'key-aaaa-1111'));
    expect(again.getId()).toBe(first.getId());
    expect(await count(child)).toBe(1);
  });

  it('different keys, no key, or another owner reusing the key all create logs', async () => {
    await repo.save(input(owner, child, 'key-bbbb-2222'));
    await repo.save(input(owner, child));
    await repo.save(input(owner, child));
    await repo.save(input(other, otherChild, 'key-aaaa-1111'));
    expect(await count(child)).toBe(4);
    expect(await count(otherChild)).toBe(1);
  });

  it('two concurrent sends with one key still leave a single row', async () => {
    const [a, b] = await Promise.all([
      repo.save(input(owner, child, 'key-cccc-3333')),
      repo.save(input(owner, child, 'key-cccc-3333')),
    ]);
    expect(a.getId()).toBe(b.getId());
    expect(
      Number((await pool.query(`SELECT COUNT(*) FROM daily_logs WHERE client_request_id = 'key-cccc-3333'`)).rows[0].count),
    ).toBe(1);
  });
});

describe('shared child domains against the real schema', () => {
  it('every domain query runs and returns the report shape', async () => {
    await expect(shared.getDailyLogs(child)).resolves.toMatchObject({ byType: { mood: 5 }, totalCount: 5 });
    await expect(shared.getAssessments(child)).resolves.toEqual({ recent: [], count: 0 });
    await expect(shared.getTherapy(child)).resolves.toEqual({ activeTherapists: [], recentSessions: [], sessionCount: 0, byType: {} });
    await expect(shared.getMedical(child)).resolves.toEqual({
      activeMedications: [], comorbidities: [], recentAppointments: [], upcomingAppointments: [],
    });
    await expect(shared.getDevelopment(child)).resolves.toEqual({
      milestoneStats: { achieved: 0, inProgress: 0, notYet: 0, regressed: 0 },
      recentCommunicationLogs: [],
    });
  });
});
