import { z } from 'zod';
import { getInstrument, listInstruments } from '../../../instruments';

const instrumentIdFormat = z
  .string({
    // Zod 3 aplicava required_error só ao valor ausente; devolver undefined aqui
    // mantém a mensagem padrão para tipos errados, como antes.
    error: (iss) => (iss.input === undefined ? 'instrumentId é obrigatório' : undefined),
  })
  .min(1, 'Instrument ID cannot be empty')
  .max(100, 'Instrument ID must not exceed 100 characters')
  .regex(/^[a-z0-9-]+$/i, 'Instrument ID contains invalid characters');

// Only registered instruments can be written. Removed licensed instruments
// (Perfil Sensorial 2, M-CHAT-R) are rejected here with a clear message.
const supportedInstrumentIdSchema = instrumentIdFormat.superRefine((id, ctx) => {
  if (!getInstrument(id)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Instrumento "${id}" não é suportado. Use um destes: ${listInstruments().map((i) => i.id).join(', ')}`,
    });
  }
});

// Nome de pessoa: letras de qualquer alfabeto (com acento), espaço, apóstrofo,
// hífen e ponto — "Dra. Júlia", "José da S. Lima", "Łucja" são nomes reais.
const personName = (label: string) => z.string()
  .trim()
  .min(1, `${label} é obrigatório`)
  .max(100, `${label} deve ter no máximo 100 caracteres`)
  .regex(/^[\p{L}\p{M}\s'.-]+$/u, `${label} só pode ter letras, espaços, apóstrofo, hífen e ponto`);

// Campo opcional: em branco quer dizer "não informado", não um valor inválido.
const optionalText = (max: number, label: string) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().max(max, `${label} deve ter no máximo ${max} caracteres`).optional(),
);

// O que o formulário envia, mais os valores antigos, que seguem válidos para o
// que já está gravado.
export const CAREGIVER_RELATIONSHIPS = [
  'mother', 'father', 'grandparent', 'sibling',
  'parent', 'guardian', 'teacher', 'therapist', 'caregiver', 'other',
] as const;

const childSchema = z.object({
  /** Criança já cadastrada: a avaliação fica ligada a ela em vez de criar outra. */
  id: z.string().uuid('Criança inválida').optional(),
  name: personName('Nome da criança'),

  birthDate: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data de nascimento deve estar no formato AAAA-MM-DD')
    .refine((d) => {
      const [y, m, day] = d.split('-').map(Number);
      const parsed = new Date(`${d}T12:00:00Z`);
      return parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === day;
    }, 'Data inválida')
    .refine((date) => {
      return new Date(`${date}T12:00:00Z`) <= new Date();
    }, 'Data de nascimento não pode ser futura'),

  gender: z.enum(['male', 'female', 'other'], {
    error: 'Gênero deve ser masculino, feminino ou outro'
  }).optional(),

  nationalIdentity: optionalText(50, 'Documento'),
  otherInfo: optionalText(1000, 'Informações adicionais'),
}).strict();

const examinerSchema = z.object({
  name: personName('Nome do examinador'),
  profession: z.string()
    .trim()
    .min(1, 'Profissão é obrigatória')
    .max(100, 'Profissão deve ter no máximo 100 caracteres'),
  contact: optionalText(200, 'Contato'),
}).strict();

const caregiverSchema = z.object({
  name: personName('Nome do responsável'),
  relationship: z.enum(CAREGIVER_RELATIONSHIPS, {
    error: 'Parentesco inválido',
  }),
  contact: optionalText(200, 'Contato'),
}).strict();

// Individual response item schema — response value is an open string.
// Cross-instrument value validation happens in the responses array superRefine.
const responseItemSchema = z.object({
  itemId: z.number()
    .int('Item ID must be an integer')
    .positive('Item ID must be a positive integer'),

  response: z.string().min(1, 'Response value cannot be empty'),
}).strict();

/**
 * Build a superRefine validator for a responses array given the instrumentId.
 * Registered instruments are checked against their scale (narrowed to the
 * section's allowedValues when the section restricts the response set, e.g.
 * ATEC Sociability accepts 0-2, not 0-3). Unregistered instruments are not
 * value-checked here: their stored answers are never re-scored.
 */
function buildResponsesRefine(instrumentId: string) {
  return (
    responses: Array<{ itemId: number; response: string }>,
    ctx: z.RefinementCtx,
  ) => {
    const instrument = getInstrument(instrumentId);
    if (!instrument) return;
    const scaleValues = instrument.scale.options.map((o) => o.value);
    responses.forEach((r, idx) => {
      const section = instrument.sections.find((s) => s.itemIds.includes(r.itemId));
      const validValues = section?.allowedValues ?? scaleValues;
      if (!validValues.includes(r.response)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [idx, 'response'],
          message: `Invalid response value "${r.response}" for instrument "${instrumentId}"${section ? ` section "${section.key}"` : ''}. Valid values: ${validValues.join(', ')}`,
        });
      }
    });
  };
}

// Section comment validation.
// Section key is an open string so instruments can send their own section keys
// without being rejected at the Zod layer.  Instrument-level key
// validation (against instrument.sections[].key) is the responsibility of the
// service layer.
const sectionCommentSchema = z.object({
  section: z.string().min(1, 'Section key cannot be empty'),
  comments: z.string()
    .min(1, 'Comments cannot be empty if provided')
    .max(2000, 'Comments must not exceed 2000 characters')
}).strict();

// Raw scores validation with expected ranges based on official form
const rawScoresSchema = z.object({
  auditoryProcessing: z.number().int().min(8).max(40),           // 8 items × 1-5
  visualProcessing: z.number().int().min(6).max(30),             // 6 items × 1-5 (excluding 15)
  tactileProcessing: z.number().int().min(11).max(55),           // 11 items × 1-5
  movementProcessing: z.number().int().min(8).max(40),           // 8 items × 1-5
  bodyPositionProcessing: z.number().int().min(8).max(40),       // 8 items × 1-5
  oralSensitivityProcessing: z.number().int().min(10).max(50),   // 10 items × 1-5
  behavioralResponses: z.number().int().min(9).max(45),          // 9 items × 1-5 (CONDUTA)
  socialEmotionalResponses: z.number().int().min(14).max(70),    // 14 items × 1-5 (SOCIOEMOCIONAL)
  attentionResponses: z.number().int().min(10).max(50)           // 10 items × 1-5 (excluding 86)
}).strict();

// Schema for creating assessments (scores are computed by the instrument's strategy)
export const createAssessmentSchema = z.object({
  instrumentId: supportedInstrumentIdSchema,
  child: childSchema,
  examiner: examinerSchema.optional(),
  caregiver: caregiverSchema.optional(),
  responses: z.array(responseItemSchema)
    .min(1, 'At least one response is required')
    .max(200, 'Cannot have more than 200 responses')
    .refine((responses) => {
      const itemIds = responses.map(r => r.itemId);
      const uniqueIds = new Set(itemIds);
      return uniqueIds.size === itemIds.length;
    }, 'Duplicate item IDs are not allowed'),

  sectionComments: z.array(sectionCommentSchema)
    .max(20, 'Cannot have more than 20 section comments')
    .optional(),
}).strict().superRefine((data, ctx) => {
  buildResponsesRefine(data.instrumentId)(data.responses, ctx);
});

// Update assessment schema (partial updates allowed).
// Built from the raw object shape (without the superRefine effect) so that
// .partial()/.strict() are available. Response-value validation during updates
// is handled in the service layer.
const assessmentObjectShape = z.object({
  instrumentId: supportedInstrumentIdSchema,
  child: childSchema,
  examiner: examinerSchema.optional(),
  caregiver: caregiverSchema.optional(),
  responses: z.array(responseItemSchema)
    .min(1, 'At least one response is required')
    .max(200, 'Cannot have more than 200 responses')
    .refine((responses) => {
      const itemIds = responses.map(r => r.itemId);
      const uniqueIds = new Set(itemIds);
      return uniqueIds.size === itemIds.length;
    }, 'Duplicate item IDs are not allowed'),
  rawScores: rawScoresSchema.optional(),
  sectionComments: z.array(sectionCommentSchema)
    .max(20, 'Cannot have more than 20 section comments')
    .optional(),
});
export const updateAssessmentSchema = assessmentObjectShape.partial().strict().superRefine((data, ctx) => {
  // Without instrumentId the stored instrument is unknown here; the service
  // layer decides what the stored answers are scored against.
  if (data.responses && data.responses.length > 0 && data.instrumentId) {
    buildResponsesRefine(data.instrumentId)(data.responses, ctx);
  }
});

// Query parameter validation
export const assessmentQuerySchema = z.object({
  page: z.string()
    .regex(/^\d+$/, 'Page must be a positive integer')
    .transform(Number)
    .refine(n => n > 0, 'Page must be greater than 0')
    .optional(),
  
  limit: z.string()
    .regex(/^\d+$/, 'Limit must be a positive integer')
    .transform(Number)
    .refine(n => n > 0 && n <= 100, 'Limit must be between 1 and 100')
    .optional(),
  
  childId: z.string()
    .uuid('Child ID must be a valid UUID')
    .optional(),
  
  examinerId: z.string()
    .uuid('Examiner ID must be a valid UUID')
    .optional(),
  
  dateFrom: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date from must be in YYYY-MM-DD format')
    .refine((d) => {
      const [y, m, day] = d.split('-').map(Number);
      const parsed = new Date(`${d}T12:00:00Z`);
      return parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === day;
    }, 'Data inválida')
    .optional(),

  dateTo: z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date to must be in YYYY-MM-DD format')
    .refine((d) => {
      const [y, m, day] = d.split('-').map(Number);
      const parsed = new Date(`${d}T12:00:00Z`);
      return parsed.getUTCFullYear() === y && parsed.getUTCMonth() + 1 === m && parsed.getUTCDate() === day;
    }, 'Data inválida')
    .optional()
}).strict().refine((data) => {
  if (data.dateFrom && data.dateTo) {
    return new Date(data.dateFrom) <= new Date(data.dateTo);
  }
  return true;
}, 'Date from must be before or equal to date to');

// Type exports
export type CreateAssessmentPayload = z.infer<typeof createAssessmentSchema>;
export type UpdateAssessmentPayload = z.infer<typeof updateAssessmentSchema>;
export type AssessmentQuery = z.infer<typeof assessmentQuerySchema>;
