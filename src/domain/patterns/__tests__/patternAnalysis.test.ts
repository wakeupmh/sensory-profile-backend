import { analyzePatterns, sleepDurationMinutes, PatternLogInput } from '../patternAnalysis';

const NOW = new Date('2026-12-13T15:00:00Z'); // domingo
const OPTS = { periodDays: 60, now: NOW, tzOffsetMinutes: 0 };

function day(offset: number, time = '10:00'): Date {
  const d = new Date(`2026-12-13T${time}:00Z`);
  return new Date(d.getTime() - offset * 86_400_000);
}
const abc = (offset: number, time = '10:00'): PatternLogInput => ({
  logType: 'abc',
  occurredAt: day(offset, time),
  data: { antecedent: 'a', behavior: 'b', consequence: 'c' },
});
const sleep = (offset: number, bedtime: string, waketime: string, time = '07:00', extra = {}): PatternLogInput => ({
  logType: 'sleep',
  occurredAt: day(offset, time),
  data: { bedtime, waketime, ...extra },
});
const mood = (offset: number, level: number): PatternLogInput => ({
  logType: 'mood',
  occurredAt: day(offset, '20:00'),
  data: { level },
});

/** Dias 0..n-1 (ofs inicial `start`) com sono dado e `events` crises cada. */
function block(start: number, n: number, bed: string, wake: string, events: (i: number) => number) {
  const logs: PatternLogInput[] = [];
  for (let i = 0; i < n; i++) {
    logs.push(sleep(start + i, bed, wake));
    for (let e = 0; e < events(i); e++) logs.push(abc(start + i));
  }
  return logs;
}

describe('sleepDurationMinutes', () => {
  test('atravessa a meia-noite', () => {
    expect(sleepDurationMinutes('21:30', '06:30')).toBe(540);
  });
  test('valores inválidos ou ausentes dão null', () => {
    expect(sleepDurationMinutes('25:00', '06:00')).toBeNull();
    expect(sleepDurationMinutes(undefined, '06:00')).toBeNull();
    expect(sleepDurationMinutes('07:00', '07:00')).toBeNull();
  });
});

