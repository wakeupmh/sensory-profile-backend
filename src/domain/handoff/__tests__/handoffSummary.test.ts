import {
  buildHandoffSummary,
  handoffPeriodStart,
  HandoffLogInput,
  HANDOFF_DEFAULT_LOOKBACK_HOURS,
} from '../handoffSummary';

const at = (iso: string) => new Date(iso);

describe('handoffPeriodStart', () => {
  const now = at('2026-12-14T18:00:00Z');

  test('sem turno anterior: últimas 12 horas', () => {
    expect(handoffPeriodStart(null, now).toISOString()).toBe('2026-12-14T06:00:00.000Z');
    expect(HANDOFF_DEFAULT_LOOKBACK_HOURS).toBe(12);
  });

  test('com turno anterior: desde o fim dele', () => {
    const last = at('2026-12-14T15:30:00Z');
    expect(handoffPeriodStart(last, now)).toBe(last);
  });

  test('turno anterior com mais de 24 horas: volta às últimas 12 horas', () => {
    const last = at('2026-12-12T09:00:00Z');
    expect(handoffPeriodStart(last, now).toISOString()).toBe('2026-12-14T06:00:00.000Z');
  });
});

describe('buildHandoffSummary', () => {
  test('sem registros: lista vazia', () => {
    expect(buildHandoffSummary([])).toEqual({ items: [] });
  });

  test('sono à noite, soneca e despertares', () => {
    const logs: HandoffLogInput[] = [
      { logType: 'sleep', occurredAt: at('2026-12-14T11:00:00Z'), data: {}, notes: null },
      { logType: 'sleep', occurredAt: at('2026-12-14T10:00:00Z'), data: { bedtime: '20:30', waketime: '07:00', wakings: 2 }, notes: null },
      { logType: 'sleep', occurredAt: at('2026-12-14T12:00:00Z'), data: { bedtime: '20:30' }, notes: null },
    ];
    const { items } = buildHandoffSummary(logs);
    expect(items.map((i) => i.key)).toEqual([
      'handoff.item.sleep.night',
      'handoff.item.sleep.wakings',
      'handoff.item.sleep.nap',
      'handoff.item.sleep.bedtime',
    ]);
    expect(items[0]).toEqual({
      kind: 'sleep',
      key: 'handoff.item.sleep.night',
      params: { bedtime: '20:30', waketime: '07:00' },
      at: '2026-12-14T10:00:00.000Z',
    });
    expect(items[1].params).toEqual({ count: 2 });
  });

  test('refeição com aceitos e recusados, humor com tags, comportamento com intensidade', () => {
    const { items } = buildHandoffSummary([
      {
        logType: 'food',
        occurredAt: at('2026-12-14T16:00:00Z'),
        data: { meal: 'almoco', accepted: ['arroz', 'feijão'], refused: ['brócolis'] },
        notes: null,
      },
      { logType: 'mood', occurredAt: at('2026-12-14T15:00:00Z'), data: { level: 2, tags: ['cansado'] }, notes: null },
      { logType: 'abc', occurredAt: at('2026-12-14T14:00:00Z'), data: { antecedent: 'a', behavior: 'Gritou no parquinho', consequence: 'c', intensity: 3 }, notes: null },
    ]);
    expect(items.map((i) => i.kind)).toEqual(['behavior', 'mood', 'meal']);
    expect(items[0].params).toEqual({ behavior: 'Gritou no parquinho', intensity: 3 });
    expect(items[1].params).toEqual({ level: 2, tags: 'cansado' });
    expect(items[2].params).toEqual({ meal: 'almoco', accepted: 'arroz, feijão', refused: 'brócolis' });
  });

  test('notas de qualquer registro viram item de nota, depois do registro', () => {
    const { items } = buildHandoffSummary([
      { logType: 'mood', occurredAt: at('2026-12-14T15:00:00Z'), data: { level: 4 }, notes: '  Ficou agitado depois do parquinho  ' },
    ]);
    expect(items).toEqual([
      { kind: 'mood', key: 'handoff.item.mood', params: { level: 4 }, at: '2026-12-14T15:00:00.000Z' },
      { kind: 'note', key: 'handoff.item.note', params: { text: 'Ficou agitado depois do parquinho' }, at: '2026-12-14T15:00:00.000Z' },
    ]);
  });

  test('ignora toileting e textos vazios; ordena do mais antigo ao mais novo', () => {
    const { items } = buildHandoffSummary([
      { logType: 'toileting', occurredAt: at('2026-12-14T09:00:00Z'), data: { type: 'urina' }, notes: '   ' },
      { logType: 'abc', occurredAt: at('2026-12-14T08:00:00Z'), data: { behavior: '  ' }, notes: null },
      { logType: 'food', occurredAt: at('2026-12-14T07:00:00Z'), data: null, notes: null },
    ]);
    expect(items).toEqual([
      { kind: 'meal', key: 'handoff.item.meal', params: { meal: 'none' }, at: '2026-12-14T07:00:00.000Z' },
    ]);
  });

  test('textos longos são cortados e não saem com espaços nas pontas', () => {
    const long = `  ${'x'.repeat(500)}  `;
    const { items } = buildHandoffSummary([
      { logType: 'abc', occurredAt: at('2026-12-14T08:00:00Z'), data: { behavior: long }, notes: null },
    ]);
    const text = items[0].params.behavior as string;
    expect(text.length).toBe(200);
    expect(text.endsWith('…')).toBe(true);
  });

  test('não altera a ordem do array de entrada', () => {
    const logs: HandoffLogInput[] = [
      { logType: 'mood', occurredAt: at('2026-12-14T15:00:00Z'), data: { level: 1 }, notes: null },
      { logType: 'mood', occurredAt: at('2026-12-14T13:00:00Z'), data: { level: 5 }, notes: null },
    ];
    buildHandoffSummary(logs);
    expect(logs[0].occurredAt.toISOString()).toBe('2026-12-14T15:00:00.000Z');
  });

  test('doses dadas entram na linha do tempo, entre os registros, com nome e dose', () => {
    const { items } = buildHandoffSummary(
      [
        { logType: 'mood', occurredAt: at('2026-12-14T08:00:00Z'), data: { level: 4 }, notes: null },
        { logType: 'mood', occurredAt: at('2026-12-14T12:00:00Z'), data: { level: 3 }, notes: null },
      ],
      [
        { medicationName: 'Risperidona', dosage: '0,5 mg', givenAt: at('2026-12-14T10:00:00Z') },
        { medicationName: 'Melatonina', dosage: null, givenAt: at('2026-12-14T07:00:00Z') },
      ],
    );
    expect(items.map((i) => i.key)).toEqual([
      'handoff.item.medication',
      'handoff.item.mood',
      'handoff.item.medication',
      'handoff.item.mood',
    ]);
    expect(items[0]).toEqual({
      kind: 'medication',
      key: 'handoff.item.medication',
      params: { name: 'Melatonina' },
      at: '2026-12-14T07:00:00.000Z',
    });
    expect(items[2].params).toEqual({ name: 'Risperidona', dosage: '0,5 mg' });
  });
});
