import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';

import { NotificationPreferencesController } from '../controllers/NotificationPreferencesController';
import { NotificationPreferencesService } from '../../../application/services/NotificationPreferencesService';
import { PgUserProfileRepository } from '../../../infrastructure/repositories/PgUserProfileRepository';

const userProfileRepository = new PgUserProfileRepository();
const service = new NotificationPreferencesService(userProfileRepository);
const controller = new NotificationPreferencesController(service);

export { userProfileRepository };

const router = Router();
router.use(authMiddleware);

router.get('/', controller.get.bind(controller));
// PATCH é o que o frontend usa; PUT é o mesmo handler, para quem manda o verbo "de substituir".
router.patch('/', controller.update.bind(controller));
router.put('/', controller.update.bind(controller));

export default router;
