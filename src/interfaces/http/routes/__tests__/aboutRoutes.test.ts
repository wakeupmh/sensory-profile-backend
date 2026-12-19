/**
 * "Quem eu sou": acesso igual ao de qualquer dado de criança, e o link público
 * some (404) quando revogado ou vencido. Middlewares dublados; serviço real
 * sobre um banco falso em memória.
 */
import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';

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
jest.mock('../../middleware/consentMiddleware', () => ({
  requireConsent: (_req: Request, _res: Response, next: NextFunction) => next(),
}));
jest.mock('../../middleware/careTeamScopeMiddleware', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const scope = require('infrastructure/database/requestScope');
  return {
    careTeamScopeMiddleware: (req: Request, _res: Response, next: NextFunction) => {
      const granted = req.header('X-Test-Granted');
      if (!granted) return next();
      return scope.runWithScope({ ...scope.currentScope(), careTeamChildIds: [granted], actingUserId: req.userId }, () => next());
    },
    createCareTeamScopeMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  };
});
jest.mock('../../../../infrastructure/database/connection', () => ({ __esModule: true, default: { query: jest.fn() } }));

import { buildAboutRouter } from '../aboutRoutes';
import { AboutMeService } from '../../../../application/services/AboutMeService';
import { AboutMeController } from '../../controllers/AboutMeController';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';

const CHILD = '11111111-2222-4333-8444-555555555555';
const OWNER = 'owner-1';
const NOW = new Date('2026-12-14T12:00:00Z');

interface Share { id: string; user_id: string; child_id: string; token: string; expires_at: string | null; created_at: string }
let page: { content: unknown; updated_at: string } | null;
let shares: Share[];

const query = jest.fn(async (sql: string, params: unknown[] = []) => {
  if (sql.includes('FROM children WHERE id = $1 AND user_id = $2')) {
    return { rows: params[0] === CHILD && params[1] === OWNER ? [{ '?column?': 1 }] : [] };
  }
  if (sql.includes('SELECT user_id FROM children')) return { rows: params[0] === CHILD ? [{ user_id: OWNER }] : [] };
  if (sql.includes('LEFT JOIN child_about_pages')) {
    return { rows: params[0] === CHILD ? [{ name: 'Lia Souza', content: page?.content ?? null, updated_at: page?.updated_at ?? null }] : [] };
  }
  if (sql.includes('INSERT INTO child_about_pages')) {
    page = { content: JSON.parse(params[4] as string), updated_at: NOW.toISOString() };
    return { rows: [] };
  }
  if (sql.includes('FROM learnings')) return { rows: [{ title: 'Avisar antes', category: 'school' }] };
  if (sql.includes('sensory_triggers')) return { rows: [{ sensory_triggers: null, calming_strategies: 'Abraço' }] };
  if (sql.includes('INSERT INTO about_shares')) {
    const s: Share = { id: params[0] as string, user_id: params[1] as string, child_id: params[2] as string, token: params[3] as string, expires_at: params[4] as string | null, created_at: params[5] as string };
    shares.push(s);
    return { rows: [s] };
  }
  if (sql.includes('DELETE FROM about_shares')) {
    const before = shares.length;
    shares = shares.filter((s) => !(s.id === params[0] && s.user_id === params[1] && s.child_id === params[2]));
    return { rows: [], rowCount: before - shares.length };
  }
  if (sql.includes('FROM about_shares WHERE token')) return { rows: shares.filter((s) => s.token === params[0]) };
  if (sql.includes('FROM about_shares')) return { rows: shares.filter((s) => s.user_id === params[0] && s.child_id === params[1]) };
  throw new Error(`unexpected query: ${sql}`);
});

/** Registra as leituras públicas em memória, para o teste conferir o que iria ao banco. */
const publicReads: Array<{ resourceType: string; resourceId: string; childId: string | null }> = [];
const recorder = { recordPublicRead: jest.fn(async (input: (typeof publicReads)[number]) => { publicReads.push(input); }) };

const controller = new AboutMeController(new AboutMeService({ query } as never, () => NOW), recorder);
const app = express();
app.use(express.json());
// Simula a delegação: X-Test-Delegated marca a requisição como feita por um
// cuidador delegado (o middleware real põe effectiveUserId).
app.use((req, _res, next) => {
  if (req.header('X-Test-Delegated')) req.effectiveUserId = OWNER;
  next();
});
app.use('/api/about', buildAboutRouter(controller));
app.use(errorHandler);

const url = `/api/about/children/${CHILD}`;
const content = { intro: 'Oi, eu sou a Lia', likes: ['Dinossauros'], bothers: ['Barulho alto'] };

beforeEach(() => {
  page = null;
  shares = [];
  publicReads.length = 0;
  query.mockClear();
  recorder.recordPublicRead.mockClear();
});

