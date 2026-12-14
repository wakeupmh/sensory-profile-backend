/**
 * How the carer said they were, on the same 1–5 tide the child's mood uses
 * (1 = rough sea, 5 = calm). Private to the person who wrote it.
 */
export interface CaregiverCheckInProps {
  id: string;
  userId: string;
  level: number;
  note: string | null;
  createdAt: Date;
}

export class CaregiverCheckIn {
  constructor(private readonly props: CaregiverCheckInProps) {}

  /** What the owner sees: their own entry, without the account id. */
  toJSON(): { id: string; level: number; note: string | null; createdAt: Date } {
    const { id, level, note, createdAt } = this.props;
    return { id, level, note, createdAt };
  }
}
