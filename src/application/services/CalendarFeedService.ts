import { randomBytes } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { buildIcsCalendar, IcsEvent } from './calendarIcs';

/** 32 bytes em base64url: 43 caracteres, sem ponto (o ".ics" fica na URL). */
export const CALENDAR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Janela do feed: consultas recentes (para ver o que aconteceu) e o próximo ano. */
const WINDOW_BACK_DAYS = 30;
const WINDOW_AHEAD_DAYS = 365;
const APPOINTMENT_MINUTES = 60;
const REMINDER_MINUTES = 15;
const REMINDER_TITLE_MAX = 60;

const FALLBACK_NAME = 'criança';

export function generateCalendarToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Título discreto de propósito. Um feed de calendário vai para o aplicativo
 * de calendário do celular, que pode sincronizar com contas de terceiros e
 * mostrar a notificação na tela de bloqueio. Por isso só entram o primeiro
 * nome da criança e, nos lembretes, o título que a própria pessoa escreveu
 * (cortado). Nome do profissional, especialidade, observações, medicamentos e
 * diagnóstico NÃO vão para o feed: quem quiser esses detalhes abre o Vela.
 */
export function appointmentSummary(firstName: string): string {
  return `Consulta · ${firstName}`;
}

export function reminderSummary(firstName: string, title: string): string {
  const short = Array.from(title.trim()).slice(0, REMINDER_TITLE_MAX).join('');
  return `Lembrete · ${firstName}: ${short}`;
}

interface ChildRow {
  id: string;
  first_name: string | null;
}

interface AppointmentRow {
  id: string;
  child_id: string;
  occurred_at: Date;
}

interface ReminderRow {
  id: string;
  child_id: string;
  title: string;
  due_at: Date;
  has_time: boolean;
}

export class CalendarFeedService {
  constructor(
    private readonly db: Pick<Pool, 'query' | 'connect'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Token do feed ativo da pessoa, ou null. */
  async getActiveToken(userId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ token: string }>(
      `SELECT token FROM calendar_feeds WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
    return rows[0]?.token ?? null;
  }

  /**
   * Cria um feed novo e revoga o anterior, numa transação. O advisory lock por
   * pessoa serializa dois POSTs simultâneos (o índice único parcial pegaria a
   * corrida, mas com um erro 500 em vez de um resultado).
   */
  async rotate(userId: string): Promise<string> {
    const token = generateCalendarToken();
    const client: PoolClient = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`calendar_feed:${userId}`]);
      await client.query(
        `UPDATE calendar_feeds SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await client.query(`INSERT INTO calendar_feeds (user_id, token) VALUES ($1, $2)`, [userId, token]);
      await client.query('COMMIT');
      return token;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Revoga o feed ativo, se houver. Idempotente. */
  async revoke(userId: string): Promise<void> {
    await this.db.query(
      `UPDATE calendar_feeds SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }

  /**
   * Gera o .ics de um token. Retorna null para token desconhecido, revogado ou
   * malformado: os três dão o mesmo 404, para não revelar quais já existiram.
   */
  async buildFeedByToken(token: string): Promise<string | null> {
    return (await this.openFeedByToken(token))?.ics ?? null;
  }

  /** Mesmo que `buildFeedByToken`, mais o id da linha do feed, para a trilha de acesso. */
  async openFeedByToken(token: string): Promise<{ feedId: string; ics: string } | null> {
    if (!CALENDAR_TOKEN_PATTERN.test(token)) return null;
    const { rows } = await this.db.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM calendar_feeds WHERE token = $1 AND revoked_at IS NULL`,
      [token],
    );
    if (rows.length === 0) return null;
    const now = this.now();
    const events = await this.collectEvents(rows[0].user_id, now);
    return { feedId: rows[0].id, ics: buildIcsCalendar(events, { now, calName: 'Vela' }) };
  }

  /**
   * Crianças que a pessoa vê: as que ela é dona e as de cuidador aceito. Mesma
   * regra das consultas de lembrete (`PgReminderRepository`): acesso de
   * cuidador vale só enquanto o convite estiver aceito.
   */
  private async collectEvents(userId: string, now: Date): Promise<IcsEvent[]> {
    const children = await this.db.query<ChildRow>(
      `SELECT c.id, split_part(c.name, ' ', 1) AS first_name
         FROM children c
        WHERE c.user_id = $1
           OR EXISTS (
                SELECT 1 FROM caregiver_shares cs
                 WHERE cs.child_id = c.id AND cs.caregiver_user_id = $1
                   AND cs.accepted_at IS NOT NULL)`,
      [userId],
    );
    if (children.rows.length === 0) return [];

    const names = new Map(children.rows.map((c) => [c.id, c.first_name?.trim() || FALLBACK_NAME]));
    const ids = children.rows.map((c) => c.id);
    const from = new Date(now.getTime() - WINDOW_BACK_DAYS * DAY_MS);
    const to = new Date(now.getTime() + WINDOW_AHEAD_DAYS * DAY_MS);

    const [appointments, reminders] = await Promise.all([
      this.db.query<AppointmentRow>(
        `SELECT id, child_id, occurred_at FROM medical_appointments
          WHERE child_id = ANY($1::uuid[]) AND occurred_at BETWEEN $2 AND $3`,
        [ids, from, to],
      ),
      this.db.query<ReminderRow>(
        `SELECT id, child_id, title, due_at, has_time FROM reminders
          WHERE child_id = ANY($1::uuid[]) AND status = 'pending' AND due_at BETWEEN $2 AND $3`,
        [ids, from, to],
      ),
    ]);

    const events: IcsEvent[] = [];
    for (const a of appointments.rows) {
      const start = new Date(a.occurred_at);
      events.push({
        uid: `appt-${a.id}@vela`,
        start,
        end: new Date(start.getTime() + APPOINTMENT_MINUTES * 60 * 1000),
        summary: appointmentSummary(names.get(a.child_id) ?? FALLBACK_NAME),
      });
    }
    for (const r of reminders.rows) {
      const start = new Date(r.due_at);
      events.push({
        uid: `rem-${r.id}@vela`,
        start,
        allDay: !r.has_time,
        end: new Date(start.getTime() + REMINDER_MINUTES * 60 * 1000),
        summary: reminderSummary(names.get(r.child_id) ?? FALLBACK_NAME, r.title),
      });
    }
    return events;
  }
}
