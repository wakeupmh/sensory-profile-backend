import { z } from 'zod';
import {
  SMART_FORM_SUBMISSION_STATUSES,
} from '../../../domain/entities/SmartFormSubmission';
import { VELA_PREFILL_KEYS } from '../../../domain/entities/SmartFormTemplate';
import {
  MAX_SMART_FORM_BYTES,
  MAX_SMART_FORM_PAGES,
} from '../../../application/services/SmartFormService';

const ALLOWED_SMART_FORM_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const normalizedBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});

const acroformFieldDescriptorSchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.string().trim().min(1).max(50),
  page: z.number().int().min(1).max(MAX_SMART_FORM_PAGES).optional(),
  rect: normalizedBoxSchema.optional(),
  options: z.array(z.string().max(200)).max(50).optional(),
});

export const requestTemplateUploadSchema = z.object({
  title: z.string().trim().min(1).max(255),
  sourceFilename: z.string().trim().min(1).max(255),
  sourceMime: z
    .string()
    .max(150)
    .refine(
      (val) => ALLOWED_SMART_FORM_MIMES.has(val.split(';')[0].trim().toLowerCase()),
      { message: 'Tipo de arquivo não suportado (use PDF, JPEG, PNG ou WebP)' },
    ),
  pageCount: z.number().int().min(1).max(MAX_SMART_FORM_PAGES).default(1),
  sizeBytes: z.number().int().positive().max(MAX_SMART_FORM_BYTES),
  sourceOrigin: z.enum(['pdf', 'photo']).optional(),
  acroformFields: z.array(acroformFieldDescriptorSchema).max(300).optional(),
});

export const createSubmissionSchema = z.object({
  templateId: z.string().uuid(),
  childId: z.string().uuid(),
  title: z.string().trim().min(1).max(255).optional(),
});

const answerValueSchema = z.union([
  z.string().max(10000),
  z.array(z.string().max(500)).max(50),
  z.number(),
  z.boolean(),
  z.null(),
]);

const prefillEntrySchema = z.object({
  prefillKey: z.enum(VELA_PREFILL_KEYS),
  sourceLabel: z.string().trim().min(1).max(120),
  verified: z.boolean(),
});

const layoutOverrideSchema = z.object({
  dx: z.number().min(-1).max(1).optional(),
  dy: z.number().min(-1).max(1).optional(),
  fontScale: z.number().min(0.5).max(2.5).optional(),
  page: z.number().int().min(1).max(MAX_SMART_FORM_PAGES).optional(),
});

export const updateSubmissionSchema = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  answersJson: z.record(z.string().max(120), answerValueSchema).optional(),
  prefillMetaJson: z.record(z.string().max(120), prefillEntrySchema).optional(),
  layoutOverridesJson: z.record(z.string().max(120), layoutOverrideSchema).optional(),
  currentStep: z.number().int().min(0).max(200).optional(),
  status: z.enum(SMART_FORM_SUBMISSION_STATUSES).optional(),
});

export const listSubmissionFiltersSchema = z.object({
  childId: z.string().uuid().optional(),
  templateId: z.string().uuid().optional(),
  status: z.enum(SMART_FORM_SUBMISSION_STATUSES).optional(),
});

export const converseSubmissionSchema = z
  .object({
    mode: z.enum(['extract', 'explain']),
    message: z.string().trim().max(2000).optional(),
    currentFieldId: z.string().trim().max(120).optional(),
    childName: z.string().trim().max(80).optional(),
    locale: z.enum(['pt-BR', 'en-US']).default('pt-BR'),
  })
  .refine(
    (data) => data.mode === 'explain' || (typeof data.message === 'string' && data.message.trim().length > 0),
    { message: 'Escreva ou dite uma mensagem para continuar', path: ['message'] },
  );
