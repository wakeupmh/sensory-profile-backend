import { domainRouter } from './domainRouter';
import pool from '../../../infrastructure/database/connection';

import { ReminderController } from '../controllers/ReminderController';
import { ReminderService } from '../../../application/services/ReminderService';
import { UpcomingReminderService } from '../../../application/services/UpcomingReminderService';
import { ReminderPeopleService } from '../../../application/services/ReminderPeopleService';
import { PgReminderRepository } from '../../../infrastructure/repositories/PgReminderRepository';

const reminderRepository = new PgReminderRepository();
const reminderPeopleService = new ReminderPeopleService(pool);
const reminderService = new ReminderService(reminderRepository, reminderPeopleService);
const upcomingReminderService = new UpcomingReminderService(pool, reminderRepository);
const reminderController = new ReminderController(reminderService, upcomingReminderService, reminderPeopleService);

const router = domainRouter();

// Registered before '/:id' for readability (two segments, no path collision).
router.get('/upcoming', reminderController.getUpcoming.bind(reminderController));
// "Quem cuida disso" — antes de '/:id' pelo mesmo motivo. "É comigo" fica num
// router à parte (reminderAssignedRoutes.ts), montado antes deste no app.
router.get('/people', reminderController.getPeople.bind(reminderController));

router.get('/', reminderController.list.bind(reminderController));
router.post('/', reminderController.create.bind(reminderController));
router.get('/:id', reminderController.getById.bind(reminderController));
router.patch('/:id', reminderController.update.bind(reminderController));
router.delete('/:id', reminderController.remove.bind(reminderController));

export default router;
