import pool from '../database/connection';
import { Reminder, ReminderProps, ReminderStatus } from '../../domain/entities/Reminder';
import {
  ReminderRepository,
  ReminderCreateInput,
  ReminderUpdateInput,
  ReminderFilters,
  AssignedReminder,
  DueRange,
} from '../../domain/repositories/ReminderRepository';
import { col, ColumnsFor, defineTable, read } from './defineTable';

const TABLE = defineTable({
  table: 'reminders',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    authorUserId: col.immutable('author_user_id', read.textOrNull),
    childId: col.immutable('child_id', read.text),
    title: col.required('title', read.text),
    dueAt: col.required('due_at', read.timestamp),
    status: col.required('status', read.raw<ReminderStatus>(), { insertDefault: 'pending' }),
    // O lembrete aponta para o registro que o originou e não muda de alvo:
    // `ReminderUpdateInput` não tem os dois campos.
    resourceType: col.immutable('resource_type', read.textOrNull),
    resourceId: col.immutable('resource_id', read.textOrNull),
    notes: col.nullable('notes', read.textOrNull),
    // Responsável pelo lembrete. Validado no service contra as pessoas da
    // criança; aqui é só coluna. `null` explícito limpa (ver `clear-on-null`).
    assigneeUserId: col.nullable('assignee_user_id', read.textOrNull),
    assigneeName: col.nullable('assignee_name', read.textOrNull),
    createdAt: col.createdAt(),
    updatedAt: col.updatedAt(),
  } satisfies ColumnsFor<ReminderProps>,
  filters: { childId: ['child_id'], status: ['status'] },
});

export class PgReminderRepository implements ReminderRepository {
  private toEntity(row: Record<string, unknown>): Reminder {
    return new Reminder(TABLE.mapRow(row));
  }

  async save(input: ReminderCreateInput): Promise<Reminder> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return this.toEntity(result.rows[0]);
  }

  async findById(id: string, userId: string): Promise<Reminder | null> {
    const { sql, params } = TABLE.selectById(id, userId);
    const result = await pool.query(sql, params);
    return result.rows.length === 0 ? null : this.toEntity(result.rows[0]);
  }

  async findAllByUser(userId: string, filters: ReminderFilters): Promise<Reminder[]> {
    const { where, params } = TABLE.listWhere(userId, filters);
    const result = await pool.query(
      `SELECT * FROM reminders WHERE ${where} ORDER BY due_at ASC`,
      params,
    );
    return result.rows.map((row) => this.toEntity(row));
  }

  async update(id: string, userId: string, input: ReminderUpdateInput): Promise<Reminder | null> {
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

  async findAssignedTo(assigneeUserId: string, range: DueRange): Promise<AssignedReminder[]> {
    const result = await pool.query(
      `SELECT r.*, split_part(c.name, ' ', 1) AS child_first_name
         FROM reminders r
         JOIN children c ON c.id = r.child_id
        WHERE r.assignee_user_id = $1
          AND r.status = 'pending'
          -- Só enquanto a pessoa ainda cuida da criança: quem perdeu o acesso
          -- deixa de ver título e nome da criança.
          AND (c.user_id = $1 OR EXISTS (
                SELECT 1 FROM caregiver_shares cs
                 WHERE cs.child_id = r.child_id AND cs.caregiver_user_id = $1
                   AND cs.accepted_at IS NOT NULL))
          AND ($2::timestamptz IS NULL OR r.due_at >= $2)
          AND ($3::timestamptz IS NULL OR r.due_at <= $3)
        ORDER BY r.due_at ASC`,
      [assigneeUserId, range.from ?? null, range.to ?? null],
    );
    return result.rows.map((row) => ({
      reminder: this.toEntity(row),
      childFirstName: (row.child_first_name as string | null) ?? null,
    }));
  }

  async markAssignedDone(id: string, assigneeUserId: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE reminders r SET status = 'done'
         FROM children c
        WHERE r.id = $2 AND c.id = r.child_id
          AND r.assignee_user_id = $1 AND r.status = 'pending'
          AND (c.user_id = $1 OR EXISTS (
                SELECT 1 FROM caregiver_shares cs
                 WHERE cs.child_id = r.child_id AND cs.caregiver_user_id = $1
                   AND cs.accepted_at IS NOT NULL))`,
      [assigneeUserId, id],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
