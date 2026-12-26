import { Entity } from './Entity';

export const SMART_FORM_TEMPLATE_STATUSES = ['uploading', 'parsing', 'ready', 'failed'] as const;
export type SmartFormTemplateStatus = (typeof SMART_FORM_TEMPLATE_STATUSES)[number];

export const SMART_FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'single_choice',
  'multi_choice',
  'boolean',
  'scale',
  'date',
  'signature',
] as const;
export type SmartFormFieldType = (typeof SMART_FORM_FIELD_TYPES)[number];

export const VELA_PREFILL_KEYS = [
  'child.name',
  'child.birthDate',
  'child.age',
  'child.notes',
  'medical.medications',
  'medical.comorbidities',
  'education.schoolName',
  'education.planType',
  'therapy.therapists',
  'sensory.highlights',
  'learnings.summary',
  'form.today',
  'assessment.item',
  /** Copied from the last time a similar form was filled. */
  'form.previous',
  /** Answered by someone else through a part link. */
  'form.helper',
] as const;
export type VelaPrefillKey = (typeof VELA_PREFILL_KEYS)[number];

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SmartFormFieldOption {
  value: string;
  label: string;
  box?: NormalizedBox;
}

export interface SmartFormFieldTarget {
  page: number;
  box: NormalizedBox;
}

export interface SmartFormFieldCondition {
  /** Field id on the form whose answer controls whether this follow-up applies. */
  fieldId: string;
  /** Single trigger value (e.g. "Sim" or true). */
  equals?: string | boolean;
  /** Multiple trigger values (any match). */
  in?: string[];
  /** Negated trigger value. */
  notEquals?: string | boolean;
}

export interface SmartFormField {
  id: string;
  label: string;
  originalLabel?: string;
  helperHint?: string | null;
  type: SmartFormFieldType;
  options?: SmartFormFieldOption[];
  required?: boolean;
  velaPrefillKey?: VelaPrefillKey | null;
  acroformFieldName?: string | null;
  target?: SmartFormFieldTarget | null;
  /** Optional skip/branch rule extracted from paper (UI never hides on doubt). */
  dependsOn?: SmartFormFieldCondition | null;
  // ── Form compiler output (optional; absent on templates parsed before it) ──
  /** Short plain-language question (low-literacy friendly). May contain the {crianca} token. */
  plainQuestion?: string | null;
  /** Concrete everyday example that makes the question easy to picture. */
  example?: string | null;
  /** Who should answer: caregiver (default), the professional, or office-only boxes. */
  audience?: SmartFormFieldAudience;
  /** Value Vela can fill on its own. */
  autoValue?: 'today' | null;
  /** Fields sharing the same answer scale (e.g. a 5-point frequency grid). */
  scaleGroupId?: string | null;
  /** Item of a standardized instrument Vela already stores answers for. */
  instrumentRef?: SmartFormInstrumentRef | null;
  /** Input control the app should show for this question (chosen by the compiler, checked against field.type). */
  widget?: SmartFormFieldWidget | null;
  /** Unit shown next to a 'number' widget, e.g. "horas" or "vezes". */
  widgetUnit?: string | null;
}

/**
 * Closed catalog of input controls the compiler may pick for a field. Each one
 * is only kept when it fits the field's type (see applyCompileChunk).
 */
export const SMART_FORM_FIELD_WIDGETS = [
  'chips',
  'tide',
  'time',
  'number',
  'yesno',
  'date',
  'longtext',
] as const;
export type SmartFormFieldWidget = (typeof SMART_FORM_FIELD_WIDGETS)[number];
export const SMART_FORM_WIDGET_UNIT_MAX_LENGTH = 20;

export const SMART_FORM_FIELD_AUDIENCES = ['caregiver', 'professional', 'office'] as const;
export type SmartFormFieldAudience = (typeof SMART_FORM_FIELD_AUDIENCES)[number];

export const KNOWN_INSTRUMENT_IDS = ['atec'] as const;
export type KnownInstrumentId = (typeof KNOWN_INSTRUMENT_IDS)[number];

/**
 * Narrows a stored instrument id to one Vela still supports. Templates saved
 * before a licensed instrument was removed may still carry its id; those read
 * as "no known instrument" instead of failing.
 */
export function toKnownInstrumentId(value: unknown): KnownInstrumentId | null {
  return (KNOWN_INSTRUMENT_IDS as readonly unknown[]).includes(value) ? (value as KnownInstrumentId) : null;
}

export interface SmartFormInstrumentRef {
  instrumentId: KnownInstrumentId;
  /** 1-based item number as printed on the paper form (ATEC: 1..77 across subscales). */
  itemNumber: number;
}

export interface SmartFormScaleGroupOption {
  value: string;
  /** Plain-language label, e.g. "Quase todo dia". */
  plainLabel: string;
  /** Optional rule of thumb, e.g. "9 em cada 10 vezes". */
  hint?: string | null;
  /** Visual intensity 1..5 (how often / how much); null for "não se aplica"-style options. */
  level?: number | null;
}

export interface SmartFormScaleGroup {
  id: string;
  /** One or two sentences explaining how to answer this block of questions. */
  intro?: string | null;
  options: SmartFormScaleGroupOption[];
}

