import type { Pool } from 'pg';
import { resolveChildOwner } from './childAccess';
import { ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { MomentSeenRepository, PgMomentSeenRepository } from '../../infrastructure/repositories/PgMomentSeenRepository';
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

/** Lote máximo por POST /moments/seen, e tamanho máximo de cada chave. */
export const MOMENT_SEEN_MAX_KEYS = 20;
export const MOMENT_KEY_MAX_LENGTH = 200;
/** Depois disso a marca some (e o momento, se ainda couber, pode voltar). */
export const MOMENT_SEEN_RETENTION_DAYS = 400;

/** Valida o corpo de POST /moments/seen: lista de chaves não vazias, sem repetição. */
export function parseSeenKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) throw new ValidationError('keys precisa ser uma lista');
  if (keys.length > MOMENT_SEEN_MAX_KEYS) throw new ValidationError(`no máximo ${MOMENT_SEEN_MAX_KEYS} chaves por vez`);
  const out = new Set<string>();
  for (const k of keys) {
    if (typeof k !== 'string' || k.trim().length === 0 || k.length > MOMENT_KEY_MAX_LENGTH) {
      throw new ValidationError('Chave de momento inválida');
    }
    out.add(k);
  }
  return [...out];
}

/**
 * GET /children/:id/moments — vitórias recentes e uma lembrança de ~1 ano
 * (ou 6 meses). Lê só tabelas existentes; acesso via `resolveChildOwner`
 * (dono/delegação/care team; os outros recebem 404).
 */
export class MomentsService {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly now: () => Date = () => new Date(),
    private readonly seen: MomentSeenRepository = new PgMomentSeenRepository(pool),
  ) {}

  /**
   * `accessUserId` decide o acesso à criança (dono, delegado ou care team);
   * `viewerId` é quem olha, e é por ele que se filtra o que já foi visto.
   */
  async getMoments(childId: string, accessUserId: string, viewerId: string): Promise<ChildMoments> {
    const ownerId = await resolveChildOwner(this.pool, childId, accessUserId);
    const now = this.now();
    const params = [ownerId, childId];

    const [progress, milestones, crisis, firstLogs, seen] = await Promise.all([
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
      this.seen.seenKeys(viewerId, childId),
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
    }).filter((w) => !seen.has(w.id));

    let memory: Memory | null = null;
    for (const months of [12, 6] as const) {
      const target = memoryTarget(now, months);
      const candidates = (await this.memoryCandidates(ownerId, childId, target)).filter(
        (c) => !seen.has(`${c.kind}:${c.refId}`),
      );
      memory = pickMemory(candidates, target, months);
      if (memory) break;
    }

    return { childId, wins, memory };
  }

  /**
   * POST /children/:id/moments/seen — marca as chaves como vistas por quem
   * olha. Mesmo acesso do GET: sem acesso à criança, 404 antes de gravar.
   */
  async markSeen(childId: string, accessUserId: string, viewerId: string, keys: unknown): Promise<void> {
    const list = parseSeenKeys(keys);
    await resolveChildOwner(this.pool, childId, accessUserId);
    if (list.length > 0) await this.seen.markSeen(viewerId, childId, list);
    const cutoff = new Date(this.now().getTime() - MOMENT_SEEN_RETENTION_DAYS * DAY_MS);
    await this.seen.pruneOlderThan(viewerId, childId, cutoff);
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
