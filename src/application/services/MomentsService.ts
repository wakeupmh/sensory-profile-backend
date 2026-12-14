import type { Pool } from 'pg';
import { resolveChildOwner } from './childAccess';
import {
  computeWins,
  memoryTarget,
  pickMemory,
  DAY_MS,
  MEMORY_WINDOW_DAYS,
  Memory,
  MemoryCandidate,
  Win,
} from '../../domain/moments/moments';

export interface ChildMoments {
  childId: string;
  wins: Win[];
  memory: Memory | null;
}

const num = (v: unknown): number | null => (v == null ? null : Number(v));

/**
 * GET /children/:id/moments — vitórias recentes e uma lembrança de ~1 ano
 * (ou 6 meses). Lê só tabelas existentes; acesso via `resolveChildOwner`
 * (dono/delegação/care team; os outros recebem 404).
 */
export class MomentsService {
  constructor(private readonly pool: Pick<Pool, 'query'>, private readonly now: () => Date = () => new Date()) {}

  async getMoments(childId: string, userId: string): Promise<ChildMoments> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const now = this.now();
    const params = [ownerId, childId];

    const [progress, milestones, crisis, firstLogs] = await Promise.all([
      this.pool.query(
        `SELECT e.id, e.goal_id, g.title, g.baseline_value, g.target_value, e.value, e.recorded_at
         FROM goal_progress_entries e JOIN goals g ON g.id = e.goal_id
         WHERE g.user_id = $1 AND g.child_id = $2 AND e.value IS NOT NULL
           AND e.recorded_at >= $3
         ORDER BY e.recorded_at ASC`,
        [...params, new Date(now.getTime() - 120 * DAY_MS)],
      ),
      this.pool.query(
        `SELECT id, title, achieved_date FROM developmental_milestones
         WHERE user_id = $1 AND child_id = $2 AND status = 'achieved' AND achieved_date IS NOT NULL
           AND achieved_date >= $3::date`,
        [...params, new Date(now.getTime() - 30 * DAY_MS)],
      ),
      this.pool.query(
        `SELECT id, occurred_at FROM daily_logs
         WHERE user_id = $1 AND child_id = $2 AND log_type = 'abc'
         ORDER BY occurred_at DESC LIMIT 1`,
        params,
      ),
      this.pool.query(
        `SELECT log_type, MIN(occurred_at) AS first_at FROM daily_logs
         WHERE user_id = $1 AND child_id = $2 GROUP BY log_type`,
        params,
      ),
    ]);

    const firsts = firstLogs.rows.map((r) => ({ logType: String(r.log_type), firstAt: new Date(r.first_at) }));
    const recent = new Date(now.getTime() - 14 * DAY_MS);
    const wins = computeWins({
      now,
      progress: progress.rows.map((r) => ({
        id: String(r.id),
        goalId: String(r.goal_id),
        goalTitle: String(r.title),
        baseline: num(r.baseline_value),
        target: num(r.target_value),
        value: num(r.value),
        recordedAt: new Date(r.recorded_at),
      })),
      milestones: milestones.rows.map((r) => ({
        id: String(r.id),
        title: String(r.title),
        achievedDate: r.achieved_date ? new Date(r.achieved_date) : null,
      })),
      lastCrisis: crisis.rows[0] ? { id: String(crisis.rows[0].id), occurredAt: new Date(crisis.rows[0].occurred_at) } : null,
      firstLogs: firsts,
      hasEarlierLogs: firsts.some((f) => f.firstAt < recent),
    });

    let memory: Memory | null = null;
    for (const months of [12, 6] as const) {
      const target = memoryTarget(now, months);
      memory = pickMemory(await this.memoryCandidates(ownerId, childId, target), target, months);
      if (memory) break;
    }

    return { childId, wins, memory };
  }

  private async memoryCandidates(ownerId: string, childId: string, target: Date): Promise<MemoryCandidate[]> {
    const from = new Date(target.getTime() - MEMORY_WINDOW_DAYS * DAY_MS);
    const to = new Date(target.getTime() + MEMORY_WINDOW_DAYS * DAY_MS);
    const p = [ownerId, childId, from, to];
    const [learnings, milestones, progress, logs] = await Promise.all([
      this.pool.query(
        `SELECT id, title, summary, learned_at FROM learnings
         WHERE user_id = $1 AND child_id = $2 AND status = 'active' AND learned_at BETWEEN $3 AND $4`,
        p,
      ),
      this.pool.query(
        `SELECT id, title, notes, achieved_date FROM developmental_milestones
         WHERE user_id = $1 AND child_id = $2 AND status = 'achieved'
           AND achieved_date BETWEEN $3::date AND $4::date`,
        p,
      ),
      this.pool.query(
        `SELECT e.id, e.goal_id, g.title, e.notes, e.recorded_at
         FROM goal_progress_entries e JOIN goals g ON g.id = e.goal_id
         WHERE g.user_id = $1 AND g.child_id = $2 AND e.recorded_at BETWEEN $3 AND $4`,
        p,
      ),
      this.pool.query(
        `SELECT id, log_type, notes, occurred_at FROM daily_logs
         WHERE user_id = $1 AND child_id = $2 AND occurred_at BETWEEN $3 AND $4
           AND notes IS NOT NULL AND btrim(notes) <> ''
         LIMIT 20`,
        p,
      ),
    ]);
    return [
      ...learnings.rows.map((r) => ({ kind: 'learning' as const, refId: String(r.id), date: new Date(r.learned_at), title: String(r.title), text: String(r.summary ?? '') })),
      ...milestones.rows.map((r) => ({ kind: 'milestone' as const, refId: String(r.id), date: new Date(r.achieved_date), title: String(r.title), text: String(r.notes ?? r.title) })),
      ...progress.rows.map((r) => ({ kind: 'goal_progress' as const, refId: String(r.goal_id), date: new Date(r.recorded_at), title: String(r.title), text: String(r.notes ?? r.title) })),
      ...logs.rows.map((r) => ({ kind: 'daily_log' as const, refId: String(r.id), date: new Date(r.occurred_at), title: String(r.log_type), text: String(r.notes) })),
    ];
  }
}
