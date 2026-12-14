import { v7 as uuidv7 } from 'uuid';
import { GoalCommentView, toGoalCommentView } from '../../domain/entities/GoalComment';
import { GoalCommentRepository, GoalRef } from '../../domain/repositories/GoalCommentRepository';
import { GoalRepository } from '../../domain/repositories/GoalRepository';
import { ChildShareRepository } from '../../domain/repositories/ChildShareRepository';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';

export interface GoalCommentPayload {
  content: string;
  progressEntryId?: string | null;
}

/**
 * Who is asking, and through which door:
 *  - `household`: the owner, a delegated caregiver or a care-team member,
 *    all through the domain router (auth + delegation + care team). Access
 *    to the goal is whatever `GoalRepository.findById` already scopes.
 *  - `shared`: a professional through `/api/shared/children/:childId`, who
 *    needs a child_shares grant that covers the `goals` scope.
 */
export type GoalCommentAccess =
  | { kind: 'household'; userId: string }
  | { kind: 'shared'; userId: string; childId: string; professionalIds: string[] };

interface ResolvedAccess {
  goal: GoalRef;
  actorUserId: string;
  professionalId: string | null;
}

/**
 * Two-way notes on a goal. Every operation resolves access to the goal first
 * and answers 404 on any miss — the same "não existe" an unknown id gets, so
 * a caller without access learns nothing about the goal. Only the author
 * edits or deletes a comment.
 */
export class GoalCommentService {
  constructor(
    private readonly repo: GoalCommentRepository,
    private readonly goalRepo: GoalRepository,
    private readonly childShareRepo: ChildShareRepository,
  ) {}

  private async resolve(goalId: string, access: GoalCommentAccess): Promise<ResolvedAccess> {
    if (access.kind === 'household') {
      const goal = await this.goalRepo.findById(goalId, access.userId);
      if (!goal) throw new NotFoundError('Meta', goalId);
      const { actingUserId } = currentScope();
      return {
        goal: { id: goal.getId(), userId: goal.getUserId(), childId: goal.getChildId() },
        actorUserId: actingUserId ?? access.userId,
        professionalId: null,
      };
    }

    const ok = await this.childShareRepo.hasScope(access.childId, access.professionalIds, 'goals');
    if (!ok) throw new NotFoundError('Meta', goalId);
    const goal = await this.repo.findGoalForChild(goalId, access.childId);
    if (!goal) throw new NotFoundError('Meta', goalId);
    const professionalId = await this.childShareRepo.resolveAccessProfessionalId(
      access.childId,
      access.professionalIds,
    );
    return { goal, actorUserId: access.userId, professionalId };
  }

  /** Role badge + display name, decided by the server, never by the request body. */
  private async describeAuthor(resolved: ResolvedAccess) {
    const { goal, actorUserId, professionalId } = resolved;
    if (professionalId) {
      const prof = await this.repo.findProfessional(professionalId);
      return {
        authorRole: 'professional' as const,
        authorName: prof?.name ?? null,
        authorSpecialty: prof?.profession ?? null,
      };
    }
    const careTeamChildIds = currentScope().careTeamChildIds ?? [];
    if (actorUserId !== goal.userId && careTeamChildIds.includes(goal.childId)) {
      const member = await this.repo.findCareTeamMember(goal.childId, actorUserId);
      if (member) {
        return { authorRole: 'professional' as const, authorName: member.name, authorSpecialty: member.role };
      }
    }
    return {
      authorRole: 'family' as const,
      // No family display name exists; never derive one from the email, which
      // professionals reading the thread must not see. The UI shows "Família".
      authorName: null,
      authorSpecialty: null,
    };
  }

  async list(goalId: string, access: GoalCommentAccess): Promise<GoalCommentView[]> {
    const resolved = await this.resolve(goalId, access);
    const [comments, thanks] = await Promise.all([
      this.repo.listByGoal(resolved.goal.id),
      this.repo.thanksSummary(resolved.goal.id, resolved.actorUserId),
    ]);
    return comments.map((c) =>
      toGoalCommentView(c, resolved.actorUserId, thanks.get(c.getId()) ?? { count: 0, mine: false }),
    );
  }

  /**
   * "Obrigado" numa nota de OUTRA pessoa. Mesmo acesso da leitura; a nota tem
   * que ser da meta. Agradecer a própria nota é recusado.
   */
  async thank(goalId: string, commentId: string, access: GoalCommentAccess): Promise<void> {
    const resolved = await this.resolve(goalId, access);
    const comment = await this.repo.findComment(commentId, resolved.goal.id);
    if (!comment) throw new NotFoundError('Comentário', commentId);
    if (comment.authorUserId === resolved.actorUserId) {
      throw new ValidationError('Não é possível agradecer o próprio comentário');
    }
    await this.repo.addThank(comment.id, resolved.actorUserId);
  }

  async unthank(goalId: string, commentId: string, access: GoalCommentAccess): Promise<void> {
    const resolved = await this.resolve(goalId, access);
    const comment = await this.repo.findComment(commentId, resolved.goal.id);
    if (!comment) throw new NotFoundError('Comentário', commentId);
    await this.repo.removeThank(comment.id, resolved.actorUserId);
  }

  async create(goalId: string, payload: GoalCommentPayload, access: GoalCommentAccess): Promise<GoalCommentView> {
    const resolved = await this.resolve(goalId, access);
    const progressEntryId = payload.progressEntryId ?? null;
    if (progressEntryId && !(await this.repo.progressEntryBelongsToGoal(progressEntryId, resolved.goal.id))) {
      throw new ValidationError('O registro de progresso não pertence a esta meta');
    }
    const author = await this.describeAuthor(resolved);
    const saved = await this.repo.save({
      id: uuidv7(),
      userId: resolved.goal.userId,
      goalId: resolved.goal.id,
      progressEntryId,
      authorUserId: resolved.actorUserId,
      professionalId: resolved.professionalId,
      content: payload.content,
      ...author,
    });
    return toGoalCommentView(saved, resolved.actorUserId);
  }

  async update(goalId: string, commentId: string, content: string, access: GoalCommentAccess): Promise<GoalCommentView> {
    const resolved = await this.resolve(goalId, access);
    const updated = await this.repo.updateOwn(commentId, resolved.goal.id, resolved.actorUserId, content);
    if (!updated) throw new NotFoundError('Comentário', commentId);
    return toGoalCommentView(updated, resolved.actorUserId, await this.thanksFor(resolved, updated.getId()));
  }

  private async thanksFor(resolved: ResolvedAccess, commentId: string) {
    const summary = await this.repo.thanksSummary(resolved.goal.id, resolved.actorUserId);
    return summary.get(commentId) ?? { count: 0, mine: false };
  }

  async remove(goalId: string, commentId: string, access: GoalCommentAccess): Promise<void> {
    const resolved = await this.resolve(goalId, access);
    if (!(await this.repo.deleteOwn(commentId, resolved.goal.id, resolved.actorUserId))) {
      throw new NotFoundError('Comentário', commentId);
    }
  }

}
