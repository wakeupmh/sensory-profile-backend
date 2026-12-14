import { Request, Response } from 'express';
import { MomentsService } from '../../../application/services/MomentsService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { AuthenticationError } from '../../../infrastructure/utils/errors/CustomErrors';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

/**
 * Quem olha, de fato: sob delegação `requireUserId` devolve o DONO, mas o
 * "já vi" é de cada pessoa. Por isso o visualizador vem de `req.userId`.
 */
function viewerUserId(req: Request): string {
  if (!req.userId) throw new AuthenticationError();
  return req.userId;
}

export class MomentsController {
  constructor(private readonly service: MomentsService) {}

  getMoments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const accessUserId = requireUserId(req);
    const viewerId = viewerUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    jsonResponse(res, await this.service.getMoments(childId, accessUserId, viewerId));
  });

  markSeen = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const accessUserId = requireUserId(req);
    const viewerId = viewerUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    const body = (req.body ?? {}) as { keys?: unknown };
    await this.service.markSeen(childId, accessUserId, viewerId, body.keys);
    res.status(204).send();
  });
}
