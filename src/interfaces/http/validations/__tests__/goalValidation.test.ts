import { createGoalSchema, updateGoalSchema } from '../goalValidation';

const base = { childId: '11111111-1111-4111-8111-111111111111', domain: 'autocuidado', title: 'Escovar os dentes' };

describe('goalValidation — measure', () => {
  it('aceita meta sem números, acompanhada por nível de apoio', () => {
    const parsed = createGoalSchema.parse({ ...base, measure: 'support' });
    expect(parsed.measure).toBe('support');
    expect(parsed.targetValue).toBeUndefined();
  });

  it('mantém measure opcional (o banco assume "number")', () => {
    expect(createGoalSchema.parse(base).measure).toBeUndefined();
  });

  it('recusa uma forma de acompanhar desconhecida', () => {
    expect(() => createGoalSchema.parse({ ...base, measure: 'vibes' })).toThrow();
    expect(() => updateGoalSchema.parse({ measure: 'vibes' })).toThrow();
  });

  it('permite trocar a forma de acompanhar ao editar', () => {
    expect(updateGoalSchema.parse({ measure: 'number', targetValue: 10 })).toMatchObject({ measure: 'number', targetValue: 10 });
  });
});
