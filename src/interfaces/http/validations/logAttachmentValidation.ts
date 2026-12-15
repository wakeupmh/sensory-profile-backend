import { z } from 'zod';

const mimeTypeSchema = z
  .string()
  .max(150)
  // SVG passa pelo prefixo `image/` mas pode conter script, e o anexo é
  // servido por URL pré-assinada do S3 — ver documentValidation.
  .refine((val) => !['image/svg+xml', 'image/svg'].includes(val.split(';')[0].trim().toLowerCase()), {
    message: 'Tipo de arquivo não suportado',
  })
  .refine((val) => val.startsWith('image/'), {
    message: 'Apenas imagens são suportadas como anexo',
  });

export const requestAttachmentUploadSchema = z.object({
  mimeType: mimeTypeSchema,
  // Required and signed in the presigned PUT (content-length). Phone photos
  // are typically 3-8MB; 20MB covers that with headroom.
  sizeBytes: z.number().int().positive().max(20 * 1024 * 1024),
});
