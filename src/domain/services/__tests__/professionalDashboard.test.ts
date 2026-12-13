import { attentionReasons, buildDashboard, DashboardChildRaw } from '../professionalDashboard';

function raw(over: Partial<DashboardChildRaw>): DashboardChildRaw {
  return {
    childId: 'c', name: 'Ana', birthDate: null, scopes: ['daily_logs'], lastViewedAt: null,
    newLogs: 0, newCrises: 0, crisesLast7Days: 0, crisesPrior28Days: 0,
    newGoalProgress: null, newDocuments: null, nextAppointment: null, lastActivityAt: null,
    ...over,
  };
}

describe('attentionReasons', () => {
  it('flags more crises than usual against the 4-week baseline', () => {
    expect(attentionReasons(raw({ crisesLast7Days: 4, crisesPrior28Days: 4 }))).toContain('more_crises_than_usual');
  });
  it('does not flag a child whose crisis rate is steady', () => {
    expect(attentionReasons(raw({ crisesLast7Days: 4, crisesPrior28Days: 16 }))).toEqual([]);
  });
  it('ignores very small numbers', () => {
    expect(attentionReasons(raw({ crisesLast7Days: 2, crisesPrior28Days: 0 }))).toEqual([]);
  });
  it('flags new crises since the last visit', () => {
    expect(attentionReasons(raw({ newCrises: 1 }))).toEqual(['new_crises']);
  });
  it('treats missing scope (null) as nothing to flag', () => {
    expect(attentionReasons(raw({ newCrises: null, crisesLast7Days: null, crisesPrior28Days: null }))).toEqual([]);
  });
});

describe('buildDashboard', () => {
  it('sorts attention first, then most recent activity, and hides raw baselines', () => {
    const out = buildDashboard([
      raw({ childId: 'quiet-old', name: 'B', lastActivityAt: '2026-01-01T00:00:00Z' }),
      raw({ childId: 'quiet-new', name: 'C', lastActivityAt: '2026-02-01T00:00:00Z' }),
      raw({ childId: 'alert', name: 'D', newCrises: 2, lastActivityAt: null }),
      raw({ childId: 'never', name: 'A' }),
    ]);
    expect(out.map((c) => c.childId)).toEqual(['alert', 'quiet-new', 'quiet-old', 'never']);
    expect(out[0].needsAttention).toBe(true);
    expect(out[0]).not.toHaveProperty('crisesLast7Days');
  });
});
