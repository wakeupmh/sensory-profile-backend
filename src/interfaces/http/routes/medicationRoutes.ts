import { Router } from 'express';
import { MedicationController } from '../controllers/MedicationController';
import { MedicationService } from '../../../application/services/MedicationService';
import { PgMedicationRepository } from '../../../infrastructure/repositories/PgMedicationRepository';
import { PrescriptionReaderService } from '../../../application/services/PrescriptionReaderService';
import { PrescriptionController } from '../controllers/PrescriptionController';
import { PgDocumentRepository } from '../../../infrastructure/repositories/PgDocumentRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import pool from '../../../infrastructure/database/connection';
import { perUserLimiter } from '../middleware/rateLimiters';
import { requireConsent } from '../middleware/consentMiddleware';

const medicationRepository = new PgMedicationRepository();
const medicationService = new MedicationService(medicationRepository);
const medicationController = new MedicationController(medicationService);

const prescriptionController = new PrescriptionController(
  new PrescriptionReaderService(new PgDocumentRepository(), new S3StorageService(), pool),
);
const prescriptionReadLimiter = perUserLimiter({
  name: 'prescription-read',
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: 'Muitas leituras de receita. Tente novamente em uma hora.',
});

const router = Router();
// authMiddleware applied by parent medicalRoutes.ts

router.get('/', medicationController.list.bind(medicationController));
router.post(
  '/read-prescription',
  prescriptionReadLimiter,
  requireConsent,
  prescriptionController.readPrescription,
);
router.get('/:id', medicationController.getById.bind(medicationController));
router.post('/', medicationController.create.bind(medicationController));
router.patch('/:id', medicationController.update.bind(medicationController));
router.delete('/:id', medicationController.remove.bind(medicationController));

export default router;