export interface SmartFormCompileState {
  status: 'pending' | 'done' | 'failed';
  /** Number of fields (in reading order) already compiled. */
  cursor: number;
  total: number;
  version: number;
  /** Fields per compile call; halved when a reply is cut, so nothing is dropped. */
  chunkSize?: number;
  /** Consecutive failed compile calls (outage, timeout) before giving up. */
  failures?: number;
}

/**
 * A page whose extraction is still running across polls: the model's reply
 * was cut (dense page) or the call failed. Cleared once the page is complete.
 */
export interface SmartFormExtractProgress {
  /** 0-based page index being read. */
  page: number;
  /** Follow-up calls made for this page after cut replies. */
  continuations: number;
  /** Printed labels already extracted from this page, so a follow-up skips them. */
  labels: string[];
  /** Consecutive failed calls for this page. */
  failures: number;
}

export interface SmartFormSection {
  id: string;
  title: string;
  description?: string | null;
  pageStart?: number;
  fields: SmartFormField[];
  /** Compiler output: what the conversational guide says around this block. */
  guide?: SmartFormSectionGuide | null;
}

/**
 * Lines the guide says around a block of questions. Reactions describe what
 * the caregiver marked without judging it (no "good/bad", no diagnosis).
 */
export interface SmartFormSectionGuide {
  /** Opens the block, e.g. "Agora algumas perguntas sobre barulhos." */
  intro?: string | null;
  /** Said when most answers in the block sit at the frequent/intense end. */
  reactionHigh?: string | null;
  /** Said when most answers sit at the rare/mild end. */
  reactionLow?: string | null;
}

export interface AcroformFieldDescriptor {
  name: string;
  type: string;
  page?: number;
  rect?: NormalizedBox;
  options?: string[];
}

export type SmartFormSourceOrigin = 'pdf' | 'photo';

export interface SmartFormPageFailure {
  /** 1-based page number whose automatic reading failed or stayed truncated. */
  page: number;
  reason: 'parse_error' | 'truncated' | 'unreadable';
}

export interface SmartFormStageTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
}

export interface SmartFormUsageSummary {
  extractModelId?: string;
  compileModelId?: string;
  extractCalls: number;
  compileCalls: number;
  extractTokens: SmartFormStageTokens;
  compileTokens: SmartFormStageTokens;
  estimatedCostUsd: number;
  pageLatenciesMs: number[];
  truncatedCalls: number;
}

export interface SmartFormSchema {
  formTitle?: string;
  language?: 'pt-BR' | 'en-US';
  category?: string;
  sections: SmartFormSection[];
  acroformFields?: AcroformFieldDescriptor[];
  scaleGroups?: SmartFormScaleGroup[];
  compile?: SmartFormCompileState;
  extractProgress?: SmartFormExtractProgress;
  /** Set when the compiler recognizes a standardized instrument Vela knows. */
  knownInstrument?: KnownInstrumentId | null;
  /** Original upload medium, preserved even when multiple photos are bundled as PDF. */
  sourceOrigin?: SmartFormSourceOrigin;
  /** 1-based pages that failed extraction or remained cut short and require manual review. */
  failedPages?: SmartFormPageFailure[];
  /** 1-based queue of failed pages currently scheduled for targeted re-reading. */
  retryPages?: number[];
  /** Accumulated Bedrock token/cost/latency metrics for this template. */
  usageSummary?: SmartFormUsageSummary;
}

export interface SmartFormTemplateProps {
  id: string;
  userId: string;
  title: string;
  sourceFilename: string;
  sourceMime: string;
  sourceS3Key: string;
  pageCount: number;
  pageS3Keys: string[];
  parsedPagesCount: number;
  parsingStartedAt: Date | null;
  schemaJson: SmartFormSchema | null;
  hasAcroform: boolean;
  status: SmartFormTemplateStatus;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class SmartFormTemplate extends Entity<
  SmartFormTemplateProps,
  'sourceS3Key' | 'pageS3Keys'
> {
  protected hiddenFields() {
    return ['sourceS3Key', 'pageS3Keys'] as const;
  }

  /** Never expose internal Bedrock token/cost telemetry (`usageSummary`) over the API. */
  override toJSON() {
    const json = super.toJSON();
    if (json.schemaJson && 'usageSummary' in json.schemaJson) {
      const { usageSummary: _internal, ...publicSchema } = json.schemaJson;
      void _internal;
      return { ...json, schemaJson: publicSchema };
    }
    return json;
  }

  getId(): string { return this.props.id; }
  getUserId(): string { return this.props.userId; }
  getTitle(): string { return this.props.title; }
  getSourceFilename(): string { return this.props.sourceFilename; }
  getSourceMime(): string { return this.props.sourceMime; }
  getSourceS3Key(): string { return this.props.sourceS3Key; }
  getPageCount(): number { return this.props.pageCount; }
  getPageS3Keys(): string[] { return this.props.pageS3Keys; }
  getParsedPagesCount(): number { return this.props.parsedPagesCount; }
  getParsingStartedAt(): Date | null { return this.props.parsingStartedAt; }
  getSchemaJson(): SmartFormSchema | null { return this.props.schemaJson; }
  getHasAcroform(): boolean { return this.props.hasAcroform; }
  getStatus(): SmartFormTemplateStatus { return this.props.status; }
  getErrorMessage(): string | null { return this.props.errorMessage; }
  getCreatedAt(): Date { return this.props.createdAt; }
  getUpdatedAt(): Date { return this.props.updatedAt; }
}
