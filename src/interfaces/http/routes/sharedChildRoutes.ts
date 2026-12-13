import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import pool from '../../../infrastructure/database/connection';

import { SharedChildController } from '../controllers/SharedChildController';
import { SharedChildDataService } from '../../../application/services/SharedChildDataService';
import { professionalService } from './professionalRoutes';
import { childShareRepository, professionalNoteService, accessLogService } from './childRoutes';

import { appointmentPrepService } from './appointmentPrepDeps';
import { goalCommentController } from './goalRoutes';
import { ProfessionalNoteController } from '../controllers/ProfessionalNoteController';

const dataService = new SharedChildDataService(pool);
const controller = new SharedChildController(professionalService, childShareRepository, dataService, accessLogService, appointmentPrepService);

const professionalNoteController = new ProfessionalNoteController(
  professionalNoteService,
  professionalService,
  accessLogService,
);

const router = Router();
router.use(authMiddleware);

router.get('/', controller.listSharedChildren.bind(controller));
router.get('/dashboard', controller.getDashboard.bind(controller));
router.post('/:childId/seen', controller.markSeen.bind(controller));
router.get('/:childId/assessments', controller.getAssessments.bind(controller));
router.get('/:childId/daily-logs', controller.getDailyLogs.bind(controller));
router.get('/:childId/therapy', controller.getTherapy.bind(controller));
router.get('/:childId/medical', controller.getMedical.bind(controller));
router.get('/:childId/appointments/:appointmentId/prep', controller.getAppointmentPrep.bind(controller));
router.get('/:childId/development', controller.getDevelopment.bind(controller));
router.get('/:childId/goals', controller.getGoals.bind(controller));

// Two-way goal notes: the professional writes their OWN comments, never the goal.
const goalComments = goalCommentController.shared;
router.get('/:childId/goals/:goalId/comments', goalComments.list);
router.post('/:childId/goals/:goalId/comments', goalComments.create);
router.patch('/:childId/goals/:goalId/comments/:commentId', goalComments.update);
router.delete('/:childId/goals/:goalId/comments/:commentId', goalComments.remove);

// Limited write: professional-authored notes, never mutating the owner's own records.
router.post('/:childId/notes', professionalNoteController.create.bind(professionalNoteController));
router.get('/:childId/notes', professionalNoteController.listMine.bind(professionalNoteController));

export default router;
