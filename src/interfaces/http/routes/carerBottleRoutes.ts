import { Request, Response, Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { CarerBottleService } from '../../../application/services/CarerBottleService';
import { PgCaregiverCheckInRepository } from '../../../infrastructure/repositories/PgCaregiverCheckInRepository';
import { ownUserId, UUID_REGEX } from '../controllers/controllerUtils';
import { jsonResponse } from '../utils/response';
import { authMiddleware } from '../middleware/authMiddleware';

const bottleId = (req: Request): string => {
  const { id } = req.params;
  if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Garrafa');
  return id;
};

/**
 * "Garrafa ao mar", a pessoal. Só `authMiddleware`, como os check-ins: nem
 * delegação nem equipe, de propósito. Privada de quem escreveu.
 */
export function buildCarerBottleRouter(service = new CarerBottleService(pool, new PgCaregiverCheckInRepository())): Router {
  const router = Router();
  router.use(authMiddleware);
  router.get('/', asyncHandler(async (req: Request, res: Response) => {
    jsonResponse(res, await service.shelf(ownUserId(req)));
  }));
  router.post('/', asyncHandler(async (req: Request, res: Response) => {
    jsonResponse(res, await service.create(ownUserId(req), (req.body as { body?: unknown } | undefined)?.body), 201);
  }));
  router.post('/:id/open', asyncHandler(async (req: Request, res: Response) => {
    jsonResponse(res, await service.open(ownUserId(req), bottleId(req)));
  }));
  router.delete('/:id', asyncHandler(async (req: Request, res: Response) => {
    await service.remove(ownUserId(req), bottleId(req));
    res.status(204).send();
  }));
  return router;
}

export default buildCarerBottleRouter();
