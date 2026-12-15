import { z } from 'zod';
import {
  SmartFormField,
  SmartFormSchema,
} from '../../domain/entities/SmartFormTemplate';
import { SmartFormAnswerValue } from '../../domain/entities/SmartFormSubmission';
import { flattenFields } from './smartFormCompiler';

export type ConversationMode = 'extract' | 'explain';

export interface ConversationTurnInput {
  mode: ConversationMode;
  message?: string;
  currentFieldId?: string;
  childName?: string;
  locale?: 'pt-BR' | 'en-US';
}

export interface ExtractedFieldAnswer {
  fieldId: string;
  fieldLabel: string;
  value: SmartFormAnswerValue;
  displayLabel: string;
}

export interface ConversationTurnResult {
  empathyReply: string;
  extracted: ExtractedFieldAnswer[];
  clarification: string | null;
  suggestedReplies: string[];
}

const MAX_CONTEXT_FIELDS = 30;

export const CONVERSATION_SYSTEM_PROMPT = `Você é a Vela, uma companheira humana, calorosa e sem pressa que ajuda pais e cuidadores de crianças neurodivergentes a preencherem formulários de saúde e escola conversando de forma natural.

Regras:
1. Fale como gente de verdade: frases curtas, acolhedoras, zero jargão médico, zero julgamento. Nunca diagnostique nem prescreva.
2. Responda SEMPRE no idioma solicitado (pt-BR ou en-US).
3. Retorne APENAS um objeto JSON válido (sem markdown, sem comentários fora do JSON) no formato exato:
{
  "empathyReply": "1 frase curta e acolhedora refletindo o que a pessoa contou (ou apresentando a explicação)",
  "extracted": [
    { "fieldId": "id_exato_do_campo", "value": "valor_no_formato_do_campo", "displayLabel": "resumo curto para o cuidador confirmar" }
  ],
  "clarification": "explicação simples em 1-2 frases se o modo for explain ou se a pessoa fez uma dúvida (ou null)",
  "suggestedReplies": ["até 3 exemplos curtos e concretos do dia a dia que a pessoa pode tocar para responder (ou [])"]
}
4. No modo "extract":
   - Extraia APENAS fatos explicitamente mencionados pelo cuidador. Nunca invente nem chute respostas.
   - Para single_choice: "value" DEVE ser exatamente um dos valores permitidos em options[].value.
   - Para multi_choice: "value" DEVE ser um array de strings usando apenas valores permitidos em options[].value.
   - Para boolean: "value" DEVE ser true ou false.
   - Para number/scale: "value" DEVE ser um número.
   - Para text/textarea/date/time: "value" DEVE ser string limpa (date em YYYY-MM-DD se completa, time em HH:MM).
5. No modo "explain":
   - "extracted" deve ser [].
   - "empathyReply" acolhe a dúvida em 1 frase curta.
   - "clarification" explica o que o formulário quer saber com palavras do dia a dia.
   - "suggestedReplies" traz 2 ou 3 respostas-exemplo curtas e realistas que o cuidador pode tocar para preencher aquele campo (para single_choice, use apenas labels das opções existentes).`;

function isFieldAnswered(val: SmartFormAnswerValue | undefined): boolean {
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  return true;
}

