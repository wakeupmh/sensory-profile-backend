import { Pool } from 'pg';
import { SharedChildDataService } from '../SharedChildDataService';

function row(i: number, over: Record<string, unknown> = {}) {
  return {
    child_id: `child-${i}`, name: `Child ${i}`, birth_date: '2019-05-01', scopes: ['daily_logs', 'medical'],
    last_viewed_at: null, has_logs: true, has_therapy: false, has_medical: true,
    new_logs: '3', new_crises: '1', crises_7d: '1', crises_prior_28d: '0', new_progress: '5', new_docs: '2',
    appt_at: null, appt_label: null, last_activity_at: '2026-12-01T10:00:00Z',
    ...over,
  };
}

describe('SharedChildDataService.getDashboard', () => {
  it('fetches every shared child in a single query regardless of how many there are (no N+1)', async () => {
    const query = jest.fn().mockResolvedValue({ rows: Array.from({ length: 25 }, (_, i) => row(i)) });
    const svc = new SharedChildDataService({ query } as unknown as Pool);
    const out = await svc.getDashboard(['p1', 'p2'], 'user-1');
    expect(query).toHaveBeenCalledTimes(1);
    expect(out).toHaveLength(25);
    const [sql, params] = query.mock.calls[0];
    expect(params).toEqual([['p1', 'p2'], 'user-1']);
    expect(sql).toContain('child_shares');
    expect(sql).toContain('professional_child_views');
  });

  it('maps counts and nulls out blocks the share scope does not cover', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [row(1, { appt_at: '2026-12-20T13:00:00Z', appt_label: 'Fono' })],
    });
    const svc = new SharedChildDataService({ query } as unknown as Pool);
    const [c] = await svc.getDashboard(['p1'], 'u');
    expect(c).toMatchObject({
      childId: 'child-1', birthDate: '2019-05-01', newLogs: 3, newCrises: 1, newDocuments: 2,
      newGoalProgress: null, nextAppointment: { at: '2026-12-20T13:00:00.000Z', label: 'Fono' },
    });
  });

  it('does not query when the user has no professional identity', async () => {
    const query = jest.fn();
    const svc = new SharedChildDataService({ query } as unknown as Pool);
    expect(await svc.getDashboard([], 'u')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
