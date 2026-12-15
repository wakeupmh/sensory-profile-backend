/**
 * Um endpoint de push já cadastrado por outra conta não é reatribuído.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgPushSubscriptionRepository } from 'infrastructure/repositories/PgPushSubscriptionRepository';
import { ConflictError } from 'infrastructure/utils/errors/CustomErrors';

const userA = 'push-a-' + randomUUID().slice(0, 8);
const userB = 'push-b-' + randomUUID().slice(0, 8);
const endpoint = `https://push.example.test/${randomUUID()}`;
const repo = new PgPushSubscriptionRepository();

afterAll(async () => {
  await pool.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
  await pool.end();
});

describe('push subscription upsert', () => {
  it('cadastra o endpoint para o usuário', async () => {
    await repo.upsert(userA, endpoint, 'p256-1', 'auth-1');
    const { rows } = await pool.query(`SELECT user_id FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
    expect(rows).toEqual([{ user_id: userA }]);
  });

  it('outro usuário não reatribui o endpoint: 409 e o dono continua o mesmo', async () => {
    await expect(repo.upsert(userB, endpoint, 'p256-evil', 'auth-evil')).rejects.toThrow(ConflictError);
    const { rows } = await pool.query(`SELECT user_id, p256dh_key FROM push_subscriptions WHERE endpoint = $1`, [
      endpoint,
    ]);
    expect(rows).toEqual([{ user_id: userA, p256dh_key: 'p256-1' }]);
  });

  it('o mesmo dono re-cadastrando atualiza as chaves sem trocar de dono', async () => {
    const sub = await repo.upsert(userA, endpoint, 'p256-2', 'auth-2');
    expect(sub.getUserId()).toBe(userA);
    const { rows } = await pool.query(`SELECT user_id, p256dh_key, auth_key FROM push_subscriptions WHERE endpoint = $1`, [
      endpoint,
    ]);
    expect(rows).toEqual([{ user_id: userA, p256dh_key: 'p256-2', auth_key: 'auth-2' }]);
  });
});
