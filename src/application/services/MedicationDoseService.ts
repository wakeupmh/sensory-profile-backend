import { v7 as uuidv7 } from 'uuid';
import type { Pool } from 'pg';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';
import { resolveChildOwner } from './childAccess';

/** A dose can be noted a little after the fact, never for tomorrow. */
export const DOSE_MAX_PAST_HOURS = 24;
const DOSE_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
/** How far back the list looks by default: one day of doses. */
export const DOSE_DEFAULT_WINDOW_HOURS = 24;

export interface MedicationDoseView {
  id: string;
  medicationId: string;
  medicationName: string;
  dosage: string | null;
  givenAt: string;
  /** Only who gave the dose can take it back (an undo, not an edit of history). */
  canDelete: boolean;
}

interface DoseRow {
  id: string;
  medication_id: string;
  name: string;
  dosage: string | null;
  given_at: Date;
  author_user_id: string | null;
}

/**
 * "Dei agora": anyone who can see the child (owner, delegated caregiver,
 * care team) notes a dose with its time. Rows belong to the child's owner;
 * `author_user_id` is who actually gave it.
 */
export class MedicationDoseService {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private actor(userId: string): string {
    return currentScope().actingUserId ?? userId;
  }

  async give(childId: string, userId: string, medicationId: unknown, givenAt: unknown): Promise<MedicationDoseView> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    if (typeof medicationId !== 'string' || !medicationId) throw new ValidationError('Medicamento inválido');
    const at = this.parseGivenAt(givenAt);

    const med = await this.pool.query<{ name: string; dosage: string | null }>(
      `SELECT name, dosage FROM medications WHERE id = $1 AND child_id = $2 AND user_id = $3`,
      [medicationId, childId, ownerId],
    );
    if (med.rows.length === 0) throw new NotFoundError('Medicamento', medicationId);

    const actorId = this.actor(userId);
    const id = uuidv7();
    await this.pool.query(
      `INSERT INTO medication_doses (id, user_id, child_id, medication_id, author_user_id, given_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, ownerId, childId, medicationId, actorId, at],
    );
    return {
      id,
      medicationId,
      medicationName: med.rows[0].name,
      dosage: med.rows[0].dosage,
      givenAt: at.toISOString(),
      canDelete: true,
    };
  }

  async list(childId: string, userId: string, since?: unknown): Promise<MedicationDoseView[]> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const from = this.parseSince(since);
    const actorId = this.actor(userId);
    const { rows } = await this.pool.query<DoseRow>(
      `SELECT d.id, d.medication_id, m.name, m.dosage, d.given_at, d.author_user_id
         FROM medication_doses d
         JOIN medications m ON m.id = d.medication_id
        WHERE d.user_id = $1 AND d.child_id = $2 AND d.given_at >= $3
        ORDER BY d.given_at DESC
        LIMIT 100`,
      [ownerId, childId, from],
    );
    return rows.map((r) => ({
      id: r.id,
      medicationId: r.medication_id,
      medicationName: r.name,
      dosage: r.dosage,
      givenAt: new Date(r.given_at).toISOString(),
      canDelete: r.author_user_id === actorId,
    }));
  }

  async remove(childId: string, userId: string, id: string): Promise<void> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const result = await this.pool.query(
      `DELETE FROM medication_doses WHERE id = $1 AND child_id = $2 AND user_id = $3 AND author_user_id = $4`,
      [id, childId, ownerId, this.actor(userId)],
    );
    // Not the author: the same answer as an id that does not exist.
    if (!result.rowCount) throw new NotFoundError('Dose', id);
  }

  private parseGivenAt(value: unknown): Date {
    const now = this.now();
    if (value === undefined || value === null || value === '') return now;
    const at = typeof value === 'string' ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime())) throw new ValidationError('Horário inválido');
    if (at.getTime() > now.getTime() + DOSE_FUTURE_TOLERANCE_MS) {
      throw new ValidationError('A dose não pode ficar no futuro');
    }
    if (now.getTime() - at.getTime() > DOSE_MAX_PAST_HOURS * 60 * 60 * 1000) {
      throw new ValidationError(`A dose pode ser anotada até ${DOSE_MAX_PAST_HOURS} horas depois`);
    }
    return at;
  }

  private parseSince(value: unknown): Date {
    const fallback = new Date(this.now().getTime() - DOSE_DEFAULT_WINDOW_HOURS * 60 * 60 * 1000);
    if (typeof value !== 'string' || !value) return fallback;
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) throw new ValidationError('Data inválida');
    return at;
  }
}
