import { v7 as uuidv7 } from 'uuid';
import type { Pool } from 'pg';
import { CareHandoff, CareHandoffView } from '../../domain/entities/CareHandoff';
import { buildHandoffSummary, handoffPeriodStart, HandoffSummary } from '../../domain/handoff/handoffSummary';
import { CareHandoffRepository } from '../../infrastructure/repositories/PgCareHandoffRepository';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';
import { resolveChildOwner } from './childAccess';

export const HANDOFF_NOTE_MAX = 1000;

export interface HandoffDraft {
  periodStart: string;
  periodEnd: string;
  previousHandoffAt: string | null;
  summary: HandoffSummary;
}

/**
 * "Passar o turno". Quem pode ver a criança (dono, cuidador delegado, care
 * team) lê e escreve. O resumo é montado aqui, a cada pedido: o cliente nunca
 * envia o conteúdo. Quem escreve é `actingUserId` (quem de fato agiu), e o
 * nome gravado é um snapshot de quem tem nome na equipe — nunca de e-mail.
 */
export class CareHandoffService {
  constructor(
    private readonly repo: CareHandoffRepository,
    private readonly pool: Pick<Pool, 'query'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Quem está agindo de fato (sob delegação, o cuidador; senão, o próprio usuário). */
  private actor(userId: string): string {
    return currentScope().actingUserId ?? userId;
  }

  async draft(childId: string, userId: string): Promise<HandoffDraft> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const now = this.now();
    const last = await this.repo.lastHandoffAt(childId);
    const periodStart = handoffPeriodStart(last, now);
    const logs = await this.repo.listLogsBetween(ownerId, childId, periodStart, now);
    const doses = await this.repo.listDosesBetween(ownerId, childId, periodStart, now);
    return {
      periodStart: periodStart.toISOString(),
      periodEnd: now.toISOString(),
      previousHandoffAt: last ? last.toISOString() : null,
      summary: buildHandoffSummary(logs, doses),
    };
  }

  async create(childId: string, userId: string, note: unknown): Promise<CareHandoffView> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const actorId = this.actor(userId);
    const cleanNote = cleanHandoffNote(note);

    const now = this.now();
    const last = await this.repo.lastHandoffAt(childId);
    const periodStart = handoffPeriodStart(last, now);
    const logs = await this.repo.listLogsBetween(ownerId, childId, periodStart, now);
    const doses = await this.repo.listDosesBetween(ownerId, childId, periodStart, now);

    const created = await this.repo.create({
      id: uuidv7(),
      userId: ownerId,
      childId,
      authorUserId: actorId,
      authorName: await this.authorName(childId, ownerId, actorId),
      periodStart,
      periodEnd: now,
      summary: buildHandoffSummary(logs, doses),
      note: cleanNote,
    });
    return new CareHandoff(created, actorId).toJSON();
  }

  async list(childId: string, userId: string, limit: number): Promise<CareHandoffView[]> {
    await resolveChildOwner(this.pool, childId, userId);
    const actorId = this.actor(userId);
    const rows = await this.repo.listForChild(childId, limit);
    return rows.map((r) => new CareHandoff(r, actorId).toJSON());
  }

  async remove(childId: string, userId: string, id: string): Promise<void> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const deleted = await this.repo.deleteAuthored(id, ownerId, childId, this.actor(userId));
    // Sem autoria, a resposta é a mesma de um id que não existe.
    if (!deleted) throw new NotFoundError('Passagem de turno', id);
  }

  /** Só quem tem nome na equipe da criança aparece com nome; a família fica sem. */
  private async authorName(childId: string, ownerId: string, actorId: string): Promise<string | null> {
    if (actorId === ownerId) return null;
    return this.repo.careTeamMemberName(childId, actorId);
  }
}

export function cleanHandoffNote(note: unknown): string | null {
  if (note === undefined || note === null) return null;
  if (typeof note !== 'string') throw new ValidationError('Recado inválido');
  const trimmed = note.trim();
  if (trimmed.length > HANDOFF_NOTE_MAX) {
    throw new ValidationError(`O recado pode ter até ${HANDOFF_NOTE_MAX} caracteres`);
  }
  return trimmed || null;
}
