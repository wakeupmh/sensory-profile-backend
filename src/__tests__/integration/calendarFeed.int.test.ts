/**
 * Feed de calendário (.ics) contra o Postgres de verdade, pelas rotas HTTP:
 *
 *  - GET/POST/DELETE /api/calendar-feed: o link ativo, a rotação e a revogação;
 *  - GET /calendar/:token.ics: público, 404 para token desconhecido, revogado
 *    ou malformado;
 *  - o conteúdo: consultas e lembretes das crianças da conta (e as de cuidador
 *    aceito), sem nome de médico, especialidade, notas ou diagnóstico.
 *
 * Só a checagem do JWT é trocada: o teste diz quem está chamando num cabeçalho.
 */
import request from 'supertest';
import express, { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { CURRENT_CONSENT_VERSION } from 'domain/entities/Consent';
import { errorHandler } from 'infrastructure/utils/errors/ErrorHandler';

jest.mock('../../interfaces/http/middleware/authMiddleware', () => ({
  authMiddleware: (req: Request, _res: Response, next: NextFunction) => {
    req.userId = req.header('X-Test-User') || undefined;
    next();
  },
}));

import { calendarFeedApiRouter, publicCalendarRouter } from '../../interfaces/http/routes/calendarFeedRoutes';

const PREFIX = `cal-${randomUUID()}`;
const owner = `${PREFIX}-owner`;
const helper = `${PREFIX}-helper`;
const stranger = `${PREFIX}-stranger`;
const otherOwner = `${PREFIX}-other`;

const anaId = randomUUID();
const bentoId = randomUUID(); // de outra família; a conta "helper" é cuidadora aceita
const caioId = randomUUID(); // de outra família, sem vínculo com ninguém da conta "owner"

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString();

const app = express();
app.use(express.json());
app.use('/api/calendar-feed', calendarFeedApiRouter);
app.use('/calendar', publicCalendarRouter);
app.use(errorHandler);

const as = (userId: string) => ({ 'X-Test-User': userId });

/** Extrai o token do link devolvido pela API. */
const tokenFrom = (url: string) => url.slice(url.lastIndexOf('/') + 1, -'.ics'.length);

beforeAll(async () => {
  process.env.PUBLIC_API_URL = 'https://api.test.example/';
  // Creating a link someone else opens needs the owner's consent.
  await pool.query(
    `INSERT INTO consents (id, user_id, version) VALUES (gen_random_uuid(), $1, $3), (gen_random_uuid(), $2, $3)`,
    [owner, helper, CURRENT_CONSENT_VERSION],
  );

  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES
       ($1, $2, 'Ana Clara Souza', '2019-01-01'),
       ($3, $4, 'Bento Lima', '2018-01-01'),
       ($5, $6, 'Caio Martins', '2017-01-01')`,
    [anaId, owner, bentoId, otherOwner, caioId, stranger],
  );
  await pool.query(
    `INSERT INTO caregiver_shares (id, child_id, owner_user_id, caregiver_name, caregiver_user_id, accepted_at)
     VALUES ($1, $2, $3, 'Tia Helena', $4, CURRENT_TIMESTAMP)`,
    [randomUUID(), bentoId, otherOwner, helper],
  );
  // Consulta da Ana, com médica, especialidade e notas que NÃO podem vazar.
  await pool.query(
    `INSERT INTO medical_appointments (id, user_id, child_id, doctor_name, specialty, clinic_name, occurred_at, summary, notes)
     VALUES ($1, $2, $3, 'Dra. Helena Fortunato', 'Neuropediatria', 'Clínica Sol', $4, 'Resumo clínico', 'NOTA SECRETA sobre medicação')`,
    [randomUUID(), owner, anaId, inDays(2)],
  );
  // Fora da janela (um ano e meio à frente): não entra.
  await pool.query(
    `INSERT INTO medical_appointments (id, user_id, child_id, doctor_name, occurred_at)
     VALUES ($1, $2, $3, 'Dr. Fora de Janela', $4)`,
    [randomUUID(), owner, anaId, inDays(540)],
  );
  // Consulta de criança sem vínculo com a conta: não entra no feed da owner.
  await pool.query(
    `INSERT INTO medical_appointments (id, user_id, child_id, doctor_name, occurred_at)
     VALUES ($1, $2, $3, 'Dr. Alheio', $4)`,
    [randomUUID(), stranger, caioId, inDays(3)],
  );
  await pool.query(
    `INSERT INTO reminders (id, user_id, child_id, title, due_at, status)
     VALUES ($1, $2, $3, 'Levar o laudo, sem falta; ok', $4, 'pending')`,
    [randomUUID(), owner, anaId, inDays(1)],
  );
  await pool.query(
    `INSERT INTO reminders (id, user_id, child_id, title, due_at, status)
     VALUES ($1, $2, $3, 'Já feito', $4, 'done')`,
    [randomUUID(), owner, anaId, inDays(1)],
  );
  await pool.query(
    `INSERT INTO reminders (id, user_id, child_id, title, due_at)
     VALUES ($1, $2, $3, 'Lembrete da Bento', $4)`,
    [randomUUID(), otherOwner, bentoId, inDays(4)],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = ANY($1::uuid[])', [[anaId, bentoId, caioId]]);
  await pool.query('DELETE FROM calendar_feeds WHERE user_id = ANY($1)', [[owner, helper, stranger, otherOwner]]);
  await pool.query('DELETE FROM consents WHERE user_id = ANY($1)', [[owner, helper]]);
  delete process.env.PUBLIC_API_URL;
  await pool.end().catch(() => undefined);
});

describe('GET/POST/DELETE /api/calendar-feed', () => {
  it('requires a session', async () => {
    await request(app).get('/api/calendar-feed').expect(401);
    await request(app).post('/api/calendar-feed').expect(401);
    await request(app).delete('/api/calendar-feed').expect(401);
  });

  it('starts with no link, then creates one under PUBLIC_API_URL (trailing slash removed)', async () => {
    const before = await request(app).get('/api/calendar-feed').set(as(owner)).expect(200);
    expect(before.body.data).toEqual({ url: null });

    const created = await request(app).post('/api/calendar-feed').set(as(owner)).expect(200);
    const url: string = created.body.data.url;
    expect(url).toMatch(/^https:\/\/api\.test\.example\/calendar\/[A-Za-z0-9_-]{43}\.ics$/);

    const got = await request(app).get('/api/calendar-feed').set(as(owner)).expect(200);
    expect(got.body.data.url).toBe(url);
  });

  it('rotating revokes the previous link, which then answers 404', async () => {
    const first = (await request(app).get('/api/calendar-feed').set(as(owner))).body.data.url as string;
    const second = (await request(app).post('/api/calendar-feed').set(as(owner)).expect(200)).body.data.url as string;
    expect(second).not.toBe(first);

    await request(app).get(`/calendar/${tokenFrom(first)}.ics`).expect(404);
    await request(app).get(`/calendar/${tokenFrom(second)}.ics`).expect(200);

    const rows = await pool.query(
      'SELECT count(*)::int AS n FROM calendar_feeds WHERE user_id = $1 AND revoked_at IS NULL',
      [owner],
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it('DELETE revokes the active link with 204, and the feed then answers 404', async () => {
    const url = (await request(app).get('/api/calendar-feed').set(as(owner))).body.data.url as string;
    await request(app).delete('/api/calendar-feed').set(as(owner)).expect(204);
    await request(app).delete('/api/calendar-feed').set(as(owner)).expect(204); // idempotente

    expect((await request(app).get('/api/calendar-feed').set(as(owner))).body.data).toEqual({ url: null });
    await request(app).get(`/calendar/${tokenFrom(url)}.ics`).expect(404);
  });
});

describe('GET /calendar/:token.ics', () => {
  let url: string;
  let ics: string;

  beforeAll(async () => {
    url = (await request(app).post('/api/calendar-feed').set(as(owner))).body.data.url as string;
    const res = await request(app).get(`/calendar/${tokenFrom(url)}.ics`).expect(200);
    ics = res.text;
  });

  it('answers text/calendar with a private, 15-minute cache', async () => {
    const res = await request(app).get(`/calendar/${tokenFrom(url)}.ics`).expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/calendar; charset=utf-8/);
    expect(res.headers['cache-control']).toBe('private, max-age=900');
  });

  it('is a valid calendar with CRLF line endings', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nPRODID:-//Vela//PT-BR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/\n/);
    for (const line of ics.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    }
  });

  it('includes the appointment and the pending reminder with discreet titles, but not the one that is done or out of window', () => {
    expect(ics).toContain('SUMMARY:Consulta · Ana\r\n');
    expect(ics).toContain('SUMMARY:Lembrete · Ana: Levar o laudo\\, sem falta\\; ok\r\n');
    expect(ics).not.toContain('Já feito');
    expect(ics).not.toContain('Fora de Janela');
    expect(ics).toMatch(/UID:appt-[0-9a-f-]{36}@vela/);
    expect(ics).toMatch(/UID:rem-[0-9a-f-]{36}@vela/);
  });

  it('never carries the doctor, specialty, clinic, notes or summary', () => {
    for (const secret of ['Helena', 'Fortunato', 'Neuropediatria', 'Clínica Sol', 'NOTA SECRETA', 'Resumo clínico', 'Souza', 'Dr. Alheio']) {
      expect(ics).not.toContain(secret);
    }
  });

  it('does not include children the account has no access to', () => {
    expect(ics).not.toContain('Caio');
    expect(ics).not.toContain('Bento');
  });

  it('a caregiver with an accepted share sees that child, and not the owner\'s other children', async () => {
    const helperUrl = (await request(app).post('/api/calendar-feed').set(as(helper)).expect(200)).body.data.url as string;
    const res = await request(app).get(`/calendar/${tokenFrom(helperUrl)}.ics`).expect(200);
    expect(res.text).toContain('SUMMARY:Lembrete · Bento: Lembrete da Bento\r\n');
    expect(res.text).not.toContain('Ana');
    expect(res.text).not.toContain('Helena');
  });

  it('answers 404 for an unknown token, a malformed one, or a missing .ics suffix', async () => {
    await request(app).get(`/calendar/${'a'.repeat(43)}.ics`).expect(404);
    await request(app).get('/calendar/not-a-token.ics').expect(404);
    await request(app).get(`/calendar/${tokenFrom(url)}`).expect(404);
    await request(app).get(`/calendar/${tokenFrom(url)}.ics.txt`).expect(404);
  });
});
