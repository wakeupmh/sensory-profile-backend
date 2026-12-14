import { z } from 'zod';

export { aboutContentSchema } from '../../../domain/aboutContent';

export const createAboutShareSchema = z.object({
  /** Dias até expirar; ausente/null = sem validade (até ser revogado). */
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});
