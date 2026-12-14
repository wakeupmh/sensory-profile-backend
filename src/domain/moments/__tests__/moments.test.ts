import { computeWins, pickMemory, memoryTarget } from '../moments';

const now = new Date('2026-12-14T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000);
const base = { now, progress: [], milestones: [], lastCrisis: null, firstLogs: [], hasEarlierLogs: false };

describe('computeWins', () => {
  test('progresso que se aproxima da meta vira vitória; o que se afasta, não', () => {
    const g = { goalId: 'g1', goalTitle: 'Pedir ajuda', baseline: 1, target: 10 };
    const wins = computeWins({
      ...base,
      progress: [
        { ...g, id: 'e1', value: 4, recordedAt: daysAgo(5) },
        { ...g, id: 'e2', value: 3, recordedAt: daysAgo(2) },
      ],
    });
    expect(wins.map((w) => w.id)).toEqual(['goal:e1']);
  });

  test('meta decrescente também conta (aproximação, não aumento)', () => {
    const g = { goalId: 'g1', goalTitle: 'Menos fugas', baseline: 8, target: 0 };
    const wins = computeWins({ ...base, progress: [{ ...g, id: 'e1', value: 5, recordedAt: daysAgo(1) }] });
    expect(wins).toHaveLength(1);
  });

  test('progresso antigo fora da janela não aparece', () => {
    const g = { goalId: 'g1', goalTitle: 'x', baseline: 1, target: 10 };
    expect(computeWins({ ...base, progress: [{ ...g, id: 'e1', value: 5, recordedAt: daysAgo(40) }] })).toEqual([]);
  });

  test('marco alcançado recente', () => {
    const wins = computeWins({ ...base, milestones: [{ id: 'm1', title: 'Andou', achievedDate: daysAgo(3) }, { id: 'm2', title: 'x', achievedDate: daysAgo(60) }] });
    expect(wins.map((w) => w.id)).toEqual(['milestone:m1']);
  });

  test.each([
    [2, null],
    [3, 3],
    [8, 7],
    [20, 14],
    [90, 30],
  ])('dias sem crise %i → passo %p', (calm, step) => {
    const wins = computeWins({ ...base, lastCrisis: { id: 'c1', occurredAt: daysAgo(calm) } });
    if (step == null) expect(wins).toEqual([]);
    else expect(wins).toEqual([expect.objectContaining({ id: `calm:c1:${step}`, kind: 'calm_streak', days: step })]);
  });

  test('sem crise registrada nunca: sem vitória de calmaria', () => {
    expect(computeWins(base)).toEqual([]);
  });

  test('primeiro registro de um tipo, só com histórico anterior e nunca para abc', () => {
    const firstLogs = [
      { logType: 'sleep', firstAt: daysAgo(2) },
      { logType: 'abc', firstAt: daysAgo(1) },
    ];
    expect(computeWins({ ...base, firstLogs, hasEarlierLogs: false })).toEqual([]);
    expect(computeWins({ ...base, firstLogs, hasEarlierLogs: true }).map((w) => w.id)).toEqual(['first-log:sleep']);
  });
});

describe('pickMemory', () => {
  test('escolhe o mais próximo do alvo e ignora textos vazios', () => {
    const target = memoryTarget(now, 12);
    expect(target.toISOString()).toBe('2025-12-14T12:00:00.000Z');
    const m = pickMemory(
      [
        { kind: 'learning', refId: 'a', date: new Date(target.getTime() + 2 * 86400000), text: 'longe' },
        { kind: 'daily_log', refId: 'b', date: target, text: '   ' },
        { kind: 'milestone', refId: 'c', date: new Date(target.getTime() - 3600000), title: 'Andou', text: 'Primeiros passos' },
      ],
      target,
      12,
    );
    expect(m).toMatchObject({ id: 'milestone:c', text: 'Primeiros passos', monthsAgo: 12 });
  });

  test('sem candidatos: null', () => {
    expect(pickMemory([], now, 6)).toBeNull();
  });
});
