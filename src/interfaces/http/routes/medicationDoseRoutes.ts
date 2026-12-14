import type { Router } from 'express';
import { MedicationDoseController } from '../controllers/MedicationDoseController';
import type { MedicationDoseService } from '../../../application/services/MedicationDoseService';

/** "Dei agora" no router de crianças (mesmo encadeamento de acesso do turno). */
export function registerMedicationDoseRoutes(router: Router, service: MedicationDoseService): void {
  const controller = new MedicationDoseController(service);
  router.get('/:childId/medication-doses', controller.list);
  router.post('/:childId/medication-doses', controller.give);
  router.delete('/:childId/medication-doses/:id', controller.remove);
}
