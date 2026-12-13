import { Entity } from './Entity';

export interface AppointmentQuestionProps {
  id: string;
  userId: string;
  /** `sub` de quem escreveu, quando difere do dono (`userId`). */
  authorUserId: string | null;
  childId: string;
  appointmentId: string;
  text: string;
  answer: string | null;
  /** Quando foi feita durante a consulta; NULL = ainda não perguntada. */
  askedAt: Date | null;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}

export class AppointmentQuestion extends Entity<AppointmentQuestionProps> {
  getId(): string { return this.props.id; }
  getUserId(): string { return this.props.userId; }
  getChildId(): string { return this.props.childId; }
  getAppointmentId(): string { return this.props.appointmentId; }
  getText(): string { return this.props.text; }
  getAnswer(): string | null { return this.props.answer; }
  getAskedAt(): Date | null { return this.props.askedAt; }
  isAsked(): boolean { return this.props.askedAt !== null; }
}
