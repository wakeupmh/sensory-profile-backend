import pool from '../database/connection';
import {
  SmartFormSchema,
  SmartFormTemplate,
  SmartFormTemplateProps,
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

const PARSING_CLAIM_TIMEOUT = '2 minutes';

const TEMPLATE_TABLE = defineTable({
  table: 'smart_form_templates',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    title: col.required('title', read.text),
    sourceFilename: col.immutable('source_filename', read.text),
    sourceMime: col.immutable('source_mime', read.text),
    sourceS3Key: col.immutable('source_s3_key', read.text),
    pageCount: col.immutable('page_count', read.number, { insertDefault: 1 }),
    pageS3Keys: col.immutable('page_s3_keys', read.raw<string[]>(), {
      write: (value) => JSON.stringify(value),
      cast: '::jsonb',
      insertDefault: [],
    }),
    parsedPagesCount: col.required('parsed_pages_count', read.number, { insertDefault: 0 }),
    parsingStartedAt: col.nullable('parsing_started_at', read.timestampOrNull),
    schemaJson: col.nullable('schema_json', read.rawOrNull<SmartFormSchema>(), {
      write: (value) => JSON.stringify(value),
      cast: '::jsonb',
    }),
    hasAcroform: col.required('has_acroform', read.boolean, { insertDefault: false }),
    status: col.required('status', read.raw<SmartFormTemplateStatus>(), {
      insertDefault: 'uploading',
    }),
    errorMessage: col.nullable('error_message', read.textOrNull),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<SmartFormTemplateProps>,
});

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
  private toTemplate(row: Record<string, unknown>): SmartFormTemplate {
    return new SmartFormTemplate(TEMPLATE_TABLE.mapRow(row));
  }

  private toSubmission(row: Record<string, unknown>): SmartFormSubmission {
    return new SmartFormSubmission(SUBMISSION_TABLE.mapRow(row));
  }

  async saveTemplate(input: SmartFormTemplateCreateInput): Promise<SmartFormTemplate> {
    const { sql, params } = TEMPLATE_TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toTemplate(result.rows[0]);
  }

  async findTemplateById(id: string, userId: string): Promise<SmartFormTemplate | null> {
    const { sql, params } = TEMPLATE_TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async findTemplateByIdAnyOwner(id: string): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `SELECT * FROM smart_form_templates WHERE id = $1`,
      [id],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async findTemplatesByUser(userId: string): Promise<SmartFormTemplate[]> {
    const result = await pool.query(
      `SELECT * FROM smart_form_templates WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return result.rows.map((row) => this.toTemplate(row));
  }

  async updateTemplate(
    id: string,
    userId: string,
    input: SmartFormTemplateUpdateInput,
  ): Promise<SmartFormTemplate | null> {
    const statement = TEMPLATE_TABLE.update(id, userId, input);
    if (!statement) return this.findTemplateById(id, userId);
    const result = await pool.query(statement.sql, statement.params);
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  /**
   * Atomically claims the next parsing batch for a template so concurrent
   * poll requests never trigger duplicate Bedrock extractions.
   */
  async claimParsingBatch(id: string, userId: string): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET parsing_started_at = NOW()
       WHERE id = $1
         AND user_id = $2
         AND status = 'parsing'
         AND parsed_pages_count < page_count
         AND (parsing_started_at IS NULL
              OR parsing_started_at < NOW() - INTERVAL '${PARSING_CLAIM_TIMEOUT}')
       RETURNING *`,
      [id, userId],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async finishParsingBatch(
    id: string,
    input: {
      parsedPagesCount: number;
      schemaJson: SmartFormSchema;
      status: SmartFormTemplateStatus;
      errorMessage?: string | null;
    },
  ): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET parsed_pages_count = $2,
           schema_json = $3::jsonb,
           status = $4,
           error_message = $5,
           parsing_started_at = NULL
       WHERE id = $1
       RETURNING *`,
      [
        id,
        input.parsedPagesCount,
        JSON.stringify(input.schemaJson),
        input.status,
        input.errorMessage ?? null,
      ],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async failTemplateParsing(id: string, errorMessage: string): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET status = 'failed',
           error_message = $2,
           parsing_started_at = NULL
       WHERE id = $1
       RETURNING *`,
      [id, errorMessage],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async deleteTemplate(id: string, userId: string): Promise<boolean> {
    const { sql, params } = TEMPLATE_TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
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
