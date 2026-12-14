import pool from '../database/connection';
import { CareHandoffProps } from '../../domain/entities/CareHandoff';
import { HandoffDoseInput, HandoffLogInput, HandoffSummary } from '../../domain/handoff/handoffSummary';
import { col, ColumnsFor, defineTable, read } from './defineTable';
import { scopedWriteById } from './queryUtils';

const TABLE = defineTable({
  table: 'care_handoffs',
  columns: {
    id: col.immutable('id', read.text),
    userId: col.immutable('user_id', read.text),
    childId: col.immutable('child_id', read.text),
    authorUserId: col.immutable('author_user_id', read.text),
    authorName: col.immutable('author_name', read.textOrNull),
    periodStart: col.immutable('period_start', read.timestamp),
    periodEnd: col.immutable('period_end', read.timestamp),
    summary: col.immutable('summary', read.raw<HandoffSummary>(), {
      write: (value) => JSON.stringify(value),
      cast: '::jsonb',
    }),
    note: col.immutable('note', read.textOrNull),
    createdAt: col.createdAt(),
  } satisfies ColumnsFor<CareHandoffProps>,
});

export interface NewCareHandoff {
  id: string;
  userId: string;
  childId: string;
  authorUserId: string;
  authorName: string | null;
  periodStart: Date;
  periodEnd: Date;
  summary: HandoffSummary;
  note: string | null;
}

export interface CareHandoffRepository {
  /** Registros do dono no intervalo [from, to], que o resumo do turno lê. */
  listLogsBetween(ownerId: string, childId: string, from: Date, to: Date): Promise<HandoffLogInput[]>;
  /** Doses dadas ("Dei agora") no intervalo. */
  listDosesBetween(ownerId: string, childId: string, from: Date, to: Date): Promise<HandoffDoseInput[]>;
  /** Data do turno mais recente da criança, ou null. */
  lastHandoffAt(childId: string): Promise<Date | null>;
  create(input: NewCareHandoff): Promise<CareHandoffProps>;
  listForChild(childId: string, limit: number): Promise<CareHandoffProps[]>;
  /** Apaga só se a linha for de quem a escreveu. */
  deleteAuthored(id: string, ownerId: string, childId: string, authorUserId: string): Promise<boolean>;
  /** Nome de exibição de um membro do care team concedido nesta criança, ou null. */
  careTeamMemberName(childId: string, memberUserId: string): Promise<string | null>;
}

export class PgCareHandoffRepository implements CareHandoffRepository {
  async listLogsBetween(ownerId: string, childId: string, from: Date, to: Date): Promise<HandoffLogInput[]> {
    const result = await pool.query(
      `SELECT log_type, occurred_at, data, notes FROM daily_logs
        WHERE user_id = $1 AND child_id = $2 AND occurred_at >= $3 AND occurred_at <= $4
        ORDER BY occurred_at`,
      [ownerId, childId, from, to],
    );
    return result.rows.map((r) => ({
      logType: String(r.log_type),
      occurredAt: new Date(r.occurred_at),
      data: (r.data ?? {}) as Record<string, unknown>,
      notes: (r.notes as string | null) ?? null,
    }));
  }

  async listDosesBetween(ownerId: string, childId: string, from: Date, to: Date): Promise<HandoffDoseInput[]> {
    const result = await pool.query(
      `SELECT m.name, m.dosage, d.given_at FROM medication_doses d
         JOIN medications m ON m.id = d.medication_id
        WHERE d.user_id = $1 AND d.child_id = $2 AND d.given_at >= $3 AND d.given_at <= $4
        ORDER BY d.given_at`,
      [ownerId, childId, from, to],
    );
    return result.rows.map((r) => ({
      medicationName: String(r.name),
      dosage: (r.dosage as string | null) ?? null,
      givenAt: new Date(r.given_at),
    }));
  }

  async lastHandoffAt(childId: string): Promise<Date | null> {
    const result = await pool.query(
      `SELECT created_at FROM care_handoffs WHERE child_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [childId],
    );
    return result.rows[0] ? new Date(result.rows[0].created_at) : null;
  }

  async create(input: NewCareHandoff): Promise<CareHandoffProps> {
    const { sql, params } = TABLE.insert(input);
    const result = await pool.query(sql, params);
    return TABLE.mapRow(result.rows[0]);
  }

  async listForChild(childId: string, limit: number): Promise<CareHandoffProps[]> {
    const result = await pool.query(
      `SELECT * FROM care_handoffs WHERE child_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [childId, limit],
    );
    return result.rows.map((row) => TABLE.mapRow(row));
  }

  async deleteAuthored(id: string, ownerId: string, childId: string, authorUserId: string): Promise<boolean> {
    // O predicado do escopo (dono, delegação, care team) vem do helper comum;
    // por cima, a criança e a autoria exatas.
    const scope = scopedWriteById('care_handoffs', id, ownerId);
    const n = scope.nextIndex;
    const result = await pool.query(
      `DELETE FROM care_handoffs WHERE ${scope.where} AND child_id = $${n} AND author_user_id = $${n + 1}`,
      [...scope.params, childId, authorUserId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async careTeamMemberName(childId: string, memberUserId: string): Promise<string | null> {
    const result = await pool.query(
      `SELECT member_name FROM care_team_members
        WHERE child_id = $1 AND member_user_id = $2 AND revoked_at IS NULL AND accepted_at IS NOT NULL
        LIMIT 1`,
      [childId, memberUserId],
    );
    return result.rows[0] ? (result.rows[0].member_name as string) : null;
  }
}
