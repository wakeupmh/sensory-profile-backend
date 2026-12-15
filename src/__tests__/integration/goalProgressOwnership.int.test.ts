/**
 * Progresso de meta com dono e autor, contra Postgres real.
 *
 * Um membro do care team registra progresso numa meta concedida: a linha fica
 * com o DONO da meta (user_id) e o membro vai para author_user_id. O dono
 * enxerga o lançamento; um membro revogado não lista nem registra.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { GoalProgressService } from 'application/services/GoalProgressService';
import { PgGoalProgressEntryRepository } from 'infrastructure/repositories/PgGoalProgressEntryRepository';
import { PgGoalRepository } from 'infrastructure/repositories/PgGoalRepository';
import { NotFoundError } from 'infrastructure/utils/errors/CustomErrors';
import { runWithScope } from 'infrastructure/database/requestScope';

const owner = 'owner-' + randomUUID().slice(0, 8);
const member = 'member-' + randomUUID().slice(0, 8);
const childId = randomUUID();
const goalId = randomUUID();
const service = new GoalProgressService(new PgGoalProgressEntryRepository(), new PgGoalRepository());

const asGranted = <T>(fn: () => Promise<T>) =>
  runWithScope({ actingUserId: member, careTeamChildIds: [childId] }, fn);
const asRevoked = <T>(fn: () => Promise<T>) =>
  runWithScope({ actingUserId: member, careTeamChildIds: [] }, fn);

const payload = { recordedAt: new Date('2026-02-01T12:00:00Z'), value: 3, notes: 'boa semana' };

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Ana', '2019-01-01')`, [
    childId,
    owner,
  ]);
  await pool.query(
    `INSERT INTO goals (id, user_id, child_id, domain, title) VALUES ($1, $2, $3, 'motor', 'Meta da Ana')`,
    [goalId, owner, childId],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = $1`, [childId]);
  await pool.end();
});

describe('progresso de meta: dono e autor', () => {
  let entryId: string;

  it('membro com concessão registra: user_id é o dono e author_user_id é o membro', async () => {
    const entry = await asGranted(() => service.create(goalId, payload, member));
    entryId = entry.getId();
    const { rows } = await pool.query(`SELECT user_id, author_user_id FROM goal_progress_entries WHERE id = $1`, [
      entryId,
    ]);
    expect(rows).toEqual([{ user_id: owner, author_user_id: member }]);
  });

  it('o dono enxerga o lançamento feito pelo membro', async () => {
    const entries = await service.list(goalId, owner);
    expect(entries.map((e) => e.getId())).toContain(entryId);
    const summary = await service.getSummary(goalId, owner);
    expect(summary.entryCount).toBe(1);
    expect(summary.latestValue).toBe(3);
  });

  it('membro com concessão também lista e resume a meta', async () => {
    const entries = await asGranted(() => service.list(goalId, member));
    expect(entries.map((e) => e.getId())).toContain(entryId);
  });

  it('membro revogado não lista o progresso', async () => {
    await expect(asRevoked(() => service.list(goalId, member))).rejects.toThrow(NotFoundError);
  });

  it('membro revogado não registra progresso', async () => {
    await expect(asRevoked(() => service.create(goalId, payload, member))).rejects.toThrow(NotFoundError);
    const { rowCount } = await pool.query(`SELECT 1 FROM goal_progress_entries WHERE goal_id = $1 AND user_id = $2`, [
      goalId,
      member,
    ]);
    expect(rowCount).toBe(0);
  });

  it('o dono registrando o próprio progresso não grava autor', async () => {
    const entry = await service.create(goalId, { ...payload, value: 4 }, owner);
    const { rows } = await pool.query(`SELECT user_id, author_user_id FROM goal_progress_entries WHERE id = $1`, [
      entry.getId(),
    ]);
    expect(rows).toEqual([{ user_id: owner, author_user_id: null }]);
  });
});
