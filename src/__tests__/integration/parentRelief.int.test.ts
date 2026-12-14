/**
 * "Alívio para os pais" contra o Postgres de verdade, pelas rotas HTTP reais:
 *
 *  - "quem cuida disso": a lista de pessoas (dono + cuidadores aceitos), a
 *    validação do responsável, e a lista "é comigo" que atravessa donos;
 *  - "dia difícil": o modo calmo vai e volta pela API, e o resumo diário só
 *    deixa passar o que é de remédio;
 *  - "negativas do plano": CRUD, e o estranho não alcança o que não é dele;
 *  - a eliminação e a exportação enxergam as colunas novas.
 *
 * Só a checagem do JWT é trocada: o teste diz quem está chamando num cabeçalho.
 * E-mail e push são dublês — nenhuma mensagem real sai daqui.
 */
import request from 'supertest';
import express, { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { errorHandler } from 'infrastructure/utils/errors/ErrorHandler';
import { AccountErasureService } from 'application/services/AccountErasureService';
import { DataExportService } from 'application/services/DataExportService';
import { ReminderDigestService } from 'application/services/ReminderDigestService';
import { UpcomingReminderService } from 'application/services/UpcomingReminderService';
import { PgUserProfileRepository } from 'infrastructure/repositories/PgUserProfileRepository';
import { PgReminderRepository } from 'infrastructure/repositories/PgReminderRepository';
import { PgReminderNotificationRepository } from 'infrastructure/repositories/PgReminderNotificationRepository';
import type { EmailService } from 'infrastructure/email/EmailService';
import type { WebPushService } from 'infrastructure/push/WebPushService';
import type { PushSubscriptionRepository } from 'domain/repositories/PushSubscriptionRepository';
import type { S3StorageService } from 'infrastructure/storage/S3StorageService';

jest.mock('../../interfaces/http/middleware/authMiddleware', () => ({
  authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    req.userId = req.header('X-Test-User');
    next();
  },
}));

import reminderRoutes from '../../interfaces/http/routes/reminderRoutes';
import reminderAssignedRoutes from '../../interfaces/http/routes/reminderAssignedRoutes';
import notificationPreferencesRoutes from '../../interfaces/http/routes/notificationPreferencesRoutes';
import insuranceDenialRoutes from '../../interfaces/http/routes/insuranceDenialRoutes';

const app = express();
app.use(express.json());
app.use('/api/reminders/assigned-to-me', reminderAssignedRoutes);
app.use('/api/reminders', reminderRoutes);
app.use('/api/notifications/preferences', notificationPreferencesRoutes);
app.use('/api/insurance-denials', insuranceDenialRoutes);
app.use(errorHandler);

const tag = randomUUID().slice(0, 8);
const owner = `relief-owner-${tag}`;
const caregiver = `relief-caregiver-${tag}`;
const stranger = `relief-stranger-${tag}`;
const pending = `relief-pending-${tag}`;
const otherOwner = `relief-other-owner-${tag}`;
const erased = `relief-erased-${tag}`;
const calmOwner = `relief-calm-${tag}`;
const calmMember = `relief-calm-member-${tag}`;
const assignee = `relief-assignee-${tag}`;

const ownerEmail = `owner-${tag}@example.test`;
const calmEmail = `calm-${tag}@example.test`;
const memberEmail = `member-${tag}@example.test`;
const caregiverEmail = `caregiver-${tag}@example.test`;
const otherOwnerEmail = `other-${tag}@example.test`;
const erasedEmail = `erased-${tag}@example.test`;

const childId = randomUUID();
const otherChildId = randomUUID();
const childNeedingMedication = randomUUID();

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const dateInDays = (days: number) => inDays(days).slice(0, 10);

