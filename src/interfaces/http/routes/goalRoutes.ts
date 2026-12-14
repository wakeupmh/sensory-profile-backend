import { domainRouter } from './domainRouter';

import { GoalController } from '../controllers/GoalController';
import { GoalService } from '../../../application/services/GoalService';
import { PgGoalRepository } from '../../../infrastructure/repositories/PgGoalRepository';

import { GoalProgressController } from '../controllers/GoalProgressController';
import { GoalProgressService } from '../../../application/services/GoalProgressService';
import { PgGoalProgressEntryRepository } from '../../../infrastructure/repositories/PgGoalProgressEntryRepository';

import { GoalCommentController } from '../controllers/GoalCommentController';
import { GoalCommentService } from '../../../application/services/GoalCommentService';
import { PgGoalCommentRepository } from '../../../infrastructure/repositories/PgGoalCommentRepository';
import { PgChildShareRepository } from '../../../infrastructure/repositories/PgChildShareRepository';
import { professionalService } from './professionalRoutes';
import { accessLogService } from './domainRouter';

export const goalRepository = new PgGoalRepository();
const goalService = new GoalService(goalRepository);
const goalController = new GoalController(goalService);

const goalProgressRepository = new PgGoalProgressEntryRepository();
const goalProgressService = new GoalProgressService(goalProgressRepository, goalRepository);
const goalProgressController = new GoalProgressController(goalProgressService);

export const goalCommentService = new GoalCommentService(
  new PgGoalCommentRepository(),
  goalRepository,
  new PgChildShareRepository(),
);
export const goalCommentController = new GoalCommentController(goalCommentService, professionalService, accessLogService);

const router = domainRouter();

router.get('/', goalController.list.bind(goalController));
router.post('/', goalController.create.bind(goalController));
router.get('/:id', goalController.getById.bind(goalController));
router.patch('/:id', goalController.update.bind(goalController));
router.delete('/:id', goalController.remove.bind(goalController));

router.get('/:goalId/progress', goalProgressController.list.bind(goalProgressController));
router.post('/:goalId/progress', goalProgressController.create.bind(goalProgressController));
router.get('/:goalId/progress/summary', goalProgressController.getSummary.bind(goalProgressController));
router.delete('/:goalId/progress/:entryId', goalProgressController.remove.bind(goalProgressController));

const comments = goalCommentController.household;
router.get('/:goalId/comments', comments.list);
router.post('/:goalId/comments', comments.create);
router.patch('/:goalId/comments/:commentId', comments.update);
router.delete('/:goalId/comments/:commentId', comments.remove);
router.put('/:goalId/comments/:commentId/thanks', comments.thank);
router.delete('/:goalId/comments/:commentId/thanks', comments.unthank);

export default router;
