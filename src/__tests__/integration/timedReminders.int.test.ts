/** Lembretes com hora no Postgres de verdade: quem é avisado, quando, e uma vez só. */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { ReminderDigestService } from 'application/services/ReminderDigestService';
import { ReminderService } from 'application/services/ReminderService';
import { CalendarFeedService } from 'application/services/CalendarFeedService';
import { PgReminderRepository } from 'infrastructure/repositories/PgReminderRepository';
import { PgReminderNotificationRepository } from 'infrastructure/repositories/PgReminderNotificationRepository';
import { PgUserProfileRepository } from 'infrastructure/repositories/PgUserProfileRepository';

const tag = randomUUID().slice(0, 8);
const owner = `timed-owner-${tag}`;
const helper = `timed-helper-${tag}`;
const child = randomUUID();
const NOW = new Date('2031-03-07T23:00:30Z'); // sexta, 20:00 em São Paulo
const repo = new PgReminderRepository();
const service = new ReminderService(repo);

const push = jest.fn();
const email = jest.fn();
let devices: string[] = [];
const digest = () =>
  new ReminderDigestService(
    new PgUserProfileRepository(),
    new PgReminderNotificationRepository(),
    {} as never,
    { sendEmail: email } as never,
    {
      findAll: async () =>
        devices.map((u) => ({ getId: () => u, getUserId: () => u, getEndpoint: () => u, getP256dhKey: () => 'k', getAuthKey: () => 'a' })),
      deleteById: jest.fn(),
    } as never,
    { send: push } as never,
    // Só os desta suíte: o banco de teste é dividido com as outras.
    { findTimedDue: async (a, b) => (await repo.findTimedDue(a, b)).filter((d) => d.reminder.getUserId() === owner) },
  );
const remind = (dueAt: string, extra: object = {}) =>
  service.create({ childId: child, title: 'Entregar o laudo', dueAt: new Date(dueAt), hasTime: true, ...extra }, owner);

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia Souza', '2019-01-01')`, [child, owner]);
  await pool.query(
    `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at)
     VALUES ($1, $2, $3, 'Vó', $4, now())`, [randomUUID(), child, owner, helper]);
  await pool.query(`INSERT INTO user_profiles (user_id, email) VALUES ($1, $1 || '@example.test'), ($2, $2 || '@example.test')`, [owner, helper]);
});
beforeEach(async () => {
  push.mockReset().mockResolvedValue(undefined);
  email.mockReset().mockResolvedValue(undefined);
  devices = [owner, helper];
  await pool.query('DELETE FROM reminders WHERE user_id = $1', [owner]);
  await pool.query('UPDATE user_profiles SET calm_until = NULL WHERE user_id = $1', [owner]);
});
afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = $1', [child]);
  await pool.query('DELETE FROM reminder_notifications WHERE user_id = ANY($1)', [[owner, helper]]);
  await pool.query('DELETE FROM user_profiles WHERE user_id = ANY($1)', [[owner, helper]]);
  await pool.end();
});

test('avisa na hora, uma vez, sem conteúdo na tela de bloqueio', async () => {
  await remind('2031-03-07T23:00:00Z');
  await digest().runTimed(NOW);
  await digest().runTimed(NOW);
  expect(push).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(push.mock.calls[0][1])).not.toMatch(/laudo|Lia/);
  expect(push.mock.calls[0][1].url).toBe(`/children/${child}`);
  expect(email).not.toHaveBeenCalled();
});

test('ainda não venceu, venceu há muito, ou é só um dia: nada toca', async () => {
  await remind('2031-03-07T23:05:00Z');
  await remind('2031-03-07T20:00:00Z');
  await remind('2031-03-07T23:00:00Z', { hasTime: false });
  expect(await digest().runTimed(NOW)).toMatchObject({ usersChecked: 0 });
  expect(push).not.toHaveBeenCalled();
});

test('sem aparelho, ou com o aparelho fora de alcance, vai por e-mail com a hora certa', async () => {
  await remind('2031-03-08T00:30:00Z'); // 21:30 de sexta; em UTC já é sábado
  push.mockRejectedValue(new Error('offline'));
  const later = new Date('2031-03-08T00:31:00Z');
  await digest().runTimed(later);
  await digest().runTimed(later);
  expect(email).toHaveBeenCalledTimes(1);
  expect(email.mock.calls[0][2]).toContain('07/03/2031, 21:30');
});

test('quem ficou de cuidar é avisado; sem acesso, o aviso volta para o dono', async () => {
  await remind('2031-03-07T23:00:00Z', { assigneeUserId: helper });
  await digest().runTimed(NOW);
  expect(push.mock.calls.map((c) => c[0].endpoint)).toEqual([helper]);
  expect(push.mock.calls[0][1].url).toBe('/dashboard');
  await pool.query('UPDATE caregiver_shares SET accepted_at = NULL WHERE child_id = $1', [child]);
  await digest().runTimed(NOW);
  expect(push.mock.calls.map((c) => c[0].endpoint)).toEqual([helper, owner]);
});

test('em "Hoje está difícil" nada toca', async () => {
  await remind('2031-03-07T23:00:00Z');
  await pool.query(`UPDATE user_profiles SET calm_until = now() + interval '1 hour' WHERE user_id = $1`, [owner]);
  await digest().runTimed(NOW);
  expect(push).not.toHaveBeenCalled();
  expect(email).not.toHaveBeenCalled();
});

test('adiar avisa de novo, no resumo e na hora', async () => {
  const r = await remind('2031-03-07T23:00:00Z');
  await digest().runTimed(NOW);
  const key = `custom:custom:${r.getId()}`;
  const sent = new PgReminderNotificationRepository();
  await sent.reserve(owner, key, 'email');
  await service.update(r.getId(), { title: 'Outro título' }, owner);
  expect(await sent.reserve(owner, key, 'email')).toBe(false);
  await service.update(r.getId(), { dueAt: new Date('2031-03-08T23:00:00Z'), hasTime: true }, owner);
  expect(await sent.reserve(owner, key, 'email')).toBe(true);
  await digest().runTimed(new Date('2031-03-08T23:00:30Z'));
  expect(push).toHaveBeenCalledTimes(2);
});

test('na agenda do celular, o dia 25 é o dia 25', async () => {
  const soon = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  await remind(`${soon}T00:00:00Z`, { hasTime: false });
  await remind(`${soon}T18:00:00Z`);
  const feed = new CalendarFeedService(pool);
  const ics = await feed.buildFeedByToken(await feed.rotate(owner));
  const day = soon.replace(/-/g, '');
  expect(ics).toContain(`DTSTART;VALUE=DATE:${day}`);
  expect(ics).toContain(`DTSTART:${day}T180000Z`);
  await pool.query('DELETE FROM calendar_feeds WHERE user_id = $1', [owner]);
});
