import {
  SmartFormSchema,
  SmartFormTemplate,
  SmartFormTemplateStatus,
} from '../entities/SmartFormTemplate';
import {
  SmartFormAnswerValue,
  SmartFormLayoutOverride,
  SmartFormPrefillEntry,
  SmartFormSubmission,
  SmartFormSubmissionStatus,
} from '../entities/SmartFormSubmission';

export interface SmartFormTemplateCreateInput {
  id: string;
  userId: string;
  title: string;
  sourceFilename: string;
  sourceMime: string;
  sourceS3Key: string;
  pageCount: number;
  pageS3Keys: string[];
  parsedPagesCount?: number;
  parsingStartedAt?: Date | null;
  schemaJson?: SmartFormSchema | null;
  hasAcroform?: boolean;
  status?: SmartFormTemplateStatus;
  errorMessage?: string | null;
}

export interface SmartFormTemplateUpdateInput {
  title?: string;
  parsedPagesCount?: number;
  parsingStartedAt?: Date | null;
  schemaJson?: SmartFormSchema | null;
  hasAcroform?: boolean;
  status?: SmartFormTemplateStatus;
  errorMessage?: string | null;
}

export interface SmartFormSubmissionCreateInput {
  id: string;
  templateId: string;
  childId: string;
  userId: string;
  authorUserId?: string | null;
  title: string;
  answersJson?: Record<string, SmartFormAnswerValue>;
  prefillMetaJson?: Record<string, SmartFormPrefillEntry>;
  layoutOverridesJson?: Record<string, SmartFormLayoutOverride>;
  currentStep?: number;
  status?: SmartFormSubmissionStatus;
  completedAt?: Date | null;
}

export interface SmartFormSubmissionUpdateInput {
  title?: string;
  answersJson?: Record<string, SmartFormAnswerValue>;
  prefillMetaJson?: Record<string, SmartFormPrefillEntry>;
  layoutOverridesJson?: Record<string, SmartFormLayoutOverride>;
  currentStep?: number;
  status?: SmartFormSubmissionStatus;
  completedAt?: Date | null;
}

export interface SmartFormSubmissionFilters {
  childId?: string;
  templateId?: string;
  status?: SmartFormSubmissionStatus;
}

export interface SmartFormRepository {
  // Templates (strictly owner user-scoped)
  saveTemplate(input: SmartFormTemplateCreateInput): Promise<SmartFormTemplate>;
  findTemplateById(id: string, userId: string): Promise<SmartFormTemplate | null>;
  findTemplateByIdAnyOwner(id: string): Promise<SmartFormTemplate | null>;
  findTemplatesByUser(userId: string): Promise<SmartFormTemplate[]>;
  updateTemplate(
    id: string,
    userId: string,
    input: SmartFormTemplateUpdateInput,
  ): Promise<SmartFormTemplate | null>;
  claimParsingBatch(id: string, userId: string): Promise<SmartFormTemplate | null>;
  finishParsingBatch(
    id: string,
    input: {
      parsedPagesCount: number;
      schemaJson: SmartFormSchema;
      status: SmartFormTemplateStatus;
      errorMessage?: string | null;
      /** The claim this batch holds; the write is skipped once it is stale. */
      claimedAt: Date | null;
    },
  ): Promise<SmartFormTemplate | null>;
  failTemplateParsing(id: string, errorMessage: string, claimedAt: Date | null): Promise<SmartFormTemplate | null>;
  getDailyPagesRead(userId: string, usageDay: string): Promise<number>;
  incrementDailyPagesRead(userId: string, usageDay: string, pages: number): Promise<number>;
  deleteTemplate(id: string, userId: string): Promise<boolean>;

  // Submissions (child-scoped via defineTable + queryUtils)
  save(input: SmartFormSubmissionCreateInput): Promise<SmartFormSubmission>;
  findById(id: string, userId: string): Promise<SmartFormSubmission | null>;
  findAllByUser(userId: string, filters?: SmartFormSubmissionFilters): Promise<SmartFormSubmission[]>;
  update(
    id: string,
    userId: string,
    input: SmartFormSubmissionUpdateInput,
  ): Promise<SmartFormSubmission | null>;
  delete(id: string, userId: string): Promise<boolean>;
}
