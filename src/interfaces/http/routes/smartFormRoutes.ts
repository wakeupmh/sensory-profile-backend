import pool from '../../../infrastructure/database/connection';
import { PgSmartFormRepository } from '../../../infrastructure/repositories/PgSmartFormRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { ConsolidatedReportService } from '../../../application/services/ConsolidatedReportService';
import { SmartFormService } from '../../../application/services/SmartFormService';
import { SmartFormController } from '../controllers/SmartFormController';
import { requireConsent } from '../middleware/consentMiddleware';
import { perUserLimiter } from '../middleware/rateLimiters';
import { domainRouter } from './domainRouter';

const HOUR = 60 * 60 * 1000;
const smartFormConverseLimiter = perUserLimiter({
  name: 'smart-form-converse',
  windowMs: HOUR,
  max: 60,
  message: 'Muitas mensagens no preenchimento assistido. Tente novamente em uma hora.',
});

const repo = new PgSmartFormRepository();
const storage = new S3StorageService();
const consolidatedService = new ConsolidatedReportService(pool);
const service = new SmartFormService(repo, storage, consolidatedService, pool);
const controller = new SmartFormController(service);

const router = domainRouter();

router.get('/submissions', controller.listSubmissions.bind(controller));
router.post('/submissions', controller.createSubmission.bind(controller));
router.get('/submissions/:id', controller.getSubmission.bind(controller));
router.patch('/submissions/:id', controller.updateSubmission.bind(controller));
router.post(
  '/submissions/:id/converse',
  smartFormConverseLimiter,
  requireConsent,
  controller.converseSubmission.bind(controller),
);
router.post('/submissions/:id/complete', controller.completeSubmission.bind(controller));
router.delete('/submissions/:id', controller.deleteSubmission.bind(controller));

export default router;
