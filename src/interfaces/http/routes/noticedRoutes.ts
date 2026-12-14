import type { Router } from 'express';
import { NoticedController } from '../controllers/NoticedController';
import type { NoticedService } from '../../../application/services/NoticedService';

/** `GET /:childId/noticed` no router de crianças (mesmo encadeamento de acesso). */
export function registerNoticedRoutes(router: Router, service: NoticedService): void {
  router.get('/:childId/noticed', new NoticedController(service).getNoticed);
}
