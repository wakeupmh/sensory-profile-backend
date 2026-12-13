import type { Pool } from 'pg';
import { resolveChildOwner } from './childAccess';
import { analyzePatterns, PatternAnalysis } from '../../domain/patterns/patternAnalysis';

export interface ChildPatterns extends PatternAnalysis {
  childId: string;
}

/**
 * Leitura de `daily_logs` (abc, sleep, mood) e cálculo puro em
 * `domain/patterns`. O acesso segue `resolveChildOwner`: dono (ou delegação,
 * já resolvida para o dono) e membros do care team a quem a criança foi
 * concedida; qualquer outro recebe 404.
 */
export class PatternService {
  constructor(private readonly pool: Pick<Pool, 'query'>, private readonly now: () => Date = () => new Date()) {}

  async getPatterns(childId: string, userId: string, periodDays: number, tzOffsetMinutes: number): Promise<ChildPatterns> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const now = this.now();
    // Um dia a mais: o sono registrado na noite anterior ao primeiro dia.
    const since = new Date(now.getTime() - (periodDays + 2) * 24 * 60 * 60 * 1000);
    const { rows } = await this.pool.query(
      `SELECT log_type, occurred_at, data FROM daily_logs
       WHERE user_id = $1 AND child_id = $2 AND occurred_at >= $3
         AND log_type IN ('abc', 'sleep', 'mood')
       ORDER BY occurred_at ASC`,
      [ownerId, childId, since],
    );
    const analysis = analyzePatterns(
      rows.map((r) => ({
        logType: r.log_type as string,
        occurredAt: new Date(r.occurred_at as string),
        data: (r.data ?? {}) as Record<string, unknown>,
      })),
      { periodDays, now, tzOffsetMinutes },
    );
    return { childId, ...analysis };
  }
}
