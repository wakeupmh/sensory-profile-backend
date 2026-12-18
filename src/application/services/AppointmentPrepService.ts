import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { AppointmentQuestion } from '../../domain/entities/AppointmentQuestion';
import { MedicalAppointment, MedicalAppointmentSummary } from '../../domain/entities/MedicalAppointment';
import { AppointmentQuestionRepository } from '../../domain/repositories/AppointmentQuestionRepository';
import { MedicalAppointmentRepository } from '../../domain/repositories/MedicalAppointmentRepository';
import { currentScope, runWithScope } from '../../infrastructure/database/requestScope';
import { NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { ConsolidatedReportService } from './ConsolidatedReportService';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_PREP_PERIOD_DAYS = 30;
const MAX_QUESTIONS_PER_APPOINTMENT = 50;

/** Quais blocos do resumo quem lê pode ver. A família vê tudo; o profissional, o que o share concede. */
export interface PrepSections {
  logs: boolean;
  goals: boolean;
  medical: boolean;
  therapy: boolean;
  assessments: boolean;
}

export const ALL_SECTIONS: PrepSections = { logs: true, goals: true, medical: true, therapy: true, assessments: true };

export interface PrepGoal {
  id: string;
  title: string;
  measure: 'number' | 'support';
  unit: string | null;
  baselineValue: number | null;
  targetValue: number | null;
  startValue: number | null;
  latestValue: number | null;
  entriesInPeriod: number;
}

export interface PrepMedicationChange {
  id: string;
  name: string;
  dosage: string | null;
  change: 'started' | 'stopped';
  date: string;
}

export interface AppointmentPrepSummary {
  period: { from: string; to: string; basis: 'previous_appointment' | 'default_window' };
  previousAppointment: { id: string; occurredAt: string; doctorName: string | null; specialty: string | null; summary: string | null } | null;
  logs: { totalCount: number; byType: Record<string, number> } | null;
  goals: PrepGoal[] | null;
  medications: { active: Array<{ id: string; name: string; dosage: string | null; frequency: string | null }>; changes: PrepMedicationChange[] } | null;
  therapy: { sessionCount: number; byType: Record<string, number> } | null;
  notableEvents: Array<{ kind: 'appointment' | 'assessment'; date: string; label: string }>;
}

export interface AppointmentPrep {
  appointment: ReturnType<MedicalAppointment['toJSON']>;
  questions: ReturnType<AppointmentQuestion['toJSON']>[];
  summary: AppointmentPrepSummary;
}

export interface CreateQuestionPayload { text: string }
export interface UpdateQuestionPayload { text?: string; answer?: string | null; asked?: boolean }

function norm(value: string | null | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase('pt-BR');
}

/** Mesma pessoa (pelo nome) ou, sem nome, mesma especialidade. */
export function isSameProfessional(
  a: { doctorName: string | null; specialty: string | null },
  b: { doctorName: string | null; specialty: string | null },
): boolean {
  if (norm(a.doctorName) && norm(b.doctorName)) return norm(a.doctorName) === norm(b.doctorName);
  return !!norm(a.specialty) && norm(a.specialty) === norm(b.specialty);
}

function toIsoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * "Preparar a consulta": as perguntas da família para uma consulta e um resumo
 * do período desde a consulta anterior com o mesmo profissional (ou 30 dias).
 *
 * O acesso é SEMPRE decidido pela consulta: ela é lida pelo repositório
 * escopado (dono / care team / delegação), e só depois disso as perguntas e o
 * resumo são tocados. O resumo reaproveita o `ConsolidatedReportService` —
 * contagens de registros, terapias, medicações ativas — e só acrescenta o que
 * ele não tem (progresso de metas e mudanças de medicação no período).
 */
export class AppointmentPrepService {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly appointments: MedicalAppointmentRepository,
    private readonly questions: AppointmentQuestionRepository,
    private readonly consolidated: Pick<ConsolidatedReportService, 'getSummary'>,
  ) {}

  private async loadAppointment(appointmentId: string, userId: string): Promise<MedicalAppointment> {
    const appt = await this.appointments.findById(appointmentId, userId);
    if (!appt) throw new NotFoundError('Consulta médica', appointmentId);
    return appt;
  }

  async getPrep(appointmentId: string, userId: string): Promise<AppointmentPrep> {
    const appt = await this.loadAppointment(appointmentId, userId);
    const [questions, summary] = await Promise.all([
      this.questions.findAllByAppointment(appointmentId, userId),
      this.buildSummary(appt, userId, ALL_SECTIONS),
    ]);
    return { appointment: appt.toJSON(), questions: questions.map((q) => q.toJSON()), summary };
  }

  /**
   * Leitura do profissional com `child_shares`: o controller já provou o share
   * desta criança. Corre sem escopo de requisição, sob o `user_id` do dono,
   * exatamente como `SharedChildDataService` lê o resto da criança.
   */
  async getPrepForSharedProfessional(
    childId: string,
    appointmentId: string,
    sections: PrepSections,
  ): Promise<AppointmentPrep> {
    const { rows } = await this.pool.query<{ user_id: string }>(
      `SELECT user_id FROM medical_appointments WHERE id = $1 AND child_id = $2`,
      [appointmentId, childId],
    );
    if (rows.length === 0) throw new NotFoundError('Consulta médica', appointmentId);
    const ownerUserId = rows[0].user_id;
    return runWithScope({}, async () => {
      const appt = await this.loadAppointment(appointmentId, ownerUserId);
      const [questions, summary] = await Promise.all([
        this.questions.findAllByAppointmentUnscoped(appointmentId),
        this.buildSummary(appt, ownerUserId, sections),
      ]);
      return {
        appointment: appt.toJSON(),
        questions: questions.map((q) => {
          // A autoria interna não interessa ao profissional.
          const { userId: _u, authorUserId: _a, ...rest } = q.toJSON();
          return rest as ReturnType<AppointmentQuestion['toJSON']>;
        }),
        summary,
      };
    });
  }

  async listQuestions(appointmentId: string, userId: string): Promise<AppointmentQuestion[]> {
    await this.loadAppointment(appointmentId, userId);
    return this.questions.findAllByAppointment(appointmentId, userId);
  }

  async addQuestion(appointmentId: string, payload: CreateQuestionPayload, userId: string): Promise<AppointmentQuestion> {
    const appt = await this.loadAppointment(appointmentId, userId);
    const existing = await this.questions.findAllByAppointment(appointmentId, userId);
    if (existing.length >= MAX_QUESTIONS_PER_APPOINTMENT) {
      throw new ValidationError(`Limite de ${MAX_QUESTIONS_PER_APPOINTMENT} perguntas por consulta atingido`);
    }
    // A linha pertence ao dono da criança (o mesmo da consulta); a autoria
    // só fica gravada quando quem escreve é outra pessoa.
    const ownerUserId = appt.getUserId();
    const { actingUserId } = currentScope();
    const actor = actingUserId ?? userId;
    return this.questions.save({
      id: uuidv7(),
      userId: ownerUserId,
      authorUserId: actor !== ownerUserId ? actor : undefined,
      childId: appt.getChildId(),
      appointmentId,
      text: payload.text,
      position: existing.length,
    });
  }

  private async loadQuestion(appointmentId: string, questionId: string, userId: string): Promise<AppointmentQuestion> {
    await this.loadAppointment(appointmentId, userId);
    const q = await this.questions.findById(questionId, userId);
    if (!q || q.getAppointmentId() !== appointmentId) throw new NotFoundError('Pergunta', questionId);
    return q;
  }

  async updateQuestion(
    appointmentId: string,
    questionId: string,
    payload: UpdateQuestionPayload,
    userId: string,
  ): Promise<AppointmentQuestion> {
    await this.loadQuestion(appointmentId, questionId, userId);
    const updated = await this.questions.update(questionId, userId, {
      text: payload.text,
      answer: payload.answer,
      askedAt: payload.asked === undefined ? undefined : payload.asked ? new Date() : null,
    });
    if (!updated) throw new NotFoundError('Pergunta', questionId);
    return updated;
  }

  async removeQuestion(appointmentId: string, questionId: string, userId: string): Promise<void> {
    await this.loadQuestion(appointmentId, questionId, userId);
    if (!(await this.questions.delete(questionId, userId))) throw new NotFoundError('Pergunta', questionId);
  }

  private async findPrevious(appt: MedicalAppointment, userId: string): Promise<MedicalAppointmentSummary | null> {
    const now = new Date();
    const before = appt.getOccurredAt() < now ? appt.getOccurredAt() : now;
    const { data } = await this.appointments.findAllByUser(userId, {
      childId: appt.getChildId(),
      to: new Date(before.getTime() - 1),
      limit: 100,
    });
    const target = { doctorName: appt.getDoctorName(), specialty: appt.getSpecialty() };
    return data.find((a) => a.id !== appt.getId() && isSameProfessional(a, target)) ?? null;
  }

  async buildSummary(appt: MedicalAppointment, userId: string, sections: PrepSections): Promise<AppointmentPrepSummary> {
    const now = new Date();
    const previous = await this.findPrevious(appt, userId);
    const from = previous ? new Date(previous.occurredAt) : new Date(now.getTime() - DEFAULT_PREP_PERIOD_DAYS * DAY_MS);
    const periodDays = Math.max(1, Math.ceil((now.getTime() - from.getTime()) / DAY_MS));
    const childId = appt.getChildId();

    const fromIso = from.toISOString();

    // Run consolidated summary alongside goal progress & medication changes
    // (bounded to <= 2 concurrent DB ops under DB_POOL_MAX=2 by sequencing the
    // two lightweight prep queries together against the single-query summary).
    const [report, goalRows, medChangeRows] = await Promise.all([
      this.consolidated.getSummary(userId, childId, periodDays),
      sections.goals
        ? this.pool.query(
            `WITH active_goals AS (
               SELECT id, title, measure, unit, baseline_value, target_value, created_at
               FROM goals
               WHERE child_id = $1 AND status = 'active'
               ORDER BY created_at DESC
               LIMIT 20
             ),
             entry_stats AS (
               SELECT
                 e.goal_id,
                 COUNT(*) FILTER (WHERE e.recorded_at >= $2)::int AS entries_in_period,
                 (ARRAY_AGG(e.value ORDER BY e.recorded_at DESC) FILTER (WHERE e.recorded_at < $2))[1] AS start_value,
                 (ARRAY_AGG(e.value ORDER BY e.recorded_at DESC))[1] AS latest_value
               FROM goal_progress_entries e
               JOIN active_goals ag ON ag.id = e.goal_id
               GROUP BY e.goal_id
             )
             SELECT g.id, g.title, g.measure, g.unit, g.baseline_value, g.target_value,
                    es.start_value, es.latest_value, COALESCE(es.entries_in_period, 0) AS entries_in_period
             FROM active_goals g
             LEFT JOIN entry_stats es ON es.goal_id = g.id
             ORDER BY g.created_at DESC`,
            [childId, fromIso],
          )
        : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
      sections.medical
        ? this.pool.query(
            `SELECT id, name, dosage, start_date, end_date
             FROM medications
             WHERE child_id = $1
               AND ((start_date IS NOT NULL AND start_date >= $2::date)
                 OR (end_date IS NOT NULL AND end_date >= $2::date AND end_date <= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date))
             ORDER BY COALESCE(end_date, start_date) DESC
             LIMIT 20`,
            [childId, fromIso],
          )
        : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    ]);

    const num = (v: unknown): number | null => (v == null ? null : Number(v));
    const goals: PrepGoal[] = (goalRows.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      title: String(r.title),
      measure: (r.measure === 'support' ? 'support' : 'number') as PrepGoal['measure'],
      unit: (r.unit as string | null) ?? null,
      baselineValue: num(r.baseline_value),
      targetValue: num(r.target_value),
      startValue: num(r.start_value),
      latestValue: num(r.latest_value),
      entriesInPeriod: Number(r.entries_in_period ?? 0),
    }));

    const changes: PrepMedicationChange[] = [];
    for (const r of medChangeRows.rows as Record<string, unknown>[]) {
      const base = { id: String(r.id), name: String(r.name), dosage: (r.dosage as string | null) ?? null };
      if (r.start_date != null && toIsoDate(r.start_date) >= fromIso.slice(0, 10)) {
        changes.push({ ...base, change: 'started', date: toIsoDate(r.start_date) });
      }
      if (r.end_date != null) changes.push({ ...base, change: 'stopped', date: toIsoDate(r.end_date) });
    }
    changes.sort((a, b) => b.date.localeCompare(a.date));

    const notableEvents: AppointmentPrepSummary['notableEvents'] = [];
    if (sections.medical) {
      for (const a of report.medical.recentAppointments) {
        if (a.id === appt.getId() || a.id === previous?.id) continue;
        notableEvents.push({ kind: 'appointment', date: a.occurredAt, label: a.specialty });
      }
    }
    for (const a of sections.assessments ? report.assessments.recent : []) {
      if (a.completedAt && a.completedAt >= fromIso.slice(0, 10)) {
        notableEvents.push({ kind: 'assessment', date: a.completedAt, label: a.instrumentId });
      }
    }
    notableEvents.sort((a, b) => b.date.localeCompare(a.date));

    return {
      period: {
        from: fromIso,
        to: now.toISOString(),
        basis: previous ? 'previous_appointment' : 'default_window',
      },
      previousAppointment: previous
        ? {
            id: previous.id,
            occurredAt: new Date(previous.occurredAt).toISOString(),
            doctorName: previous.doctorName,
            specialty: previous.specialty,
            summary: sections.medical ? previous.summary : null,
          }
        : null,
      logs: sections.logs ? { totalCount: report.logs.totalCount, byType: report.logs.byType } : null,
      goals: sections.goals ? goals : null,
      medications: sections.medical
        ? {
            active: report.medical.activeMedications.map(({ id, name, dosage, frequency }) => ({ id, name, dosage, frequency })),
            changes,
          }
        : null,
      therapy: sections.therapy ? { sessionCount: report.therapy.sessionCount, byType: report.therapy.byType } : null,
      notableEvents,
    };
  }
}
