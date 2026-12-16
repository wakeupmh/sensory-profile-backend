import { Pool } from 'pg';
import { DashboardChildRaw } from '../../domain/services/professionalDashboard';
import { startOfAppDayDaysAgo } from '../../infrastructure/utils/date';

export interface SharedChildSummary {
  id: string;
  name: string;
  birthDate: string | null;
  scopes: string[];
}

/**
 * Read-only, child_id-scoped queries used by the professional-side "shared
 * with me" endpoints. Deliberately independent of the owner-scoped
 * Pg*Repository classes used elsewhere: access here has already been
 * authorized via a child_shares scope check (see SharedChildController), and
 * child_id alone is enough to select the right rows regardless of which
 * user owns the child — there's no need to know or pass the owner's userId.
 */
/** Same window as the consolidated report's default period. */
const PERIOD_DAYS = 90;

function periodStart(now = new Date()): string {
  return startOfAppDayDaysAgo(PERIOD_DAYS, now).toISOString();
}

function toIso(v: unknown): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

function toDateOnly(v: unknown): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
}

export class SharedChildDataService {
  constructor(private readonly pool: Pool) {}

  /**
   * Everything the professional dashboard needs for every child shared with
   * the given professional identities, in ONE query (no per-child round
   * trips). Each block is gated by the share scope that already guards the
   * matching detail endpoint; without it the count comes back null.
   * "Since last visit" falls back to the last 7 days when never opened.
   */
  async getDashboard(professionalIds: string[], viewerUserId: string): Promise<DashboardChildRaw[]> {
    if (professionalIds.length === 0) return [];
    const result = await this.pool.query(
      `WITH access AS (
         SELECT cs.child_id, array_remove(array_agg(DISTINCT s.scope), NULL) AS scopes
         FROM child_shares cs
         LEFT JOIN LATERAL unnest(cs.scopes) AS s(scope) ON true
         WHERE cs.professional_id = ANY($1::uuid[])
         GROUP BY cs.child_id
       ),
       base AS (
         SELECT a.child_id, a.scopes, c.name, c.birth_date, v.last_viewed_at,
                COALESCE(v.last_viewed_at, NOW() - INTERVAL '7 days') AS since
         FROM access a
         JOIN children c ON c.id = a.child_id
         LEFT JOIN professional_child_views v ON v.child_id = a.child_id AND v.viewer_user_id = $2
       ),
       logs AS (
         SELECT b.child_id,
                COUNT(*) FILTER (WHERE dl.created_at > b.since) AS new_logs,
                COUNT(*) FILTER (WHERE dl.log_type = 'abc' AND dl.created_at > b.since) AS new_crises,
                COUNT(*) FILTER (WHERE dl.log_type = 'abc' AND dl.occurred_at > NOW() - INTERVAL '7 days') AS crises_7d,
                COUNT(*) FILTER (WHERE dl.log_type = 'abc'
                                   AND dl.occurred_at > NOW() - INTERVAL '35 days'
                                   AND dl.occurred_at <= NOW() - INTERVAL '7 days') AS crises_prior_28d,
                MAX(dl.created_at) AS last_at
         FROM base b
         JOIN daily_logs dl ON dl.child_id = b.child_id
          AND (dl.created_at > b.since OR dl.occurred_at > NOW() - INTERVAL '35 days')
         WHERE 'daily_logs' = ANY(b.scopes)
         GROUP BY b.child_id
       ),
       progress AS (
         SELECT b.child_id, COUNT(*) AS new_progress, MAX(gpe.created_at) AS last_at
         FROM base b
         JOIN goals g ON g.child_id = b.child_id
         JOIN goal_progress_entries gpe ON gpe.goal_id = g.id AND gpe.created_at > b.since
         WHERE 'therapy' = ANY(b.scopes)
         GROUP BY b.child_id
       ),
       docs AS (
         SELECT b.child_id, COUNT(*) AS new_docs, MAX(d.created_at) AS last_at
         FROM base b
         JOIN documents d ON d.child_id = b.child_id AND d.created_at > b.since
         WHERE 'medical' = ANY(b.scopes)
         GROUP BY b.child_id
       ),
       appt AS (
         SELECT DISTINCT ON (b.child_id) b.child_id, ma.occurred_at,
                COALESCE(ma.specialty, ma.doctor_name, ma.clinic_name) AS label
         FROM base b
         JOIN medical_appointments ma ON ma.child_id = b.child_id AND ma.occurred_at >= NOW()
         WHERE 'medical' = ANY(b.scopes)
         ORDER BY b.child_id, ma.occurred_at ASC
       )
       SELECT b.child_id, b.name, b.birth_date, b.scopes, b.last_viewed_at,
              'daily_logs' = ANY(b.scopes) AS has_logs,
              'therapy' = ANY(b.scopes) AS has_therapy,
              'medical' = ANY(b.scopes) AS has_medical,
              COALESCE(l.new_logs, 0) AS new_logs, COALESCE(l.new_crises, 0) AS new_crises,
              COALESCE(l.crises_7d, 0) AS crises_7d, COALESCE(l.crises_prior_28d, 0) AS crises_prior_28d,
              COALESCE(p.new_progress, 0) AS new_progress, COALESCE(d.new_docs, 0) AS new_docs,
              ap.occurred_at AS appt_at, ap.label AS appt_label,
              NULLIF(GREATEST(COALESCE(l.last_at, 'epoch'), COALESCE(p.last_at, 'epoch'), COALESCE(d.last_at, 'epoch')),
                     'epoch'::timestamptz) AS last_activity_at
       FROM base b
       LEFT JOIN logs l ON l.child_id = b.child_id
       LEFT JOIN progress p ON p.child_id = b.child_id
       LEFT JOIN docs d ON d.child_id = b.child_id
       LEFT JOIN appt ap ON ap.child_id = b.child_id`,
      [professionalIds, viewerUserId],
    );
    const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
    return result.rows.map((r) => ({
      childId: r.child_id as string,
      name: r.name as string,
      birthDate: r.birth_date ? new Date(r.birth_date as string).toISOString().slice(0, 10) : null,
      scopes: (r.scopes as string[]) ?? [],
      lastViewedAt: iso(r.last_viewed_at),
      newLogs: r.has_logs ? Number(r.new_logs) : null,
      newCrises: r.has_logs ? Number(r.new_crises) : null,
      crisesLast7Days: r.has_logs ? Number(r.crises_7d) : null,
      crisesPrior28Days: r.has_logs ? Number(r.crises_prior_28d) : null,
      newGoalProgress: r.has_therapy ? Number(r.new_progress) : null,
      newDocuments: r.has_medical ? Number(r.new_docs) : null,
      nextAppointment: r.appt_at ? { at: iso(r.appt_at) as string, label: (r.appt_label as string) ?? null } : null,
      lastActivityAt: iso(r.last_activity_at),
    }));
  }

