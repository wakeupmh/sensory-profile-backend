import { z } from 'zod';

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const mimeTypeSchema = z
  .string()
  .max(150)
  .refine(
    (val) => {
      const normalized = val.split(';')[0].trim().toLowerCase();
      return ALLOWED_MIME_TYPES.has(normalized);
    },
    { message: 'Tipo de arquivo não suportado' },
  );

export const requestUploadSchema = z.object({
  childId: z.string().uuid(),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(2000).nullable().optional(),
  mimeType: mimeTypeSchema,
  // Required and signed: the presigned PUT carries content-length, so S3
  // rejects any body whose length differs from this value.
  sizeBytes: z.number().int().positive().max(50 * 1024 * 1024),
  resourceType: z.string().max(50).nullable().optional(),
  resourceId: z.string().uuid().nullable().optional(),
  expiresAt: z.string().date().nullable().optional(),
});

export const updateDocumentSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().max(2000).nullable().optional(),
  expiresAt: z.string().date().nullable().optional(),
});

export const listDocumentFiltersSchema = z.object({
  childId: z.string().uuid().optional(),
  resourceType: z.string().max(50).optional(),
  resourceId: z.string().uuid().optional(),
});

export const analyzeDocumentSchema = z.object({
  locale: z.enum(['pt-BR', 'en-US']).default('pt-BR'),
  childName: z.string().trim().min(1).max(120).optional(),
});
