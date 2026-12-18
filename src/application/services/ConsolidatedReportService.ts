import { Pool } from 'pg';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import { formatDateString } from '../../infrastructure/utils/date';
import { currentScope } from '../../infrastructure/database/requestScope';
import { startOfAppDayDaysAgo } from '../../infrastructure/utils/date';

export interface ConsolidatedSummary {
  child: { id: string; name: string; birthDate: string | null; notes: string | null };
  generatedAt: string;
  period: { from: string; to: string };
  assessments: {
    recent: Array<{ id: string; instrumentId: string; completedAt: string | null; scoresJson: Record<string, unknown> | null }>;
    count: number;
  };
  logs: {
    byType: Record<string, number>;
    totalCount: number;
  };
  therapy: {
    activeTherapists: Array<{ id: string; name: string; specialty: string }>;
    recentSessions: Array<{ id: string; therapyType: string; occurredAt: string; durationMinutes: number | null; therapistName: string | null }>;
    sessionCount: number;
    byType: Record<string, number>;
  };
  medical: {
    activeMedications: Array<{ id: string; name: string; dosage: string | null; frequency: string | null; startDate: string | null }>;
    comorbidities: Array<{ id: string; conditionName: string; icdCode: string | null }>;
    recentAppointments: Array<{ id: string; specialty: string; occurredAt: string; followUpDate: string | null }>;
  };
  development: {
    milestoneStats: { achieved: number; inProgress: number; notYet: number; regressed: number };
    recentCommunicationLogs: Array<{ id: string; entryType: string; occurredAt: string; wordsCount: number | null; description: string | null }>;
  };
  education: {
    plans: Array<{ id: string; schoolName: string; planType: string; academicYear: string; startDate: string }>;
    recentComms: Array<{ id: string; commType: string; subject: string; occurredAt: string }>;
  };
}

export class ConsolidatedReportService {
  constructor(private readonly pool: Pool) {}

