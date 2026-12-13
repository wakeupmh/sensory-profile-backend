import pool from '../../../infrastructure/database/connection';
import { AppointmentPrepService } from '../../../application/services/AppointmentPrepService';
import { ConsolidatedReportService } from '../../../application/services/ConsolidatedReportService';
import { PgAppointmentQuestionRepository } from '../../../infrastructure/repositories/PgAppointmentQuestionRepository';
import { PgMedicalAppointmentRepository } from '../../../infrastructure/repositories/PgMedicalAppointmentRepository';

/** Uma instância só, compartilhada pela rota da família e pela do profissional. */
export const appointmentPrepService = new AppointmentPrepService(
  pool,
  new PgMedicalAppointmentRepository(),
  new PgAppointmentQuestionRepository(),
  new ConsolidatedReportService(pool),
);
