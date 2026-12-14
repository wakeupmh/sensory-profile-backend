import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { GoalCommentAccess, GoalCommentService } from '../../../application/services/GoalCommentService';
import { ProfessionalService } from '../../../application/services/ProfessionalService';
import { AccessLogService } from '../../../application/services/AccessLogService';
import { createGoalCommentSchema, updateGoalCommentSchema } from '../validations/goalCommentValidation';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

/**
 * One controller, two doors. `household` handlers sit behind the domain
 * router (owner, delegated caregiver, care team) under /api/goals; `shared`
 * handlers sit under /api/shared/children/:childId for professionals with a
 * child_shares grant. The service decides access either way.
 */
export class GoalCommentController {
  constructor(
    private readonly service: GoalCommentService,
    private readonly professionalService: ProfessionalService,
    private readonly accessLogService: AccessLogService,
  ) {}

  private async access(req: Request, shared: boolean): Promise<GoalCommentAccess> {
    const userId = requireUserId(req);
    assertValidId(req.params.goalId, 'goal ID');
    if (!shared) return { kind: 'household', userId };
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const identities = await this.professionalService.listMyProfessionalIdentities(userId);
    return { kind: 'shared', userId, childId, professionalIds: identities.map((p) => p.id) };
  }

  private async logShared(access: GoalCommentAccess, action: 'read' | 'write', resourceId?: string) {
    if (access.kind !== 'shared') return;
    await this.accessLogService.record({
      actorUserId: access.userId,
      childId: access.childId,
      resourceType: 'goal_comment',
      resourceId,
      action,
    });
  }

  private handlers(shared: boolean) {
    return {
      list: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        const comments = await this.service.list(req.params.goalId, access);
        await this.logShared(access, 'read');
        jsonResponse(res, comments, 200, { count: comments.length });
      }),
      create: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        const parsed = createGoalCommentSchema.parse(req.body);
        logger.info(`[goalComment.create] goalId=${req.params.goalId} shared=${shared}`);
        const comment = await this.service.create(req.params.goalId, parsed, access);
        await this.logShared(access, 'write', comment.id);
        jsonResponse(res, comment, 201, { message: 'Comentário registrado com sucesso' });
      }),
      update: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        assertValidId(req.params.commentId, 'comment ID');
        const { content } = updateGoalCommentSchema.parse(req.body);
        const comment = await this.service.update(req.params.goalId, req.params.commentId, content, access);
        await this.logShared(access, 'write', comment.id);
        jsonResponse(res, comment, 200, { message: 'Comentário atualizado com sucesso' });
      }),
      remove: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        assertValidId(req.params.commentId, 'comment ID');
        await this.service.remove(req.params.goalId, req.params.commentId, access);
        await this.logShared(access, 'write', req.params.commentId);
        res.status(204).send();
      }),
      thank: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        assertValidId(req.params.commentId, 'comment ID');
        await this.service.thank(req.params.goalId, req.params.commentId, access);
        await this.logShared(access, 'write', req.params.commentId);
        res.status(204).send();
      }),
      unthank: asyncHandler(async (req: Request, res: Response) => {
        const access = await this.access(req, shared);
        assertValidId(req.params.commentId, 'comment ID');
        await this.service.unthank(req.params.goalId, req.params.commentId, access);
        await this.logShared(access, 'write', req.params.commentId);
        res.status(204).send();
      }),
    };
  }

  readonly household = this.handlers(false);
  readonly shared = this.handlers(true);
}
