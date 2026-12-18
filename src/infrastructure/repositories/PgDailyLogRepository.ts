import pool from '../database/connection';
import { DailyLog, DailyLogProps, DailyLogSummary, LogData, LogType } from '../../domain/entities/DailyLog';
import {
  DailyLogRepository,
  DailyLogCreateInput,
  DailyLogUpdateInput,
  DailyLogFilters,
} from '../../domain/repositories/DailyLogRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';
import { ConflictError } from '../utils/errors/CustomErrors';

const TABLE = defineTable({
  table: 'daily_logs',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    childId: col.immutable('child_id', read.text),
    logType: col.required('log_type', read.raw<LogType>()),
    occurredAt: col.required('occurred_at', read.timestamp),
    data: col.required('data', read.raw<LogData>(), {
      write: (value) => JSON.stringify(value),
      cast: '::jsonb',
    }),
    notes: col.nullable('notes', read.textOrNull),
    clientRequestId: col.immutable('client_request_id', read.textOrNull),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<DailyLogProps>,
  filters: {
    childId: ['child_id'],
    logType: ['log_type'],
    from: ['occurred_at', '>='],
    to: ['occurred_at', '<='],
  },
});

/** A projeção da listagem: as colunas do SELECT e a leitura da linha saem daqui. */
// `data` vai junto: a lista mostra o que foi registrado (humor, sono) e o
// resumo do mês soma os valores.
const SUMMARY = ['id', 'childId', 'logType', 'occurredAt', 'data', 'notes', 'createdAt'] as const;

/** A repeated (owner, key) becomes a no-op: `RETURNING` then yields no row. */
export function onKeyConflictDoNothing(insertSql: string): string {
  const out = insertSql.replace(
    /RETURNING \*\s*$/,
    'ON CONFLICT (user_id, client_request_id) WHERE client_request_id IS NOT NULL DO NOTHING\n       RETURNING *',
  );
  if (!out.includes('ON CONFLICT')) throw new Error('daily_logs insert has an unexpected shape');
  return out;
}

export class PgDailyLogRepository implements DailyLogRepository {
  private toEntity(row: Record<string, unknown>): DailyLog {
    return new DailyLog(TABLE.mapRow(row));
  }

  async save(input: DailyLogCreateInput): Promise<DailyLog> {
    const { sql, params } = TABLE.insert(input);
    if (!input.clientRequestId) {
      const result = await pool.query(sql, params);
      return this.toEntity(result.rows[0]);
    }
    const inserted = await pool.query(onKeyConflictDoNothing(sql), params);
    if (inserted.rows.length > 0) return this.toEntity(inserted.rows[0]);
    // Same key already used by this owner: a resend, but only if it was for
    // THIS child. The same key on another child is a client bug or a collision,
    // not a retry, so it is a conflict rather than another child's row.
    const existing = await pool.query(
      `SELECT * FROM daily_logs WHERE user_id = $1 AND client_request_id = $2 AND child_id = $3`,
      [input.userId, input.clientRequestId, input.childId],
    );
    if (existing.rows.length === 0) {
      throw new ConflictError('Chave de requisição já usada por outro registro', 'daily_log');
    }
    return this.toEntity(existing.rows[0]);
  }

  async findById(id: string, userId: string): Promise<DailyLog | null> {
    const { sql, params } = TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async findAllByUser(
    userId: string,
    filters: DailyLogFilters
  ): Promise<{ data: DailyLogSummary[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(1000, Math.max(1, filters.limit ?? 20));
    const offset = (page - 1) * limit;

    const { where, params } = TABLE.listWhere(userId, filters);

    // Fetch rows and total count in a single round-trip via window function.
    // Only fall back to COUNT(*) when a page past the end returns 0 rows.
    const dataParams = [...params, limit, offset];
    const dataResult = await pool.query(
      `SELECT ${TABLE.columnsOf(SUMMARY)}, COUNT(*) OVER()::int AS __total_count
       FROM daily_logs
       WHERE ${where}
       ORDER BY occurred_at DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    let total: number;
    if (dataResult.rows.length > 0) {
      total = Number(dataResult.rows[0].__total_count);
    } else if (offset === 0) {
      total = 0;
    } else {
      const countResult = await pool.query(
        `SELECT COUNT(*) FROM daily_logs WHERE ${where}`,
        params
      );
      total = Number(countResult.rows[0].count);
    }

    return {
      data: dataResult.rows.map((row) => TABLE.pick(row, SUMMARY) satisfies DailyLogSummary),
      total,
      page,
      limit,
    };
  }

  async update(
    id: string,
    userId: string,
    input: DailyLogUpdateInput
  ): Promise<DailyLog | null> {
    const statement = TABLE.update(id, userId, input);
    if (!statement) return this.findById(id, userId);
    const result = await pool.query(statement.sql, statement.params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const { sql, params } = TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
  }
}
