import { randomUUID } from 'crypto';
import { v7 as uuidv7 } from 'uuid';
import type { Pool } from 'pg';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import { scopedOwnerById } from '../../infrastructure/repositories/queryUtils';
import { currentScope } from '../../infrastructure/database/requestScope';
import { assertChildOwned, resolveChildOwner } from './childAccess';
import { AboutSuggestion, buildAboutSuggestions } from './aboutSuggestions';
import { aboutContentSchema, AboutContent } from '../../domain/aboutContent';

type Db = Pick<Pool, 'query'>;

export interface AboutPage {
  childId: string;
  childName: string;
  content: AboutContent;
  updatedAt: string | null;
}

export interface AboutShareView {
  id: string;
  childId: string;
  expiresAt: string | null;
  createdAt: string;
}

const EMPTY: AboutContent = aboutContentSchema.parse({});

function firstName(name: string): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}

function toShare(row: Record<string, unknown>): AboutShareView {
  return {
    id: row.id as string,
    childId: row.child_id as string,
    expiresAt: row.expires_at ? new Date(row.expires_at as string).toISOString() : null,
    createdAt: new Date(row.created_at as string).toISOString(),
  };
}

/**
 * "Quem eu sou": uma página por criança. Leitura e escrita seguem o acesso de
 * qualquer dado de criança (dono, cuidador delegado, care team com
 * concessão); links públicos são do dono (ou de quem age por ele).
 */
export class AboutMeService {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  private async readPage(childId: string): Promise<AboutPage> {
    const { rows } = await this.db.query(
      `SELECT c.name, a.content, a.updated_at
         FROM children c LEFT JOIN child_about_pages a ON a.child_id = c.id
        WHERE c.id = $1`,
      [childId],
    );
    if (rows.length === 0) throw new NotFoundError('Criança', childId);
    const row = rows[0];
    const parsed = aboutContentSchema.safeParse(row.content ?? {});
    return {
      childId,
      childName: firstName(row.name as string),
      content: parsed.success ? parsed.data : EMPTY,
      updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : null,
    };
  }

  async get(userId: string, childId: string): Promise<AboutPage> {
    await resolveChildOwner(this.db, childId, userId);
    return this.readPage(childId);
  }

  async save(userId: string, childId: string, content: AboutContent): Promise<AboutPage> {
    const owner = await resolveChildOwner(this.db, childId, userId);
    const author = currentScope().actingUserId ?? userId;
    await this.db.query(
      `INSERT INTO child_about_pages (id, user_id, author_user_id, child_id, content)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (child_id) DO UPDATE
         SET content = EXCLUDED.content, author_user_id = EXCLUDED.author_user_id`,
      [uuidv7(), owner, author, childId, JSON.stringify(content)],
    );
    return this.readPage(childId);
  }

  async suggestions(userId: string, childId: string): Promise<AboutSuggestion[]> {
    const owner = await resolveChildOwner(this.db, childId, userId);
    const [learnings, notes] = await Promise.all([
      this.db.query(
        `SELECT title, category FROM learnings
          WHERE user_id = $1 AND child_id = $2 AND status = 'active' AND outcome = 'effective'
          ORDER BY learned_at DESC LIMIT 20`,
        [owner, childId],
      ),
      this.db.query(`SELECT sensory_triggers, calming_strategies FROM children WHERE id = $1`, [childId]),
    ]);
    return buildAboutSuggestions({
      learnings: learnings.rows as Array<{ title: string; category: string }>,
      sensoryTriggers: notes.rows[0]?.sensory_triggers ?? null,
      calmingStrategies: notes.rows[0]?.calming_strategies ?? null,
    });
  }

  async listShares(userId: string, childId: string): Promise<AboutShareView[]> {
    await assertChildOwned(this.db, childId, userId);
    const { rows } = await this.db.query(
      `SELECT id, child_id, expires_at, created_at FROM about_shares
        WHERE user_id = $1 AND child_id = $2 ORDER BY created_at DESC`,
      [userId, childId],
    );
    return rows.map(toShare);
  }

  async createShare(
    userId: string,
    childId: string,
    expiresInDays: number,
  ): Promise<AboutShareView & { token: string }> {
    await assertChildOwned(this.db, childId, userId);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + expiresInDays * 86_400_000);
    const token = randomUUID();
    const { rows } = await this.db.query(
      `INSERT INTO about_shares (id, user_id, child_id, token, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, child_id, expires_at, created_at`,
      [uuidv7(), userId, childId, token, expiresAt.toISOString(), now.toISOString()],
    );
    return { ...toShare(rows[0]), token };
  }

  async revealToken(userId: string, childId: string, id: string): Promise<string> {
    const scope = scopedOwnerById('about_shares', id, userId);
    const { rows } = await this.db.query(
      `SELECT token FROM about_shares WHERE ${scope.where} AND child_id = $${scope.nextIndex}`,
      [...scope.params, childId],
    );
    if (rows.length === 0) throw new NotFoundError('Compartilhamento', id);
    return rows[0].token as string;
  }

  async revokeShare(userId: string, childId: string, id: string): Promise<void> {
    const scope = scopedOwnerById('about_shares', id, userId);
    const { rowCount } = await this.db.query(
      `DELETE FROM about_shares WHERE ${scope.where} AND child_id = $${scope.nextIndex}`,
      [...scope.params, childId],
    );
    if (!rowCount) throw new NotFoundError('Compartilhamento', id);
  }

  /** Página pública: token desconhecido, revogado ou vencido = não encontrado. */
  async getByToken(token: string): Promise<AboutPage> {
    return (await this.openByToken(token)).page;
  }

  /** Mesmo que `getByToken`, mais o id do compartilhamento e a criança, para a trilha de acesso. */
  async openByToken(token: string): Promise<{ page: AboutPage; shareId: string; childId: string }> {
    const { rows } = await this.db.query(
      `SELECT id, child_id, expires_at FROM about_shares WHERE token = $1`,
      [token],
    );
    const share = rows[0];
    if (!share) throw new NotFoundError('Página');
    if (share.expires_at && new Date(share.expires_at as string) <= this.now()) {
      throw new NotFoundError('Página');
    }
    const childId = share.child_id as string;
    return { page: await this.readPage(childId), shareId: share.id as string, childId };
  }

  /** Visão do profissional: o controller já conferiu o compartilhamento ativo. */
  getForProfessional(childId: string): Promise<AboutPage> {
    return this.readPage(childId);
  }
}
