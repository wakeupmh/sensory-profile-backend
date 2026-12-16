import { v7 as uuidv7 } from 'uuid';
import { CaregiverCheckInProps } from '../../domain/entities/CaregiverCheckIn';
import { CaregiverCheckInRepository } from '../../infrastructure/repositories/PgCaregiverCheckInRepository';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { appDay } from '../../infrastructure/utils/date';

export const CHECKIN_WINDOW_DAYS = 30;
export const NOTE_MAX = 280;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 1–2 on the tide is a rough day. */
export const isLow = (level: number): boolean => level <= 2;

/**
 * The kind nudge: 3 or more of the last 5 check-ins were rough. Entries must
 * be newest first. Never a diagnosis: the client only shows a gentle message
 * and a self-care page.
 */
export function shouldNudge(entriesNewestFirst: Pick<CaregiverCheckInProps, 'level'>[]): boolean {
  return entriesNewestFirst.slice(0, 5).filter((e) => isLow(e.level)).length >= 3;
}

/** Same calendar day in São Paulo, so a 22:00 check-in still counts as today. */
export function checkedInToday(entriesNewestFirst: Pick<CaregiverCheckInProps, 'createdAt'>[], now: Date): boolean {
  const today = appDay(now);
  return entriesNewestFirst.some((e) => appDay(e.createdAt) === today);
}

export interface CaregiverCheckInList {
  entries: CaregiverCheckInProps[];
  checkedInToday: boolean;
  nudge: boolean;
}

export class CaregiverCheckInService {
  constructor(
    private readonly repo: CaregiverCheckInRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async create(userId: string, level: unknown, note: unknown): Promise<CaregiverCheckInProps> {
    if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 5) {
      throw new ValidationError('O nível precisa ser um inteiro de 1 a 5');
    }
    let cleanNote: string | null = null;
    if (note !== undefined && note !== null) {
      if (typeof note !== 'string') throw new ValidationError('Nota inválida');
      const trimmed = note.trim();
      if (trimmed.length > NOTE_MAX) throw new ValidationError(`A nota pode ter até ${NOTE_MAX} caracteres`);
      cleanNote = trimmed || null;
    }
    return this.repo.create({ id: uuidv7(), userId, level, note: cleanNote });
  }

  async list(userId: string): Promise<CaregiverCheckInList> {
    const now = this.now();
    const entries = await this.repo.listSince(userId, new Date(now.getTime() - CHECKIN_WINDOW_DAYS * DAY_MS));
    return { entries, checkedInToday: checkedInToday(entries, now), nudge: shouldNudge(entries) };
  }

  async remove(userId: string, id: string): Promise<void> {
    const deleted = await this.repo.deleteOwn(id, userId);
    if (!deleted) throw new NotFoundError('Registro não encontrado');
  }
}
