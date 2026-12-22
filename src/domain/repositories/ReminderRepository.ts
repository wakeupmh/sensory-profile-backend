import { Reminder, ReminderStatus } from '../entities/Reminder';

export interface ReminderCreateInput {
  id: string;
  userId: string;
  /** Ver ReminderProps.authorUserId — omitido/undefined vira NULL no repositório. */
  authorUserId?: string | null;
  childId: string;
  title: string;
  dueAt: Date;
  hasTime?: boolean;
  status?: ReminderStatus;
  resourceType?: string | null;
  resourceId?: string | null;
  notes?: string | null;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
}

export interface ReminderUpdateInput {
  title?: string;
  dueAt?: Date;
  hasTime?: boolean;
  status?: ReminderStatus;
  notes?: string | null;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
}

/** Lembrete atribuído a alguém, com o primeiro nome da criança (para a lista "é comigo"). */
export interface AssignedReminder {
  reminder: Reminder;
  childFirstName: string | null;
}

/** Lembrete com hora que venceu, e quem deve ser avisado. */
export interface DueTimedReminder {
  reminder: Reminder;
  notifyUserId: string;
}

/** Janela de vencimento; `undefined` deixa o lado aberto. */
export interface DueRange {
  from?: Date;
  to?: Date;
}

export interface ReminderFilters {
  childId?: string;
  status?: ReminderStatus;
}

export interface ReminderRepository {
  save(input: ReminderCreateInput): Promise<Reminder>;
  findById(id: string, userId: string): Promise<Reminder | null>;
  findAllByUser(userId: string, filters: ReminderFilters): Promise<Reminder[]>;
  update(id: string, userId: string, input: ReminderUpdateInput): Promise<Reminder | null>;
  delete(id: string, userId: string): Promise<boolean>;
  /**
   * Pendentes atribuídos a `assigneeUserId`, de QUALQUER dono (inclusive o
   * próprio). Não passa pelo escopo da requisição: a chave é quem é o
   * responsável, não a conta que está logada.
   */
  findAssignedTo(assigneeUserId: string, range: DueRange): Promise<AssignedReminder[]>;
  /** Com hora marcada, pendentes e vencidos entre `from` e `to`, de todas as contas (só o agendador). */
  findTimedDue(from: Date, to: Date): Promise<DueTimedReminder[]>;
  /** Mudou de data: esquece o que já foi avisado, para avisar de novo. */
  forgetNotices(id: string): Promise<void>;
  /** Marca como feito um lembrete atribuído a `assigneeUserId`, enquanto ele ainda cuida da criança. */
  markAssignedDone(id: string, assigneeUserId: string): Promise<boolean>;
}
