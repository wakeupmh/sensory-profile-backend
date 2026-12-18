import { createHash } from 'crypto';
import type { Pool } from 'pg';
import logger from '../utils/logger';

export type AiCacheKind = 'summary' | 'consultation_brief';

export const DEFAULT_AI_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export function hashAiContext(modelId: string, dataContext: string): string {
  return createHash('sha256').update(`${modelId}\n${dataContext}`).digest('hex');
}

/**
 * Lightweight Postgres cache for expensive Bedrock responses (quarterly summary
 * and consultation brief). Keyed by `(child_id, kind, period_days)` and guarded
 * by `context_hash` so any change to the child's underlying records or model ID
 * invalidates the entry immediately without manual cache busting.
 *
 * Fails open on transient DB errors so a cache blip never blocks caregivers.
 */
export class AiResponseCache {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly ttlMs: number = DEFAULT_AI_CACHE_TTL_MS,
  ) {}

  async get<T>(
    childId: string,
    kind: AiCacheKind,
    periodDays: number,
    contextHash: string,
  ): Promise<T | null> {
    try {
      const result = await this.pool.query<{ response_json: T }>(
        `SELECT response_json
         FROM ai_response_cache
         WHERE child_id = $1 AND kind = $2 AND period_days = $3 AND context_hash = $4 AND expires_at > NOW()`,
        [childId, kind, periodDays, contextHash],
      );
      if (result.rows.length === 0) return null;
      return result.rows[0].response_json;
    } catch (err) {
      logger.warn(`[ai-cache] read failed kind=${kind}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async set<T>(
    childId: string,
    kind: AiCacheKind,
    periodDays: number,
    contextHash: string,
    response: T,
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + this.ttlMs);
    try {
      await this.pool.query(
        `INSERT INTO ai_response_cache (child_id, kind, period_days, context_hash, response_json, expires_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (child_id, kind, period_days)
         DO UPDATE SET
           context_hash = EXCLUDED.context_hash,
           response_json = EXCLUDED.response_json,
           expires_at = EXCLUDED.expires_at,
           created_at = CURRENT_TIMESTAMP`,
        [childId, kind, periodDays, contextHash, JSON.stringify(response), expiresAt],
      );
    } catch (err) {
      logger.warn(`[ai-cache] write failed kind=${kind}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
