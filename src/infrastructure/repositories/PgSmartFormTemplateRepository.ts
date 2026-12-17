import pool from '../database/connection';
import {
  SmartFormSchema,
  SmartFormTemplate,
  SmartFormTemplateProps,
  SmartFormTemplateStatus,
} from '../../domain/entities/SmartFormTemplate';
import {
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

/**
 * A batch writes only while it still holds the claim it was given. A re-parse
 * (which clears the claim) or a takeover after the claim timed out (which
 * stamps a new one) makes a slow, stale batch's write a no-op instead of
 * overwriting the newer run. Compared within 1ms: JS dates drop microseconds.
 */
const STILL_CLAIMED = (param: string): string =>
  `status = 'parsing'
         AND parsing_started_at IS NOT NULL
         AND ${param}::timestamptz IS NOT NULL
         AND abs(extract(epoch FROM parsing_started_at - ${param}::timestamptz)) < 0.001`;

export class PgSmartFormTemplateRepository {
  private toTemplate(row: Record<string, unknown>): SmartFormTemplate {
    return new SmartFormTemplate(TEMPLATE_TABLE.mapRow(row));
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

  async claimParsingBatch(id: string, userId: string): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET parsing_started_at = NOW()
       WHERE id = $1
         AND user_id = $2
         AND status = 'parsing'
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
      claimedAt: Date | null;
    },
  ): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET parsed_pages_count = $2,
           schema_json = $3::jsonb,
           status = $4,
           error_message = $5,
           parsing_started_at = NULL
       WHERE id = $1 AND ${STILL_CLAIMED('$6')}
       RETURNING *`,
      [
        id,
        input.parsedPagesCount,
        JSON.stringify(input.schemaJson),
        input.status,
        input.errorMessage ?? null,
        input.claimedAt,
      ],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async failTemplateParsing(
    id: string,
    errorMessage: string,
    claimedAt: Date | null,
  ): Promise<SmartFormTemplate | null> {
    const result = await pool.query(
      `UPDATE smart_form_templates
       SET status = 'failed',
           error_message = $2,
           parsing_started_at = NULL
       WHERE id = $1 AND ${STILL_CLAIMED('$3')}
       RETURNING *`,
      [id, errorMessage, claimedAt],
    );
    return result.rows.length === 0 ? null : this.toTemplate(result.rows[0]);
  }

  async deleteTemplate(id: string, userId: string): Promise<boolean> {
    const { sql, params } = TEMPLATE_TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
  }
}
