/**
 * Acesso a GET /api/children/:childId/moments: dono passa, criança alheia
 * vira 404, care team com concessão lê os registros do DONO. Middlewares
 * dublados; o serviço é o real, sobre um pool falso.
 */
import request from 'supertest';
import express, { Request, Response, NextFunction, Router } from 'express';

jest.mock('../../middleware/authMiddleware', () => ({
  authMiddleware: (req: Request, res: Response, next: NextFunction) => {
    const user = req.header('X-Test-User');
    if (!user) return res.status(401).json({ success: false });
    req.userId = user;
    next();
  },
}));
jest.mock('../../middleware/delegationMiddleware', () => ({
  createDelegationMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../middleware/careTeamScopeMiddleware', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const scope = require('infrastructure/database/requestScope');
  return {
    careTeamScopeMiddleware: (req: Request, _res: Response, next: NextFunction) => {
      const granted = req.header('X-Test-Granted');
      if (!granted) return next();
      return scope.runWithScope({ ...scope.currentScope(), careTeamChildIds: [granted] }, () => next());
    },
    createCareTeamScopeMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  };
});
jest.mock('../../../../infrastructure/database/connection', () => ({ __esModule: true, default: { query: jest.fn() } }));

import { domainRouter } from '../domainRouter';
import { registerMomentsRoutes } from '../momentsRoutes';
import { MomentsService } from '../../../../application/services/MomentsService';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';

const CHILD = '11111111-2222-4333-8444-555555555555';
const OWNER = 'owner-1';
const NOW = new Date('2026-12-14T12:00:00Z');

const query = jest.fn(async (sql: string, params: unknown[]) => {
  if (sql.includes('FROM children WHERE id = $1 AND user_id = $2')) {
    return { rows: params[0] === CHILD && params[1] === OWNER ? [{ '?column?': 1 }] : [] };
  }
  if (sql.includes('SELECT user_id FROM children')) {
    return { rows: params[0] === CHILD ? [{ user_id: OWNER }] : [] };
  }
  if (sql.includes("log_type = 'abc'")) return { rows: [{ id: 'c1', occurred_at: '2026-12-06T10:00:00Z' }] };
  if (sql.includes('FROM learnings')) {
    return { rows: [{ id: 'l1', title: 'Fone no mercado', summary: 'O fone ajudou no mercado.', learned_at: '2025-12-13T10:00:00Z' }] };
  }
  if (/FROM (goal_progress_entries|developmental_milestones|daily_logs)/.test(sql)) return { rows: [] };
  throw new Error(`unexpected query: ${sql}`);
});

function buildApp() {
  const router: Router = domainRouter();
  registerMomentsRoutes(router, new MomentsService({ query } as never, () => NOW));
  const app = express();
  app.use('/api/children', router);
  app.use(errorHandler);
  return app;
}

const app = buildApp();
const url = `/api/children/${CHILD}/moments`;
const readsData = () => query.mock.calls.some(([sql]) => /daily_logs|learnings|goals|milestones/.test(sql));

beforeEach(() => query.mockClear());

describe('GET /api/children/:childId/moments', () => {
  test('sem autenticação: 401', async () => {
    expect((await request(app).get(url)).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  test('dono: 200 com vitória de calmaria e lembrança de um ano', async () => {
    const res = await request(app).get(url).set('X-Test-User', OWNER);
    expect(res.status).toBe(200);
    expect(res.body.data.childId).toBe(CHILD);
    expect(res.body.data.wins).toEqual([expect.objectContaining({ id: 'calm:c1:7', kind: 'calm_streak', days: 7 })]);
    expect(res.body.data.memory).toMatchObject({ kind: 'learning', refId: 'l1', monthsAgo: 12, text: 'O fone ajudou no mercado.' });
    const abc = query.mock.calls.find(([sql]) => sql.includes("log_type = 'abc'"))!;
    expect(abc[1]).toEqual([OWNER, CHILD]);
  });

  test('criança de outra conta: 404 e nada lido', async () => {
    const res = await request(app).get(url).set('X-Test-User', 'intruso');
    expect(res.status).toBe(404);
    expect(readsData()).toBe(false);
  });

  test('care team com concessão desta criança: lê os registros do dono', async () => {
    const res = await request(app).get(url).set('X-Test-User', 'membro').set('X-Test-Granted', CHILD);
    expect(res.status).toBe(200);
    const abc = query.mock.calls.find(([sql]) => sql.includes("log_type = 'abc'"))!;
    expect(abc[1]).toEqual([OWNER, CHILD]);
  });

  test('care team com concessão de OUTRA criança: 404', async () => {
    const res = await request(app)
      .get(url)
      .set('X-Test-User', 'membro')
      .set('X-Test-Granted', '99999999-2222-4333-8444-555555555555');
    expect(res.status).toBe(404);
    expect(readsData()).toBe(false);
  });

  test('id inválido: 400', async () => {
    expect((await request(app).get('/api/children/nao-e-uuid/moments').set('X-Test-User', OWNER)).status).toBe(400);
  });
});
