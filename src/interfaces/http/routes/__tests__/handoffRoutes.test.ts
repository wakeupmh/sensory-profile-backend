/**
 * "Passar o turno": acesso igual ao de qualquer dado de criança. Dono e
 * cuidador delegado (ou care team com concessão) criam e leem; criança alheia
 * vira 404 sem leitura; só quem escreveu o turno pode apagá-lo. Middlewares
 * dublados; serviço real sobre repositório e pool falsos.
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
  // X-Test-Delegate: o dono cujo cuidador está agindo (como o de produção, que
  // põe o `effectiveUserId` do dono e deixa `userId` com o cuidador).
  createDelegationMiddleware: () => (req: Request, _res: Response, next: NextFunction) => {
    const owner = req.header('X-Test-Delegate');
    if (owner) (req as Request & { effectiveUserId?: string }).effectiveUserId = owner;
    next();
  },
}));
jest.mock('../../middleware/careTeamScopeMiddleware', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const scope = require('infrastructure/database/requestScope');
  return {
    careTeamScopeMiddleware: (req: Request, _res: Response, next: NextFunction) => {
      const granted = req.header('X-Test-Granted');
      // Como o de produção: a autoria (actingUserId) vai sempre.
      const base = { ...scope.currentScope(), actingUserId: req.userId };
      if (!granted) return scope.runWithScope(base, () => next());
      return scope.runWithScope({ ...base, careTeamChildIds: [granted] }, () => next());
    },
    createCareTeamScopeMiddleware: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  };
});
jest.mock('../../../../infrastructure/database/connection', () => ({ __esModule: true, default: { query: jest.fn() } }));

import { domainRouter } from '../domainRouter';
import { registerHandoffRoutes } from '../handoffRoutes';
import { CareHandoffService } from '../../../../application/services/CareHandoffService';
import { CareHandoffRepository, NewCareHandoff } from '../../../../infrastructure/repositories/PgCareHandoffRepository';
import { CareHandoffProps } from '../../../../domain/entities/CareHandoff';
import { HandoffLogInput } from '../../../../domain/handoff/handoffSummary';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';

const CHILD = '11111111-2222-4333-8444-555555555555';
const OTHER_CHILD = '99999999-2222-4333-8444-555555555555';
const OWNER = 'owner-1';
const NANNY = 'nanny-1';
const MEMBER = 'member-1';
const NOW = new Date('2026-12-14T18:00:00Z');
const HANDOFF_ID = '66666666-2222-4333-8444-555555555555';

let handoffs: CareHandoffProps[];
let logs: HandoffLogInput[];
let lastReads: string[];

const repo: CareHandoffRepository = {
  listLogsBetween: async () => {
    lastReads.push('logs');
    return logs;
  },
  listDosesBetween: async () => [],
  lastHandoffAt: async () => (handoffs[0] ? handoffs[0].createdAt : null),
  create: async (input: NewCareHandoff) => {
    const row: CareHandoffProps = { ...input, createdAt: NOW };
    handoffs.unshift(row);
    return row;
  },
  listForChild: async (childId, limit) => handoffs.filter((h) => h.childId === childId).slice(0, limit),
  deleteAuthored: async (id, _owner, childId, author) => {
    const before = handoffs.length;
    handoffs = handoffs.filter((h) => !(h.id === id && h.childId === childId && h.authorUserId === author));
    // (dono da criança não muda quem pode apagar: só o autor)
    return handoffs.length < before;
  },
  careTeamMemberName: async (_childId, memberUserId) => (memberUserId === MEMBER ? 'Vó Lúcia' : null),
};

const query = jest.fn(async (sql: string, params: unknown[]) => {
  if (sql.includes('FROM children WHERE id = $1 AND user_id = $2')) {
    return { rows: params[0] === CHILD && params[1] === OWNER ? [{ '?column?': 1 }] : [] };
  }
  if (sql.includes('SELECT user_id FROM children')) {
    return { rows: params[0] === CHILD ? [{ user_id: OWNER }] : [] };
  }
  throw new Error(`unexpected query: ${sql}`);
});

function buildApp() {
  const router: Router = domainRouter();
  registerHandoffRoutes(router, new CareHandoffService(repo, { query } as never, () => NOW));
  const app = express();
  app.use(express.json());
  app.use('/api/children', router);
  app.use(errorHandler);
  return app;
}

const app = buildApp();
const base = `/api/children/${CHILD}/handoffs`;

beforeEach(() => {
  query.mockClear();
  lastReads = [];
  handoffs = [];
  logs = [
    {
      logType: 'sleep',
      occurredAt: new Date('2026-12-14T10:00:00Z'),
      data: { bedtime: '20:30', waketime: '07:00' },
      notes: null,
    },
    {
      logType: 'mood',
      occurredAt: new Date('2026-12-14T15:00:00Z'),
      data: { level: 2 },
      notes: 'Ficou agitado depois do parquinho',
    },
  ];
});

describe('GET /api/children/:childId/handoffs/draft', () => {
  test('sem autenticação: 401', async () => {
    expect((await request(app).get(`${base}/draft`)).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  test('dono: resumo das últimas 12 horas, sem salvar nada', async () => {
    const res = await request(app).get(`${base}/draft`).set('X-Test-User', OWNER);
    expect(res.status).toBe(200);
    expect(res.body.data.periodStart).toBe('2026-12-14T06:00:00.000Z');
    expect(res.body.data.previousHandoffAt).toBeNull();
    expect(res.body.data.summary.items.map((i: { key: string }) => i.key)).toEqual([
      'handoff.item.sleep.night',
      'handoff.item.mood',
      'handoff.item.note',
    ]);
    expect(handoffs).toHaveLength(0);
  });

  test('criança alheia: 404 e nada lido', async () => {
    const res = await request(app).get(`/api/children/${OTHER_CHILD}/handoffs/draft`).set('X-Test-User', NANNY);
    expect(res.status).toBe(404);
    expect(lastReads).toEqual([]);
  });
});

describe('POST /api/children/:childId/handoffs', () => {
  test('dono: cria com o recado limpo e sem nome de equipe', async () => {
    const res = await request(app)
      .post(base)
      .set('X-Test-User', OWNER)
      .send({ note: '  Ficou agitado depois do parquinho  ' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      childId: CHILD,
      authorName: null,
      note: 'Ficou agitado depois do parquinho',
      canDelete: true,
    });
    expect(handoffs[0].authorUserId).toBe(OWNER);
    expect(handoffs[0].userId).toBe(OWNER);
  });

  test('cuidador delegado: grava a autoria do cuidador, sob o user_id do dono, sem nome', async () => {
    const res = await request(app).post(base).set('X-Test-User', NANNY).set('X-Test-Delegate', OWNER).send({});
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ authorName: null, canDelete: true });
    expect(handoffs[0].authorUserId).toBe(NANNY);
    expect(handoffs[0].userId).toBe(OWNER);
  });

  test('membro do care team com concessão: grava o nome da equipe, não o e-mail', async () => {
    const res = await request(app).post(base).set('X-Test-User', MEMBER).set('X-Test-Granted', CHILD).send({});
    expect(res.status).toBe(201);
    expect(res.body.data.authorName).toBe('Vó Lúcia');
    expect(res.body.data.note).toBeNull();
    expect(handoffs[0].authorUserId).toBe(MEMBER);
    expect(handoffs[0].summary.items.length).toBeGreaterThan(0);
  });

  test('o resumo é montado pelo servidor: um summary enviado pelo cliente é ignorado', async () => {
    const res = await request(app)
      .post(base)
      .set('X-Test-User', OWNER)
      .send({ summary: { items: [{ kind: 'note', key: 'x', params: {} }] }, note: 'oi' });
    expect(res.status).toBe(201);
    expect(res.body.data.summary.items.map((i: { key: string }) => i.key)).toEqual([
      'handoff.item.sleep.night',
      'handoff.item.mood',
      'handoff.item.note',
    ]);
  });

  test('recado acima de 1000 caracteres: 400', async () => {
    const res = await request(app).post(base).set('X-Test-User', OWNER).send({ note: 'x'.repeat(1001) });
    expect(res.status).toBe(400);
    expect(handoffs).toHaveLength(0);
  });

  test('criança alheia: 404 e nada gravado', async () => {
    const res = await request(app)
      .post(`/api/children/${OTHER_CHILD}/handoffs`)
      .set('X-Test-User', NANNY)
      .send({ note: 'oi' });
    expect(res.status).toBe(404);
    expect(handoffs).toHaveLength(0);
  });

  test('concessão de outra criança do care team: 404', async () => {
    const res = await request(app)
      .post(base)
      .set('X-Test-User', MEMBER)
      .set('X-Test-Granted', OTHER_CHILD)
      .send({});
    expect(res.status).toBe(404);
    expect(handoffs).toHaveLength(0);
  });
});

describe('GET /api/children/:childId/handoffs', () => {
  test('lista com limite padrão e marca o que a pessoa pode apagar', async () => {
    await request(app).post(base).set('X-Test-User', OWNER).send({});
    await request(app).post(base).set('X-Test-User', MEMBER).set('X-Test-Granted', CHILD).send({});

    const res = await request(app).get(base).set('X-Test-User', OWNER);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.map((h: { canDelete: boolean }) => h.canDelete)).toEqual([false, true]);
  });

  test('limite é limitado a 20 e inválido cai no padrão', async () => {
    for (let i = 0; i < 25; i += 1) {
      handoffs.push({
        id: `h${i}`,
        userId: OWNER,
        childId: CHILD,
        authorUserId: OWNER,
        authorName: null,
        periodStart: NOW,
        periodEnd: NOW,
        summary: { items: [] },
        note: null,
        createdAt: NOW,
      });
    }
    expect((await request(app).get(`${base}?limit=999`).set('X-Test-User', OWNER)).body.data).toHaveLength(20);
    expect((await request(app).get(`${base}?limit=abc`).set('X-Test-User', OWNER)).body.data).toHaveLength(5);
  });

  test('criança alheia: 404', async () => {
    const res = await request(app).get(base).set('X-Test-User', NANNY);
    expect(res.status).toBe(404);
  });
});

describe('DELETE /api/children/:childId/handoffs/:id', () => {
  beforeEach(async () => {
    await request(app).post(base).set('X-Test-User', MEMBER).set('X-Test-Granted', CHILD).send({});
    handoffs[0] = { ...handoffs[0], id: HANDOFF_ID };
  });

  test('quem não escreveu não apaga, mesmo com acesso à criança: 404', async () => {
    const res = await request(app).delete(`${base}/${HANDOFF_ID}`).set('X-Test-User', OWNER);
    expect(res.status).toBe(404);
    expect(handoffs).toHaveLength(1);
  });

  test('quem escreveu apaga: 204', async () => {
    const res = await request(app).delete(`${base}/${HANDOFF_ID}`).set('X-Test-User', MEMBER).set('X-Test-Granted', CHILD);
    expect(res.status).toBe(204);
    expect(handoffs).toHaveLength(0);
  });

  test('id malformado: 404', async () => {
    const res = await request(app).delete(`${base}/nao-e-uuid`).set('X-Test-User', MEMBER).set('X-Test-Granted', CHILD);
    expect(res.status).toBe(404);
  });

  test('criança alheia: 404 e nada apagado', async () => {
    const res = await request(app).delete(`${base}/${HANDOFF_ID}`).set('X-Test-User', NANNY);
    expect(res.status).toBe(404);
    expect(handoffs).toHaveLength(1);
  });
});
