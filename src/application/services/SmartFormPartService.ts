import { createHash, randomBytes } from 'crypto';
import { v7 as uuidv7 } from 'uuid';
import type { Pool, PoolClient } from 'pg';
import { ConflictError, GoneError, NotFoundError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';
import { resolveChildOwner } from './childAccess';
import type { Notifier } from './PushNotifier';
import type { SmartFormField, SmartFormSchema } from '../../domain/entities/SmartFormTemplate';

/** A link lives two weeks: long enough for a school, short enough to forget safely. */
export const PART_TTL_DAYS = 14;
export const PART_MAX_QUESTIONS = 30;
const MAX_TEXT = 2000;
const MAX_LABEL = 80;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Field types someone else can answer through the link (a signature is the family's own). */
const DELEGABLE = new Set(['text', 'textarea', 'single_choice', 'multi_choice', 'boolean', 'scale', 'date']);

export interface PartQuestion {
  id: string;
  question: string;
  example: string | null;
  type: SmartFormField['type'];
  options: Array<{ value: string; label: string }>;
  scaleMin: number | null;
  scaleMax: number | null;
  scaleMinLabel: string | null;
  scaleMaxLabel: string | null;
}

export type PartAnswer = string | string[] | number | boolean;

export interface PartView {
  id: string;
  recipientLabel: string;
  questionIds: string[];
  answeredAt: string | null;
  expiresAt: string;
  createdAt: string;
  answers: Record<string, PartAnswer> | null;
}

export interface PublicPart {
  formTitle: string;
  childFirstName: string;
  recipientLabel: string;
  questions: PartQuestion[];
  answered: boolean;
  expiresAt: string;
}

interface SubmissionRow {
  id: string;
  child_id: string;
  user_id: string;
  title: string;
  status: string;
  schema_json: SmartFormSchema | null;
}

interface PartRow {
  id: string;
  submission_id: string;
  child_id: string;
  author_user_id: string | null;
  recipient_label: string;
  questions: PartQuestion[];
  answers: Record<string, PartAnswer> | null;
  answered_at: Date | null;
  expires_at: Date;
  created_at: Date;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function personalize(text: string, firstName: string): string {
  return text.replace(/\{crian[cç]a\}/gi, firstName || 'a criança');
}

/**
 * "Pedir a outra pessoa": the family picks some questions of a form and sends
 * a link to who knows the answer (school, the other parent). The link shows
 * only those questions, copied at request time. Answers come back as
 * suggestions the family confirms, never as final answers.
 */
export class SmartFormPartService {
  constructor(
    private readonly pool: Pick<Pool, 'query' | 'connect'>,
    private readonly now: () => Date = () => new Date(),
    private readonly notifier: Notifier | null = null,
  ) {}

  private actor(userId: string): string {
    return currentScope().actingUserId ?? userId;
  }

  /** The submission, if the caller can reach its child. Anything else is "not found". */
  private async loadSubmission(submissionId: string, userId: string): Promise<SubmissionRow> {
    const { rows } = await this.pool.query<SubmissionRow>(
      `SELECT s.id, s.child_id, s.user_id, s.title, s.status, t.schema_json
         FROM smart_form_submissions s
         JOIN smart_form_templates t ON t.id = s.template_id
        WHERE s.id = $1`,
      [submissionId],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError('Formulário', submissionId);
    // Delegação para uma criança só: a URL não traz o childId, então o
    // middleware não tem como conferir; conferimos aqui contra o formulário.
    const { restrictedToChildId } = currentScope();
    if (restrictedToChildId && row.child_id !== restrictedToChildId) {
      throw new NotFoundError('Formulário', submissionId);
    }
    let ownerId: string;
    try {
      ownerId = await resolveChildOwner(this.pool, row.child_id, userId);
    } catch {
      throw new NotFoundError('Formulário', submissionId);
    }
    if (ownerId !== row.user_id) throw new NotFoundError('Formulário', submissionId);
    return row;
  }

  private async childFirstName(childId: string): Promise<string> {
    const { rows } = await this.pool.query<{ name: string }>(`SELECT name FROM children WHERE id = $1`, [childId]);
    return (rows[0]?.name ?? '').trim().split(/\s+/)[0] ?? '';
  }

  private snapshot(schema: SmartFormSchema, fieldIds: string[], firstName: string): PartQuestion[] {
    const byId = new Map<string, SmartFormField>();
    for (const section of schema.sections ?? []) for (const f of section.fields ?? []) byId.set(f.id, f);
    const groups = new Map((schema.scaleGroups ?? []).map((g) => [g.id, g]));
    return fieldIds.map((id) => {
      const f = byId.get(id);
      if (!f || !DELEGABLE.has(f.type) || (f.audience && f.audience !== 'caregiver')) {
        throw new ValidationError('Pergunta inválida para enviar');
      }
      const group = f.scaleGroupId ? groups.get(f.scaleGroupId) : undefined;
      const options = group
        ? group.options.map((o) => ({ value: o.value, label: o.plainLabel }))
        : (f.options ?? []).map((o) => ({ value: o.value, label: o.label }));
      const scale = f as SmartFormField & { scaleMin?: number; scaleMax?: number; scaleMinLabel?: string; scaleMaxLabel?: string };
      return {
        id: f.id,
        question: personalize(f.originalLabel || f.label, firstName),
        example: f.example ? personalize(f.example, firstName) : null,
        type: f.type,
        options,
        scaleMin: scale.scaleMin ?? null,
        scaleMax: scale.scaleMax ?? null,
        scaleMinLabel: scale.scaleMinLabel ?? null,
        scaleMaxLabel: scale.scaleMaxLabel ?? null,
      };
    });
  }

  async create(
    submissionId: string,
    userId: string,
    input: { fieldIds?: unknown; recipientLabel?: unknown },
  ): Promise<PartView & { token: string }> {
    const sub = await this.loadSubmission(submissionId, userId);
    const label = typeof input.recipientLabel === 'string' ? input.recipientLabel.trim() : '';
    if (!label || label.length > MAX_LABEL) throw new ValidationError('Diga para quem é o pedido');
    const ids = Array.isArray(input.fieldIds) ? [...new Set(input.fieldIds.filter((x): x is string => typeof x === 'string'))] : [];
    if (ids.length === 0 || ids.length > PART_MAX_QUESTIONS) throw new ValidationError('Escolha de 1 a 30 perguntas');
    if (!sub.schema_json) throw new ValidationError('Formulário ainda não está pronto');

    const questions = this.snapshot(sub.schema_json, ids, await this.childFirstName(sub.child_id));
    const token = randomBytes(24).toString('base64url');
    const now = this.now();
    const expiresAt = new Date(now.getTime() + PART_TTL_DAYS * 86_400_000);
    const id = uuidv7();
    await this.pool.query(
      `INSERT INTO smart_form_parts
         (id, user_id, child_id, submission_id, author_user_id, token_hash, recipient_label, questions, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, sub.user_id, sub.child_id, sub.id, this.actor(userId), hashToken(token), label, JSON.stringify(questions), expiresAt, now],
    );
    return {
      id,
      token,
      recipientLabel: label,
      questionIds: questions.map((q) => q.id),
      answeredAt: null,
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      answers: null,
    };
  }

  async list(submissionId: string, userId: string): Promise<PartView[]> {
    const sub = await this.loadSubmission(submissionId, userId);
    const { rows } = await this.pool.query<PartRow>(
      `SELECT id, submission_id, child_id, recipient_label, questions, answers, answered_at, expires_at, created_at
         FROM smart_form_parts
        WHERE submission_id = $1 AND child_id = $2
        ORDER BY created_at DESC
        LIMIT 50`,
      [sub.id, sub.child_id],
    );
    return rows.map((r) => ({
      id: r.id,
      recipientLabel: r.recipient_label,
      questionIds: (r.questions ?? []).map((q) => q.id),
      answeredAt: r.answered_at ? new Date(r.answered_at).toISOString() : null,
      expiresAt: new Date(r.expires_at).toISOString(),
      createdAt: new Date(r.created_at).toISOString(),
      answers: r.answers,
    }));
  }

  async remove(submissionId: string, userId: string, partId: string): Promise<void> {
    const sub = await this.loadSubmission(submissionId, userId);
    // O dono apaga qualquer pedido do formulário; quem não é dono (care team)
    // só apaga os pedidos que criou.
    const actor = this.actor(userId);
    const isOwner = actor === sub.user_id;
    const result = await this.pool.query(
      `DELETE FROM smart_form_parts
        WHERE id = $1 AND submission_id = $2 AND child_id = $3
          AND ($4::boolean OR author_user_id = $5)`,
      [partId, sub.id, sub.child_id, isOwner, actor],
    );
    if (!result.rowCount) throw new NotFoundError('Pedido', partId);
  }

  private async loadByToken(db: Pick<Pool | PoolClient, 'query'>, token: string, lock = false): Promise<PartRow & { title: string }> {
    if (!TOKEN_RE.test(token)) throw new NotFoundError('Pedido');
    const { rows } = await db.query<PartRow & { title: string }>(
      `SELECT p.id, p.submission_id, p.child_id, p.author_user_id, p.recipient_label, p.questions, p.answers, p.answered_at,
              p.expires_at, p.created_at, s.title
         FROM smart_form_parts p
         JOIN smart_form_submissions s ON s.id = p.submission_id
        WHERE p.token_hash = $1${lock ? ' FOR UPDATE OF p' : ''}`,
      [hashToken(token)],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError('Pedido');
    if (new Date(row.expires_at) <= this.now()) throw new GoneError('Este link venceu');
    return row;
  }

  async getPublic(token: string): Promise<PublicPart> {
    return (await this.openPublic(token)).page;
  }

  /** Mesmo que `getPublic`, mais o id do pedido e a criança, para a trilha de acesso. */
  async openPublic(token: string): Promise<{ page: PublicPart; partId: string; childId: string }> {
    const row = await this.loadByToken(this.pool, token);
    const page: PublicPart = {
      formTitle: row.title,
      childFirstName: await this.childFirstName(row.child_id),
      recipientLabel: row.recipient_label,
      questions: row.questions,
      answered: Boolean(row.answered_at),
      expiresAt: new Date(row.expires_at).toISOString(),
    };
    return { page, partId: row.id, childId: row.child_id };
  }

  /** Validates one answer against its question; undefined means "left blank". */
  static clean(q: PartQuestion, value: unknown): PartAnswer | undefined {
    if (value === null || value === undefined || value === '') return undefined;
    const values = new Set(q.options.map((o) => o.value));
    switch (q.type) {
      case 'text':
      case 'textarea': {
        if (typeof value !== 'string') throw new ValidationError('Resposta inválida');
        const v = value.trim().slice(0, MAX_TEXT);
        return v || undefined;
      }
      case 'single_choice':
        if (typeof value !== 'string' || !values.has(value)) throw new ValidationError('Resposta inválida');
        return value;
      case 'multi_choice': {
        if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !values.has(v))) {
          throw new ValidationError('Resposta inválida');
        }
        return value.length ? [...new Set(value as string[])] : undefined;
      }
      case 'boolean':
        if (value === true || value === false || value === 'na') return value;
        throw new ValidationError('Resposta inválida');
      case 'scale': {
        const n = Number(value);
        const min = q.scaleMin ?? 1;
        const max = q.scaleMax ?? 5;
        if (!Number.isInteger(n) || n < min || n > max) throw new ValidationError('Resposta inválida');
        return n;
      }
      case 'date':
        if (typeof value !== 'string' || !DATE_RE.test(value)) throw new ValidationError('Resposta inválida');
        return value;
      default:
        throw new ValidationError('Resposta inválida');
    }
  }

  /**
   * One answer per link. Answers go into the form only where the family has
   * not answered yet, marked "Respondido por …" for the family to confirm.
   */
  async answerPublic(token: string, body: unknown): Promise<{ answered: number }> {
    const raw = (body && typeof body === 'object' ? (body as { answers?: unknown }).answers : undefined) ?? {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('Respostas inválidas');

    const client = await this.pool.connect();
    let authorId: string | null = null;
    let answered = 0;
    try {
      await client.query('BEGIN');
      const part = await this.loadByToken(client, token, true);
      if (part.answered_at) throw new ConflictError('Este pedido já foi respondido');

      const answers: Record<string, PartAnswer> = {};
      for (const q of part.questions) {
        const v = SmartFormPartService.clean(q, (raw as Record<string, unknown>)[q.id]);
        if (v !== undefined) answers[q.id] = v;
      }
      if (Object.keys(answers).length === 0) throw new ValidationError('Responda pelo menos uma pergunta');

      await client.query(
        `UPDATE smart_form_parts SET answers = $1, answered_at = $2 WHERE id = $3`,
        [JSON.stringify(answers), this.now(), part.id],
      );

      const { rows } = await client.query<{ answers_json: Record<string, unknown>; prefill_meta_json: Record<string, unknown>; status: string }>(
        `SELECT answers_json, prefill_meta_json, status FROM smart_form_submissions
          WHERE id = $1 AND child_id = $2 FOR UPDATE`,
        [part.submission_id, part.child_id],
      );
      const sub = rows[0];
      if (sub && sub.status === 'draft') {
        const nextAnswers = { ...(sub.answers_json ?? {}) };
        const nextMeta = { ...(sub.prefill_meta_json ?? {}) };
        const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
        for (const [id, v] of Object.entries(answers)) {
          if (!blank(nextAnswers[id])) continue;
          nextAnswers[id] = v;
          nextMeta[id] = { prefillKey: 'form.helper', sourceLabel: part.recipient_label, verified: false };
        }
        await client.query(
          `UPDATE smart_form_submissions SET answers_json = $1, prefill_meta_json = $2, updated_at = $3
            WHERE id = $4 AND child_id = $5`,
          [JSON.stringify(nextAnswers), JSON.stringify(nextMeta), this.now(), part.submission_id, part.child_id],
        );
      }
      await client.query('COMMIT');
      authorId = part.author_user_id;
      answered = Object.keys(answers).length;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    // Fora da transação e com a conexão devolvida: o aviso fala com a rede.
    if (authorId) {
      await this.notifier?.notify(authorId, {
        title: 'Vela',
        body: 'Chegou uma resposta para um formulário.',
        url: '/dashboard',
      });
    }
    return { answered };
  }
}
