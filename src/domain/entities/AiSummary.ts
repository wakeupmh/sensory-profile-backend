import { Entity } from './Entity';

export interface AiSummaryProps {
  id: string;
  userId: string;
  /** `sub` de quem gerou, quando difere do dono. NULL = o próprio dono. */
  authorUserId: string | null;
  childId: string;
  periodFrom: Date;
  periodTo: Date;
  modelId: string;
  content: string;
  createdAt: Date;
}

export class AiSummary extends Entity<AiSummaryProps, 'userId' | 'authorUserId'> {

  protected hiddenFields() {
    return ['userId', 'authorUserId'] as const;
  }

  getId(): string { return this.props.id; }
  getChildId(): string { return this.props.childId; }

}