const as = (r: request.Test, user: string) => r.set('X-Test-User', user);
const delegated = (r: request.Test, user: string, childIdHeader: string) =>
  as(r, user).set('X-Delegate-Child-Id', childIdHeader);

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES
       ($1, $2, 'Ana Clara Souza', '2019-01-01'),
       ($3, $4, 'Bento Lima', '2018-01-01'),
       ($5, $6, 'Caio Martins', '2017-01-01')`,
    [childId, owner, otherChildId, otherOwner, childNeedingMedication, otherOwner],
  );
  // Cuidador aceito, um com convite pendente (sem `accepted_at`) e um sem conta ainda.
  await pool.query(
    `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES
       ($1, $2, $3, 'Vó Lúcia', $4, CURRENT_TIMESTAMP),
       ($5, $2, $3, 'Tio Pedro', $6, NULL),
       ($7, $8, $9, 'Babá Rosa', $4, CURRENT_TIMESTAMP),
       ($10, $2, $3, 'Sem conta ainda', NULL, NULL)`,
    [
      randomUUID(), childId, owner, caregiver,
      randomUUID(), pending,
      randomUUID(), otherChildId, otherOwner,
      randomUUID(),
    ],
  );
  await pool.query(
    `INSERT INTO user_profiles (user_id, email) VALUES ($1, $2), ($3, $4), ($5, $6), ($7, $8)
     ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email`,
    [owner, ownerEmail, caregiver, caregiverEmail, otherOwner, otherOwnerEmail, erased, erasedEmail],
  );
});

afterAll(async () => {
  const users = [owner, caregiver, stranger, pending, otherOwner, erased, calmOwner, calmMember, assignee];
  await pool.query('DELETE FROM children WHERE user_id = ANY($1)', [[owner, otherOwner, calmOwner]]);
  await pool.query('DELETE FROM reminder_notifications WHERE user_id = ANY($1)', [users]);
  await pool.query('DELETE FROM user_profiles WHERE user_id = ANY($1)', [users]);
  await pool.end();
});

describe('quem cuida disso', () => {
  test('a lista traz o dono e só os cuidadores com convite aceito, com isMe pelo sub real', async () => {
    const asOwner = await as(request(app).get('/api/reminders/people').query({ childId }), owner);
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.data.people).toEqual([
      { userId: owner, name: null, role: 'owner', isMe: true },
      { userId: caregiver, name: 'Vó Lúcia', role: 'caregiver', isMe: false },
    ]);

    // Sob delegação, o `sub` continua sendo o do cuidador: é ele quem é "eu".
    const asCaregiver = await delegated(
      request(app).get('/api/reminders/people').query({ childId }),
      caregiver,
      childId,
    );
    expect(asCaregiver.status).toBe(200);
    const me = asCaregiver.body.data.people.find((p: { isMe: boolean }) => p.isMe);
    expect(me).toMatchObject({ userId: caregiver, role: 'caregiver', name: 'Vó Lúcia' });
    expect(asCaregiver.body.data.people.map((p: { userId: string }) => p.userId)).toEqual([owner, caregiver]);
  });

  test('quem não cuida da criança não vê a lista (404, como id inexistente)', async () => {
    const res = await as(request(app).get('/api/reminders/people').query({ childId }), stranger);
    expect(res.status).toBe(404);
  });

  test('responsável de fora da criança é recusado com 400; cuidador aceito passa', async () => {
    const refused = await as(
      request(app).post('/api/reminders').send({
        childId,
        title: 'Levar o casaco',
        dueAt: inDays(1),
        assigneeUserId: stranger,
        assigneeName: 'Estranho',
      }),
      owner,
    );
    expect(refused.status).toBe(400);

    const created = await as(
      request(app).post('/api/reminders').send({
        childId,
        title: 'Ligar para a escola',
        dueAt: inDays(1),
        assigneeUserId: caregiver,
        assigneeName: 'Vó Lúcia',
      }),
      owner,
    );
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ assigneeUserId: caregiver, assigneeName: 'Vó Lúcia' });
  });

  test('trocar o responsável por um id de fora é recusado; tirar o responsável limpa o nome', async () => {
    const created = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Consulta', dueAt: inDays(2) }),
      owner,
    );
    expect(created.body.data.assigneeUserId).toBeNull();
    const id = created.body.data.id;

    const refused = await as(request(app).patch(`/api/reminders/${id}`).send({ assigneeUserId: stranger }), owner);
    expect(refused.status).toBe(400);

    const assigned = await as(
      request(app).patch(`/api/reminders/${id}`).send({ assigneeUserId: caregiver, assigneeName: 'Vó Lúcia' }),
      owner,
    );
    expect(assigned.body.data).toMatchObject({ assigneeUserId: caregiver, assigneeName: 'Vó Lúcia' });

    const cleared = await as(request(app).patch(`/api/reminders/${id}`).send({ assigneeUserId: null }), owner);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ assigneeUserId: null, assigneeName: null });
  });
});

describe('é comigo', () => {
  test('lista os pendentes atribuídos ao sub real, de qualquer dono, na janela, em ordem de vencimento', async () => {
    // Cuidador aceito das duas famílias: é assim que alguém chega a ser responsável nelas.
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES
         ($1, $2, $3, 'Tia Maria', $4, CURRENT_TIMESTAMP),
         ($5, $6, $7, 'Tia Maria', $4, CURRENT_TIMESTAMP)`,
      [randomUUID(), childId, owner, assignee, randomUUID(), otherChildId, otherOwner],
    );

    const mine = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Vacina de reforço', dueAt: inDays(5), assigneeUserId: assignee, assigneeName: 'Tia Maria' }),
      owner,
    );
    const theirs = await as(
      request(app).post('/api/reminders').send({ childId: otherChildId, title: 'Buscar na escola', dueAt: inDays(1), assigneeUserId: assignee, assigneeName: 'Tia Maria' }),
      otherOwner,
    );
    const tooFar = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Daqui a um mês', dueAt: inDays(30), assigneeUserId: assignee, assigneeName: 'Tia Maria' }),
      owner,
    );
    const tooOld = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Venceu há um mês', dueAt: inDays(-30), assigneeUserId: assignee, assigneeName: 'Tia Maria' }),
      owner,
    );
    const done = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Já feito', dueAt: inDays(2), assigneeUserId: assignee, assigneeName: 'Tia Maria' }),
      owner,
    );
    await as(request(app).patch(`/api/reminders/${done.body.data.id}`).send({ status: 'done' }), owner);

    const res = await as(request(app).get('/api/reminders/assigned-to-me'), assignee);
    expect(res.status).toBe(200);
    const titles = res.body.data.reminders.map((r: { title: string }) => r.title);
    expect(titles).toEqual(['Buscar na escola', 'Vacina de reforço']);
    expect(res.body.data.reminders[0]).toMatchObject({
      id: theirs.body.data.id,
      childFirstName: 'Bento',
      assigneeUserId: assignee,
    });
    expect(titles).not.toContain(tooFar.body.data.title);
    expect(titles).not.toContain(tooOld.body.data.title);
    expect(titles).not.toContain('Já feito');
    expect(mine.status).toBe(201);
  });

  test('a lista não é estreitada por uma delegação no cabeçalho', async () => {
    const res = await delegated(request(app).get('/api/reminders/assigned-to-me'), assignee, childId);
    expect(res.status).toBe(200);
    expect(res.body.data.reminders.map((r: { title: string }) => r.title)).toEqual(
      expect.arrayContaining(['Buscar na escola', 'Vacina de reforço']),
    );
  });
});

