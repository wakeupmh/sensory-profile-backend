import { AppointmentQuestion } from '../entities/AppointmentQuestion';

export interface AppointmentQuestionCreateInput {
  id: string;
  userId: string;
  authorUserId?: string | null;
  childId: string;
  appointmentId: string;
  text: string;
  position?: number;
}

export interface AppointmentQuestionUpdateInput {
  text?: string;
  answer?: string | null;
  askedAt?: Date | null;
  position?: number;
}

export interface AppointmentQuestionRepository {
  save(input: AppointmentQuestionCreateInput): Promise<AppointmentQuestion>;
  findById(id: string, userId: string): Promise<AppointmentQuestion | null>;
  /** Escopada como qualquer listagem (dono / concessão do care team). */
  findAllByAppointment(appointmentId: string, userId: string): Promise<AppointmentQuestion[]>;
  /**
   * Sem escopo de usuário: só para quem JÁ provou acesso à criança por outro
   * caminho (o profissional com `child_shares`).
   */
  findAllByAppointmentUnscoped(appointmentId: string): Promise<AppointmentQuestion[]>;
  update(id: string, userId: string, input: AppointmentQuestionUpdateInput): Promise<AppointmentQuestion | null>;
  delete(id: string, userId: string): Promise<boolean>;
}
