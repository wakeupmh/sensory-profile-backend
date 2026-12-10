import { v7 as uuidv7 } from 'uuid';
import pool from '../database/connection';
import { currentScope } from '../database/requestScope';
import { AuthorizationError } from '../utils/errors/CustomErrors';
import { Child } from '../../domain/entities/Child';
import { ChildRepository, ChildCreateInput, ChildUpdateInput } from '../../domain/repositories/ChildRepository';
import { scopedChildRead, scopedOwnerById } from './queryUtils';

export class PgChildRepository implements ChildRepository {
  async findByUserId(userId: string): Promise<Child[]> {
    const result = await pool.query(
      `SELECT * FROM children WHERE user_id = $1 ORDER BY name`,
      [userId]
    );
    return result.rows.map(this.mapRow);
  }

  // Leitura: alcança também as crianças concedidas à equipe de cuidado.
  // `update` e `delete` continuam só do dono — ver `scopedChildRead`.
  async findById(id: string, userId: string): Promise<Child | null> {
    const scope = scopedChildRead(id, userId);
    const result = await pool.query(`SELECT * FROM children WHERE ${scope.where}`, scope.params);
    if (result.rows.length === 0) return null;
    return this.mapRow(result.rows[0]);
  }

  async create(input: ChildCreateInput): Promise<Child> {
    const result = await pool.query(
      `INSERT INTO children
         (id, user_id, name, birth_date, gender, national_identity, other_info,
          sensory_triggers, calming_strategies, emergency_contact)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.id,
        input.userId,
        input.name,
        input.birthDate,
        input.gender ?? null,
        input.nationalIdentity ?? null,
        input.otherInfo ?? null,
        input.sensoryTriggers ?? null,
        input.calmingStrategies ?? null,
        input.emergencyContact ?? null,
      ]
    );
    return this.mapRow(result.rows[0]);
  }

  async update(id: string, userId: string, input: ChildUpdateInput): Promise<Child | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    let idx = 1;

    if (input.name !== undefined) { fields.push(`name = $${idx++}`); values.push(input.name); }
    if (input.birthDate !== undefined) { fields.push(`birth_date = $${idx++}`); values.push(input.birthDate); }
    if (input.gender !== undefined) { fields.push(`gender = $${idx++}`); values.push(input.gender ?? null); }
    if (input.nationalIdentity !== undefined) { fields.push(`national_identity = $${idx++}`); values.push(input.nationalIdentity ?? null); }
    if (input.otherInfo !== undefined) { fields.push(`other_info = $${idx++}`); values.push(input.otherInfo ?? null); }
    // Nullable — 'field' in input (not !== undefined) so explicit null clears
    // the note instead of being indistinguishable from "not sent".
    if ('sensoryTriggers' in input) { fields.push(`sensory_triggers = $${idx++}`); values.push(input.sensoryTriggers ?? null); }
    if ('calmingStrategies' in input) { fields.push(`calming_strategies = $${idx++}`); values.push(input.calmingStrategies ?? null); }
    if ('emergencyContact' in input) { fields.push(`emergency_contact = $${idx++}`); values.push(input.emergencyContact ?? null); }

    if (fields.length === 0) return this.findById(id, userId);

    fields.push(`updated_at = CURRENT_TIMESTAMP`);
    values.push(id, userId);

    const result = await pool.query(
      `UPDATE children SET ${fields.join(', ')} WHERE id = $${idx++} AND user_id = $${idx++} RETURNING *`,
      values
    );
    if (result.rows.length === 0) return null;
    return this.mapRow(result.rows[0]);
  }

  async delete(id: string, userId: string): Promise<boolean> {
    const has = await this.hasAssessments(id, userId);
    if (has) return false;
    const scope = scopedOwnerById('children', id, userId);
    const result = await pool.query(`DELETE FROM children WHERE ${scope.where}`, scope.params);
    return (result.rowCount ?? 0) > 0;
  }

  async hasAssessments(id: string, userId: string): Promise<boolean> {
    const result = await pool.query(
      `SELECT 1 FROM sensory_assessments WHERE child_id = $1 AND user_id = $2 LIMIT 1`,
      [id, userId]
    );
    return result.rows.length > 0;
  }

  async findOrCreate(userId: string, data: {
    name: string;
    birthDate?: string;
    gender?: string;
    nationalIdentity?: string;
    otherInfo?: string;
  }): Promise<Child> {
    if (currentScope().restrictedToChildId) {
      throw new AuthorizationError('O acesso delegado não permite criar ou alterar cadastro de criança');
    }
    if (data.nationalIdentity) {
      const childId = uuidv7();
      const result = await pool.query(
        `INSERT INTO children (id, name, birth_date, gender, national_identity, user_id, other_info)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (national_identity, user_id) DO UPDATE SET
           name = EXCLUDED.name,
           birth_date = EXCLUDED.birth_date,
           gender = EXCLUDED.gender,
           other_info = EXCLUDED.other_info,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [
          childId,
          data.name,
          data.birthDate ?? null,
          data.gender ?? null,
          data.nationalIdentity,
          userId,
          data.otherInfo ?? null,
        ]
      );
      return this.mapRow(result.rows[0]);
    }

    // No nationalIdentity — always insert a new child
    const childId = uuidv7();
    const result = await pool.query(
      `INSERT INTO children (id, name, birth_date, gender, national_identity, user_id, other_info)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        childId,
        data.name,
        data.birthDate ?? null,
        data.gender ?? null,
        null,
        userId,
        data.otherInfo ?? null,
      ]
    );
    return this.mapRow(result.rows[0]);
  }

  private mapRow(row: Record<string, unknown>): Child {
    const birthDateStr = (row.birth_date as string | null) ?? '';

    return new Child({
      id: row.id as string,
      userId: row.user_id as string,
      name: row.name as string,
      birthDate: birthDateStr,
      gender: (row.gender as string | null) ?? null,
      nationalIdentity: (row.national_identity as string | null) ?? null,
      otherInfo: (row.other_info as string | null) ?? null,
      sensoryTriggers: (row.sensory_triggers as string | null) ?? null,
      calmingStrategies: (row.calming_strategies as string | null) ?? null,
      emergencyContact: (row.emergency_contact as string | null) ?? null,
      createdAt: row.created_at as Date,
      updatedAt: row.updated_at as Date,
    });
  }
}
