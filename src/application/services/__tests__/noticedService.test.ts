import { NoticedService } from '../NoticedService';

const NOW = new Date('2026-12-13T15:00:00Z');
const pool = (queryImpl: (sql: string, params?: unknown[]) => { rows: unknown[] }) => ({
  query: jest.fn(async (sql: string, params?: unknown[]) => queryImpl(sql, params)),
});

describe('NoticedService', () => {
  it('returns null noticed when the child has no logs', async () => {
    const p = pool((sql) => (sql.includes('FROM children') ? { rows: [{ '?column?': 1 }] } : { rows: [] }));
    const svc = new NoticedService(p, () => NOW);
    await expect(svc.getNoticed('child-1', 'user-1', 180)).resolves.toEqual({ childId: 'child-1', noticed: null });
  });

  it('reads only abc, sleep and mood logs for the owner and child', async () => {
    const p = pool((sql) => (sql.includes('FROM children') ? { rows: [{ '?column?': 1 }] } : { rows: [] }));
    const svc = new NoticedService(p, () => NOW);
    await svc.getNoticed('child-1', 'user-1', 180);
    const logCall = p.query.mock.calls.find(([sql]) => String(sql).includes('daily_logs'));
    expect(logCall?.[0]).toMatch(/log_type IN \('abc', 'sleep', 'mood'\)/);
    expect(logCall?.[1]?.[0]).toBe('user-1');
    expect(logCall?.[1]?.[1]).toBe('child-1');
  });

  it('turns crisis rows into a fewer_crises observation', async () => {
    const crises = [
      '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03',
    ].map((d) => ({ log_type: 'abc', occurred_at: `${d}T10:00:00Z`, data: {} }));
    crises.push({ log_type: 'abc', occurred_at: '2026-12-09T10:00:00Z', data: {} });
    const p = pool((sql) => (sql.includes('FROM children') ? { rows: [{ '?column?': 1 }] } : { rows: crises }));
    const svc = new NoticedService(p, () => NOW);
    const r = await svc.getNoticed('child-1', 'user-1', 0);
    expect(r.noticed).toEqual({ key: 'noticed.fewer_crises', params: { thisWeek: 1, lastWeek: 4 }, weekStart: '2026-12-07' });
  });

  it('throws NotFound for a child the user cannot access', async () => {
    const p = pool(() => ({ rows: [] }));
    const svc = new NoticedService(p, () => NOW);
    await expect(svc.getNoticed('child-x', 'stranger', 0)).rejects.toThrow();
  });
});
