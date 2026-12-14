import { Entity } from './Entity';

export type InsuranceDenialStatus = 'open' | 'appealed' | 'resolved';

export interface InsuranceDenialProps {
  id: string;
  userId: string;
  /** `sub` de quem registrou, quando difere do dono (`userId`). NULL = dono, ou anterior ao care team. */
  authorUserId: string | null;
  childId: string;
  deniedOn: string;
  insurer: string | null;
  item: string;
  protocol: string | null;
  reason: string | null;
  status: InsuranceDenialStatus;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Negativa do plano de saúde para uma criança. Dono e autor ficam fora da resposta. */
export class InsuranceDenial extends Entity<InsuranceDenialProps, 'userId' | 'authorUserId'> {

  protected hiddenFields() {
    return ['userId', 'authorUserId'] as const;
  }

  getId(): string { return this.props.id; }
  getUserId(): string { return this.props.userId; }
  getAuthorUserId(): string | null { return this.props.authorUserId; }
  getChildId(): string { return this.props.childId; }
  getDeniedOn(): string { return this.props.deniedOn; }
  getItem(): string { return this.props.item; }
  getStatus(): InsuranceDenialStatus { return this.props.status; }
  getCreatedAt(): Date { return this.props.createdAt; }
  getUpdatedAt(): Date { return this.props.updatedAt; }

}
