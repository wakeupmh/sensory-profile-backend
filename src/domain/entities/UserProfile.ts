import { Entity } from './Entity';

export interface UserProfileProps {
  userId: string;
  email: string | null;
  reminderEmailsEnabled: boolean;
  /** "Dia difícil": até quando os avisos ficam em silêncio. NULL = sem modo calmo. */
  calmUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export class UserProfile extends Entity<UserProfileProps, 'userId' | 'createdAt' | 'updatedAt'> {

  protected hiddenFields() {
    return ['userId', 'createdAt', 'updatedAt'] as const;
  }

  getUserId(): string { return this.props.userId; }
  getEmail(): string | null { return this.props.email; }
  isReminderEmailsEnabled(): boolean { return this.props.reminderEmailsEnabled; }
  getCalmUntil(): Date | null { return this.props.calmUntil; }

  /** Modo calmo ativo agora: `calm_until` ainda no futuro. */
  isCalm(now: Date = new Date()): boolean {
    return this.props.calmUntil !== null && this.props.calmUntil.getTime() > now.getTime();
  }

}
