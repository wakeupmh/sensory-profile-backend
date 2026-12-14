import { Entity } from './Entity';

export type GoalCommentAuthorRole = 'family' | 'professional';

/** One note in a goal's thread. */
export interface GoalCommentProps {
  id: string;
  goalId: string;
  progressEntryId: string | null;
  authorUserId: string;
  authorRole: GoalCommentAuthorRole;
  authorName: string | null;
  authorSpecialty: string | null;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}

/** The author's `sub` never leaves the server: callers get `isMine` instead. */
export class GoalComment extends Entity<GoalCommentProps, 'authorUserId'> {
  protected hiddenFields() {
    return ['authorUserId'] as const;
  }

  getId(): string { return this.props.id; }
  getAuthorUserId(): string { return this.props.authorUserId; }
}

/** What the API returns: never the author's `sub`, only whether it is the caller. */
export interface GoalCommentView {
  id: string;
  goalId: string;
  progressEntryId: string | null;
  authorRole: GoalCommentAuthorRole;
  authorName: string | null;
  authorSpecialty: string | null;
  content: string;
  createdAt: Date;
  updatedAt: Date;
  edited: boolean;
  isMine: boolean;
  /** Quantos agradeceram. Quem agradeceu nunca sai daqui. */
  thanksCount: number;
  /** Se o próprio chamador agradeceu. */
  thankedByMe: boolean;
}

/** Agregado de "Obrigado" de um comentário, do ponto de vista de quem pede. */
export interface GoalCommentThanks {
  count: number;
  mine: boolean;
}

export function toGoalCommentView(
  comment: GoalComment,
  callerUserId: string,
  thanks: GoalCommentThanks = { count: 0, mine: false },
): GoalCommentView {
  const json = comment.toJSON();
  return {
    ...json,
    edited: json.updatedAt.getTime() - json.createdAt.getTime() > 1000,
    isMine: comment.getAuthorUserId() === callerUserId,
    thanksCount: thanks.count,
    thankedByMe: thanks.mine,
  };
}
