import { z } from 'zod';

const content = z.string().trim().min(1, 'Conteúdo obrigatório').max(4000, 'Comentário muito longo');

export const createGoalCommentSchema = z.object({
  content,
  progressEntryId: z.string().uuid().nullable().optional(),
});

export const updateGoalCommentSchema = z.object({ content });
