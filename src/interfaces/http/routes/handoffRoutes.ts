import type { Router } from 'express';
import { CareHandoffController } from '../controllers/CareHandoffController';
import type { CareHandoffService } from '../../../application/services/CareHandoffService';

/** Rotas de "Passar o turno" no router de crianças (mesmo encadeamento de acesso). */
export function registerHandoffRoutes(router: Router, service: CareHandoffService): void {
  const controller = new CareHandoffController(service);
  router.get('/:childId/handoffs/draft', controller.draft);
  router.post('/:childId/handoffs', controller.create);
  router.get('/:childId/handoffs', controller.list);
  router.delete('/:childId/handoffs/:id', controller.remove);
}
