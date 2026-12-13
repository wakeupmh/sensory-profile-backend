import pool from '../database/connection';
import { AppointmentQuestion, AppointmentQuestionProps } from '../../domain/entities/AppointmentQuestion';
import {
  AppointmentQuestionCreateInput,
  AppointmentQuestionRepository,
  AppointmentQuestionUpdateInput,
} from '../../domain/repositories/AppointmentQuestionRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';

const TABLE = defineTable({
  table: 'appointment_questions',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    childId: col.immutable('child_id', read.text),
    appointmentId: col.immutable('appointment_id', read.text),
    text: col.required('text', read.text),
    answer: col.nullable('answer', read.textOrNull),
    askedAt: col.nullable('asked_at', read.timestampOrNull),
    position: col.required('position', read.number, { insertDefault: 0 }),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<AppointmentQuestionProps>,
  filters: { childId: ['child_id'], appointmentId: ['appointment_id'] },
});

const ORDER = 'ORDER BY position ASC, created_at ASC';

export class PgAppointmentQuestionRepository implements AppointmentQuestionRepository {
  private toEntity(row: Record<string, unknown>): AppointmentQuestion {
    return new AppointmentQuestion(TABLE.mapRow(row));
  }

  async save(input: AppointmentQuestionCreateInput): Promise<AppointmentQuestion> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toEntity(result.rows[0]);
  }

  async findById(id: string, userId: string): Promise<AppointmentQuestion | null> {
    const { sql, params } = TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async findAllByAppointment(appointmentId: string, userId: string): Promise<AppointmentQuestion[]> {
    const { where, params } = TABLE.listWhere(userId, { appointmentId });
    const result = await pool.query(`SELECT * FROM appointment_questions WHERE ${where} ${ORDER}`, params);
    return result.rows.map((row) => this.toEntity(row));
  }

  async findAllByAppointmentUnscoped(appointmentId: string): Promise<AppointmentQuestion[]> {
    const result = await pool.query(
      `SELECT * FROM appointment_questions WHERE appointment_id = $1 ${ORDER}`,
      [appointmentId],
    );
    return result.rows.map((row) => this.toEntity(row));
  }

  async update(
    id: string,
    userId: string,
    input: AppointmentQuestionUpdateInput,
  ): Promise<AppointmentQuestion | null> {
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
