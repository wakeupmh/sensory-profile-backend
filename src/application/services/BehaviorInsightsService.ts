import { Pool } from 'pg';
import { assertChildOwned } from './childAccess';

export interface BehaviorInsights {
  childId: string;
  periodDays: number;
  totalIncidents: number;
  previousPeriodIncidents: number;
  changePercent: number | null;
  averageIntensity: number | null;
  byWeekday: Array<{ weekday: number; count: number }>;
  byHour: Array<{ hour: number; count: number }>;
  topAntecedents: Array<{ value: string; count: number }>;
  topBehaviors: Array<{ value: string; count: number }>;
  /** Média de `data.durationMinutes` nas crises do período que têm duração. */
  averageDurationMinutes: number | null;
  /** O que mais ajudou (`data.helped`), sem diferenciar maiúsculas e espaços. */
  topHelped: Array<{ value: string; count: number }>;
  recentIncidents: Array<{
    id: string;
    occurredAt: string;
    antecedent: string | null;
    behavior: string | null;
    consequence: string | null;
    intensity: number | null;
  }>;
}

/**
 * Read-only aggregation over daily_logs WHERE log_type = 'abc'. No new table —
 * ABC entries are collected via the existing daily-logs endpoint and this
 * service turns them into frequency/trend insights for the care team.
 */
export class BehaviorInsightsService {
  constructor(private readonly pool: Pool) {}

