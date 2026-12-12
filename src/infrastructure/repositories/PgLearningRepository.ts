import pool from '../database/connection';
import {
  Learning,
  LearningCategory,
  LearningOutcome,
  LearningProps,
  LearningSourceType,
  LearningStatus,
} from '../../domain/entities/Learning';
import {
  LearningCreateInput,
  LearningFilters,
  LearningRepository,
  LearningUpdateInput,
  PaginatedLearnings,
} from '../../domain/repositories/LearningRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';
import { scopedById, scopedWriteById } from './queryUtils';

const TABLE = defineTable({
  table: 'learnings',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    childId: col.immutable('child_id', read.text),
    category: col.required('category', read.raw<LearningCategory>()),
    outcome: col.required('outcome', read.raw<LearningOutcome>(), { insertDefault: 'effective' }),
    status: col.required('status', read.raw<LearningStatus>(), { insertDefault: 'active' }),
    sourceType: col.required('source_type', read.raw<LearningSourceType>(), { insertDefault: 'manual' }),
    sourceId: col.nullable('source_id', read.textOrNull),
    title: col.required('title', read.text),
    summary: col.required('summary', read.text),
    context: col.nullable('context', read.textOrNull),
    actionTaken: col.nullable('action_taken', read.textOrNull),
    tags: col.required('tags', read.raw<string[]>(), {
      write: (value) => JSON.stringify(value),
      cast: '::jsonb',
      insertDefault: [],
    }),
    confidence: col.nullable('confidence', read.numberOrNull),
    appliedCount: col.immutable('applied_count', read.number, { insertDefault: 0 }),
    lastAppliedAt: col.immutable('last_applied_at', read.timestampOrNull),
    learnedAt: col.required('learned_at', read.timestamp),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<LearningProps>,
  filters: {
    childId: ['child_id'],
    category: ['category'],
    outcome: ['outcome'],
    status: ['status'],
    sourceType: ['source_type'],
    from: ['learned_at', '>='],
    to: ['learned_at', '<='],
  },
});

function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export class PgLearningRepository implements LearningRepository {
  private toEntity(row: Record<string, unknown>): Learning {
    return new Learning(TABLE.mapRow(row));
  }

  async save(input: LearningCreateInput): Promise<Learning> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toEntity(result.rows[0]);
  }

  async findById(id: string, userId: string): Promise<Learning | null> {
    const { sql, params } = TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async findAllByUser(userId: string, filters: LearningFilters = {}): Promise<PaginatedLearnings> {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));
    const offset = (page - 1) * limit;

    const { where, params } = TABLE.listWhere(userId, filters);
    let fullWhere = where;

    const searchTerm = filters.search?.trim();
    if (searchTerm) {
      const pattern = `%${escapeLikePattern(searchTerm)}%`;
      params.push(pattern);
      const idx = params.length;
      fullWhere += ` AND (title ILIKE $${idx} ESCAPE '\\' OR summary ILIKE $${idx} ESCAPE '\\' OR context ILIKE $${idx} ESCAPE '\\' OR action_taken ILIKE $${idx} ESCAPE '\\')`;
    }

    const countResult = await pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM learnings WHERE ${fullWhere}`,
      params,
    );

    params.push(limit, offset);
    const dataResult = await pool.query(
      `SELECT *
       FROM learnings
       WHERE ${fullWhere}
       ORDER BY learned_at DESC, created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      data: dataResult.rows.map((row) => this.toEntity(row)),
      total: countResult.rows[0]?.total ?? 0,
      page,
      limit,
    };
  }

  async update(id: string, userId: string, input: LearningUpdateInput): Promise<Learning | null> {
    const statement = TABLE.update(id, userId, input);
    if (!statement) {
      const scope = scopedWriteById('learnings', id, userId, 1);
      const result = await pool.query(
        `SELECT * FROM learnings WHERE ${scope.where}`,
        scope.params,
      );
      return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
    }
    const result = await pool.query(statement.sql, statement.params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const { sql, params } = TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
  }

  async recordApplication(id: string, userId: string): Promise<Learning | null> {
    const scope = scopedById('learnings', id, userId, 1);
    const result = await pool.query(
      `UPDATE learnings
       SET applied_count = applied_count + 1,
           last_applied_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE ${scope.where}
       RETURNING *`,
      scope.params,
    );
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }
}
