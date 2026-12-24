import { Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { PgSmartFormRepository } from '../../../infrastructure/repositories/PgSmartFormRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { ConsolidatedReportService } from '../../../application/services/ConsolidatedReportService';
import { SmartFormService } from '../../../application/services/SmartFormService';
import { SmartFormController } from '../controllers/SmartFormController';
import { authMiddleware } from '../middleware/authMiddleware';
import { perUserLimiter, uploadUrlLimiter } from '../middleware/rateLimiters';
import { requireConsent } from '../middleware/consentMiddleware';

const HOUR = 60 * 60 * 1000;
const smartFormParseLimiter = perUserLimiter({
  name: 'smart-form-parse',
  windowMs: HOUR,
  max: 20,
  message: 'Muitas análises de formulário. Tente novamente em uma hora.',
});

const repo = new PgSmartFormRepository();
const storage = new S3StorageService();
const consolidatedService = new ConsolidatedReportService(pool);
const service = new SmartFormService(repo, storage, consolidatedService, pool);
const controller = new SmartFormController(service);

/**
 * Modelos de formulário (`smart_form_templates`) são do titular da conta
 * (sem `child_id`), reutilizáveis entre crianças. Ficam apenas atrás de
 * `authMiddleware` (e o controller exige `requireOwnUserId`) para que
 * delegação ou concessão do care team de uma criança nunca altere a biblioteca
 * de modelos da conta.
 */
const router = Router();
router.use(authMiddleware);

router.post('/', uploadUrlLimiter, controller.requestTemplateUpload.bind(controller));
router.get('/', controller.listTemplates.bind(controller));
router.post('/:id/parse', smartFormParseLimiter, requireConsent, controller.startParsing.bind(controller));
router.post('/:id/retry-failed-pages', smartFormParseLimiter, requireConsent, controller.retryFailedPages.bind(controller));
router.get('/:id', controller.getTemplate.bind(controller));
router.get('/:id/source-url', controller.getTemplateSourceUrls.bind(controller));
router.delete('/:id', controller.deleteTemplate.bind(controller));

export default router;
