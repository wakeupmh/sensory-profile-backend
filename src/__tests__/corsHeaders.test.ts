import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import type { createApp as CreateAppFn } from '../app';

jest.mock('jose', () => ({
  jwtVerify: jest.fn(),
  createRemoteJWKSet: jest.fn(),
}));

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://test.supabase.co';
// Loaded after SUPABASE_URL is set because authMiddleware validates it at module scope.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createApp } = require('../app') as { createApp: typeof CreateAppFn };

function invokeCorsPreflight(app: ReturnType<typeof CreateAppFn>, requestHeaders: string) {
  const stack = (app as unknown as {
    _router: { stack: Array<{ name: string; handle: (req: Request, res: Response, next: () => void) => void }> };
  })._router.stack;
  const corsLayer = stack.find((layer) => layer.name === 'corsMiddleware');
  if (!corsLayer) {
    throw new Error('corsMiddleware not mounted on Express app');
  }

  const headers = new Map<string, string>();
  let statusCode = 200;
  let ended = false;
  let nextCalled = false;

  const req = {
    method: 'OPTIONS',
    path: '/api/logs',
    url: '/api/logs',
    headers: {
      origin: 'http://localhost:5173',
      'access-control-request-method': 'POST',
      'access-control-request-headers': requestHeaders,
    },
  } as unknown as Request;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value));
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    end() {
      ended = true;
      return res;
    },
  } as unknown as Response;

  corsLayer.handle(req, res, () => {
    nextCalled = true;
  });

  return { statusCode, headers, ended, nextCalled };
}

describe('CORS allowedHeaders', () => {
  it('allows Idempotency-Key on preflight requests', () => {
    const app = createApp({ query: jest.fn() } as unknown as Pool);
    const { statusCode, headers, ended } = invokeCorsPreflight(
      app,
      'Authorization, Content-Type, Idempotency-Key',
    );

    expect(ended).toBe(true);
    expect(statusCode).toBe(204);
    const allowHeaders = (headers.get('access-control-allow-headers') ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase());
    expect(allowHeaders).toContain('idempotency-key');
    expect(allowHeaders).toContain('x-delegate-child-id');
    expect(allowHeaders).toContain('x-request-id');
  });
});
