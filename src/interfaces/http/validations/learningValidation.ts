import { z } from 'zod';
import {
  LEARNING_CATEGORIES,
  LEARNING_OUTCOMES,
  LEARNING_SOURCE_TYPES,
  LEARNING_STATUSES,
} from '../../../domain/entities/Learning';

export const learningCategoryEnum = z.enum(LEARNING_CATEGORIES);
export const learningOutcomeEnum = z.enum(LEARNING_OUTCOMES);
export const learningStatusEnum = z.enum(LEARNING_STATUSES);
export const learningSourceTypeEnum = z.enum(LEARNING_SOURCE_TYPES);

export const createLearningSchema = z.object({
  childId: z.string().uuid(),
  category: learningCategoryEnum,
  outcome: learningOutcomeEnum.optional(),
  sourceType: learningSourceTypeEnum.optional(),
  sourceId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(5000),
  context: z.string().trim().max(5000).nullable().optional(),
  actionTaken: z.string().trim().max(5000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  confidence: z.number().int().min(1).max(5).nullable().optional(),
  learnedAt: z.string().datetime().optional(),
});

export const updateLearningSchema = createLearningSchema
  .partial()
  .omit({ childId: true })
  .extend({
    status: learningStatusEnum.optional(),
  });

export const listLearningFiltersSchema = z.object({
  childId: z.string().uuid().optional(),
  category: learningCategoryEnum.optional(),
  outcome: learningOutcomeEnum.optional(),
  status: learningStatusEnum.optional(),
  sourceType: learningSourceTypeEnum.optional(),
  search: z.string().trim().max(200).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export const extractLearningsSchema = z.object({
  childId: z.string().uuid(),
  periodDays: z.coerce.number().int().min(1).max(90).optional(),
});