  async getSummary(userId: string, childId: string, periodDays: number = 90): Promise<ConsolidatedSummary> {
    const { careTeamChildIds, restrictedToChildId } = currentScope();
    const grantedChildIds = !restrictedToChildId && careTeamChildIds?.length ? careTeamChildIds : null;

    // Verify child ownership or care-team grant
    const childResult = grantedChildIds
      ? await this.pool.query(
          `SELECT id, name, birth_date, COALESCE(other_info, notes) AS notes FROM children WHERE id = $1 AND (user_id = $2 OR id = ANY($3::uuid[]))`,
          [childId, userId, grantedChildIds],
        )
      : await this.pool.query(
          `SELECT id, name, birth_date, COALESCE(other_info, notes) AS notes FROM children WHERE id = $1 AND user_id = $2`,
          [childId, userId],
        );
    if (childResult.rows.length === 0) {
      throw new NotFoundError('Criança');
    }
    const child = childResult.rows[0] as { id: string; name: string; birth_date: Date | string | null; notes: string | null };

    const now = new Date();
    // The period starts at midnight in São Paulo, not at UTC midnight.
    const from = startOfAppDayDaysAgo(periodDays, now);
    const to = now;
    const fromIso = from.toISOString();

    const scopeClause = (userCol: string, childCol: string, nextParam: number) =>
      grantedChildIds
        ? `(${userCol} = $1 OR ${childCol} = ANY($${nextParam}::uuid[]))`
        : `${userCol} = $1`;

    const summaryParams = grantedChildIds ? [userId, childId, fromIso, grantedChildIds] : [userId, childId, fromIso];

    // Single round-trip CTE query instead of 13 queries across 3 Promise.all
    // batches (7 pool waves under Lambda's DB_POOL_MAX=2 session pooler).
    // Reuses materialized CTEs for sensory_assessments and therapy_sessions so
    // each table is scanned at most once.
    const summaryResult = await this.pool.query(
      `WITH assessments_all AS MATERIALIZED (
         SELECT id, instrument_id, assessment_date AS completed_at, scores_json,
                auditory_processing_raw_score, visual_processing_raw_score,
                tactile_processing_raw_score, movement_processing_raw_score,
                body_position_processing_raw_score, oral_sensitivity_processing_raw_score,
                behavioral_responses_raw_score, social_emotional_responses_raw_score,
                attention_responses_raw_score
         FROM sensory_assessments
         WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2
       ),
       sessions_in_period AS MATERIALIZED (
         SELECT id, child_id, therapist_id, therapy_type, occurred_at, duration_minutes
         FROM therapy_sessions
         WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2 AND occurred_at >= $3
       ),
       logs_agg AS (
         SELECT log_type, COUNT(*)::int AS cnt
         FROM daily_logs
         WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2 AND occurred_at >= $3
         GROUP BY log_type
       ),
       therapy_agg AS (
         SELECT therapy_type, COUNT(*)::int AS cnt
         FROM sessions_in_period
         GROUP BY therapy_type
       ),
       milestone_agg AS (
         SELECT status, COUNT(*)::int AS cnt
         FROM developmental_milestones
         WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2
         GROUP BY status
       )
       SELECT
         COALESCE(
           (SELECT json_agg(r ORDER BY r.completed_at DESC NULLS LAST)
            FROM (
              SELECT id, instrument_id, completed_at, scores_json,
                     auditory_processing_raw_score, visual_processing_raw_score,
                     tactile_processing_raw_score, movement_processing_raw_score,
                     body_position_processing_raw_score, oral_sensitivity_processing_raw_score,
                     behavioral_responses_raw_score, social_emotional_responses_raw_score,
                     attention_responses_raw_score
              FROM assessments_all
              ORDER BY completed_at DESC NULLS LAST
              LIMIT 5
            ) r),
           '[]'::json
         ) AS recent_assessments,
         (SELECT COUNT(*)::int FROM assessments_all) AS assessment_count,
         COALESCE((SELECT json_agg(json_build_object('log_type', log_type, 'cnt', cnt)) FROM logs_agg), '[]'::json) AS log_counts,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', ts.id,
              'therapy_type', ts.therapy_type,
              'occurred_at', ts.occurred_at,
              'duration_minutes', ts.duration_minutes,
              'therapist_name', t.name
            ) ORDER BY ts.occurred_at DESC)
            FROM (
              SELECT id, therapist_id, therapy_type, occurred_at, duration_minutes
              FROM sessions_in_period
              ORDER BY occurred_at DESC
              LIMIT 10
            ) ts
            LEFT JOIN therapists t ON ts.therapist_id = t.id),
           '[]'::json
         ) AS recent_sessions,
         COALESCE((SELECT json_agg(json_build_object('therapy_type', therapy_type, 'cnt', cnt)) FROM therapy_agg), '[]'::json) AS therapy_counts,
         COALESCE(
           (SELECT json_agg(DISTINCT jsonb_build_object('id', t.id, 'name', t.name, 'specialty', t.specialty))
            FROM therapists t
            JOIN sessions_in_period ts ON ts.therapist_id = t.id
            WHERE ${scopeClause('t.user_id', 'ts.child_id', 4)}),
           '[]'::json
         ) AS active_therapists,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', m.id,
              'name', m.name,
              'dosage', m.dosage,
              'frequency', m.frequency,
              'start_date', m.start_date
            ) ORDER BY m.created_at DESC)
            FROM medications m
            WHERE ${scopeClause('m.user_id', 'm.child_id', 4)} AND m.child_id = $2 AND m.active = true),
           '[]'::json
         ) AS active_medications,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', c.id,
              'condition_name', c.condition_name,
              'icd_code', c.icd_code
            ) ORDER BY c.diagnosis_date DESC NULLS LAST)
            FROM comorbidities c
            WHERE ${scopeClause('c.user_id', 'c.child_id', 4)} AND c.child_id = $2),
           '[]'::json
         ) AS comorbidities,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', a.id,
              'specialty', a.specialty,
              'occurred_at', a.occurred_at,
              'follow_up_date', a.follow_up_date
            ) ORDER BY a.occurred_at DESC)
            FROM (
              SELECT id, specialty, occurred_at, follow_up_date
              FROM medical_appointments
              WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2 AND occurred_at >= $3
              ORDER BY occurred_at DESC
              LIMIT 5
            ) a),
           '[]'::json
         ) AS recent_appointments,
         COALESCE((SELECT json_agg(json_build_object('status', status, 'cnt', cnt)) FROM milestone_agg), '[]'::json) AS milestone_counts,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', cl.id,
              'entry_type', cl.entry_type,
              'occurred_at', cl.occurred_at,
              'words_count', cl.words_count,
              'description', cl.description
            ) ORDER BY cl.occurred_at DESC)
            FROM (
              SELECT id, entry_type, occurred_at, words_count, description
              FROM communication_logs
              WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2 AND occurred_at >= $3
              ORDER BY occurred_at DESC
              LIMIT 5
            ) cl),
           '[]'::json
         ) AS recent_communication_logs,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', ep.id,
              'school_name', ep.school_name,
              'plan_type', ep.plan_type,
              'academic_year', ep.academic_year,
              'start_date', ep.start_date
            ) ORDER BY ep.start_date DESC)
            FROM (
              SELECT id, school_name, plan_type, academic_year, start_date
              FROM education_plans
              WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2
              ORDER BY start_date DESC
              LIMIT 5
            ) ep),
           '[]'::json
         ) AS education_plans,
         COALESCE(
           (SELECT json_agg(json_build_object(
              'id', sc.id,
              'comm_type', sc.comm_type,
              'subject', sc.subject,
              'occurred_at', sc.occurred_at
            ) ORDER BY sc.occurred_at DESC)
            FROM (
              SELECT id, comm_type, subject, occurred_at
              FROM school_communications
              WHERE ${scopeClause('user_id', 'child_id', 4)} AND child_id = $2 AND occurred_at >= $3
              ORDER BY occurred_at DESC
              LIMIT 5
            ) sc),
           '[]'::json
         ) AS recent_school_comms`,
      summaryParams,
    );

    const summary = (summaryResult.rows[0] ?? {}) as Record<string, unknown>;
    const asRows = (val: unknown): Array<Record<string, unknown>> =>
      Array.isArray(val) ? (val as Array<Record<string, unknown>>) : [];
    const toIsoTimestamp = (val: unknown): string =>
      val instanceof Date ? val.toISOString() : new Date(val as string).toISOString();

    // Build logs.byType
    const logsByType: Record<string, number> = {};
    for (const row of asRows(summary.log_counts)) {
      logsByType[row.log_type as string] = parseInt(String(row.cnt), 10);
    }
    const totalLogs = Object.values(logsByType).reduce((a, b) => a + b, 0);

    // Build therapy.byType from aggregation query (not the LIMIT 10 detail rows)
    const therapyByType: Record<string, number> = {};
    let therapySessionCount = 0;
    for (const row of asRows(summary.therapy_counts)) {
      const cnt = parseInt(String(row.cnt), 10);
      therapyByType[row.therapy_type as string] = cnt;
      therapySessionCount += cnt;
    }

    // Build milestone stats
    const milestoneStats = { achieved: 0, inProgress: 0, notYet: 0, regressed: 0 };
    for (const row of asRows(summary.milestone_counts)) {
      const cnt = parseInt(String(row.cnt), 10);
      const status = row.status as string;
      if (status === 'achieved') milestoneStats.achieved = cnt;
      else if (status === 'in_progress') milestoneStats.inProgress = cnt;
      else if (status === 'not_yet') milestoneStats.notYet = cnt;
      else if (status === 'regressed') milestoneStats.regressed = cnt;
    }

    return {
      child: { id: child.id, name: child.name, birthDate: formatDateString(child.birth_date as Date | string | null), notes: child.notes },
      generatedAt: now.toISOString(),
      period: { from: from.toISOString(), to: to.toISOString() },
      assessments: {
        recent: asRows(summary.recent_assessments).map((row) => ({
          id: row.id as string,
          instrumentId: row.instrument_id as string,
          completedAt: row.completed_at ? toIsoTimestamp(row.completed_at) : null,
          scoresJson: (row.scores_json ?? {
            auditivo: row.auditory_processing_raw_score,
            visual: row.visual_processing_raw_score,
            tato: row.tactile_processing_raw_score,
            movimento: row.movement_processing_raw_score,
            posicao_corporal: row.body_position_processing_raw_score,
            oral: row.oral_sensitivity_processing_raw_score,
            conduta: row.behavioral_responses_raw_score,
            socio_emocional: row.social_emotional_responses_raw_score,
            atencao: row.attention_responses_raw_score,
          }) as Record<string, unknown> | null,
        })),
        count: Number(summary.assessment_count ?? 0),
      },
      logs: {
        byType: logsByType,
        totalCount: totalLogs,
      },
      therapy: {
        activeTherapists: asRows(summary.active_therapists).map((row) => ({
          id: row.id as string,
          name: row.name as string,
          specialty: row.specialty as string,
        })),
        recentSessions: asRows(summary.recent_sessions).map((row) => ({
          id: row.id as string,
          therapyType: row.therapy_type as string,
          occurredAt: toIsoTimestamp(row.occurred_at),
          durationMinutes: row.duration_minutes != null ? parseInt(String(row.duration_minutes), 10) : null,
          therapistName: row.therapist_name as string | null,
        })),
        sessionCount: therapySessionCount,
        byType: therapyByType,
      },
      medical: {
        activeMedications: asRows(summary.active_medications).map((row) => ({
          id: row.id as string,
          name: row.name as string,
          dosage: row.dosage as string | null,
          frequency: row.frequency as string | null,
          startDate: row.start_date as string | null,
        })),
        comorbidities: asRows(summary.comorbidities).map((row) => ({
          id: row.id as string,
          conditionName: row.condition_name as string,
          icdCode: row.icd_code as string | null,
        })),
        recentAppointments: asRows(summary.recent_appointments).map((row) => ({
          id: row.id as string,
          specialty: row.specialty as string,
          occurredAt: toIsoTimestamp(row.occurred_at),
          followUpDate: row.follow_up_date as string | null,
        })),
      },
      development: {
        milestoneStats,
        recentCommunicationLogs: asRows(summary.recent_communication_logs).map((row) => ({
          id: row.id as string,
          entryType: row.entry_type as string,
          occurredAt: toIsoTimestamp(row.occurred_at),
          wordsCount: row.words_count != null ? parseInt(String(row.words_count), 10) : null,
          description: row.description as string | null,
        })),
      },
      education: {
        plans: asRows(summary.education_plans).map((row) => ({
          id: row.id as string,
          schoolName: row.school_name as string,
          planType: row.plan_type as string,
          academicYear: row.academic_year as string,
          startDate: row.start_date as string,
        })),
        recentComms: asRows(summary.recent_school_comms).map((row) => ({
          id: row.id as string,
          commType: row.comm_type as string,
          subject: row.subject as string,
          occurredAt: toIsoTimestamp(row.occurred_at),
        })),
      },
    };
  }
}
