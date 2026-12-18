import { createHash } from 'crypto';
import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import type { Pool } from 'pg';
import logger from '../utils/logger';

type QueryablePool = Pick<Pool, 'query'>;

function digestKey(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

/**
 * Fixed-window Postgres store for `express-rate-limit` so AI and Transcribe
 * quotas persist across AWS Lambda cold starts and concurrent containers.
 *
 * Raw keys (user IDs / IPs) are SHA-256 hashed before storage. If Postgres is
 * temporarily unavailable, increments fail open to a per-instance in-memory
 * counter so a transient DB blip does not return 500 on every request.
 */
export class PgRateLimitStore implements Store {
  localKeys = false;
  prefix: string;
  private windowMs = 60_000;
  private readonly fallback = new Map<string, { hits: number; resetAt: number }>();
  private cleanupInFlight = false;

  constructor(
    private readonly limiterKey: string,
    private readonly pool: QueryablePool,
  ) {
    this.prefix = `pg-rl:${limiterKey}:`;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private windowBounds(now = Date.now()): { windowStart: number; resetAt: number } {
    const windowStart = Math.floor(now / this.windowMs) * this.windowMs;
    return { windowStart, resetAt: windowStart + this.windowMs };
  }

  private maybeCleanupExpired(): void {
    if (this.cleanupInFlight || Math.random() >= 0.01) return;
    this.cleanupInFlight = true;
    void this.pool
      .query(`DELETE FROM rate_limit_buckets WHERE expires_at < NOW()`)
      .catch(() => {})
      .finally(() => {
        this.cleanupInFlight = false;
      });
  }

  private incrementFallback(bucketKey: string, resetAt: number): IncrementResponse {
    const now = Date.now();
    const existing = this.fallback.get(bucketKey);
    if (!existing || existing.resetAt <= now) {
      const next = { hits: 1, resetAt };
      this.fallback.set(bucketKey, next);
      return { totalHits: 1, resetTime: new Date(resetAt) };
    }
    existing.hits += 1;
    return { totalHits: existing.hits, resetTime: new Date(existing.resetAt) };
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const bucketKey = digestKey(key);
    const { windowStart, resetAt } = this.windowBounds();
    try {
      const result = await this.pool.query<{ hit_count: number }>(
        `SELECT hit_count
         FROM rate_limit_buckets
         WHERE limiter_key = $1 AND bucket_key = $2 AND window_start = $3`,
        [this.limiterKey, bucketKey, windowStart],
      );
      if (result.rows.length === 0) return undefined;
      return {
        totalHits: Number(result.rows[0].hit_count),
        resetTime: new Date(resetAt),
      };
    } catch {
      const fb = this.fallback.get(bucketKey);
      if (!fb || fb.resetAt <= Date.now()) return undefined;
      return { totalHits: fb.hits, resetTime: new Date(fb.resetAt) };
    }
  }

  async increment(key: string): Promise<IncrementResponse> {
    const bucketKey = digestKey(key);
    const { windowStart, resetAt } = this.windowBounds();
    try {
      const result = await this.pool.query<{ hit_count: number }>(
        `INSERT INTO rate_limit_buckets (limiter_key, bucket_key, window_start, hit_count, expires_at)
         VALUES ($1, $2, $3, 1, to_timestamp($4 / 1000.0))
         ON CONFLICT (limiter_key, bucket_key, window_start)
         DO UPDATE SET hit_count = rate_limit_buckets.hit_count + 1
         RETURNING hit_count`,
        [this.limiterKey, bucketKey, windowStart, resetAt],
      );
      this.maybeCleanupExpired();
      return {
        totalHits: Number(result.rows[0].hit_count),
        resetTime: new Date(resetAt),
      };
    } catch (err) {
      logger.warn(`[rate-limit] postgres store unavailable for ${this.limiterKey}; using in-memory fallback`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return this.incrementFallback(bucketKey, resetAt);
    }
  }

  async decrement(key: string): Promise<void> {
    const bucketKey = digestKey(key);
    const { windowStart } = this.windowBounds();
    try {
      await this.pool.query(
        `UPDATE rate_limit_buckets
         SET hit_count = GREATEST(hit_count - 1, 0)
         WHERE limiter_key = $1 AND bucket_key = $2 AND window_start = $3`,
        [this.limiterKey, bucketKey, windowStart],
      );
    } catch {
      const fb = this.fallback.get(bucketKey);
      if (fb && fb.hits > 0) fb.hits -= 1;
    }
  }

  async resetKey(key: string): Promise<void> {
    const bucketKey = digestKey(key);
    try {
      await this.pool.query(
        `DELETE FROM rate_limit_buckets
         WHERE limiter_key = $1 AND bucket_key = $2`,
        [this.limiterKey, bucketKey],
      );
    } catch {
      // ignore transient error
    } finally {
      this.fallback.delete(bucketKey);
    }
  }
}