describe('é comigo depois de perder o acesso', () => {
  test('o nome guardado vem da equipe, e quem perde o acesso deixa de ver o lembrete', async () => {
    const helper = `helper-${randomUUID()}`;
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES ($1, $2, $3, 'Padrinho', $4, CURRENT_TIMESTAMP)`,
      [randomUUID(), childId, owner, helper],
    );
    const created = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Levar ao dentista', dueAt: inDays(2), assigneeUserId: helper, assigneeName: 'Nome inventado' }),
      owner,
    );
    expect(created.status).toBe(201);
    expect(created.body.data.assigneeName).toBe('Padrinho');

    const before = await as(request(app).get('/api/reminders/assigned-to-me'), helper);
    expect(before.body.data.reminders.map((r: { title: string }) => r.title)).toEqual(['Levar ao dentista']);

    // Quem recebeu marca como feito pela rota própria; outra pessoa não consegue.
    const other = await as(request(app).post(`/api/reminders/assigned-to-me/${created.body.data.id}/done`), stranger);
    expect(other.status).toBe(404);
    const done = await as(request(app).post(`/api/reminders/assigned-to-me/${created.body.data.id}/done`), helper);
    expect(done.status).toBe(204);
    const again = await as(
      request(app).post('/api/reminders').send({ childId, title: 'Comprar fralda', dueAt: inDays(3), assigneeUserId: helper }),
      owner,
    );
    expect(again.status).toBe(201);

    await pool.query('DELETE FROM caregiver_shares WHERE caregiver_user_id = $1', [helper]);
    const revoked = await as(request(app).post(`/api/reminders/assigned-to-me/${again.body.data.id}/done`), helper);
    expect(revoked.status).toBe(404);
    const after = await as(request(app).get('/api/reminders/assigned-to-me'), helper);
    expect(after.status).toBe(200);
    expect(after.body.data.reminders).toEqual([]);
  });
});

describe('dia difícil', () => {
  test('o modo calmo vai e volta pela API; sem campo, nada muda; acima de 48h é recusado', async () => {
    const initial = await as(request(app).get('/api/notifications/preferences'), owner);
    expect(initial.body.data.calmUntil).toBeNull();

    const until = new Date(Date.now() + 2 * HOUR).toISOString();
    const set = await as(request(app).patch('/api/notifications/preferences').send({ calmUntil: until }), owner);
    expect(set.status).toBe(200);
    expect(set.body.data.calmUntil).toBe(until);

    const read = await as(request(app).get('/api/notifications/preferences'), owner);
    expect(read.body.data.calmUntil).toBe(until);

    const tooLong = await as(
      request(app).patch('/api/notifications/preferences').send({ calmUntil: new Date(Date.now() + 49 * HOUR).toISOString() }),
      owner,
    );
    expect(tooLong.status).toBe(400);

    const empty = await as(request(app).patch('/api/notifications/preferences').send({}), owner);
    expect(empty.status).toBe(400);

    // Mandar só o e-mail não mexe no modo calmo.
    await as(request(app).patch('/api/notifications/preferences').send({ reminderEmailsEnabled: true }), owner);
    const kept = await as(request(app).get('/api/notifications/preferences'), owner);
    expect(kept.body.data.calmUntil).toBe(until);

    const cleared = await as(request(app).patch('/api/notifications/preferences').send({ calmUntil: null }), owner);
    expect(cleared.body.data.calmUntil).toBeNull();
  });

  test('PUT aceita o mesmo corpo que o PATCH', async () => {
    const res = await as(request(app).put('/api/notifications/preferences').send({ reminderEmailsEnabled: false }), owner);
    expect(res.status).toBe(200);
    expect(res.body.data.reminderEmailsEnabled).toBe(false);
    await as(request(app).put('/api/notifications/preferences').send({ reminderEmailsEnabled: true }), owner);
  });

  test('o resumo diário, em modo calmo, manda só remédio; fora dele, manda também o atribuído', async () => {
    const calmChild = randomUUID();
    await pool.query(`INSERT INTO user_profiles (user_id, email) VALUES ($1, $2), ($3, $4)`, [
      calmOwner, calmEmail, calmMember, memberEmail,
    ]);
    await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Dora Alves', '2020-01-01')`, [calmChild, calmOwner]);
    await pool.query(
      `INSERT INTO medications (id, user_id, child_id, name, active, end_date) VALUES ($1, $2, $3, 'Melatonina', true, $4)`,
      [randomUUID(), calmOwner, calmChild, dateInDays(2)],
    );
    await pool.query(
      `INSERT INTO reminders (id, user_id, child_id, title, due_at) VALUES ($1, $2, $3, 'Renovar o cadastro na escola', $4)`,
      [randomUUID(), calmOwner, calmChild, inDays(1)],
    );
    // Quem está em calma é responsável por algo de outra família...
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES ($1, $2, $3, 'Mãe de apoio', $4, CURRENT_TIMESTAMP)`,
      [randomUUID(), childId, owner, calmOwner],
    );
    await pool.query(
      `INSERT INTO reminders (id, user_id, child_id, title, due_at, assignee_user_id, assignee_name) VALUES ($1, $2, $3, 'Assinar o boletim', $4, $5, 'Mãe de apoio')`,
      [randomUUID(), owner, childId, inDays(1), calmOwner],
    );
    // ...e quem não está em calma recebe o que lhe foi atribuído.
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES ($1, $2, $3, 'Madrinha', $4, CURRENT_TIMESTAMP)`,
      [randomUUID(), childId, owner, calmMember],
    );
    await pool.query(
      `INSERT INTO reminders (id, user_id, child_id, title, due_at, assignee_user_id, assignee_name) VALUES ($1, $2, $3, 'Levar o lanche da semana', $4, $5, 'Madrinha')`,
      [randomUUID(), owner, childId, inDays(1), calmMember],
    );
    await as(request(app).patch('/api/notifications/preferences').send({ calmUntil: new Date(Date.now() + 2 * HOUR).toISOString() }), calmOwner);

    const sendEmail = jest.fn().mockResolvedValue(undefined);
    const digest = new ReminderDigestService(
      new PgUserProfileRepository(),
      new PgReminderNotificationRepository(),
      new UpcomingReminderService(pool, new PgReminderRepository()),
      { sendEmail } as unknown as EmailService,
      { findAll: jest.fn().mockResolvedValue([]), deleteById: jest.fn() } as unknown as PushSubscriptionRepository,
      { send: jest.fn() } as unknown as WebPushService,
    );
    await digest.run();

    const bodyTo = (to: string) => sendEmail.mock.calls.find(([address]) => address === to)?.[2] as string | undefined;

    const calmBody = bodyTo(calmEmail);
    expect(calmBody).toContain('Fim da medicação: Melatonina');
    expect(calmBody).not.toContain('Renovar o cadastro na escola');
    expect(calmBody).not.toContain('Assinar o boletim');

    const memberBody = bodyTo(memberEmail);
    expect(memberBody).toContain('Levar o lanche da semana');
  });
});