describe('/api/about', () => {
  test('sem autenticação: 401', async () => {
    expect((await request(app).get(url)).status).toBe(401);
  });

  test('estranho: 404 em leitura, escrita, sugestões e links', async () => {
    const as = (r: request.Test) => r.set('X-Test-User', 'stranger');
    expect((await as(request(app).get(url))).status).toBe(404);
    expect((await as(request(app).put(url).send(content))).status).toBe(404);
    expect((await as(request(app).get(`${url}/suggestions`))).status).toBe(404);
    expect((await as(request(app).post(`${url}/shares`).send({}))).status).toBe(404);
    expect(page).toBeNull();
  });

  test('dono salva e relê; seções vazias voltam como listas vazias', async () => {
    const put = await request(app).put(url).set('X-Test-User', OWNER).send(content);
    expect(put.status).toBe(200);
    const got = await request(app).get(url).set('X-Test-User', OWNER);
    expect(got.body.data.childName).toBe('Lia');
    expect(got.body.data.content).toEqual({ ...content, calms: [], communication: [], helps: [], important: [] });
  });

  test('conteúdo inválido: 400', async () => {
    const res = await request(app).put(url).set('X-Test-User', OWNER).send({ likes: ['x'.repeat(301)] });
    expect(res.status).toBe(400);
  });

  test('care team com concessão lê e edita a página da criança', async () => {
    const res = await request(app).put(url).set('X-Test-User', 'pro-9').set('X-Test-Granted', CHILD).send(content);
    expect(res.status).toBe(200);
    const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO child_about_pages'))!;
    expect(insert[1].slice(1, 3)).toEqual([OWNER, 'pro-9']);
  });

  test('sugestões vêm dos dados que a família já tem', async () => {
    const res = await request(app).get(`${url}/suggestions`).set('X-Test-User', OWNER);
    expect(res.body.data).toEqual([
      { section: 'calms', source: 'care_notes', text: 'Abraço' },
      { section: 'helps', source: 'learning', text: 'Avisar antes' },
    ]);
  });

  test('link público: abre sem login; revogado ou vencido vira 404', async () => {
    await request(app).put(url).set('X-Test-User', OWNER).send(content);
    const created = await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: 7 });
    expect(created.status).toBe(201);
    const { token, id } = created.body.data;

    const pub = await request(app).get(`/api/about/public/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.data.content.likes).toEqual(['Dinossauros']);

    const list = await request(app).get(`${url}/shares`).set('X-Test-User', OWNER);
    expect(list.body.data[0]).not.toHaveProperty('token');

    expect((await request(app).delete(`${url}/shares/${id}`).set('X-Test-User', 'stranger')).status).toBe(404);
    expect((await request(app).delete(`${url}/shares/${id}`).set('X-Test-User', OWNER)).status).toBe(204);
    expect((await request(app).get(`/api/about/public/${token}`)).status).toBe(404);

    shares.push({ id: 'x', user_id: OWNER, child_id: CHILD, token: '99999999-2222-4333-8444-555555555555', expires_at: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z' });
    expect((await request(app).get('/api/about/public/99999999-2222-4333-8444-555555555555')).status).toBe(404);
    expect((await request(app).get('/api/about/public/not-a-token')).status).toBe(404);
  });

  test('profissional: só com compartilhamento ativo', async () => {
    const pro = express();
    pro.get('/:childId/about', (req, _res, next) => { req.userId = req.header('X-Test-User'); next(); }, controller.sharedView({
      myProfessionalIds: async (u) => (u === 'pro-ok' ? ['p1'] : []),
      hasAnyAccess: async (_c, ids) => ids.includes('p1'),
      logRead: async () => undefined,
    }));
    pro.use(errorHandler);
    expect((await request(pro).get(`/${CHILD}/about`).set('X-Test-User', 'pro-no')).status).toBe(404);
    expect((await request(pro).get(`/${CHILD}/about`).set('X-Test-User', 'pro-ok')).status).toBe(200);
  });
  test('leitura pública grava uma linha de auditoria sem token', async () => {
    await request(app).put(url).set('X-Test-User', OWNER).send(content);
    const created = await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: 7 });
    const { token, id } = created.body.data;

    const pub = await request(app).get(`/api/about/public/${token}`);
    expect(pub.status).toBe(200);
    expect(publicReads).toEqual([{ resourceType: 'about_shares', resourceId: id, childId: CHILD }]);
    expect(JSON.stringify(publicReads)).not.toContain(token);
  });

  test('leitura pública que falha (404) não grava auditoria', async () => {
    expect((await request(app).get('/api/about/public/99999999-2222-4333-8444-555555555555')).status).toBe(404);
    expect(publicReads).toEqual([]);
  });

  test('expiresInDays: ausente vira 90 dias; null e fora da faixa são recusados', async () => {
    const created = await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({});
    expect(created.status).toBe(201);
    const days = (new Date(created.body.data.expiresAt).getTime() - NOW.getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(90);

    expect((await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: null })).status).toBe(400);
    expect((await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: 0 })).status).toBe(400);
    expect((await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: 366 })).status).toBe(400);
  });

  test('cuidador delegado não cria, lista, revela nem revoga link público (403)', async () => {
    await request(app).put(url).set('X-Test-User', OWNER).send(content);
    const created = await request(app).post(`${url}/shares`).set('X-Test-User', OWNER).send({ expiresInDays: 7 });
    const { id } = created.body.data;
    const as = (r: request.Test) => r.set('X-Test-User', 'co-caregiver').set('X-Test-Delegated', '1');

    expect((await as(request(app).post(`${url}/shares`).send({ expiresInDays: 7 }))).status).toBe(403);
    expect((await as(request(app).get(`${url}/shares`))).status).toBe(403);
    expect((await as(request(app).get(`${url}/shares/${id}/token`))).status).toBe(403);
    expect((await as(request(app).delete(`${url}/shares/${id}`))).status).toBe(403);
    // Continua válido para o dono: nada foi revogado pelo delegado.
    expect(shares.some((s) => s.id === id)).toBe(true);
  });
});
