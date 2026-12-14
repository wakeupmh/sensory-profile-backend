import pool from '../database/connection';
import { InsuranceDenial, InsuranceDenialProps, InsuranceDenialStatus } from '../../domain/entities/InsuranceDenial';
import {
  InsuranceDenialRepository,
  InsuranceDenialCreateInput,
  InsuranceDenialUpdateInput,
  InsuranceDenialFilters,
} from '../../domain/repositories/InsuranceDenialRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';

const TABLE = defineTable({
  table: 'insurance_denials',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    childId: col.immutable('child_id', read.text),
    // `date` chega como texto YYYY-MM-DD (parser em connection.ts).
    deniedOn: col.required('denied_on', read.raw<string>()),
    insurer: col.nullable('insurer', read.textOrNull),
    item: col.required('item', read.text),
    protocol: col.nullable('protocol', read.textOrNull),
    reason: col.nullable('reason', read.textOrNull),
    status: col.required('status', read.raw<InsuranceDenialStatus>(), { insertDefault: 'open' }),
    notes: col.nullable('notes', read.textOrNull),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<InsuranceDenialProps>,
  // Child-scoped: a listagem passa por `buildWhere`, então a concessão do care
  // team alcança estas negativas como alcança os medicamentos.
  filters: { childId: ['child_id'] },
});

export class PgInsuranceDenialRepository implements InsuranceDenialRepository {
  private toEntity(row: Record<string, unknown>): InsuranceDenial {
    return new InsuranceDenial(TABLE.mapRow(row));
  }

  async save(input: InsuranceDenialCreateInput): Promise<InsuranceDenial> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toEntity(result.rows[0]);
  }

  async findById(id: string, userId: string): Promise<InsuranceDenial | null> {
    const { sql, params } = TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async findAllByUser(userId: string, filters: InsuranceDenialFilters): Promise<InsuranceDenial[]> {
    const { where, params } = TABLE.listWhere(userId, filters);
    const result = await pool.query(
      `SELECT * FROM insurance_denials WHERE ${where} ORDER BY denied_on DESC, created_at DESC`,
      params,
    );
    return result.rows.map((row) => this.toEntity(row));
  }

  async update(id: string, userId: string, input: InsuranceDenialUpdateInput): Promise<InsuranceDenial | null> {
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
