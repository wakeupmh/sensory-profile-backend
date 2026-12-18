import type { Options } from 'express-rate-limit';
import { PgRateLimitStore } from '../PgRateLimitStore';
import { perUserLimiter } from '../../../interfaces/http/middleware/rateLimiters';

describe('PgRateLimitStore', () => {
  const WINDOW_MS = 60_000;

  it('hashes keys with SHA-256 and returns atomic upsert hit counts and resetTime', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [{ hit_count: 3 }] });
    const store = new PgRateLimitStore('ai-summary', { query });
    store.init({ windowMs: WINDOW_MS } as Options);

    const result = await store.increment('user-secret-123');

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO rate_limit_buckets');
    expect(sql).toContain('ON CONFLICT (limiter_key, bucket_key, window_start)');
    expect(params[0]).toBe('ai-summary');
    expect(params[1]).toMatch(/^[a-f0-9]{64}$/);
    expect(params[1]).not.toContain('user-secret-123');
    expect(result.totalHits).toBe(3);
    expect(result.resetTime).toBeInstanceOf(Date);
  });

  it('supports get, decrement, and resetKey using the hashed bucket key', async () => {
    const query = jest.fn()
      .mockResolvedValueOnce({ rows: [{ hit_count: 2 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const store = new PgRateLimitStore('transcription', { query });
    store.init({ windowMs: WINDOW_MS } as Options);

    const info = await store.get('user-1');
    expect(info?.totalHits).toBe(2);
    await store.decrement('user-1');
    await store.resetKey('user-1');

    const keys = query.mock.calls.map((call) => call[1][1]);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[1]).toBe(keys[2]);
  });

  it('fails open to an in-memory counter when Postgres throws transiently', async () => {
    const query = jest.fn().mockRejectedValue(new Error('pool timeout'));
    const store = new PgRateLimitStore('ai-question', { query });
    store.init({ windowMs: WINDOW_MS } as Options);

    const first = await store.increment('user-2');
    const second = await store.increment('user-2');

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
  });

  it('wires PgRateLimitStore cleanly when perUserLimiter receives name and pool', () => {
    const query = jest.fn();
    const middleware = perUserLimiter({
      name: 'test-limiter',
      windowMs: WINDOW_MS,
      max: 5,
      message: 'limit',
      pool: { query },
    });
    expect(typeof middleware).toBe('function');
  });
});
