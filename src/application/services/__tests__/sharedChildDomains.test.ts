import { SharedChildDataService } from '../SharedChildDataService';

/** Answers each query by matching a fragment of its SQL. */
function fakePool(answers: Array<[string, unknown[]]>) {
  return {
    query: jest.fn(async (sql: string) => {
      const hit = answers.find(([frag]) => sql.includes(frag));
      return { rows: hit ? hit[1] : [] };
    }),
  };
}

const d = (iso: string) => new Date(iso);

describe('SharedChildDataService domain shapes', () => {
  it('daily logs: counts by type in the consolidated shape', async () => {
    const svc = new SharedChildDataService(fakePool([
      ['FROM daily_logs', [{ log_type: 'mood', cnt: 3 }, { log_type: 'abc', cnt: '2' }]],
    ]) as never);
    await expect(svc.getDailyLogs('c1')).resolves.toEqual({ byType: { mood: 3, abc: 2 }, totalCount: 5 });
  });

  it('assessments: recent list and true count', async () => {
    const svc = new SharedChildDataService(fakePool([
      ['COUNT(*)::int AS cnt FROM sensory_assessments', [{ cnt: 7 }]],
      ['FROM sensory_assessments', [{ id: 'a1', instrument_id: 'atec', assessment_date: d('2026-11-01T00:00:00Z'), scores_json: null }]],
    ]) as never);
    await expect(svc.getAssessments('c1')).resolves.toEqual({
      recent: [{ id: 'a1', instrumentId: 'atec', completedAt: '2026-11-01T00:00:00.000Z', scoresJson: null }],
      count: 7,
    });
  });

  it('therapy: therapists, sessions, totals', async () => {
    const svc = new SharedChildDataService(fakePool([
      ['SELECT DISTINCT t.id', [{ id: 't1', name: 'Ana', specialty: 'TO' }]],
      ['GROUP BY therapy_type', [{ therapy_type: 'ot', cnt: 4 }]],
      ['FROM therapy_sessions ts', [{ id: 's1', therapy_type: 'ot', occurred_at: d('2026-12-01T10:00:00Z'), duration_minutes: '45', therapist_name: 'Ana' }]],
    ]) as never);
    await expect(svc.getTherapy('c1')).resolves.toEqual({
      activeTherapists: [{ id: 't1', name: 'Ana', specialty: 'TO' }],
      recentSessions: [{ id: 's1', therapyType: 'ot', occurredAt: '2026-12-01T10:00:00.000Z', durationMinutes: 45, therapistName: 'Ana' }],
      sessionCount: 4,
      byType: { ot: 4 },
    });
  });

  it('medical: consolidated sections plus upcoming appointments', async () => {
    const svc = new SharedChildDataService(fakePool([
      ['FROM medications', [{ id: 'm1', name: 'X', dosage: '5mg', frequency: null, start_date: d('2026-10-02T00:00:00Z') }]],
      ['FROM comorbidities', [{ id: 'k1', condition_name: 'TDAH', icd_code: 'F90' }]],
      ['occurred_at > now()', [{ id: 'u1', specialty: 'Neuro', doctor_name: 'Dr. B', occurred_at: d('2026-12-20T14:00:00Z') }]],
      ['occurred_at <= now()', [{ id: 'r1', specialty: 'Pediatria', occurred_at: d('2026-11-20T14:00:00Z'), follow_up_date: null }]],
    ]) as never);
    await expect(svc.getMedical('c1')).resolves.toEqual({
      activeMedications: [{ id: 'm1', name: 'X', dosage: '5mg', frequency: null, startDate: '2026-10-02' }],
      comorbidities: [{ id: 'k1', conditionName: 'TDAH', icdCode: 'F90' }],
      recentAppointments: [{ id: 'r1', specialty: 'Pediatria', occurredAt: '2026-11-20T14:00:00.000Z', followUpDate: null }],
      upcomingAppointments: [{ id: 'u1', specialty: 'Neuro', doctorName: 'Dr. B', occurredAt: '2026-12-20T14:00:00.000Z' }],
    });
  });

  it('development: milestone stats by status and recent communication', async () => {
    const svc = new SharedChildDataService(fakePool([
      ['FROM developmental_milestones', [{ status: 'achieved', cnt: 2 }, { status: 'in_progress', cnt: 1 }, { status: 'unknown', cnt: 9 }]],
      ['FROM communication_logs', [{ id: 'l1', entry_type: 'word', occurred_at: d('2026-12-02T00:00:00Z'), words_count: 3, description: null }]],
    ]) as never);
    await expect(svc.getDevelopment('c1')).resolves.toEqual({
      milestoneStats: { achieved: 2, inProgress: 1, notYet: 0, regressed: 0 },
      recentCommunicationLogs: [{ id: 'l1', entryType: 'word', occurredAt: '2026-12-02T00:00:00.000Z', wordsCount: 3, description: null }],
    });
  });
});
