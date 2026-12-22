import { Pool } from 'pg';
import { Reminder } from '../../domain/entities/Reminder';
import { ReminderRepository } from '../../domain/repositories/ReminderRepository';
import { addDays, appDay } from '../../infrastructure/utils/date';

export type DerivedReminderType =
  | 'medical_followup'
  | 'education_review'
  | 'education_plan_end'
  | 'school_followup'
  | 'milestone_target'
  | 'medication_ending'
  | 'document_expiring';

export interface UpcomingReminderItem {
  source: 'custom' | 'derived';
  type: string;
  id: string;
  childId: string;
  title: string;
  dueAt: string;
  /** `dueAt` é um instante, e não só um dia. */
  hasTime?: boolean;
  resourceType: string | null;
  resourceId: string | null;
  /** Só nos lembretes manuais: quem cuida disto (ver ReminderService). */
  assigneeUserId?: string | null;
  assigneeName?: string | null;
}

export interface UpcomingReminderOptions {
  /**
   * Inclui os lembretes de OUTROS donos atribuídos a `userId` ("quem cuida
   * disso"). Só o resumo diário pede; o feed da criança não os mostra.
   */
  includeAssignedToMe?: boolean;
}

interface DerivedRow {
  id: string;
  child_id: string;
  title: string;
  due_at: string;
}

/**
 * Merges user-created reminders with dates already captured elsewhere in the
 * hub (follow-ups, plan reviews, milestone targets, medication end dates) so
 * the dashboard has a single "what's coming up" feed without duplicating
 * those dates into the reminders table.
 */
export class UpcomingReminderService {
  constructor(
    private readonly pool: Pool,
    private readonly reminderRepo: ReminderRepository,
  ) {}

  async getUpcoming(
    userId: string,
    childId: string | undefined,
    days: number,
    options: UpcomingReminderOptions = {},
  ): Promise<UpcomingReminderItem[]> {
    const horizon = new Date();
    horizon.setDate(horizon.getDate() + days);
    // Dated items (follow-ups, plan reviews...) are calendar days: the window
    // runs over São Paulo days, so a follow-up for today still shows at 22:00.
    const today = appDay();
    const lastDay = addDays(today, days);

    const [custom, assigned, medical, eduReview, eduEnd, schoolFollowup, milestones, medications, documents] = await Promise.all([
      this.reminderRepo.findAllByUser(userId, { childId, status: 'pending' }),
      options.includeAssignedToMe ? this.reminderRepo.findAssignedTo(userId, { to: horizon }) : Promise.resolve([]),
      this.queryDerived(
        `SELECT id, child_id, COALESCE('Retorno: ' || specialty, 'Retorno médico') AS title, follow_up_date::timestamptz AS due_at
         FROM medical_appointments
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND follow_up_date IS NOT NULL AND follow_up_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Revisão do PEI: ' || school_name AS title, review_date::timestamptz AS due_at
         FROM education_plans
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND review_date IS NOT NULL AND review_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Fim do plano: ' || school_name AS title, end_date::timestamptz AS due_at
         FROM education_plans
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND end_date IS NOT NULL AND end_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Retorno escolar: ' || subject AS title, follow_up_date::timestamptz AS due_at
         FROM school_communications
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND follow_up_date IS NOT NULL AND follow_up_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Meta de marco: ' || title AS title, target_date::timestamptz AS due_at
         FROM developmental_milestones
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND status != 'achieved' AND target_date IS NOT NULL AND target_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Fim da medicação: ' || name AS title, end_date::timestamptz AS due_at
         FROM medications
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND active = true AND end_date IS NOT NULL AND end_date BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
      this.queryDerived(
        `SELECT id, child_id, 'Documento expirando: ' || title AS title, expires_at::timestamptz AS due_at
         FROM documents
         WHERE user_id = $1 AND ($2::uuid IS NULL OR child_id = $2)
           AND expires_at IS NOT NULL AND expires_at BETWEEN $3::date AND $4::date`,
        userId, childId, today, lastDay,
      ),
    ]);

    const derived: UpcomingReminderItem[] = [
      ...this.toItems(medical, 'medical_followup', 'medical_appointment'),
      ...this.toItems(eduReview, 'education_review', 'education_plan'),
      ...this.toItems(eduEnd, 'education_plan_end', 'education_plan'),
      ...this.toItems(schoolFollowup, 'school_followup', 'school_communication'),
      ...this.toItems(milestones, 'milestone_target', 'developmental_milestone'),
      ...this.toItems(medications, 'medication_ending', 'medication'),
      ...this.toItems(documents, 'document_expiring', 'document'),
    ];

    const customItems: UpcomingReminderItem[] = custom
      .filter((r: Reminder) => r.getDueAt() <= horizon)
      .map((r: Reminder) => this.toCustomItem(r));

    // Os de outros donos: o dono de cada um é quem os lista no próprio feed,
    // então aqui só entram os que não são da própria conta (sem repetir).
    const assignedItems: UpcomingReminderItem[] = assigned
      .filter(({ reminder }) => reminder.getUserId() !== userId)
      .map(({ reminder }) => this.toCustomItem(reminder));

    return [...customItems, ...assignedItems, ...derived].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  }

  private toCustomItem(r: Reminder): UpcomingReminderItem {
    return {
      source: 'custom',
      type: 'custom',
      id: r.getId(),
      childId: r.getChildId(),
      title: r.getTitle(),
      dueAt: r.getDueAt().toISOString(),
      hasTime: r.getHasTime(),
      resourceType: r.getResourceType(),
      resourceId: r.getResourceId(),
      assigneeUserId: r.getAssigneeUserId(),
      assigneeName: r.getAssigneeName(),
    };
  }

  private async queryDerived(sql: string, userId: string, childId: string | undefined, fromDay: string, toDay: string) {
    const result = await this.pool.query<DerivedRow>(sql, [userId, childId ?? null, fromDay, toDay]);
    return result.rows;
  }

  private toItems(rows: DerivedRow[], type: DerivedReminderType, resourceType: string): UpcomingReminderItem[] {
    return rows.map((row) => ({
      source: 'derived' as const,
      type,
      id: row.id,
      childId: row.child_id,
      title: row.title,
      dueAt: new Date(row.due_at).toISOString(),
      resourceType,
      resourceId: row.id,
    }));
  }
}
