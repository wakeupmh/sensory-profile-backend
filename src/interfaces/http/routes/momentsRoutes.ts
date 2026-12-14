import type { Router } from 'express';
import { MomentsController } from '../controllers/MomentsController';
import type { MomentsService } from '../../../application/services/MomentsService';

/** `GET /:childId/moments` e `POST /:childId/moments/seen` no router de crianças (mesmo encadeamento de acesso). */
export function registerMomentsRoutes(router: Router, service: MomentsService): void {
  const controller = new MomentsController(service);
  router.get('/:childId/moments', controller.getMoments);
  router.post('/:childId/moments/seen', controller.markSeen);
}
