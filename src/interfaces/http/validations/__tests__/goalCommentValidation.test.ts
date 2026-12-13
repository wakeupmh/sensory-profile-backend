import { createGoalCommentSchema, updateGoalCommentSchema } from '../goalCommentValidation';

describe('goal comment validation', () => {
  test('trims and accepts content with an optional progress entry', () => {
    expect(createGoalCommentSchema.parse({ content: '  oi  ' })).toEqual({ content: 'oi' });
    expect(
      createGoalCommentSchema.parse({ content: 'x', progressEntryId: '44444444-4444-4444-8444-444444444444' }),
    ).toMatchObject({ progressEntryId: '44444444-4444-4444-8444-444444444444' });
  });

  test('rejects blank, too long, and non-uuid references', () => {
    expect(createGoalCommentSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(createGoalCommentSchema.safeParse({ content: 'a'.repeat(4001) }).success).toBe(false);
    expect(createGoalCommentSchema.safeParse({ content: 'x', progressEntryId: 'nope' }).success).toBe(false);
    expect(updateGoalCommentSchema.safeParse({}).success).toBe(false);
  });
});
