import type { Router } from 'express';
import { PatternController } from '../controllers/PatternController';
import type { PatternService } from '../../../application/services/PatternService';

/**
 * Pendura `GET /:childId/patterns` num router que JÁ tem o encadeamento de
 * domínio (`childRoutes`), em vez de montar um segundo `domainRouter` sob
 * `/api/children` — que rodaria auth/delegação/care team duas vezes.
 */
export function registerPatternRoutes(router: Router, service: PatternService): void {
  const controller = new PatternController(service);
  router.get('/:childId/patterns', controller.getPatterns);
}
