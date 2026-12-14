import type { Router } from 'express';
import { MomentsController } from '../controllers/MomentsController';
import type { MomentsService } from '../../../application/services/MomentsService';

/** `GET /:childId/moments` no router de crianças (mesmo encadeamento de acesso). */
export function registerMomentsRoutes(router: Router, service: MomentsService): void {
  router.get('/:childId/moments', new MomentsController(service).getMoments);
}
