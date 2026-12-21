import { domainRouter, accessLogService, caregiverShareService } from './domainRouter';
import { accountExportLimiter } from '../middleware/rateLimiters';
import { requireOwnUserId } from '../controllers/controllerUtils';
import { ChildController } from '../controllers/ChildController';
import { AccountController } from '../controllers/AccountController';
import { ChildService } from '../../../application/services/ChildService';
import { ChildProfileService } from '../../../application/services/ChildProfileService';
import { AccountErasureService } from '../../../application/services/AccountErasureService';
import { DataExportService } from '../../../application/services/DataExportService';
import { PgChildRepository } from '../../../infrastructure/repositories/PgChildRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import pool from '../../../infrastructure/database/connection';
import { registerPatternRoutes } from './patternRoutes';
import { PatternService } from '../../../application/services/PatternService';
import { registerMomentsRoutes } from './momentsRoutes';
import { MomentsService } from '../../../application/services/MomentsService';
import { registerNoticedRoutes } from './noticedRoutes';
import { NoticedService } from '../../../application/services/NoticedService';
import { registerHandoffRoutes } from './handoffRoutes';
import { registerHandoffBottleRoutes } from './handoffBottleRoutes';
import { registerMedicationDoseRoutes } from './medicationDoseRoutes';
import { MedicationDoseService } from '../../../application/services/MedicationDoseService';
import { CareHandoffService } from '../../../application/services/CareHandoffService';
import { PgCareHandoffRepository } from '../../../infrastructure/repositories/PgCareHandoffRepository';

import { ChildShareController } from '../controllers/ChildShareController';
import { ChildShareService } from '../../../application/services/ChildShareService';
import { PgChildShareRepository } from '../../../infrastructure/repositories/PgChildShareRepository';
import { professionalRepository, professionalService } from './professionalRoutes';

import { ProfessionalNoteController } from '../controllers/ProfessionalNoteController';
import { ProfessionalNoteService } from '../../../application/services/ProfessionalNoteService';
import { PgProfessionalNoteRepository } from '../../../infrastructure/repositories/PgProfessionalNoteRepository';
import { AccessLogController } from '../controllers/AccessLogController';

import { CaregiverShareController } from '../controllers/CaregiverShareController';
import { requireConsent } from '../middleware/consentMiddleware';

const repo = new PgChildRepository();
const service = new ChildService(repo);
const profileService = new ChildProfileService(pool);
const storageService = new S3StorageService();
const erasureService = new AccountErasureService(pool, storageService);
const controller = new ChildController(service, profileService, erasureService);

const exportService = new DataExportService(pool, storageService);
export const accountController = new AccountController(exportService, erasureService);

const childShareRepository = new PgChildShareRepository();
const childShareService = new ChildShareService(childShareRepository, professionalRepository, pool);
const childShareController = new ChildShareController(childShareService);

const professionalNoteRepository = new PgProfessionalNoteRepository();
const professionalNoteService = new ProfessionalNoteService(professionalNoteRepository, childShareRepository, pool);

const professionalNoteController = new ProfessionalNoteController(
  professionalNoteService,
  professionalService,
  accessLogService,
);
const accessLogController = new AccessLogController(accessLogService);

const caregiverShareController = new CaregiverShareController(caregiverShareService);

// `accessLogService` e `caregiverShareService` passaram a nascer em
// `domainRouter` (a delegação precisa dos dois); seguem reexportados daqui
// para não mudar o endereço de quem já os importava.
export {
  childShareRepository,
  childShareService,
  professionalNoteService,
  accessLogService,
  caregiverShareService,
  erasureService,
};

const router = domainRouter();

router.get('/', controller.list.bind(controller));
router.post('/', controller.create.bind(controller));
router.get('/:childId/profile', controller.getProfile.bind(controller));
router.get('/:childId/timeline', controller.getTimeline.bind(controller));
registerPatternRoutes(router, new PatternService(pool));
registerMomentsRoutes(router, new MomentsService(pool));
registerNoticedRoutes(router, new NoticedService(pool));
registerHandoffRoutes(router, new CareHandoffService(new PgCareHandoffRepository(), pool));
registerHandoffBottleRoutes(router);
registerMedicationDoseRoutes(router, new MedicationDoseService(pool));
router.get(
  '/:childId/export',
  accountExportLimiter,
  (req, _res, next) => {
    try {
      requireOwnUserId(req);
      next();
    } catch (err) {
      next(err);
    }
  },
  accountController.exportChild.bind(accountController),
);
router.get('/:childId/shares', childShareController.list.bind(childShareController));
router.post('/:childId/shares', requireConsent, childShareController.grant.bind(childShareController));
router.delete('/:childId/shares/:professionalId', childShareController.revoke.bind(childShareController));
router.get('/:childId/notes', professionalNoteController.listForOwner.bind(professionalNoteController));
router.get('/:childId/access-logs', accessLogController.list.bind(accessLogController));
router.post('/:childId/caregivers', caregiverShareController.invite.bind(caregiverShareController));
router.get('/:childId/caregivers', caregiverShareController.list.bind(caregiverShareController));
router.delete('/:childId/caregivers/:id', caregiverShareController.revoke.bind(caregiverShareController));
router.get('/:id', controller.get.bind(controller));
router.put('/:id', controller.update.bind(controller));
router.delete('/:id', controller.delete.bind(controller));

export default router;
