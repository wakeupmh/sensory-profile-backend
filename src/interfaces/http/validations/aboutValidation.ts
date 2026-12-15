import { z } from 'zod';

export { aboutContentSchema } from '../../../domain/aboutContent';

export const createAboutShareSchema = z.object({
  /**
   * Dias até expirar. Ausente = 90. Sem "para sempre": link de página com
   * dado de criança precisa vencer, e `null` é recusado de propósito.
   */
  expiresInDays: z.number().int().min(1).max(365).default(90),
});