  async getInsights(childId: string, userId: string, periodDays: number): Promise<BehaviorInsights> {
    await assertChildOwned(this.pool, childId, userId);

    const periodStart = new Date();
    periodStart.setDate(periodStart.getDate() - periodDays);
    const previousPeriodStart = new Date();
    previousPeriodStart.setDate(previousPeriodStart.getDate() - periodDays * 2);

    // Single-pass CTE query: scans daily_logs once instead of 10 separate
    // round-trips queued onto Lambda's DB_POOL_MAX=2 session pooler budget.
    const result = await this.pool.query(
      `WITH window_logs AS MATERIALIZED (
         SELECT id, occurred_at, data
         FROM daily_logs
         WHERE user_id = $1 AND child_id = $2 AND log_type = 'abc' AND occurred_at >= $4
       ),
       period_logs AS MATERIALIZED (
         SELECT id, occurred_at, data
         FROM window_logs
         WHERE occurred_at >= $3
       ),
       stats AS (
         SELECT
           COUNT(*) FILTER (WHERE occurred_at >= $3)::int AS total_incidents,
           COUNT(*) FILTER (WHERE occurred_at < $3)::int AS previous_period_incidents,
           AVG((data->>'intensity')::int) FILTER (WHERE occurred_at >= $3 AND data->>'intensity' IS NOT NULL) AS avg_intensity,
           AVG((data->>'durationMinutes')::numeric) FILTER (WHERE occurred_at >= $3 AND jsonb_typeof(data->'durationMinutes') = 'number') AS avg_duration
         FROM window_logs
       ),
       by_weekday AS (
         SELECT EXTRACT(DOW FROM occurred_at)::int AS weekday, COUNT(*)::int AS cnt
         FROM period_logs
         GROUP BY weekday
         ORDER BY weekday
       ),
       by_hour AS (
         SELECT EXTRACT(HOUR FROM occurred_at)::int AS hour, COUNT(*)::int AS cnt
         FROM period_logs
         GROUP BY hour
         ORDER BY hour
       ),
       top_antecedents AS (
         SELECT data->>'antecedent' AS value, COUNT(*)::int AS cnt
         FROM period_logs
         WHERE data->>'antecedent' IS NOT NULL
         GROUP BY value
         ORDER BY cnt DESC
         LIMIT 5
       ),
       top_behaviors AS (
         SELECT data->>'behavior' AS value, COUNT(*)::int AS cnt
         FROM period_logs
         WHERE data->>'behavior' IS NOT NULL
         GROUP BY value
         ORDER BY cnt DESC
         LIMIT 5
       ),
       top_helped AS (
         -- jsonb_array_elements_text só recebe arrays: qualquer outro formato vira [].
         -- COLLATE "C": a grafia escolhida ("Luz baixa" x "luz baixa") não depende do idioma do banco.
         SELECT MIN(btrim(h) COLLATE "C") AS value, COUNT(*)::int AS cnt
         FROM period_logs
         CROSS JOIN LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(data->'helped') = 'array' THEN data->'helped' ELSE '[]'::jsonb END
         ) AS h
         WHERE btrim(h) <> ''
         GROUP BY lower(btrim(h))
         ORDER BY cnt DESC, MIN(btrim(h) COLLATE "C") ASC
         LIMIT 5
       ),
       recent_incidents AS (
         SELECT id, occurred_at, data
         FROM period_logs
         ORDER BY occurred_at DESC
         LIMIT 10
       )
       SELECT
         s.total_incidents,
         s.previous_period_incidents,
         s.avg_intensity,
         s.avg_duration,
         COALESCE((SELECT json_agg(json_build_object('weekday', weekday, 'count', cnt) ORDER BY weekday) FROM by_weekday), '[]'::json) AS by_weekday,
         COALESCE((SELECT json_agg(json_build_object('hour', hour, 'count', cnt) ORDER BY hour) FROM by_hour), '[]'::json) AS by_hour,
         COALESCE((SELECT json_agg(json_build_object('value', value, 'count', cnt) ORDER BY cnt DESC) FROM top_antecedents), '[]'::json) AS top_antecedents,
         COALESCE((SELECT json_agg(json_build_object('value', value, 'count', cnt) ORDER BY cnt DESC) FROM top_behaviors), '[]'::json) AS top_behaviors,
         COALESCE((SELECT json_agg(json_build_object('value', value, 'count', cnt) ORDER BY cnt DESC, value COLLATE "C" ASC) FROM top_helped), '[]'::json) AS top_helped,
         COALESCE((SELECT json_agg(json_build_object('id', id, 'occurred_at', occurred_at, 'data', data) ORDER BY occurred_at DESC) FROM recent_incidents), '[]'::json) AS recent_incidents
       FROM stats s`,
      [userId, childId, periodStart, previousPeriodStart],
    );

    const row = (result.rows[0] ?? {}) as Record<string, unknown>;
    const totalIncidents = Number(row.total_incidents ?? 0);
    const previousPeriodIncidents = Number(row.previous_period_incidents ?? 0);
    const changePercent =
      previousPeriodIncidents === 0
        ? null
        : Math.round(((totalIncidents - previousPeriodIncidents) / previousPeriodIncidents) * 1000) / 10;

    const rawAvgIntensity = row.avg_intensity;
    const averageIntensity = rawAvgIntensity == null ? null : Math.round(Number(rawAvgIntensity) * 10) / 10;

    const rawAvgDuration = row.avg_duration;
    const averageDurationMinutes = rawAvgDuration == null ? null : Math.round(Number(rawAvgDuration));

    const toCountList = (value: unknown): Array<{ value: string; count: number }> =>
      Array.isArray(value) ? value.map((r) => ({ value: String(r.value), count: Number(r.count) })) : [];

    const rawRecent = Array.isArray(row.recent_incidents) ? (row.recent_incidents as Array<Record<string, unknown>>) : [];

    return {
      childId,
      periodDays,
      totalIncidents,
      previousPeriodIncidents,
      changePercent,
      averageIntensity,
      byWeekday: Array.isArray(row.by_weekday)
        ? (row.by_weekday as Array<Record<string, unknown>>).map((r) => ({ weekday: Number(r.weekday), count: Number(r.count) }))
        : [],
      byHour: Array.isArray(row.by_hour)
        ? (row.by_hour as Array<Record<string, unknown>>).map((r) => ({ hour: Number(r.hour), count: Number(r.count) }))
        : [],
      topAntecedents: toCountList(row.top_antecedents),
      topBehaviors: toCountList(row.top_behaviors),
      averageDurationMinutes,
      topHelped: toCountList(row.top_helped),
      recentIncidents: rawRecent.map((r) => {
        const data = (r.data ?? {}) as Record<string, unknown>;
        return {
          id: r.id as string,
          occurredAt: new Date(r.occurred_at as string).toISOString(),
          antecedent: (data.antecedent as string) ?? null,
          behavior: (data.behavior as string) ?? null,
          consequence: (data.consequence as string) ?? null,
          intensity: (data.intensity as number) ?? null,
        };
      }),
    };
  }
}
