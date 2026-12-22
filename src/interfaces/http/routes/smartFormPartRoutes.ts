import { Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { SmartFormPartService } from '../../../application/services/SmartFormPartService';
import { SmartFormPartController } from '../controllers/SmartFormPartController';
import { accessLogService, domainRouter } from './domainRouter';
import { requireConsent } from '../middleware/consentMiddleware';
import { pushNotifier } from './notifier';
import { publicLinkLimiter } from '../middleware/rateLimiters';

/** Mounts the routes; exported so tests can mount them with their own service. */
export function buildSmartFormPartRouter(controller: SmartFormPartController): Router {
  const secure = domainRouter();
  secure.get('/submissions/:submissionId', controller.list);
  secure.post('/submissions/:submissionId', requireConsent, controller.create);
  secure.delete('/submissions/:submissionId/:id', controller.remove);

  // `/public/:token` is PUBLIC (whoever opens the link has no session), so it
  // sits outside the domain chain, registered before it, as in aboutRoutes.
  const router = Router();
  router.get('/public/:token', publicLinkLimiter, controller.getPublic);
  router.post('/public/:token', publicLinkLimiter, controller.answerPublic);
  router.use(secure);
  return router;
}

export default buildSmartFormPartRouter(new SmartFormPartController(new SmartFormPartService(pool, undefined, pushNotifier), accessLogService));
