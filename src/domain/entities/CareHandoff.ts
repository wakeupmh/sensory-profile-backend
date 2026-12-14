import type { HandoffSummary } from '../handoff/handoffSummary';

export interface CareHandoffProps {
  id: string;
  userId: string;
  childId: string;
  authorUserId: string;
  /** Snapshot do nome de exibição; NULL para a família (nunca derivado de e-mail). */
  authorName: string | null;
  periodStart: Date;
  periodEnd: Date;
  summary: HandoffSummary;
  note: string | null;
  createdAt: Date;
}

/** Forma que sai pela API. `canDelete` é calculado para quem pede, nunca persistido. */
export interface CareHandoffView {
  id: string;
  childId: string;
  authorName: string | null;
  periodStart: string;
  periodEnd: string;
  summary: HandoffSummary;
  note: string | null;
  createdAt: string;
  canDelete: boolean;
}

export class CareHandoff {
  /** `actorUserId` é quem pede: só o autor pode apagar o próprio turno. */
  constructor(private readonly props: CareHandoffProps, private readonly actorUserId: string = '') {}

  toJSON(): CareHandoffView {
    const h = this.props;
    return {
      id: h.id,
      childId: h.childId,
      authorName: h.authorName,
      periodStart: h.periodStart.toISOString(),
      periodEnd: h.periodEnd.toISOString(),
      summary: h.summary,
      note: h.note,
      createdAt: h.createdAt.toISOString(),
      canDelete: h.authorUserId === this.actorUserId,
    };
  }
}
