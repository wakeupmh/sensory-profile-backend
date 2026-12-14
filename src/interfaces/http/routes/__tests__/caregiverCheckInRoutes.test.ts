/**
 * /api/me/checkins: private to the caller. Another user, a professional or a
 * delegated caregiver (who would act as the child's owner elsewhere) never
 * reads or deletes someone else's check-in.
 */
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

jest.mock('../../middleware/authMiddleware', () => ({
  authMiddleware: (req: Request, res: Response, next: NextFunction) => {
    const user = req.header('X-Test-User');
    if (!user) return res.status(401).json({ success: false });
    req.userId = user;
    // Simulates a delegated caregiver acting for the child's owner.
    const actingAs = req.header('X-Test-Effective');
    if (actingAs) req.effectiveUserId = actingAs;
    next();
  },
}));
jest.mock('../../../../infrastructure/database/connection', () => ({ __esModule: true, default: { query: jest.fn() } }));

import { buildCaregiverCheckInRouter } from '../caregiverCheckInRoutes';
import { CaregiverCheckInService } from '../../../../application/services/CaregiverCheckInService';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';
import { CaregiverCheckInProps } from '../../../../domain/entities/CaregiverCheckIn';

const rows: CaregiverCheckInProps[] = [];
const repo = {
  async create(input: { id: string; userId: string; level: number; note: string | null }) {
    const row = { ...input, createdAt: new Date() };
    rows.unshift(row);
    return row;
  },
  async listSince(userId: string) {
    return rows.filter((r) => r.userId === userId);
  },
  async deleteOwn(id: string, userId: string) {
    const i = rows.findIndex((r) => r.id === id && r.userId === userId);
    if (i < 0) return false;
    rows.splice(i, 1);
    return true;
  },
};

const app = express();
app.use(express.json());
app.use('/api/me/checkins', buildCaregiverCheckInRouter(new CaregiverCheckInService(repo)));
app.use(errorHandler);

const OWNER = 'parent-1';

describe('caregiver check-in routes', () => {
  let id: string;
  beforeAll(async () => {
    const res = await request(app).post('/api/me/checkins').set('X-Test-User', OWNER).send({ level: 2, note: 'longo dia' });
    expect(res.status).toBe(201);
    id = res.body.data.id;
  });

  test('requires auth', async () => {
    expect((await request(app).get('/api/me/checkins')).status).toBe(401);
  });

  test('owner lists their own', async () => {
    const res = await request(app).get('/api/me/checkins').set('X-Test-User', OWNER);
    expect(res.body.data.entries).toHaveLength(1);
    expect(res.body.data.checkedInToday).toBe(true);
  });

  test('a professional or another user sees nothing and gets 404 on delete', async () => {
    const list = await request(app).get('/api/me/checkins').set('X-Test-User', 'pro-1');
    expect(list.body.data.entries).toEqual([]);
    expect((await request(app).delete(`/api/me/checkins/${id}`).set('X-Test-User', 'pro-1')).status).toBe(404);
  });

  test('a delegated caregiver acting for the owner still sees only their own', async () => {
    const list = await request(app).get('/api/me/checkins').set('X-Test-User', 'carer-2').set('X-Test-Effective', OWNER);
    expect(list.body.data.entries).toEqual([]);
    const del = await request(app).delete(`/api/me/checkins/${id}`).set('X-Test-User', 'carer-2').set('X-Test-Effective', OWNER);
    expect(del.status).toBe(404);
  });

  test('bad level is 400, malformed id is 404', async () => {
    expect((await request(app).post('/api/me/checkins').set('X-Test-User', OWNER).send({ level: 9 })).status).toBe(400);
    expect((await request(app).delete('/api/me/checkins/nope').set('X-Test-User', OWNER)).status).toBe(404);
  });

  test('owner deletes their own', async () => {
    expect((await request(app).delete(`/api/me/checkins/${id}`).set('X-Test-User', OWNER)).status).toBe(204);
    expect(rows).toEqual([]);
  });
});
