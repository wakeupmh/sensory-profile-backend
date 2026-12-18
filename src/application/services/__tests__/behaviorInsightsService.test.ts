import { Pool } from 'pg';
import { BehaviorInsightsService } from '../BehaviorInsightsService';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';

const USER_ID = 'user-1';
const CHILD_ID = '11111111-1111-4111-8111-111111111111';

describe('BehaviorInsightsService', () => {
  it('throws NotFoundError when child is not owned', async () => {
    const query = jest.fn().mockResolvedValueOnce({ rows: [] });
    const service = new BehaviorInsightsService({ query } as unknown as Pool);

    await expect(service.getInsights(CHILD_ID, USER_ID, 30)).rejects.toThrow(NotFoundError);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('aggregates all metrics in a single CTE query after ownership check', async () => {
    const query = jest.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM children')) {
        return { rows: [{ id: CHILD_ID }] };
      }
      return {
        rows: [
          {
            total_incidents: 6,
            previous_period_incidents: 4,
            avg_intensity: '3.6667',
            avg_duration: '14.6',
            by_weekday: [{ weekday: 1, count: 4 }, { weekday: 5, count: 2 }],
            by_hour: [{ hour: 18, count: 3 }],
            top_antecedents: [{ value: 'Barulho', count: 5 }],
            top_behaviors: [{ value: 'Choro', count: 4 }],
            top_helped: [{ value: 'Luz baixa', count: 3 }],
            recent_incidents: [
              {
                id: 'log-1',
                occurred_at: '2026-12-10T18:00:00+00:00',
                data: { antecedent: 'Barulho', behavior: 'Choro', consequence: 'Pausa', intensity: 4 },
              },
            ],
          },
        ],
      };
    });

    const service = new BehaviorInsightsService({ query } as unknown as Pool);
    const result = await service.getInsights(CHILD_ID, USER_ID, 30);

    // 1 ownership check + 1 single-pass CTE query (down from 1 + 10)
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toContain('WITH window_logs AS MATERIALIZED');
    expect(result).toEqual({
      childId: CHILD_ID,
      periodDays: 30,
      totalIncidents: 6,
      previousPeriodIncidents: 4,
      changePercent: 50,
      averageIntensity: 3.7,
      averageDurationMinutes: 15,
      byWeekday: [{ weekday: 1, count: 4 }, { weekday: 5, count: 2 }],
      byHour: [{ hour: 18, count: 3 }],
      topAntecedents: [{ value: 'Barulho', count: 5 }],
      topBehaviors: [{ value: 'Choro', count: 4 }],
      topHelped: [{ value: 'Luz baixa', count: 3 }],
      recentIncidents: [
        {
          id: 'log-1',
          occurredAt: '2026-12-10T18:00:00.000Z',
          antecedent: 'Barulho',
          behavior: 'Choro',
          consequence: 'Pausa',
          intensity: 4,
        },
      ],
    });
  });

  it('handles empty periods cleanly with null averages and empty arrays', async () => {
    const query = jest.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM children')) return { rows: [{ id: CHILD_ID }] };
      return {
        rows: [
          {
            total_incidents: 0,
            previous_period_incidents: 0,
            avg_intensity: null,
            avg_duration: null,
            by_weekday: [],
            by_hour: [],
            top_antecedents: [],
            top_behaviors: [],
            top_helped: [],
            recent_incidents: [],
          },
        ],
      };
    });

    const result = await new BehaviorInsightsService({ query } as unknown as Pool).getInsights(CHILD_ID, USER_ID, 30);

    expect(result.totalIncidents).toBe(0);
    expect(result.changePercent).toBeNull();
    expect(result.averageIntensity).toBeNull();
    expect(result.averageDurationMinutes).toBeNull();
    expect(result.topHelped).toEqual([]);
    expect(result.recentIncidents).toEqual([]);
  });
});
