import type { Pool } from 'pg';
import { resolveChildOwner } from './childAccess';
import { computeNoticed, Noticed, NOTICED_PATTERN_DAYS } from '../../domain/noticed/noticed';

export interface ChildNoticed {
  childId: string;
  noticed: Noticed | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * GET /children/:id/noticed — uma observação semanal, sem causa.
 * Lê `daily_logs` (abc, sleep, mood) e calcula em `domain/noticed`. Acesso via
 * `resolveChildOwner`, como os padrões e os momentos (outros recebem 404).
 */
export class NoticedService {
  constructor(private readonly pool: Pick<Pool, 'query'>, private readonly now: () => Date = () => new Date()) {}

  async getNoticed(childId: string, userId: string, tzOffsetMinutes: number): Promise<ChildNoticed> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const now = this.now();
    // Janela de padrões mais dois dias (sono da noite anterior ao primeiro dia).
    const since = new Date(now.getTime() - (NOTICED_PATTERN_DAYS + 2) * DAY_MS);
    const { rows } = await this.pool.query(
      `SELECT log_type, occurred_at, data FROM daily_logs
       WHERE user_id = $1 AND child_id = $2 AND occurred_at >= $3
         AND log_type IN ('abc', 'sleep', 'mood')
       ORDER BY occurred_at ASC`,
      [ownerId, childId, since],
    );
    const noticed = computeNoticed({
      now,
      tzOffsetMinutes,
      logs: rows.map((r) => ({
        logType: String(r.log_type),
        occurredAt: new Date(r.occurred_at),
        data: (r.data ?? {}) as Record<string, unknown>,
      })),
    });
    return { childId, noticed };
  }
}