describe('analyzePatterns', () => {
  test('sem registros: dados insuficientes, pedindo registros de comportamento', () => {
    const r = analyzePatterns([], OPTS);
    expect(r.status).toBe('insufficient_data');
    expect(r.findings).toEqual([]);
    expect(r.insufficient).toEqual(
      expect.arrayContaining([
        { kind: 'behavior', need: 'behavior', have: 0, required: 3 },
        { kind: 'sleep_short', need: 'sleep', have: 0, required: 5 },
        { kind: 'mood_low', need: 'mood', have: 0, required: 5 },
      ]),
    );
  });

  test('noites curtas com mais crises viram achado com taxas, amostras e confiança', () => {
    const logs = [
      ...block(0, 10, '22:00', '05:00', () => 2), // 7h
      ...block(10, 10, '20:00', '07:00', (i) => (i % 2 === 0 ? 1 : 0)), // 11h
    ];
    const r = analyzePatterns(logs, OPTS);
    const f = r.findings.find((x) => x.kind === 'sleep_short');
    expect(r.status).toBe('ok');
    expect(f).toMatchObject({
      key: 'patterns.finding.sleepShort',
      params: { thresholdHours: 8 },
      direction: 'more',
      unit: 'days',
      exposed: { rate: 2, sample: 10, events: 20 },
      comparison: { rate: 0.5, sample: 10, events: 5 },
      ratio: 4,
      confidence: 'medium',
    });
  });

  test('qualidade "ruim" marca a noite como curta mesmo sem horários', () => {
    const logs: PatternLogInput[] = [];
    for (let i = 0; i < 6; i++) {
      logs.push({ logType: 'sleep', occurredAt: day(i, '07:00'), data: { quality: 1 } });
      logs.push(abc(i), abc(i));
    }
    for (let i = 6; i < 12; i++) logs.push({ logType: 'sleep', occurredAt: day(i, '07:00'), data: { quality: 3 } });
    logs.push(abc(6));
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short');
    expect(f?.exposed).toEqual({ rate: 2, sample: 6, events: 12 });
    expect(f?.comparison.rate).toBeCloseTo(0.17);
    expect(f?.confidence).toBe('low');
  });

  test('menor taxa zero: ratio null, ainda é achado', () => {
    const logs = [...block(0, 5, '23:00', '05:00', () => 1), ...block(5, 5, '20:00', '07:00', () => 0)];
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short');
    expect(f?.ratio).toBeNull();
    expect(f?.comparison.rate).toBe(0);
  });

  test('taxas parecidas: sem associação, sem achado', () => {
    const logs = [...block(0, 10, '22:00', '05:00', () => 1), ...block(10, 10, '20:00', '07:00', () => 1)];
    const r = analyzePatterns(logs, OPTS);
    expect(r.findings.find((x) => x.kind === 'sleep_short')).toBeUndefined();
    expect(r.noAssociation).toContain('sleep_short');
  });

  test('razão abaixo de 1.5x não é achado', () => {
    // 1.4 vs 1.0
    const logs = [
      ...block(0, 5, '22:00', '05:00', (i) => (i < 2 ? 2 : 1)),
      ...block(5, 5, '20:00', '07:00', () => 1),
      ...block(10, 5, '20:00', '07:00', () => 1),
    ];
    expect(analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short')).toBeUndefined();
  });

  test('menos de 5 dias num grupo: insuficiente, dizendo quantos há', () => {
    const logs = [...block(0, 4, '22:00', '05:00', () => 3), ...block(4, 10, '20:00', '07:00', () => 0)];
    const r = analyzePatterns(logs, OPTS);
    expect(r.findings.find((x) => x.kind === 'sleep_short')).toBeUndefined();
    expect(r.insufficient).toContainEqual({ kind: 'sleep_short', need: 'sleep', have: 4, required: 5 });
  });

  test('direção "less" quando o grupo exposto tem menos crises', () => {
    const logs = [...block(0, 6, '22:00', '05:00', () => 0), ...block(6, 6, '20:00', '07:00', () => 2)];
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short');
    expect(f?.direction).toBe('less');
  });

  test('sono registrado à noite vale para o dia seguinte', () => {
    const logs: PatternLogInput[] = [];
    for (let i = 1; i <= 6; i++) {
      // registrado às 21h do dia i, vale para o dia i-1 (o seguinte)
      logs.push({ logType: 'sleep', occurredAt: day(i, '21:00'), data: { quality: 1 } });
      logs.push(abc(i - 1), abc(i - 1));
    }
    for (let i = 7; i <= 12; i++) {
      logs.push({ logType: 'sleep', occurredAt: day(i, '21:00'), data: { quality: 3 } });
      logs.push({ logType: 'mood', occurredAt: day(i - 1, '10:00'), data: { level: 4 } });
    }
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short');
    expect(f?.exposed).toMatchObject({ sample: 6, events: 12 });
    expect(f?.comparison).toMatchObject({ sample: 6, events: 0 });
  });

  test('humor baixo no dia', () => {
    const logs: PatternLogInput[] = [];
    for (let i = 0; i < 6; i++) logs.push(mood(i, 1), abc(i), abc(i), abc(i));
    for (let i = 6; i < 12; i++) logs.push(mood(i, 4), abc(i));
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'mood_low');
    expect(f).toMatchObject({ key: 'patterns.finding.moodLow', exposed: { rate: 3 }, comparison: { rate: 1 }, ratio: 3 });
  });

  test('fim de semana × dias úteis', () => {
    // NOW é domingo (offset 0); sábados = 1, 8, 15...; domingos = 0, 7, 14...
    const logs: PatternLogInput[] = [];
    for (let i = 0; i < 28; i++) {
      const weekend = i % 7 === 0 || i % 7 === 1;
      logs.push(abc(i));
      if (weekend) logs.push(abc(i), abc(i));
    }
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'weekend');
    expect(f).toMatchObject({ direction: 'more', exposed: { rate: 3, sample: 8 }, comparison: { rate: 1, sample: 20 } });
  });

  test('período do dia, respeitando o fuso', () => {
    // 02:00Z com fuso de Brasília (180) é 23:00 local: noite → "evening".
    const logs: PatternLogInput[] = [];
    for (let i = 1; i <= 12; i++) logs.push(abc(i, '02:00'));
    const r = analyzePatterns(logs, { ...OPTS, tzOffsetMinutes: 180 });
    const f = r.findings.find((x) => x.kind === 'time_of_day');
    expect(f).toMatchObject({ params: { period: 'evening' }, unit: 'events', ratio: null, exposed: { events: 12 } });
    const utc = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'time_of_day');
    expect(utc?.params.period).toBe('night');
  });

  test('período do dia exige ao menos 10 eventos', () => {
    const logs = [abc(1, '19:00'), abc(2, '19:00'), abc(3, '19:00'), abc(4, '19:00')];
    const r = analyzePatterns(logs, OPTS);
    expect(r.findings.find((x) => x.kind === 'time_of_day')).toBeUndefined();
    expect(r.insufficient).toContainEqual({ kind: 'time_of_day', need: 'behavior', have: 4, required: 10 });
  });

  test('distribuição uniforme no dia: sem associação', () => {
    const logs: PatternLogInput[] = [];
    for (let i = 0; i < 4; i++) for (const t of ['03:00', '09:00', '15:00', '21:00']) logs.push(abc(i, t));
    expect(analyzePatterns(logs, OPTS).noAssociation).toContain('time_of_day');
  });

  test('registros fora do período não contam', () => {
    const r = analyzePatterns([abc(70), abc(61), abc(59)], OPTS);
    expect(r.totalEvents).toBe(1);
    expect(r.loggedDays).toBe(1);
  });

  test('confiança alta com 20+ dias por grupo e razão >= 2', () => {
    const logs = [...block(0, 20, '22:00', '05:00', () => 2), ...block(20, 20, '20:00', '07:00', (i) => (i % 2))];
    const f = analyzePatterns(logs, OPTS).findings.find((x) => x.kind === 'sleep_short');
    expect(f?.confidence).toBe('high');
  });
});
