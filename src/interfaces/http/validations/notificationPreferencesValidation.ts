import { z } from 'zod';

/** "Dia difícil": o modo calmo vale no máximo até 48 horas à frente. */
export const CALM_MAX_HOURS = 48;

export const updateNotificationPreferencesSchema = z
  .object({
    reminderEmailsEnabled: z.boolean().optional(),
    calmUntil: z.string().datetime().nullable().optional(),
  })
  .refine((body) => body.reminderEmailsEnabled !== undefined || body.calmUntil !== undefined, {
    message: 'Informe reminderEmailsEnabled ou calmUntil',
  })
  .refine(
    (body) =>
      body.calmUntil == null ||
      new Date(body.calmUntil).getTime() <= Date.now() + CALM_MAX_HOURS * 60 * 60 * 1000,
    { message: `O modo calmo vale no máximo ${CALM_MAX_HOURS} horas`, path: ['calmUntil'] },
  );
