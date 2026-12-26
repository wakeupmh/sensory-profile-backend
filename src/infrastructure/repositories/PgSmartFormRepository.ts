import pool from '../database/connection';
import {
  SmartFormSchema,
  SmartFormTemplate,
  SmartFormTemplateStatus,
} from '../../domain/entities/SmartFormTemplate';
import {
  SmartFormAnswerValue,
  SmartFormLayoutOverride,
  SmartFormPrefillEntry,
  SmartFormSubmission,
  SmartFormSubmissionProps,
  SmartFormSubmissionStatus,
} from '../../domain/entities/SmartFormSubmission';
import {
  SmartFormRepository,
  SmartFormSubmissionCreateInput,
  SmartFormSubmissionFilters,
  SmartFormSubmissionUpdateInput,
  SmartFormTemplateCreateInput,
  SmartFormTemplateUpdateInput,
} from '../../domain/repositories/SmartFormRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';
import { PgSmartFormTemplateRepository } from './PgSmartFormTemplateRepository';

const SUBMISSION_TABLE = defineTable({
  table: 'smart_form_submissions',
  columns: {
    id: col.immutable('id', read.text),
    templateId: col.immutable('template_id', read.text),
    childId: col.immutable('child_id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    title: col.required('title', read.text),
    answersJson: col.required(
      'answers_json',
      read.raw<Record<string, SmartFormAnswerValue>>(),
      {
        write: (value) => JSON.stringify(value),
        cast: '::jsonb',
        insertDefault: {},
      },
    ),
    prefillMetaJson: col.required(
      'prefill_meta_json',
      read.raw<Record<string, SmartFormPrefillEntry>>(),
      {
        write: (value) => JSON.stringify(value),
        cast: '::jsonb',
        insertDefault: {},
      },
    ),
    layoutOverridesJson: col.required(
      'layout_overrides_json',
      read.raw<Record<string, SmartFormLayoutOverride>>(),
      {
        write: (value) => JSON.stringify(value),
        cast: '::jsonb',
        insertDefault: {},
      },
    ),
    currentStep: col.required('current_step', read.number, { insertDefault: 0 }),
    status: col.required('status', read.raw<SmartFormSubmissionStatus>(), {
      insertDefault: 'draft',
    }),
    completedAt: col.nullable('completed_at', read.timestampOrNull),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<SmartFormSubmissionProps>,
  filters: {
    childId: ['child_id'],
    templateId: ['template_id'],
    status: ['status'],
  },
});

export class PgSmartFormRepository implements SmartFormRepository {
  private readonly templateRepo = new PgSmartFormTemplateRepository();

  private toSubmission(row: Record<string, unknown>): SmartFormSubmission {
    return new SmartFormSubmission(SUBMISSION_TABLE.mapRow(row));
  }

  saveTemplate(input: SmartFormTemplateCreateInput): Promise<SmartFormTemplate> {
    return this.templateRepo.saveTemplate(input);
  }

  findTemplateById(id: string, userId: string): Promise<SmartFormTemplate | null> {
    return this.templateRepo.findTemplateById(id, userId);
  }

  findTemplateByIdAnyOwner(id: string): Promise<SmartFormTemplate | null> {
    return this.templateRepo.findTemplateByIdAnyOwner(id);
  }

  findTemplatesByUser(userId: string): Promise<SmartFormTemplate[]> {
    return this.templateRepo.findTemplatesByUser(userId);
  }

  updateTemplate(
    id: string,
    userId: string,
    input: SmartFormTemplateUpdateInput,
  ): Promise<SmartFormTemplate | null> {
    return this.templateRepo.updateTemplate(id, userId, input);
  }

  claimParsingBatch(id: string, userId: string): Promise<SmartFormTemplate | null> {
    return this.templateRepo.claimParsingBatch(id, userId);
  }

  finishParsingBatch(
    id: string,
    input: {
      parsedPagesCount: number;
      schemaJson: SmartFormSchema;
      status: SmartFormTemplateStatus;
      errorMessage?: string | null;
      claimedAt: Date | null;
    },
  ): Promise<SmartFormTemplate | null> {
    return this.templateRepo.finishParsingBatch(id, input);
  }

  failTemplateParsing(id: string, errorMessage: string, claimedAt: Date | null): Promise<SmartFormTemplate | null> {
    return this.templateRepo.failTemplateParsing(id, errorMessage, claimedAt);
  }

  getDailyPagesRead(userId: string, usageDay: string): Promise<number> {
    return this.templateRepo.getDailyPagesRead(userId, usageDay);
  }

  incrementDailyPagesRead(userId: string, usageDay: string, pages: number): Promise<number> {
    return this.templateRepo.incrementDailyPagesRead(userId, usageDay, pages);
  }

  deleteTemplate(id: string, userId: string): Promise<boolean> {
    return this.templateRepo.deleteTemplate(id, userId);
  }

  async save(input: SmartFormSubmissionCreateInput): Promise<SmartFormSubmission> {
    const { sql, params } = SUBMISSION_TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toSubmission(result.rows[0]);
  }

  async findById(id: string, userId: string): Promise<SmartFormSubmission | null> {
    const { sql, params } = SUBMISSION_TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toSubmission(result.rows[0]);
  }

  async findAllByUser(
    userId: string,
    filters: SmartFormSubmissionFilters = {},
  ): Promise<SmartFormSubmission[]> {
    const { where, params } = SUBMISSION_TABLE.listWhere(userId, filters);
    const result = await pool.query(
      `SELECT * FROM smart_form_submissions WHERE ${where} ORDER BY updated_at DESC`,
      params,
    );
    return result.rows.map((row) => this.toSubmission(row));
  }

  async update(
    id: string,
    userId: string,
    input: SmartFormSubmissionUpdateInput,
  ): Promise<SmartFormSubmission | null> {
    const statement = SUBMISSION_TABLE.update(id, userId, input);
    if (!statement) return this.findById(id, userId);
    const result = await pool.query(statement.sql, statement.params);
    return result.rows.length === 0 ? null : this.toSubmission(result.rows[0]);
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const { sql, params } = SUBMISSION_TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
  }
}
