import { z } from 'zod';

export const createAppointmentQuestionSchema = z.object({
  text: z.string().trim().min(1).max(500),
});

export const updateAppointmentQuestionSchema = z
  .object({
    text: z.string().trim().min(1).max(500).optional(),
    answer: z.string().trim().max(5000).nullable().optional(),
    asked: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nada para atualizar' });
