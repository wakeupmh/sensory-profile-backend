import { PgLearningRepository } from '../../../infrastructure/repositories/PgLearningRepository';
import { LearningService } from '../../../application/services/LearningService';
import { LearningController } from '../controllers/LearningController';
import { perUserLimiter } from '../middleware/rateLimiters';
import { domainRouter } from './domainRouter';
import { requireConsent } from '../middleware/consentMiddleware';

const learningRepo = new PgLearningRepository();
const learningService = new LearningService(learningRepo);
const controller = new LearningController(learningService);

const HOUR = 60 * 60 * 1000;
const extractLearningsLimiter = perUserLimiter({
  name: 'extract-learnings',
  windowMs: HOUR,
  max: 10,
  message: 'Muitas solicitações de extração de aprendizados. Tente novamente em uma hora.',
});

const router = domainRouter();

// Registered before '/:id' routes so '/extract' is never matched as an ':id'.
router.post('/extract', extractLearningsLimiter, requireConsent, controller.extract.bind(controller));

router.get('/', controller.list.bind(controller));
router.get('/:id', controller.getById.bind(controller));
router.post('/', controller.create.bind(controller));
router.patch('/:id', controller.update.bind(controller));
router.delete('/:id', controller.remove.bind(controller));
router.post('/:id/apply', controller.recordApplied.bind(controller));

export default router;
