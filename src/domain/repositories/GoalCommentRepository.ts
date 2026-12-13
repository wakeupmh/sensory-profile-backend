import { GoalComment, GoalCommentAuthorRole } from '../entities/GoalComment';

export interface GoalCommentCreateInput {
  id: string;
  userId: string;
  goalId: string;
  progressEntryId: string | null;
  authorUserId: string;
  authorRole: GoalCommentAuthorRole;
  authorName: string | null;
  authorSpecialty: string | null;
  professionalId: string | null;
  content: string;
}

/** The goal a comment hangs off, as far as access decisions need it. */
export interface GoalRef {
  id: string;
  userId: string;
  childId: string;
}

/**
 * Every method is keyed by goal: callers MUST have checked access to that
 * goal first (GoalCommentService does). Edits/deletes are further keyed by
 * the author, so nobody touches someone else's words.
 */
export interface GoalCommentRepository {
  listByGoal(goalId: string): Promise<GoalComment[]>;
  save(input: GoalCommentCreateInput): Promise<GoalComment>;
  updateOwn(id: string, goalId: string, authorUserId: string, content: string): Promise<GoalComment | null>;
  deleteOwn(id: string, goalId: string, authorUserId: string): Promise<boolean>;
  progressEntryBelongsToGoal(entryId: string, goalId: string): Promise<boolean>;
  /** Goal by id, only if it belongs to the given child (professional path, after the share check). */
  findGoalForChild(goalId: string, childId: string): Promise<GoalRef | null>;
  /** Email-derived display name for a family author, when known. */
  findFamilyDisplayName(userId: string): Promise<string | null>;
  /** Active care-team membership of this user on this child: name + role. */
  findCareTeamMember(childId: string, memberUserId: string): Promise<{ name: string; role: string } | null>;
  findProfessional(professionalId: string): Promise<{ name: string; profession: string | null } | null>;
}