describe('negativas do plano de saúde', () => {
  test('CRUD: cria, lista mais recente primeiro, altera, apaga; o estranho recebe 404', async () => {
    const created = await as(
      request(app).post('/api/insurance-denials').send({
        childId,
        deniedOn: '2026-03-02',
        item: 'Sessões de terapia ocupacional',
        insurer: 'Plano Azul',
        protocol: 'PR-1234',
        reason: 'Sem cobertura para o número de sessões',
      }),
      owner,
    );
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      childId,
      deniedOn: '2026-03-02',
      item: 'Sessões de terapia ocupacional',
      status: 'open',
      notes: null,
    });
    expect(created.body.data).not.toHaveProperty('userId');
    expect(created.body.data).not.toHaveProperty('authorUserId');
    const id = created.body.data.id;

    await as(request(app).post('/api/insurance-denials').send({ childId, deniedOn: '2026-04-10', item: 'Fonoaudiologia' }), owner);
    const list = await as(request(app).get('/api/insurance-denials').query({ childId }), owner);
    expect(list.status).toBe(200);
    expect(list.body.data.map((d: { deniedOn: string }) => d.deniedOn)).toEqual(['2026-04-10', '2026-03-02']);

    const updated = await as(request(app).patch(`/api/insurance-denials/${id}`).send({ status: 'appealed', notes: 'Recurso enviado' }), owner);
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ status: 'appealed', notes: 'Recurso enviado' });

    const badStatus = await as(request(app).patch(`/api/insurance-denials/${id}`).send({ status: 'quase' }), owner);
    expect(badStatus.status).toBe(400);

    const stranger404 = await as(request(app).get(`/api/insurance-denials/${id}`), stranger);
    expect(stranger404.status).toBe(404);
    const strangerPatch = await as(request(app).patch(`/api/insurance-denials/${id}`).send({ status: 'resolved' }), stranger);
    expect(strangerPatch.status).toBe(404);
    const strangerDelete = await as(request(app).delete(`/api/insurance-denials/${id}`), stranger);
    expect(strangerDelete.status).toBe(404);
    const strangerCreate = await as(
      request(app).post('/api/insurance-denials').send({ childId, deniedOn: '2026-05-01', item: 'Qualquer coisa' }),
      stranger,
    );
    expect(strangerCreate.status).toBe(404);

    const removed = await as(request(app).delete(`/api/insurance-denials/${id}`), owner);
    expect(removed.status).toBe(204);
  });
});

