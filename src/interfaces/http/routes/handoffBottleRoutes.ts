import { Request, Response, Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { HandoffBottleService } from '../../../application/services/HandoffBottleService';
import type { PublicReadRecorder } from '../../../application/services/AccessLogService';
import { assertValidId, requireUserId, UUID_REGEX } from '../controllers/controllerUtils';
import { jsonResponse } from '../utils/response';
import { requireConsent } from '../middleware/consentMiddleware';
import { publicLinkLimiter } from '../middleware/rateLimiters';
import { accessLogService } from './domainRouter';
import { pushNotifier } from './notifier';

const defaultService = new HandoffBottleService(pool, pushNotifier);

const idOr404 = (id: string | undefined, what: string): string => {
  if (!id || !UUID_REGEX.test(id)) throw new NotFoundError(what, id);
  return id;
};

/** O lado da família, no router de crianças (mesmo encadeamento de acesso). */
export function registerHandoffBottleRoutes(router: Router, service = defaultService): void {
  router.get('/:childId/handoff-bottles', asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.childId);
    jsonResponse(res, await service.list(req.params.childId, requireUserId(req)));
  }));
  router.post('/:childId/handoffs/:id/bottles', requireConsent, asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.childId);
    const handoffId = idOr404(req.params.id, 'Passagem de turno');
    jsonResponse(res, await service.create(req.params.childId, requireUserId(req), handoffId, req.body ?? {}), 201);
  }));
  router.delete('/:childId/handoff-bottles/:id', asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.childId);
    await service.remove(req.params.childId, requireUserId(req), idOr404(req.params.id, 'Garrafa'));
    res.status(204).send();
  }));
}

/** O lado de quem recebe: PÚBLICO, sem sessão, só com o token do link. */
export function buildPublicHandoffBottleRouter(service = defaultService, reads: PublicReadRecorder = accessLogService): Router {
  const router = Router();
  router.get('/public/:token', publicLinkLimiter, asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const { page, bottleId, childId } = await service.openPublic(req.params.token ?? '');
    await reads.recordPublicRead({ resourceType: 'handoff_bottles', resourceId: bottleId, childId });
    jsonResponse(res, page);
  }));
  router.post('/public/:token', publicLinkLimiter, asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    jsonResponse(res, await service.replyPublic(req.params.token ?? '', (req.body as { reply?: unknown } | undefined)?.reply));
  }));
  return router;
}

export const publicHandoffBottleRoutes = buildPublicHandoffBottleRouter();
