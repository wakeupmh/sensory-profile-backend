import { Pool } from 'pg';
import { DashboardChildRaw } from '../../domain/services/professionalDashboard';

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

  async getAssessments(childId: string) {
    const result = await this.pool.query(
      `SELECT id, instrument_id, assessment_date, created_at
       FROM sensory_assessments
       WHERE child_id = $1
       ORDER BY assessment_date DESC
       LIMIT 50`,
      [childId],
    );
    return result.rows;
  }

  async getDailyLogs(childId: string) {
    const result = await this.pool.query(
      `SELECT id, log_type, occurred_at, data, notes
       FROM daily_logs
       WHERE child_id = $1
       ORDER BY occurred_at DESC
       LIMIT 100`,
      [childId],
    );
    return result.rows;
  }

  async getTherapy(childId: string) {
    const result = await this.pool.query(
      `SELECT ts.id, ts.therapy_type, ts.occurred_at, ts.duration_minutes, ts.notes,
              t.name AS therapist_name, t.specialty AS therapist_specialty
       FROM therapy_sessions ts
       LEFT JOIN therapists t ON ts.therapist_id = t.id
       WHERE ts.child_id = $1
       ORDER BY ts.occurred_at DESC
       LIMIT 100`,
      [childId],
    );
    return result.rows;
  }

  async getMedical(childId: string) {
    const [medications, comorbidities, appointments] = await Promise.all([
      this.pool.query(
        `SELECT id, name, dosage, frequency, start_date, end_date, prescribing_doctor, active
         FROM medications WHERE child_id = $1 ORDER BY active DESC, start_date DESC NULLS LAST`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, condition_name, icd_code, diagnosis_date, diagnosing_doctor
         FROM comorbidities WHERE child_id = $1 ORDER BY diagnosis_date DESC NULLS LAST`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, doctor_name, specialty, clinic_name, occurred_at, summary, follow_up_date
         FROM medical_appointments WHERE child_id = $1 ORDER BY occurred_at DESC LIMIT 50`,
        [childId],
      ),
    ]);
    return {
      medications: medications.rows,
      comorbidities: comorbidities.rows,
      appointments: appointments.rows,
    };
  }

  async getDevelopment(childId: string) {
    const [milestones, communicationLogs] = await Promise.all([
      this.pool.query(
        `SELECT id, title, category, status, achieved_date, target_date
         FROM developmental_milestones WHERE child_id = $1 ORDER BY created_at DESC`,
        [childId],
      ),
      this.pool.query(
        `SELECT id, occurred_at, entry_type, description, words_count
         FROM communication_logs WHERE child_id = $1 ORDER BY occurred_at DESC LIMIT 50`,
        [childId],
      ),
    ]);
    return {
      milestones: milestones.rows,
      communicationLogs: communicationLogs.rows,
    };
  }
}
