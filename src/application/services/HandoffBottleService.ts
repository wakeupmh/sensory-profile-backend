import { createHash, randomBytes } from 'crypto';
import { v7 as uuidv7 } from 'uuid';
import type { Pool } from 'pg';
import type { HandoffItem, HandoffItemKind, HandoffSummary } from '../../domain/handoff/handoffSummary';
import {
  AuthorizationError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';
import { resolveChildOwner } from './childAccess';
import type { Notifier } from './PushNotifier';

/** Um turno é de hoje: o link vence em um dia. */
export const BOTTLE_TTL_HOURS = 24;
const MAX_LABEL = 80;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

/**
 * O que pode ir para fora. Crises (`behavior`) e as anotações dos registros
 * (`note`, que podem descrever uma crise) não estão aqui e nunca vão, nem se
 * o cliente pedir.
 */
export const SENDABLE_KINDS: readonly HandoffItemKind[] = ['sleep', 'meal', 'mood', 'medication'];

export const REPLIES = ['read', 'helped', 'could_not'] as const;
export type BottleReply = (typeof REPLIES)[number];

export interface HandoffBottleView {
  id: string;
  handoffId: string;
  recipientLabel: string;
  reply: BottleReply | null;
  repliedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface PublicBottle {
  childFirstName: string;
  recipientLabel: string;
  lines: HandoffItem[];
  note: string | null;
  reply: BottleReply | null;
  expiresAt: string;
}

interface Row {
  id: string;
  child_id: string;
  handoff_id: string;
  author_user_id: string;
  recipient_label: string;
  lines: HandoffItem[];
  note: string | null;
  reply: BottleReply | null;
  replied_at: Date | null;
  expires_at: Date;
  created_at: Date;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const iso = (d: Date) => new Date(d).toISOString();

const view = (r: Row): HandoffBottleView => ({
  id: r.id,
  handoffId: r.handoff_id,
  recipientLabel: r.recipient_label,
  reply: r.reply,
  repliedAt: r.replied_at ? iso(r.replied_at) : null,
  expiresAt: iso(r.expires_at),
  createdAt: iso(r.created_at),
});

/**
 * A garrafa do turno: um link que mostra só o que a família escolheu e volta
 * com um toque ("Li", "Ajudou", "Não consegui"). Quem recebe não tem conta.
 */
export class HandoffBottleService {
  constructor(
    private readonly pool: Pick<Pool, 'query'>,
    private readonly notifier: Notifier,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private actor(userId: string): string {
    return currentScope().actingUserId ?? userId;
  }

  /**
   * Mandar dados para fora do app é decisão da família: o dono e quem cuida
   * por delegação. A equipe (care team) lê e escreve turnos, mas não os envia.
   */
  private async familyOwner(childId: string, userId: string): Promise<string> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const { careTeamChildIds, restrictedToChildId } = currentScope();
    if (!restrictedToChildId && careTeamChildIds?.includes(childId) && this.actor(userId) !== ownerId) {
      throw new AuthorizationError('Só a família pode mandar o turno para fora do app');
    }
    return ownerId;
  }

  async create(
    childId: string,
    userId: string,
    handoffId: string,
    input: { recipientLabel?: unknown; kinds?: unknown; includeNote?: unknown },
  ): Promise<HandoffBottleView & { token: string }> {
    const ownerId = await this.familyOwner(childId, userId);
    const label = typeof input.recipientLabel === 'string' ? input.recipientLabel.trim() : '';
    if (!label || label.length > MAX_LABEL) throw new ValidationError('Diga para quem é a garrafa');

    const { rows: found } = await this.pool.query<{ summary: HandoffSummary; note: string | null }>(
      `SELECT summary, note FROM care_handoffs WHERE id = $1 AND child_id = $2 AND user_id = $3`,
      [handoffId, childId, ownerId],
    );
    if (!found[0]) throw new NotFoundError('Passagem de turno', handoffId);

    const asked = new Set(Array.isArray(input.kinds) ? input.kinds : []);
    const kinds = new Set(SENDABLE_KINDS.filter((k) => asked.has(k)));
    const lines = (found[0].summary?.items ?? []).filter((item) => kinds.has(item.kind));
    const note = input.includeNote === true ? found[0].note : null;
    if (lines.length === 0 && !note) throw new ValidationError('Escolha pelo menos uma coisa para mandar');

    const token = randomBytes(24).toString('base64url');
    const now = this.now();
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO handoff_bottles
         (id, user_id, child_id, handoff_id, author_user_id, token_hash, recipient_label, lines, note, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
       RETURNING *`,
      [
        uuidv7(), ownerId, childId, handoffId, this.actor(userId), hashToken(token), label,
        JSON.stringify(lines), note, new Date(now.getTime() + BOTTLE_TTL_HOURS * 3_600_000), now,
      ],
    );
    return { ...view(rows[0]), token };
  }

  async list(childId: string, userId: string): Promise<HandoffBottleView[]> {
    const ownerId = await this.familyOwner(childId, userId);
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM handoff_bottles WHERE child_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 10`,
      [childId, ownerId],
    );
    return rows.map(view);
  }

  /** Recolher: o link deixa de abrir na hora. Qualquer pessoa da família pode. */
  async remove(childId: string, userId: string, id: string): Promise<void> {
    const ownerId = await this.familyOwner(childId, userId);
    const result = await this.pool.query(
      `DELETE FROM handoff_bottles WHERE id = $1 AND child_id = $2 AND user_id = $3`,
      [id, childId, ownerId],
    );
    if (!result.rowCount) throw new NotFoundError('Garrafa', id);
  }

  async openPublic(token: string): Promise<{ page: PublicBottle; bottleId: string; childId: string }> {
    const row = await this.byToken(token);
    return {
      page: {
        childFirstName: (row.child_name ?? '').trim().split(/\s+/)[0] ?? '',
        recipientLabel: row.recipient_label,
        lines: row.lines ?? [],
        note: row.note,
        reply: row.reply,
        expiresAt: iso(row.expires_at),
      },
      bottleId: row.id,
      childId: row.child_id,
    };
  }

  /**
   * Um toque. Enquanto o link vale dá para trocar a resposta (dedo errado);
   * só a primeira avisa quem mandou, e trocar faz a garrafa voltar a ser nova.
   */
  async replyPublic(token: string, reply: unknown): Promise<{ reply: BottleReply }> {
    if (!REPLIES.includes(reply as BottleReply)) throw new ValidationError('Resposta inválida');
    const row = await this.byToken(token);
    if (row.reply === reply) return { reply: row.reply as BottleReply };
    // `reply IS NULL` decide no banco quem é a primeira: dois toques juntos avisam uma vez.
    const first = await this.pool.query(
      `UPDATE handoff_bottles SET reply = $2, replied_at = $3, seen_at = NULL WHERE id = $1 AND reply IS NULL`,
      [row.id, reply, this.now()],
    );
    if (first.rowCount) {
      await this.notifier.notify(row.author_user_id, {
        title: 'Vela',
        body: 'Uma garrafa voltou com resposta.',
        url: '/dashboard',
      });
    } else {
      await this.pool.query(
        `UPDATE handoff_bottles SET reply = $2, replied_at = $3, seen_at = NULL WHERE id = $1`,
        [row.id, reply, this.now()],
      );
    }
    return { reply: reply as BottleReply };
  }

  private async byToken(token: string): Promise<Row & { child_name: string }> {
    if (!TOKEN_RE.test(token)) throw new NotFoundError('Garrafa');
    const { rows } = await this.pool.query<Row & { child_name: string }>(
      `SELECT b.*, c.name AS child_name FROM handoff_bottles b
         JOIN children c ON c.id = b.child_id
        WHERE b.token_hash = $1`,
      [hashToken(token)],
    );
    if (!rows[0]) throw new NotFoundError('Garrafa');
    if (new Date(rows[0].expires_at) <= this.now()) throw new GoneError('Este link venceu');
    return rows[0];
  }
}
