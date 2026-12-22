import { Entity } from './Entity';

export type ReminderStatus = 'pending' | 'done' | 'dismissed';

export interface ReminderProps {
  id: string;
  userId: string;
  /** `sub` de quem escreveu, quando difere do dono (`userId`). NULL = dono, ou anterior ao care team. */
  authorUserId: string | null;
  childId: string;
  title: string;
  /** Um dia (o dia UTC deste valor) ou, com `hasTime`, um instante. */
  dueAt: Date;
  hasTime: boolean;
  status: ReminderStatus;
  resourceType: string | null;
  resourceId: string | null;
  notes: string | null;
  /** `sub` de quem deve cuidar disto, quando não é o próprio dono. NULL = ninguém em especial. */
  assigneeUserId: string | null;
  /** Nome do responsável no momento da atribuição (até 80 caracteres). */
  assigneeName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class Reminder extends Entity<ReminderProps> {

  getId(): string { return this.props.id; }
  getUserId(): string { return this.props.userId; }
  getAuthorUserId(): string | null { return this.props.authorUserId; }
  getChildId(): string { return this.props.childId; }
  getTitle(): string { return this.props.title; }
  getDueAt(): Date { return this.props.dueAt; }
  getHasTime(): boolean { return this.props.hasTime; }
  getStatus(): ReminderStatus { return this.props.status; }
  getResourceType(): string | null { return this.props.resourceType; }
  getResourceId(): string | null { return this.props.resourceId; }
  getNotes(): string | null { return this.props.notes; }
  getAssigneeUserId(): string | null { return this.props.assigneeUserId; }
  getAssigneeName(): string | null { return this.props.assigneeName; }
  getCreatedAt(): Date { return this.props.createdAt; }
  getUpdatedAt(): Date { return this.props.updatedAt; }

}