describe('eliminação e exportação enxergam o que é novo', () => {
  test('ao apagar a conta de quem foi atribuído, o lembrete fica sem responsável e a autoria some', async () => {
    const reminderId = randomUUID();
    const denialId = randomUUID();
    await pool.query(
      `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at) VALUES ($1, $2, $3, 'Avó Erased', $4, CURRENT_TIMESTAMP)`,
      [randomUUID(), childId, owner, erased],
    );
    await pool.query(
      `INSERT INTO reminders (id, user_id, child_id, title, due_at, assignee_user_id, assignee_name) VALUES ($1, $2, $3, 'Buscar o remédio', $4, $5, 'Avó Erased')`,
      [reminderId, owner, childId, inDays(1), erased],
    );
    await pool.query(
      `INSERT INTO insurance_denials (id, user_id, author_user_id, child_id, denied_on, item) VALUES ($1, $2, $3, $4, '2026-06-01', 'Consulta')`,
      [denialId, owner, erased, childId],
    );

    const storage = { deleteObject: jest.fn() } as unknown as S3StorageService;
    await new AccountErasureService(pool, storage).eraseAccount(erased);

    const reminder = await pool.query('SELECT assignee_user_id, assignee_name, title FROM reminders WHERE id = $1', [reminderId]);
    expect(reminder.rows[0]).toEqual({ assignee_user_id: null, assignee_name: null, title: 'Buscar o remédio' });
    const denial = await pool.query('SELECT user_id, author_user_id FROM insurance_denials WHERE id = $1', [denialId]);
    expect(denial.rows[0]).toEqual({ user_id: owner, author_user_id: null });
  });

  test('a exportação da criança traz as negativas e os campos de responsável dos lembretes', async () => {
    const denialId = randomUUID();
    await pool.query(
      `INSERT INTO insurance_denials (id, user_id, child_id, denied_on, item, protocol) VALUES ($1, $2, $3, '2026-07-07', 'Exame genético', 'PR-EXPORT')`,
      [denialId, owner, childId],
    );

    let body = '';
    const storage = {
      putObject: jest.fn((_key: string, content: string) => {
        body = content;
        return Promise.resolve();
      }),
      getDownloadUrl: jest.fn().mockResolvedValue('https://example.test/export'),
    } as unknown as S3StorageService;
    await new DataExportService(pool, storage).exportChild(owner, childId);

    const exported = JSON.parse(body);
    expect(exported.insuranceDenials).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: denialId, item: 'Exame genético', protocol: 'PR-EXPORT' })]),
    );
    expect(exported.reminders[0]).toHaveProperty('assignee_user_id');
    expect(exported.reminders[0]).toHaveProperty('assignee_name');
  });
});
