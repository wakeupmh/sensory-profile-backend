import pool from '../database/connection';
import { CaregiverCheckInProps } from '../../domain/entities/CaregiverCheckIn';
import { col, ColumnsFor, defineTable, read } from './defineTable';

const TABLE = defineTable({
  table: 'caregiver_checkins',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    level: col.immutable('level', read.number),
    note: col.immutable('note', read.textOrNull),
    createdAt: col.createdAt(),
  } satisfies ColumnsFor<CaregiverCheckInProps>,
});

export interface CaregiverCheckInRepository {
  create(input: { id: string; userId: string; level: number; note: string | null }): Promise<CaregiverCheckInProps>;
  listSince(userId: string, since: Date): Promise<CaregiverCheckInProps[]>;
  deleteOwn(id: string, userId: string): Promise<boolean>;
}

/**
 * Always keyed by the caller's OWN user id: this table is not child-scoped,
 * so no delegation or care-team grant ever widens what a query reaches.
 */
export class PgCaregiverCheckInRepository implements CaregiverCheckInRepository {
  async create(input: { id: string; userId: string; level: number; note: string | null }): Promise<CaregiverCheckInProps> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return TABLE.mapRow(result.rows[0]);
  }

  async listSince(userId: string, since: Date): Promise<CaregiverCheckInProps[]> {
    const result = await pool.query(
      `SELECT * FROM caregiver_checkins WHERE user_id = $1 AND created_at >= $2 ORDER BY created_at DESC`,
      [userId, since],
    );
    return result.rows.map((row) => TABLE.mapRow(row));
  }

  async deleteOwn(id: string, userId: string): Promise<boolean> {
    const { sql, params } = TABLE.deleteById(id, userId);
    const result = await pool.query(sql, params);
    return (result.rowCount ?? 0) > 0;
  }
}
