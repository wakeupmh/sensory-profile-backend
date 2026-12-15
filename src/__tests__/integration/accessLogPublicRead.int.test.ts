/**
 * Leitura por link público grava em access_logs sem ator (via = 'public_link')
 * e aparece na listagem da criança, que é onde a família vê a trilha. Contra
 * Postgres real: a constraint de ator-ou-via é do banco.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { PgAccessLogRepository } from 'infrastructure/repositories/PgAccessLogRepository';
import { AccessLogService } from 'application/services/AccessLogService';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const repo = new PgAccessLogRepository();
const service = new AccessLogService(repo, pool);

const owner = 'owner-pub-' + randomUUID().slice(0, 8);
const childId = randomUUID();
const shareId = randomUUID();

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Criança Pública', '2018-01-01')`,
    [childId, owner],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = $1', [childId]);
  await pool.end();
});

describe('access_logs: leitura por link público', () => {
  test('grava sem ator, com via e com o id da linha de compartilhamento', async () => {
    await service.recordPublicRead({ resourceType: 'about_shares', resourceId: shareId, childId });

    const { rows } = await pool.query(
      `SELECT actor_user_id, via, child_id, resource_type, resource_id, action
         FROM access_logs WHERE child_id = $1 AND resource_id = $2`,
      [childId, shareId],
    );
    expect(rows).toEqual([
      {
        actor_user_id: null,
        via: 'public_link',
        child_id: childId,
        resource_type: 'about_shares',
        resource_id: shareId,
        action: 'read',
      },
    ]);
  });

  test('a família vê a leitura pública na listagem da criança, sem nome de ator', async () => {
    const page = await service.listForChild(childId, owner, 1, 50);
    const publicRow = page.data.find((l) => l.toJSON().resourceId === shareId);
    expect(publicRow).toBeDefined();
    expect(publicRow!.toJSON()).toMatchObject({ actorUserId: null, via: 'public_link', actorName: null });
  });

  test('linha sem ator e sem via é recusada pelo banco', async () => {
    await expect(
      pool.query(
        `INSERT INTO access_logs (id, actor_user_id, via, child_id, resource_type, resource_id, action)
         VALUES ($1, NULL, NULL, $2, 'about_shares', $3, 'read')`,
        [randomUUID(), childId, shareId],
      ),
    ).rejects.toThrow(/access_logs_actor_or_via_check/);
  });

  test('via desconhecido é recusado pelo banco', async () => {
    await expect(
      pool.query(
        `INSERT INTO access_logs (id, actor_user_id, via, child_id, resource_type, resource_id, action)
         VALUES ($1, 'x', 'qualquer-coisa', $2, 'about_shares', $3, 'read')`,
        [randomUUID(), childId, shareId],
      ),
    ).rejects.toThrow(/access_logs_via_check/);
  });
});
