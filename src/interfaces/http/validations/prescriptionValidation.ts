import { z } from 'zod';

export const readPrescriptionSchema = z.object({
  childId: z.string().uuid(),
  documentId: z.string().uuid(),
});

export type ReadPrescriptionBody = z.infer<typeof readPrescriptionSchema>;
