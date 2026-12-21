/**
 * "Garrafa ao mar" against real Postgres: the personal bottle is private and
 * only gives its text when opened; the handoff bottle never carries a crisis,
 * dies when revoked or expired, and its reply reaches only who sent it.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { runWithScope } from 'infrastructure/database/requestScope';
import { PgCaregiverCheckInRepository } from 'infrastructure/repositories/PgCaregiverCheckInRepository';
import { CarerBottleService } from 'application/services/CarerBottleService';
import { HandoffBottleService } from 'application/services/HandoffBottleService';
import { RepliesService } from 'application/services/RepliesService';
import { RecordDigestService } from 'application/services/recordDigest';

const run = randomUUID().slice(0, 8);
const owner = `bottle-owner-${run}`;
const carer = `bottle-carer-${run}`;
const therapist = `bottle-therapist-${run}`;
const childId = randomUUID();
const handoffId = randomUUID();
const checkIns = new PgCaregiverCheckInRepository();
const notify = jest.fn().mockResolvedValue(undefined);
const bottles = new HandoffBottleService(pool, { notify });
const replies = new RepliesService(pool);
const ALL = { recipientLabel: 'Vovó', kinds: ['sleep', 'meal', 'mood', 'medication', 'behavior', 'note'], includeNote: true };

const summary = {
  items: [
    { kind: 'sleep', key: 'handoff.item.sleep.wake', params: { time: '06:00' } },
    { kind: 'behavior', key: 'handoff.item.behavior', params: { behavior: 'SEGREDO-CRISE' } },
    { kind: 'note', key: 'handoff.item.note', params: { text: 'SEGREDO-NOTA' } },
    { kind: 'medication', key: 'handoff.item.medication', params: { name: 'Remédio X' } },
  ],
};

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia Teste', '2019-01-01')`, [childId, owner]);
  await pool.query(
    `INSERT INTO care_handoffs (id, user_id, child_id, author_user_id, period_start, period_end, summary, note)
     VALUES ($1, $2, $3, $2, NOW(), NOW(), $4, 'Fica com o fone')`,
    [handoffId, owner, childId, JSON.stringify(summary)],
  );
});
beforeEach(() => notify.mockClear());
afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = $1', [childId]);
  await pool.query('DELETE FROM carer_bottles WHERE user_id = ANY($1)', [[owner, carer]]);
  await pool.query('DELETE FROM caregiver_checkins WHERE user_id = $1', [owner]);
  await pool.end();
});

describe('the personal bottle', () => {
  const old = new CarerBottleService(pool, checkIns, () => new Date(Date.now() - 20 * 86_400_000));
  const now = new CarerBottleService(pool, checkIns);

  test('keeps the text inside until opened, and only for its owner', async () => {
    const kept = await old.create(owner, '  hoje riu no ônibus  ');
    const shelf = await now.shelf(owner);
    expect(JSON.stringify(shelf)).not.toContain('ônibus');
    expect(shelf.ashore?.id).toBe(kept.id);

    await expect(now.open(carer, kept.id)).rejects.toThrow();
    await expect(now.remove(carer, kept.id)).rejects.toThrow();
    expect((await now.shelf(carer)).bottles).toEqual([]);

    expect((await now.open(owner, kept.id)).body).toBe('hoje riu no ônibus');
    expect((await now.shelf(owner)).ashore).toBeNull();
  });

  test('a rough check-in brings another one ashore', async () => {
    const second = await old.create(owner, 'dormiu no colo');
    expect((await now.shelf(owner)).ashore).toBeNull();
    await pool.query(`INSERT INTO caregiver_checkins (id, user_id, level) VALUES ($1, $2, 1)`, [randomUUID(), owner]);
    expect((await now.shelf(owner)).ashore?.id).toBe(second.id);
  });

  test('refuses empty and oversized text', async () => {
    await expect(now.create(owner, '   ')).rejects.toThrow();
    await expect(now.create(owner, 'x'.repeat(501))).rejects.toThrow();
  });
});

describe('the handoff bottle', () => {
  test('never carries a crisis or a log note, even when asked to', async () => {
    const sent = await bottles.create(childId, owner, handoffId, ALL);
    const { page } = await bottles.openPublic(sent.token);
    expect(page.childFirstName).toBe('Lia');
    expect(page.lines.map((l) => l.kind)).toEqual(['sleep', 'medication']);
    expect(page.note).toBe('Fica com o fone');
    const { rows } = await pool.query('SELECT * FROM handoff_bottles WHERE id = $1', [sent.id]);
    expect(JSON.stringify(rows)).not.toContain('SEGREDO');
    expect(JSON.stringify(rows)).not.toContain(sent.token);
  });

  test('sends only what was ticked', async () => {
    const sent = await bottles.create(childId, owner, handoffId, { recipientLabel: 'Vovó', kinds: ['sleep'] });
    const { page } = await bottles.openPublic(sent.token);
    expect(page.lines).toHaveLength(1);
    expect(page.note).toBeNull();
    await expect(bottles.create(childId, owner, handoffId, { recipientLabel: 'Vovó', kinds: ['behavior'] })).rejects.toThrow();
  });

  test('the reply comes back once, to who sent it, and can be corrected', async () => {
    const sent = await bottles.create(childId, owner, handoffId, ALL);
    await bottles.replyPublic(sent.token, 'could_not');
    await bottles.replyPublic(sent.token, 'helped');
    await expect(bottles.replyPublic(sent.token, 'hack')).rejects.toThrow();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toBe(owner);
    expect(JSON.stringify(notify.mock.calls)).not.toContain('Lia');

    const mine = await replies.listUnseen(owner);
    expect(mine.find((r) => r.id === sent.id)).toMatchObject({ kind: 'handoff', reply: 'helped', recipientLabel: 'Vovó' });
    expect(await replies.listUnseen(carer)).toEqual([]);
    await expect(replies.markSeen(carer, 'handoff', sent.id)).rejects.toThrow();
    await replies.markSeen(owner, 'handoff', sent.id);
    expect((await replies.listUnseen(owner)).some((r) => r.id === sent.id)).toBe(false);
  });

  test('revoked and expired links stop opening and stop taking replies', async () => {
    const sent = await bottles.create(childId, owner, handoffId, ALL);
    const later = new HandoffBottleService(pool, { notify }, () => new Date(Date.now() + 25 * 3_600_000));
    await expect(later.openPublic(sent.token)).rejects.toThrow('venceu');
    await expect(later.replyPublic(sent.token, 'read')).rejects.toThrow('venceu');
    await bottles.remove(childId, owner, sent.id);
    await expect(bottles.openPublic(sent.token)).rejects.toThrow();
  });

  test('a stranger cannot send; the care team cannot send either', async () => {
    await expect(bottles.create(childId, carer, handoffId, ALL)).rejects.toThrow();
    await runWithScope({ actingUserId: therapist, careTeamChildIds: [childId] }, async () => {
      await expect(bottles.create(childId, therapist, handoffId, ALL)).rejects.toThrow('Só a família');
      await expect(bottles.list(childId, therapist)).rejects.toThrow('Só a família');
    });
  });

  test('a carer who lost access stops receiving replies', async () => {
    const shareId = randomUUID();
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, invitation_token, invitation_expires_at, accepted_at)
       VALUES ($1, $2, $3, 'Tia', $4, $5, NOW() + INTERVAL '1 day', NOW())`,
      [shareId, childId, owner, carer, randomUUID()],
    );
    const sent = await runWithScope({ actingUserId: carer, restrictedToChildId: childId }, () =>
      bottles.create(childId, owner, handoffId, ALL));
    await bottles.replyPublic(sent.token, 'read');
    expect((await replies.listUnseen(carer)).map((r) => r.id)).toEqual([sent.id]);
    await pool.query('DELETE FROM caregiver_shares WHERE id = $1', [shareId]);
    expect(await replies.listUnseen(carer)).toEqual([]);
  });
});

test('the digest reads the real tables and respects the owner', async () => {
  await pool.query(
    `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at, data, notes)
     VALUES ($1, $2, $3, 'abc', NOW(), $4, NULL)`,
    [randomUUID(), owner, childId, JSON.stringify({ behavior: 'chorou', helped: ['fone'] })],
  );
  const service = new RecordDigestService(pool);
  expect(await service.digest(owner, childId, 30)).toContain('o que ajudou: <dado>fone</dado>');
  await expect(service.digest(carer, childId, 30)).rejects.toThrow();
});
