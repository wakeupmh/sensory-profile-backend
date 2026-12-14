import { computeNoticed, PatternLogInput } from '../noticed';

// Domingo 13/12/2026 15:00 UTC; fuso 0. Esta semana = 07/12..13; anterior = 30/11..06/12.
const NOW = new Date('2026-12-13T15:00:00Z');
const OPTS = { now: NOW, tzOffsetMinutes: 0 };
const THIS_WEEK_START = '2026-12-07';

const at = (dayKey: string, time = '10:00') => new Date(`${dayKey}T${time}:00Z`);
const abc = (dayKey: string): PatternLogInput => ({ logType: 'abc', occurredAt: at(dayKey), data: {} });
const mood = (dayKey: string, level: number): PatternLogInput => ({ logType: 'mood', occurredAt: at(dayKey, '20:00'), data: { level } });
const sleep = (dayKey: string, bedtime: string, waketime: string): PatternLogInput => ({
  logType: 'sleep',
  occurredAt: at(dayKey, '07:00'),
  data: { bedtime, waketime },
});

const THIS = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
const LAST = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];

describe('computeNoticed', () => {
  it('returns null when there is no data', () => {
    expect(computeNoticed({ ...OPTS, logs: [] })).toBeNull();
  });

  it('notices fewer crises when last week had at least two', () => {
    const logs = [abc(LAST[0]), abc(LAST[1]), abc(LAST[2]), abc(LAST[3]), abc(THIS[0])];
    expect(computeNoticed({ ...OPTS, logs })).toEqual({
      key: 'noticed.fewer_crises',
      params: { thisWeek: 1, lastWeek: 4 },
      weekStart: THIS_WEEK_START,
    });
  });

  it('does not notice fewer crises when last week had only one', () => {
    const logs = [abc(LAST[0]), abc(THIS[0])];
    expect(computeNoticed({ ...OPTS, logs })).toBeNull();
  });

  it('does not notice fewer crises when the count went up', () => {
    const logs = [abc(LAST[0]), abc(LAST[1]), abc(THIS[0]), abc(THIS[1]), abc(THIS[2])];
    expect(computeNoticed({ ...OPTS, logs })).toBeNull();
  });

  it('notices more calm days (mood average of 4 or more)', () => {
    const logs = [mood(THIS[0], 4), mood(THIS[1], 5), mood(LAST[0], 4), mood(LAST[1], 2)];
    expect(computeNoticed({ ...OPTS, logs })).toEqual({
      key: 'noticed.calm_days',
      params: { thisWeek: 2, lastWeek: 1 },
      weekStart: THIS_WEEK_START,
    });
  });

  it('needs at least two calm days this week', () => {
    expect(computeNoticed({ ...OPTS, logs: [mood(THIS[0], 5)] })).toBeNull();
  });

  it('notices longer sleep with at least three nights each week and 20 minutes more', () => {
    const logs = [
      sleep(THIS[0], '21:00', '06:00'), // 540
      sleep(THIS[1], '21:00', '06:00'),
      sleep(THIS[2], '21:00', '06:00'),
      sleep(LAST[0], '22:00', '06:00'), // 480
      sleep(LAST[1], '22:00', '06:00'),
      sleep(LAST[2], '22:00', '06:00'),
    ];
    expect(computeNoticed({ ...OPTS, logs })).toEqual({
      key: 'noticed.longer_sleep',
      params: { gainMinutes: 60, thisWeek: 540, lastWeek: 480 },
      weekStart: THIS_WEEK_START,
    });
  });

  it('ignores sleep when a week has fewer than three nights', () => {
    const logs = [
      sleep(THIS[0], '21:00', '06:00'),
      sleep(THIS[1], '21:00', '06:00'),
      sleep(LAST[0], '22:00', '06:00'),
      sleep(LAST[1], '22:00', '06:00'),
      sleep(LAST[2], '22:00', '06:00'),
    ];
    expect(computeNoticed({ ...OPTS, logs })).toBeNull();
  });

  it('ignores a sleep gain under 20 minutes', () => {
    const logs = [
      sleep(THIS[0], '21:00', '06:00'),
      sleep(THIS[1], '21:00', '06:00'),
      sleep(THIS[2], '21:00', '06:00'),
      sleep(LAST[0], '21:10', '06:00'),
      sleep(LAST[1], '21:10', '06:00'),
      sleep(LAST[2], '21:10', '06:00'),
    ];
    expect(computeNoticed({ ...OPTS, logs })).toBeNull();
  });

  it('prefers fewer crises over calm days (priority order)', () => {
    const logs = [
      abc(LAST[0]),
      abc(LAST[1]),
      mood(THIS[0], 5),
      mood(THIS[1], 5),
    ];
    expect(computeNoticed({ ...OPTS, logs })?.key).toBe('noticed.fewer_crises');
  });

  it('falls back to a medium-or-higher pattern finding, framed as a pattern key', () => {
    // Noites curtas com crises, três dias por semana, iguais nas duas semanas: nenhuma comparação semanal dispara.
    const logs: PatternLogInput[] = [];
    for (let i = 0; i < 40; i++) {
      const d = new Date(NOW.getTime() - (i + 1) * 86_400_000).toISOString().slice(0, 10);
      const short = [0, 1, 2].includes(i % 7);
      logs.push(sleep(d, '22:00', short ? '02:00' : '09:00'));
      if (short) for (let e = 0; e < 3; e++) logs.push(abc(d));
    }
    expect(computeNoticed({ ...OPTS, logs })).toEqual({
      key: 'noticed.pattern.sleep_short',
      params: {},
      weekStart: THIS_WEEK_START,
    });
  });

  it('never returns a negative-only observation (only fewer crises, calm days, sleep, or a pattern key)', () => {
    const logs = [abc(THIS[0]), abc(THIS[1]), abc(THIS[2]), abc(LAST[0]), abc(LAST[1])];
    expect(computeNoticed({ ...OPTS, logs })).toBeNull();
  });

  it('uses the local day for the time zone (Brazil, UTC-3)', () => {
    // 02:00 UTC de 08/12 é 23:00 de 07/12 em Brasília: conta para a semana atual, não para a anterior.
    const logs = [
      { logType: 'abc', occurredAt: new Date('2026-12-08T02:00:00Z'), data: {} },
      abc(LAST[0]),
      abc(LAST[1]),
    ];
    const r = computeNoticed({ now: NOW, tzOffsetMinutes: 180, logs });
    expect(r).toMatchObject({ key: 'noticed.fewer_crises', params: { thisWeek: 1, lastWeek: 2 } });
  });
});
