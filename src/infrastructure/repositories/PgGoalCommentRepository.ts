import pool from '../database/connection';
import { GoalComment, GoalCommentAuthorRole } from '../../domain/entities/GoalComment';
import {
  GoalCommentCreateInput,
  GoalCommentRepository,
  GoalRef,
} from '../../domain/repositories/GoalCommentRepository';

function toComment(row: Record<string, unknown>): GoalComment {
  return new GoalComment({
    id: row.id as string,
    goalId: row.goal_id as string,
    progressEntryId: (row.progress_entry_id as string | null) ?? null,
    authorUserId: row.author_user_id as string,
    authorRole: row.author_role as GoalCommentAuthorRole,
    authorName: (row.author_name as string | null) ?? null,
    authorSpecialty: (row.author_specialty as string | null) ?? null,
    content: row.content as string,
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  });
}

/**
 * `goal_comments` has no `child_id`: it is reached only through a goal whose
 * access GoalCommentService has already checked, the same way
 * goal_progress_entries is. Writes are additionally keyed by author.
 */
export class PgGoalCommentRepository implements GoalCommentRepository {
  async listByGoal(goalId: string): Promise<GoalComment[]> {
    const result = await pool.query(
      `SELECT * FROM goal_comments WHERE goal_id = $1 ORDER BY created_at ASC, id ASC`,
      [goalId],
    );
    return result.rows.map(toComment);
  }

  async save(input: GoalCommentCreateInput): Promise<GoalComment> {
    const result = await pool.query(
      `INSERT INTO goal_comments
         (id, user_id, goal_id, progress_entry_id, author_user_id, author_role,
          author_name, author_specialty, professional_id, content)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.id,
        input.userId,
        input.goalId,
        input.progressEntryId,
        input.authorUserId,
        input.authorRole,
        input.authorName,
        input.authorSpecialty,
        input.professionalId,
        input.content,
      ],
    );
    return toComment(result.rows[0]);
  }

  async updateOwn(id: string, goalId: string, authorUserId: string, content: string): Promise<GoalComment | null> {
    const result = await pool.query(
      `UPDATE goal_comments SET content = $4
        WHERE goal_id = $2 AND author_user_id = $3 AND id = $1
        RETURNING *`,
      [id, goalId, authorUserId, content],
    );
    return result.rows.length === 0 ? null : toComment(result.rows[0]);
  }

  async deleteOwn(id: string, goalId: string, authorUserId: string): Promise<boolean> {
    const result = await pool.query(
      `DELETE FROM goal_comments WHERE goal_id = $2 AND author_user_id = $3 AND id = $1`,
      [id, goalId, authorUserId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async progressEntryBelongsToGoal(entryId: string, goalId: string): Promise<boolean> {
    const result = await pool.query(
      `SELECT 1 FROM goal_progress_entries WHERE goal_id = $2 AND id = $1`,
      [entryId, goalId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async findGoalForChild(goalId: string, childId: string): Promise<GoalRef | null> {
    const result = await pool.query(
      `SELECT id, user_id, child_id FROM goals WHERE child_id = $2 AND id = $1`,
      [goalId, childId],
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return { id: row.id as string, userId: row.user_id as string, childId: row.child_id as string };
  }

  async findFamilyDisplayName(userId: string): Promise<string | null> {
    const result = await pool.query(`SELECT email FROM user_profiles WHERE user_id = $1`, [userId]);
    const email = result.rows[0]?.email as string | null | undefined;
    return email ? email.split('@')[0] : null;
  }

  async findCareTeamMember(childId: string, memberUserId: string): Promise<{ name: string; role: string } | null> {
    const result = await pool.query(
      `SELECT member_name, role FROM care_team_members
        WHERE child_id = $1 AND member_user_id = $2 AND revoked_at IS NULL AND accepted_at IS NOT NULL
        LIMIT 1`,
      [childId, memberUserId],
    );
    if (result.rows.length === 0) return null;
    return { name: result.rows[0].member_name as string, role: result.rows[0].role as string };
  }

  async findProfessional(professionalId: string): Promise<{ name: string; profession: string | null } | null> {
    const result = await pool.query(`SELECT name, profession FROM professionals WHERE id = $1`, [professionalId]);
    if (result.rows.length === 0) return null;
    return { name: result.rows[0].name as string, profession: (result.rows[0].profession as string | null) ?? null };
  }
}
