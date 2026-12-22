import { Request, Response, Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { RepliesService } from '../../../application/services/RepliesService';
import { ownUserId, UUID_REGEX } from '../controllers/controllerUtils';
import { jsonResponse } from '../utils/response';
import { authMiddleware } from '../middleware/authMiddleware';

/**
 * "O que voltou para mim": atravessa crianças e donos, como os lembretes
 * atribuídos, então fica fora do domainRouter. O próprio serviço confere se a
 * pessoa ainda alcança cada criança.
 */
export function buildRepliesRouter(service = new RepliesService(pool)): Router {
  const router = Router();
  router.use(authMiddleware);
  router.get('/', asyncHandler(async (req: Request, res: Response) => {
    jsonResponse(res, await service.listUnseen(ownUserId(req)));
  }));
  router.post('/:kind/:id/seen', asyncHandler(async (req: Request, res: Response) => {
    const { kind, id } = req.params;
    if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Resposta');
    await service.markSeen(ownUserId(req), kind ?? '', id);
    res.status(204).send();
  }));
  return router;
}

export default buildRepliesRouter();
