import { z } from 'zod';

export const REMINDER_STATUSES = ['pending', 'done', 'dismissed'] as const;
export const reminderStatusEnum = z.enum(REMINDER_STATUSES);

/** Responsável: `sub` de quem cuida disto (validado contra as pessoas da criança no service). */
const assigneeUserIdSchema = z.string().trim().min(1).max(255).nullable().optional();
const assigneeNameSchema = z.string().trim().max(80).nullable().optional();

export const createReminderSchema = z.object({
  childId: z.string().uuid(),
  title: z.string().trim().min(1).max(255),
  dueAt: z.string().datetime(),
  /** true: `dueAt` é um instante, e a pessoa é avisada na hora. */
  hasTime: z.boolean().default(false),
  notes: z.string().max(2000).nullable().optional(),
  assigneeUserId: assigneeUserIdSchema,
  assigneeName: assigneeNameSchema,
});

export const updateReminderSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  dueAt: z.string().datetime().optional(),
  hasTime: z.boolean().optional(),
  status: reminderStatusEnum.optional(),
  notes: z.string().max(2000).nullable().optional(),
  assigneeUserId: assigneeUserIdSchema,
  assigneeName: assigneeNameSchema,
});

export const listReminderFiltersSchema = z.object({
  childId: z.string().uuid().optional(),
  status: reminderStatusEnum.optional(),
});

export const upcomingRemindersQuerySchema = z.object({
  childId: z.string().uuid().optional(),
  days: z.coerce.number().int().positive().max(365).default(14),
});

export const remindersPeopleQuerySchema = z.object({
  childId: z.string().uuid(),
});
