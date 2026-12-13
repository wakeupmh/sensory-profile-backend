import { Router } from 'express';
import { MedicalAppointmentController } from '../controllers/MedicalAppointmentController';
import { MedicalAppointmentService } from '../../../application/services/MedicalAppointmentService';
import { AppointmentPrepController } from '../controllers/AppointmentPrepController';
import { appointmentPrepService } from './appointmentPrepDeps';
import { PgMedicalAppointmentRepository } from '../../../infrastructure/repositories/PgMedicalAppointmentRepository';

const medicalAppointmentRepository = new PgMedicalAppointmentRepository();
const medicalAppointmentService = new MedicalAppointmentService(medicalAppointmentRepository);
const medicalAppointmentController = new MedicalAppointmentController(medicalAppointmentService);

const prepController = new AppointmentPrepController(appointmentPrepService);

const router = Router();
// authMiddleware applied by parent medicalRoutes.ts

router.get('/', medicalAppointmentController.list.bind(medicalAppointmentController));
router.get('/:id', medicalAppointmentController.getById.bind(medicalAppointmentController));
router.post('/', medicalAppointmentController.create.bind(medicalAppointmentController));
router.patch('/:id', medicalAppointmentController.update.bind(medicalAppointmentController));
router.delete('/:id', medicalAppointmentController.remove.bind(medicalAppointmentController));

// "Preparar a consulta": o acesso é decidido pela própria consulta (escopada).
router.get('/:id/prep', prepController.getPrep);
router.get('/:id/questions', prepController.listQuestions);
router.post('/:id/questions', prepController.addQuestion);
router.patch('/:id/questions/:questionId', prepController.updateQuestion);
router.delete('/:id/questions/:questionId', prepController.removeQuestion);

export default router;
