import { z } from 'zod';

export const INSURANCE_DENIAL_STATUSES = ['open', 'appealed', 'resolved'] as const;

export const createInsuranceDenialSchema = z.object({
  childId: z.string().uuid(),
  deniedOn: z.string().date(),
  item: z.string().trim().min(1).max(200),
  insurer: z.string().trim().max(120).nullable().optional(),
  protocol: z.string().trim().max(80).nullable().optional(),
  reason: z.string().max(2000).nullable().optional(),
  status: z.enum(INSURANCE_DENIAL_STATUSES).optional(),
  notes: z.string().max(2000).nullable().optional(),
});

/** Qualquer campo menos `childId`: a negativa não muda de criança. */
export const updateInsuranceDenialSchema = createInsuranceDenialSchema.partial().omit({ childId: true });

export const listInsuranceDenialFiltersSchema = z.object({
  childId: z.string().uuid(),
});
