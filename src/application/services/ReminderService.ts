import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import pool from '../../infrastructure/database/connection';
import { Reminder, ReminderStatus } from '../../domain/entities/Reminder';
import {
  ReminderRepository,
  ReminderCreateInput,
  ReminderUpdateInput,
  ReminderFilters,
  AssignedReminder,
} from '../../domain/repositories/ReminderRepository';
import { BaseDomainService } from './BaseDomainService';
import { ReminderPeopleService } from './ReminderPeopleService';

/** "É comigo": o que já venceu há pouco ou vence logo. Fora disso, some da lista. */
export const ASSIGNED_PAST_DAYS = 7;
export const ASSIGNED_FUTURE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateReminderPayload {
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

export class ReminderService extends BaseDomainService<
  Reminder,
  ReminderCreateInput,
  ReminderUpdateInput,
  CreateReminderPayload,
  ReminderUpdateInput,
  ReminderFilters
> {
  constructor(
    private readonly reminders: ReminderRepository,
    private readonly people: ReminderPeopleService = new ReminderPeopleService(pool),
  ) {
    super(reminders, 'Lembrete não encontrado');
  }

  async create(payload: CreateReminderPayload, userId: string): Promise<Reminder> {
    const name = await this.assigneeName(payload.childId, userId, payload);
    return super.create(withAssigneeName(payload, name), userId);
  }

  async update(id: string, payload: ReminderUpdateInput, userId: string): Promise<Reminder> {
    let name: string | null | undefined;
    const current =
      payload.dueAt || typeof payload.assigneeUserId === 'string' ? await this.getById(id, userId) : null;
    if (current && typeof payload.assigneeUserId === 'string') {
      name = await this.assigneeName(current.getChildId(), userId, payload);
    }
    const updated = await super.update(id, withAssigneeName(payload, name), userId);
    // Adiou? O aviso já enviado valia para a data antiga.
    if (current && current.getDueAt().getTime() !== updated.getDueAt().getTime()) {
      await this.reminders.forgetNotices(id);
    }
    return updated;
  }

  /**
   * Lembretes pendentes atribuídos a `assigneeUserId` (o `sub` real), de
   * qualquer dono, vencidos há até uma semana ou vencendo nas próximas duas.
   */
  listAssignedTo(assigneeUserId: string, now: Date = new Date()): Promise<AssignedReminder[]> {
    return this.reminders.findAssignedTo(assigneeUserId, {
      from: new Date(now.getTime() - ASSIGNED_PAST_DAYS * DAY_MS),
      to: new Date(now.getTime() + ASSIGNED_FUTURE_DAYS * DAY_MS),
    });
  }

  /**
   * Valida o responsável e decide o nome guardado: o do cuidador vem da
   * equipe (não do cliente); o dono não tem nome na equipe, então vale o
   * rótulo que o cliente mandou.
   */
  /** "Feito" de quem recebeu o lembrete; 404 se não é dele, já foi feito ou ele perdeu o acesso. */
  async markAssignedDone(id: string, assigneeUserId: string): Promise<void> {
    const ok = await this.reminders.markAssignedDone(id, assigneeUserId);
    if (!ok) throw new NotFoundError('Lembrete', id);
  }

  private async assigneeName(
    childId: string,
    userId: string,
    payload: { assigneeUserId?: string | null; assigneeName?: string | null },
  ): Promise<string | null | undefined> {
    if (typeof payload.assigneeUserId !== 'string') return undefined;
    const person = await this.people.assertAssignee(childId, userId, payload.assigneeUserId);
    return person.name ?? payload.assigneeName ?? null;
  }
}

/**
 * Sem responsável não há nome de responsável: tirar o `assigneeUserId` leva o
 * nome junto, para o lembrete não ficar com um nome órfão.
 */
function withAssigneeName<T extends { assigneeUserId?: string | null; assigneeName?: string | null }>(
  payload: T,
  resolvedName: string | null | undefined,
): T {
  if (payload.assigneeUserId === null) return { ...payload, assigneeName: null };
  if (resolvedName !== undefined) return { ...payload, assigneeName: resolvedName };
  return payload;
}
