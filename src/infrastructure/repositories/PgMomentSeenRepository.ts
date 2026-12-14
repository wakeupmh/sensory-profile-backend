import type { Pool } from 'pg';
import { col, defineTable, read } from './defineTable';

/**
 * Chaveada pelo VISUALIZADOR (`user_id` de quem olha), nunca pelo dono da
 * criança: cada pessoa tem o próprio histórico de "já vi".
 */
export const MOMENT_SEEN_TABLE = defineTable({
  table: 'moment_seen',
  columns: {
    userId: col.immutable('user_id', read.text),
    childId: col.immutable('child_id', read.text),
    momentKey: col.immutable('moment_key', read.text),
    seenAt: col.generated('seen_at', read.timestamp),
  },
});

export interface MomentSeenRepository {
  seenKeys(viewerId: string, childId: string): Promise<Set<string>>;
  markSeen(viewerId: string, childId: string, keys: string[]): Promise<void>;
  pruneOlderThan(viewerId: string, childId: string, before: Date): Promise<void>;
}

export class PgMomentSeenRepository implements MomentSeenRepository {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async seenKeys(viewerId: string, childId: string): Promise<Set<string>> {
    const { rows } = await this.pool.query<{ moment_key: string }>(
      `SELECT moment_key FROM moment_seen WHERE user_id = $1 AND child_id = $2`,
      [viewerId, childId],
    );
    return new Set(rows.map((r) => r.moment_key));
  }

  async markSeen(viewerId: string, childId: string, keys: string[]): Promise<void> {
    await this.pool.query(
      `INSERT INTO moment_seen (user_id, child_id, moment_key, seen_at)
       SELECT $1::text, $2::uuid, k, now() FROM unnest($3::text[]) AS k
       ON CONFLICT (user_id, child_id, moment_key) DO UPDATE SET seen_at = EXCLUDED.seen_at`,
      [viewerId, childId, keys],
    );
  }

  async pruneOlderThan(viewerId: string, childId: string, before: Date): Promise<void> {
    await this.pool.query(
      `DELETE FROM moment_seen WHERE user_id = $1 AND child_id = $2 AND seen_at < $3`,
      [viewerId, childId, before],
    );
  }
}