function summarizeFieldForPrompt(field: SmartFormField, sectionTitle: string, schema: SmartFormSchema) {
  const group = field.scaleGroupId
    ? schema.scaleGroups?.find((g) => g.id === field.scaleGroupId)
    : undefined;
  const options = group
    ? group.options.map((o) => ({ value: o.value, label: o.plainLabel }))
    : field.options?.map((o) => ({ value: o.value, label: o.label }));

  return {
    id: field.id,
    section: sectionTitle,
    label: field.plainQuestion ?? field.label,
    type: field.type,
    ...(field.widget ? { widget: field.widget } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(field.example ? { example: field.example } : {}),
  };
}

export function buildConversationUserMessage(
  schema: SmartFormSchema,
  currentAnswers: Record<string, SmartFormAnswerValue>,
  input: ConversationTurnInput,
): string {
  const all = flattenFields(schema);
  const currentEntry = input.currentFieldId
    ? all.find(({ field }) => field.id === input.currentFieldId)
    : undefined;

  const lang = input.locale === 'en-US' ? 'en-US' : 'pt-BR';
  const child = input.childName?.trim() || (lang === 'en-US' ? 'the child' : 'a criança');

  if (input.mode === 'explain') {
    const target = currentEntry ?? all.find(({ field }) => !isFieldAnswered(currentAnswers[field.id])) ?? all[0];
    return JSON.stringify({
      mode: 'explain',
      locale: lang,
      childName: child,
      field: target ? summarizeFieldForPrompt(target.field, target.sectionTitle, schema) : null,
      userQuestion: input.message?.trim() || null,
    });
  }

  // Prioritize current field + unanswered fields (up to MAX_CONTEXT_FIELDS)
  const pending = all.filter(
    ({ field }) => field.type !== 'signature' && !isFieldAnswered(currentAnswers[field.id]),
  );
  const ordered = currentEntry
    ? [currentEntry, ...pending.filter(({ field }) => field.id !== currentEntry.field.id)]
    : pending;
  const candidateFields = ordered
    .slice(0, MAX_CONTEXT_FIELDS)
    .map(({ field, sectionTitle }) => summarizeFieldForPrompt(field, sectionTitle, schema));

  return JSON.stringify({
    mode: 'extract',
    locale: lang,
    childName: child,
    currentFieldId: input.currentFieldId ?? candidateFields[0]?.id ?? null,
    caregiverMessage: input.message?.trim() ?? '',
    fields: candidateFields,
  });
}

const rawConversationSchema = z.object({
  empathyReply: z.string().trim().max(400).optional(),
  extracted: z
    .array(
      z.object({
        fieldId: z.string().trim().min(1).max(120),
        value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
        displayLabel: z.string().trim().max(240).optional(),
      }),
    )
    .max(MAX_CONTEXT_FIELDS)
    .optional(),
  clarification: z.string().trim().max(600).nullable().optional(),
  suggestedReplies: z.array(z.string().trim().min(1).max(160)).max(4).optional(),
});

function coerceValueForField(
  field: SmartFormField,
  rawValue: string | number | boolean | string[] | null,
  schema: SmartFormSchema,
): SmartFormAnswerValue | undefined {
  if (rawValue === null || rawValue === undefined) return undefined;

  const group = field.scaleGroupId
    ? schema.scaleGroups?.find((g) => g.id === field.scaleGroupId)
    : undefined;
  const allowedOptions = group?.options.map((o) => o.value) ?? field.options?.map((o) => o.value) ?? [];

  switch (field.type) {
    case 'boolean': {
      if (typeof rawValue === 'boolean') return rawValue;
      if (typeof rawValue === 'string') {
        const lower = rawValue.trim().toLowerCase();
        if (['true', 'sim', 'yes', '1'].includes(lower)) return true;
        if (['false', 'nao', 'não', 'no', '0'].includes(lower)) return false;
      }
      return undefined;
    }
    case 'scale': {
      const n = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      if (!Number.isFinite(n)) return undefined;
      return n;
    }
    case 'single_choice': {
      const str = String(rawValue).trim();
      if (!str) return undefined;
      if (allowedOptions.length === 0) return str;
      const exact = allowedOptions.find((v) => v === str);
      if (exact) return exact;
      const ci = allowedOptions.find((v) => v.toLowerCase() === str.toLowerCase());
      return ci;
    }
    case 'multi_choice': {
      const arr = Array.isArray(rawValue) ? rawValue : [String(rawValue)];
      const cleaned = arr
        .map((v) => v.trim())
        .filter(Boolean)
        .map((v) => {
          if (allowedOptions.length === 0) return v;
          return allowedOptions.find((opt) => opt === v || opt.toLowerCase() === v.toLowerCase());
        })
        .filter((v): v is string => Boolean(v));
      return cleaned.length > 0 ? [...new Set(cleaned)] : undefined;
    }
    case 'signature':
      return undefined;
    default: {
      const str = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue).trim();
      return str.length > 0 ? str.slice(0, 2000) : undefined;
    }
  }
}

export function validateConversationTurnOutput(
  raw: unknown,
  schema: SmartFormSchema,
  locale: 'pt-BR' | 'en-US' = 'pt-BR',
): ConversationTurnResult {
  const parsed = rawConversationSchema.safeParse(raw);
  const fallbackReply =
    locale === 'en-US'
      ? 'Got it — thank you for sharing that.'
      : 'Entendi — obrigado por me contar isso.';

  if (!parsed.success) {
    return {
      empathyReply: fallbackReply,
      extracted: [],
      clarification: null,
      suggestedReplies: [],
    };
  }

  const fieldMap = new Map<string, SmartFormField>();
  for (const { field } of flattenFields(schema)) {
    fieldMap.set(field.id, field);
  }

  const seen = new Set<string>();
  const extracted: ExtractedFieldAnswer[] = [];
  for (const item of parsed.data.extracted ?? []) {
    if (seen.has(item.fieldId)) continue;
    const field = fieldMap.get(item.fieldId);
    if (!field) continue;
    const coerced = coerceValueForField(field, item.value, schema);
    if (coerced === undefined) continue;
    seen.add(item.fieldId);

    const fallbackDisplay =
      typeof coerced === 'boolean'
        ? coerced
          ? locale === 'en-US' ? 'Yes' : 'Sim'
          : locale === 'en-US' ? 'No' : 'Não'
        : Array.isArray(coerced)
          ? coerced.join(', ')
          : String(coerced);

    extracted.push({
      fieldId: field.id,
      fieldLabel: field.plainQuestion ?? field.label,
      value: coerced,
      displayLabel: item.displayLabel || fallbackDisplay,
    });
  }

  return {
    empathyReply: parsed.data.empathyReply || fallbackReply,
    extracted,
    clarification: parsed.data.clarification ?? null,
    suggestedReplies: parsed.data.suggestedReplies ?? [],
  };
}
