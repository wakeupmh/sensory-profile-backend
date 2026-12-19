import { Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { AboutMeService } from '../../../application/services/AboutMeService';
import { AboutMeController } from '../controllers/AboutMeController';
import { accessLogService, domainRouter } from './domainRouter';
import { requireConsent } from '../middleware/consentMiddleware';
import { publicLinkLimiter } from '../middleware/rateLimiters';

export const aboutMeService = new AboutMeService(pool);
export const aboutMeController = new AboutMeController(aboutMeService, accessLogService);

/** Monta as rotas; exportado para os testes montarem com um serviço próprio. */
export function buildAboutRouter(controller: AboutMeController): Router {
  const secure = domainRouter();
  secure.get('/children/:childId', controller.get);
  secure.put('/children/:childId', controller.save);
  secure.get('/children/:childId/suggestions', controller.suggestions);
  secure.get('/children/:childId/shares', controller.listShares);
  secure.post('/children/:childId/shares', requireConsent, controller.createShare);
  secure.get('/children/:childId/shares/:id/token', controller.revealToken);
  secure.delete('/children/:childId/shares/:id', controller.revokeShare);

  // `/public/:token` é PÚBLICA (quem abre o link não tem sessão) e por isso
  // fica fora do encadeamento, registrada antes dele — como /consolidated/shared.
  const router = Router();
  router.get('/public/:token', publicLinkLimiter, controller.getPublic);
  router.use(secure);
  return router;
}

export default buildAboutRouter(aboutMeController);
