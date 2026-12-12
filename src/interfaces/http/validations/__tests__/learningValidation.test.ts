import {
  createLearningSchema,
  extractLearningsSchema,
  listLearningFiltersSchema,
  updateLearningSchema,
} from '../learningValidation';

const VALID_CHILD_ID = '018f4e8a-1234-7abc-8def-0123456789ab';
const VALID_SOURCE_ID = '018f4e8a-5678-7abc-8def-0123456789ab';

function makeCreatePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    childId: VALID_CHILD_ID,
    category: 'sensory',
    title: 'Abafador de ruído em supermercados',
    summary: 'Reduziu significativamente a sobrecarga auditiva durante compras.',
    ...overrides,
  };
}

describe('createLearningSchema', () => {
  test('accepts valid minimal payload', () => {
    const result = createLearningSchema.safeParse(makeCreatePayload());
    expect(result.success).toBe(true);
  });

  test('accepts full optional fields', () => {
    const result = createLearningSchema.safeParse(
      makeCreatePayload({
        outcome: 'effective',
        sourceType: 'daily_log',
        sourceId: VALID_SOURCE_ID,
        context: 'Corredor com som alto',
        actionTaken: 'Colocar abafador antes de entrar',
        tags: ['auditivo', 'supermercado'],
        confidence: 5,
        learnedAt: '2026-06-01T12:00:00.000Z',
      }),
    );
    expect(result.success).toBe(true);
  });

  test('strips server-managed appliedCount, lastAppliedAt, and status', () => {
    const result = createLearningSchema.safeParse(
      makeCreatePayload({
        status: 'archived',
        appliedCount: 99,
        lastAppliedAt: '2026-06-01T12:00:00.000Z',
      }),
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect('status' in result.data).toBe(false);
      expect('appliedCount' in result.data).toBe(false);
      expect('lastAppliedAt' in result.data).toBe(false);
    }
  });

  test('rejects invalid category, outcome, confidence out of range, or empty title', () => {
    expect(createLearningSchema.safeParse(makeCreatePayload({ category: 'unknown' })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ outcome: 'bad' })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ confidence: 0 })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ confidence: 6 })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ title: '   ' })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ summary: '' })).success).toBe(false);
    expect(createLearningSchema.safeParse(makeCreatePayload({ childId: 'bad-uuid' })).success).toBe(false);
  });
});

describe('updateLearningSchema', () => {
  test('allows partial updates including status active/archived and nullable clears', () => {
    const result = updateLearningSchema.safeParse({
      status: 'archived',
      context: null,
      actionTaken: null,
      confidence: null,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.status).toBe('archived');
      expect(result.data.context).toBeNull();
    }
  });

  test('rejects invalid status', () => {
    expect(updateLearningSchema.safeParse({ status: 'deleted' }).success).toBe(false);
  });

  test('strips childId, appliedCount, and lastAppliedAt', () => {
    const result = updateLearningSchema.safeParse({
      title: 'Título atualizado',
      childId: VALID_CHILD_ID,
      appliedCount: 10,
      lastAppliedAt: '2026-06-01T12:00:00.000Z',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect('childId' in result.data).toBe(false);
      expect('appliedCount' in result.data).toBe(false);
      expect('lastAppliedAt' in result.data).toBe(false);
    }
  });
});

describe('listLearningFiltersSchema', () => {
  test('defaults page=1 and limit=20 and coerces strings', () => {
    const def = listLearningFiltersSchema.parse({});
    expect(def.page).toBe(1);
    expect(def.limit).toBe(20);

    const parsed = listLearningFiltersSchema.parse({
      childId: VALID_CHILD_ID,
      category: 'factory',
      status: 'active',
      search: '  50%  ',
      page: '2',
      limit: '50',
    });
    expect(parsed.page).toBe(2);
    expect(parsed.limit).toBe(50);
    expect(parsed.search).toBe('50%');
  });

  test('rejects limit > 100 and invalid dates', () => {
    expect(listLearningFiltersSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(listLearningFiltersSchema.safeParse({ from: '2026-06-01' }).success).toBe(false);
  });
});

describe('extractLearningsSchema', () => {
  test('accepts valid childId and periodDays 1..90', () => {
    expect(extractLearningsSchema.safeParse({ childId: VALID_CHILD_ID }).success).toBe(true);
    const res = extractLearningsSchema.parse({ childId: VALID_CHILD_ID, periodDays: '45' });
    expect(res.periodDays).toBe(45);
  });

  test('rejects invalid childId or periodDays outside 1..90', () => {
    expect(extractLearningsSchema.safeParse({ childId: 'bad' }).success).toBe(false);
    expect(extractLearningsSchema.safeParse({ childId: VALID_CHILD_ID, periodDays: 0 }).success).toBe(false);
    expect(extractLearningsSchema.safeParse({ childId: VALID_CHILD_ID, periodDays: 91 }).success).toBe(false);
  });
});
