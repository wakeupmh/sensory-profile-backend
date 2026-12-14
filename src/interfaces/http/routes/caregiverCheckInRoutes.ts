import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import { CaregiverCheckInController } from '../controllers/CaregiverCheckInController';
import { CaregiverCheckInService } from '../../../application/services/CaregiverCheckInService';
import { PgCaregiverCheckInRepository } from '../../../infrastructure/repositories/PgCaregiverCheckInRepository';

/**
 * The carer's own check-ins. Only `authMiddleware`: no delegation and no
 * care-team scope is mounted here, on purpose. Private to the caller.
 */
export function buildCaregiverCheckInRouter(service = new CaregiverCheckInService(new PgCaregiverCheckInRepository())): Router {
  const controller = new CaregiverCheckInController(service);
  const router = Router();
  router.use(authMiddleware);
  router.get('/', controller.list);
  router.post('/', controller.create);
  router.delete('/:id', controller.remove);
  return router;
}

export default buildCaregiverCheckInRouter();
