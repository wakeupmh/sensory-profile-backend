/**
 * Acesso a GET /api/children/:childId/patterns: o mesmo de qualquer rota de
 * criança — dono passa, criança alheia vira 404, care team com concessão lê os
 * registros do DONO. Middlewares dublados (JWT/Postgres fora); o serviço é o
 * real, sobre um pool falso.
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
import { registerPatternRoutes } from '../patternRoutes';
import { PatternService } from '../../../../application/services/PatternService';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';

const CHILD = '11111111-2222-4333-8444-555555555555';
const OWNER = 'owner-1';

const query = jest.fn(async (sql: string, params: unknown[]) => {
  if (sql.includes('FROM children WHERE id = $1 AND user_id = $2')) {
    return { rows: params[0] === CHILD && params[1] === OWNER ? [{ '?column?': 1 }] : [] };
  }
  if (sql.includes('SELECT user_id FROM children')) {
    return { rows: params[0] === CHILD ? [{ user_id: OWNER }] : [] };
  }
  if (sql.includes('FROM daily_logs')) return { rows: [] };
  throw new Error(`unexpected query: ${sql}`);
});

function buildApp() {
  const router: Router = domainRouter();
  registerPatternRoutes(router, new PatternService({ query } as never, () => new Date('2026-12-13T12:00:00Z')));
  const app = express();
  app.use('/api/children', router);
  app.use(errorHandler);
  return app;
}

const app = buildApp();
const url = `/api/children/${CHILD}/patterns`;

beforeEach(() => query.mockClear());

describe('GET /api/children/:childId/patterns', () => {
  test('sem autenticação: 401', async () => {
    const res = await request(app).get(url);
    expect(res.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  test('dono: 200 com a análise', async () => {
    const res = await request(app).get(`${url}?days=30&tzOffset=180`).set('X-Test-User', OWNER);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ childId: CHILD, periodDays: 30, status: 'insufficient_data', findings: [] });
    const logsCall = query.mock.calls.find(([sql]) => sql.includes('daily_logs'))!;
    expect(logsCall[1].slice(0, 2)).toEqual([OWNER, CHILD]);
  });

  test('criança de outra conta: 404 e nenhum registro lido', async () => {
    const res = await request(app).get(url).set('X-Test-User', 'intruso');
    expect(res.status).toBe(404);
    expect(query.mock.calls.some(([sql]) => sql.includes('daily_logs'))).toBe(false);
  });

  test('care team com concessão desta criança: lê os registros do dono', async () => {
    const res = await request(app).get(url).set('X-Test-User', 'membro').set('X-Test-Granted', CHILD);
    expect(res.status).toBe(200);
    const logsCall = query.mock.calls.find(([sql]) => sql.includes('daily_logs'))!;
    expect(logsCall[1].slice(0, 2)).toEqual([OWNER, CHILD]);
  });

  test('care team com concessão de OUTRA criança: 404', async () => {
    const res = await request(app)
      .get(url)
      .set('X-Test-User', 'membro')
      .set('X-Test-Granted', '99999999-2222-4333-8444-555555555555');
    expect(res.status).toBe(404);
  });

  test('id inválido e parâmetros fora da faixa: 400', async () => {
    expect((await request(app).get('/api/children/nao-e-uuid/patterns').set('X-Test-User', OWNER)).status).toBe(400);
    expect((await request(app).get(`${url}?days=3`).set('X-Test-User', OWNER)).status).toBe(400);
    expect((await request(app).get(`${url}?days=999`).set('X-Test-User', OWNER)).status).toBe(400);
  });
});