  async markViewed(viewerUserId: string, childId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO professional_child_views (viewer_user_id, child_id, last_viewed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (viewer_user_id, child_id) DO UPDATE SET last_viewed_at = EXCLUDED.last_viewed_at`,
      [viewerUserId, childId],
    );
  }

  async getChildrenSummaries(childIds: string[]): Promise<Map<string, { name: string; birthDate: string | null }>> {
    if (childIds.length === 0) return new Map();
    const result = await this.pool.query(
      `SELECT id, name, birth_date FROM children WHERE id = ANY($1::uuid[])`,
      [childIds],
    );
    const map = new Map<string, { name: string; birthDate: string | null }>();
    for (const row of result.rows) {
      map.set(row.id as string, {
        name: row.name as string,
        birthDate: row.birth_date ? new Date(row.birth_date as string).toISOString().slice(0, 10) : null,
      });
    }
    return map;
  }

  // The professional's child page renders these with the same section
  // components as the consolidated report, so each domain returns that
  // report's section shape (camelCase, aggregated), not raw rows.

  async getAssessments(childId: string) {
    const [recent, count] = await Promise.all([
      this.pool.query(
        `SELECT id, instrument_id, assessment_date, scores_json
         FROM sensory_assessments WHERE child_id = $1
         ORDER BY assessment_date DESC NULLS LAST LIMIT 5`,
        [childId],
      ),
      this.pool.query(`SELECT COUNT(*)::int AS cnt FROM sensory_assessments WHERE child_id = $1`, [childId]),
    ]);
    return {
      recent: recent.rows.map((r) => ({
        id: r.id as string,
        instrumentId: r.instrument_id as string,
        completedAt: toIso(r.assessment_date),
        scoresJson: (r.scores_json ?? null) as Record<string, unknown> | null,
      })),
      count: Number(count.rows[0]?.cnt ?? 0),
    };
  }

  async getDailyLogs(childId: string) {
    const result = await this.pool.query(
      `SELECT log_type, COUNT(*)::int AS cnt FROM daily_logs
       WHERE child_id = $1 AND occurred_at >= $2 GROUP BY log_type`,
      [childId, periodStart()],
    );
    const byType: Record<string, number> = {};
    for (const r of result.rows) byType[r.log_type as string] = Number(r.cnt);
    return { byType, totalCount: Object.values(byType).reduce((a, b) => a + b, 0) };
  }

  async getTherapy(childId: string) {
    const from = periodStart();
    const [sessions, agg, therapists] = await Promise.all([
      this.pool.query(
        `SELECT ts.id, ts.therapy_type, ts.occurred_at, ts.duration_minutes, t.name AS therapist_name
         FROM therapy_sessions ts LEFT JOIN therapists t ON ts.therapist_id = t.id
         WHERE ts.child_id = $1 AND ts.occurred_at >= $2
         ORDER BY ts.occurred_at DESC LIMIT 10`,
        [childId, from],
      ),
      this.pool.query(
        `SELECT therapy_type, COUNT(*)::int AS cnt FROM therapy_sessions
         WHERE child_id = $1 AND occurred_at >= $2 GROUP BY therapy_type`,
        [childId, from],
      ),
      this.pool.query(
        `SELECT DISTINCT t.id, t.name, t.specialty FROM therapists t
         JOIN therapy_sessions ts ON ts.therapist_id = t.id
         WHERE ts.child_id = $1 AND ts.occurred_at >= $2`,
        [childId, from],
      ),
    ]);
    const byType: Record<string, number> = {};
    for (const r of agg.rows) byType[r.therapy_type as string] = Number(r.cnt);
    return {
      activeTherapists: therapists.rows.map((r) => ({ id: r.id as string, name: r.name as string, specialty: r.specialty as string })),
      recentSessions: sessions.rows.map((r) => ({
        id: r.id as string,
        therapyType: r.therapy_type as string,
        occurredAt: toIso(r.occurred_at) as string,
        durationMinutes: r.duration_minutes != null ? Number(r.duration_minutes) : null,
        therapistName: (r.therapist_name ?? null) as string | null,
      })),
      sessionCount: Object.values(byType).reduce((a, b) => a + b, 0),
      byType,
    };
  }

  async getMedical(childId: string) {
    const [medications, comorbidities, recent, upcoming] = await Promise.all([
      this.pool.query(
        `SELECT id, name, dosage, frequency, start_date FROM medications
         WHERE child_id = $1 AND active = true ORDER BY created_at DESC`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, condition_name, icd_code FROM comorbidities
         WHERE child_id = $1 ORDER BY diagnosis_date DESC NULLS LAST`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, specialty, occurred_at, follow_up_date FROM medical_appointments
         WHERE child_id = $1 AND occurred_at >= $2 AND occurred_at <= now()
         ORDER BY occurred_at DESC LIMIT 5`,
        [childId, periodStart()],
      ),
      this.pool.query(
        `SELECT id, specialty, doctor_name, occurred_at FROM medical_appointments
         WHERE child_id = $1 AND occurred_at > now()
         ORDER BY occurred_at ASC LIMIT 5`,
        [childId],
      ),
    ]);
    return {
      activeMedications: medications.rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        dosage: (r.dosage ?? null) as string | null,
        frequency: (r.frequency ?? null) as string | null,
        startDate: toDateOnly(r.start_date),
      })),
      comorbidities: comorbidities.rows.map((r) => ({
        id: r.id as string,
        conditionName: r.condition_name as string,
        icdCode: (r.icd_code ?? null) as string | null,
      })),
      recentAppointments: recent.rows.map((r) => ({
        id: r.id as string,
        specialty: r.specialty as string,
        occurredAt: toIso(r.occurred_at) as string,
        followUpDate: toDateOnly(r.follow_up_date),
      })),
      // Not in the consolidated report: lets the professional open the prep sheet.
      upcomingAppointments: upcoming.rows.map((r) => ({
        id: r.id as string,
        specialty: (r.specialty ?? null) as string | null,
        doctorName: (r.doctor_name ?? null) as string | null,
        occurredAt: toIso(r.occurred_at) as string,
      })),
    };
  }

  async getDevelopment(childId: string) {
    const [milestones, comms] = await Promise.all([
      this.pool.query(
        `SELECT status, COUNT(*)::int AS cnt FROM developmental_milestones
         WHERE child_id = $1 GROUP BY status`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, entry_type, occurred_at, words_count, description FROM communication_logs
         WHERE child_id = $1 AND occurred_at >= $2 ORDER BY occurred_at DESC LIMIT 5`,
        [childId, periodStart()],
      ),
    ]);
    const milestoneStats = { achieved: 0, inProgress: 0, notYet: 0, regressed: 0 };
    const key: Record<string, keyof typeof milestoneStats> = {
      achieved: 'achieved', in_progress: 'inProgress', not_yet: 'notYet', regressed: 'regressed',
    };
    for (const r of milestones.rows) {
      const k = key[r.status as string];
      if (k) milestoneStats[k] = Number(r.cnt);
    }
    return {
      milestoneStats,
      recentCommunicationLogs: comms.rows.map((r) => ({
        id: r.id as string,
        entryType: r.entry_type as string,
        occurredAt: toIso(r.occurred_at) as string,
        wordsCount: r.words_count != null ? Number(r.words_count) : null,
        description: (r.description ?? null) as string | null,
      })),
    };
  }

  /** Goals with their progress entries (newest first), camelCased for the shared goal view. */
  async getGoals(childId: string) {
    const goals = await this.pool.query(
      `SELECT id, domain, title, description, measure, status, unit
       FROM goals WHERE child_id = $1 ORDER BY created_at DESC`,
      [childId],
    );
    if (goals.rows.length === 0) return [];
    const entries = await this.pool.query(
      `SELECT id, goal_id, recorded_at, value, notes
       FROM goal_progress_entries
       WHERE goal_id = ANY($1::uuid[])
       ORDER BY recorded_at DESC`,
      [goals.rows.map((g) => g.id)],
    );
    const byGoal = new Map<string, { id: string; recordedAt: Date; value: number | null; notes: string | null }[]>();
    for (const e of entries.rows) {
      const list = byGoal.get(e.goal_id) ?? [];
      list.push({ id: e.id, recordedAt: e.recorded_at, value: e.value == null ? null : Number(e.value), notes: e.notes });
      byGoal.set(e.goal_id, list);
    }
    return goals.rows.map((g) => ({
      id: g.id as string,
      domain: g.domain as string,
      title: g.title as string,
      description: (g.description as string | null) ?? null,
      measure: g.measure as string,
      status: g.status as string,
      unit: (g.unit as string | null) ?? null,
      progress: byGoal.get(g.id) ?? [],
    }));
  }
}
