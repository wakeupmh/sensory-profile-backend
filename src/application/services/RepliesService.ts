import type { Pool } from 'pg';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import type { BottleReply } from './HandoffBottleService';

/** O que volta para quem mandou: a garrafa do turno e as respostas de um formulário. */
export interface ReturnedReply {
  kind: 'handoff' | 'form';
  id: string;
  childId: string;
  childFirstName: string;
  recipientLabel: string;
  reply: BottleReply | null;
  /** Só para formulários: qual abrir. */
  submissionId: string | null;
  at: string;
}

const WINDOW_DAYS = 30;
const LIMIT = 10;

const TABLES = { handoff: 'handoff_bottles', form: 'smart_form_parts' } as const;

export class RepliesService {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  /** As respostas ainda não vistas do que ESTA pessoa mandou, mais novas primeiro. */
  async listUnseen(userId: string): Promise<ReturnedReply[]> {
    const { rows } = await this.pool.query<{
      kind: 'handoff' | 'form';
      id: string;
      child_id: string;
      child_name: string;
      recipient_label: string;
      reply: BottleReply | null;
      submission_id: string | null;
      at: Date;
      family: boolean;
    }>(
      `SELECT x.kind, x.id, x.child_id, c.name AS child_name, x.recipient_label, x.reply, x.submission_id, x.at,
              (x.user_id = $1 OR EXISTS (
                SELECT 1 FROM caregiver_shares s
                 WHERE s.child_id = x.child_id AND s.caregiver_user_id = $1 AND s.accepted_at IS NOT NULL
              )) AS family
         FROM (
           SELECT 'handoff' AS kind, id, user_id, child_id, recipient_label, reply, NULL::uuid AS submission_id, replied_at AS at
             FROM handoff_bottles
            WHERE author_user_id = $1 AND replied_at IS NOT NULL AND seen_at IS NULL
           UNION ALL
           SELECT 'form', id, user_id, child_id, recipient_label, NULL, submission_id, answered_at
             FROM smart_form_parts
            WHERE author_user_id = $1 AND answered_at IS NOT NULL AND seen_at IS NULL
         ) x
         JOIN children c ON c.id = x.child_id
        WHERE x.at > NOW() - INTERVAL '${WINDOW_DAYS} days'
        ORDER BY x.at DESC
        LIMIT 100`,
      [userId],
    );
    // Quem mandou ainda alcança a criança? Uma pessoa que saiu da família ou da
    // equipe deixa de receber as respostas, mesmo do que ela própria enviou.
    const team = rows.every((r) => r.family) ? new Set<string>() : await this.teamChildren(userId);
    const reachable = rows.filter((r) => r.family || team.has(r.child_id)).slice(0, LIMIT);
    return reachable.map((r) => ({
      kind: r.kind,
      id: r.id,
      childId: r.child_id,
      childFirstName: (r.child_name ?? '').trim().split(/\s+/)[0] ?? '',
      recipientLabel: r.recipient_label,
      reply: r.reply,
      submissionId: r.submission_id,
      at: new Date(r.at).toISOString(),
    }));
  }

  private async teamChildren(userId: string): Promise<Set<string>> {
    const { rows } = await this.pool.query<{ child_id: string }>(
      `SELECT child_id FROM care_team_members
        WHERE member_user_id = $1 AND accepted_at IS NOT NULL AND revoked_at IS NULL`,
      [userId],
    );
    return new Set(rows.map((r) => r.child_id));
  }

  async markSeen(userId: string, kind: string, id: string): Promise<void> {
    if (kind !== 'handoff' && kind !== 'form') throw new NotFoundError('Resposta');
    const result = await this.pool.query(
      `UPDATE ${TABLES[kind]} SET seen_at = NOW() WHERE id = $1 AND author_user_id = $2`,
      [id, userId],
    );
    if (!result.rowCount) throw new NotFoundError('Resposta');
  }
}
