import type { Pool, PoolClient } from 'pg';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';

/**
 * A criança é desta conta? Senão, 404 — o mesmo "não existe" de um id que
 * nunca existiu, para não confirmar a quem pergunta que a criança é de outro.
 *
 * Sob delegação, `userId` já é o do dono e o middleware recusou um `childId`
 * fora da criança delegada; aqui não se repete essa checagem.
 */
export async function assertChildOwned(
  db: Pick<Pool | PoolClient, 'query'>,
  childId: string,
  userId: string,
): Promise<void> {
  const { rows } = await db.query(`SELECT 1 FROM children WHERE id = $1 AND user_id = $2`, [childId, userId]);
  if (rows.length === 0) throw new NotFoundError('Criança', childId);
}

/**
 * Resolve o `user_id` do dono da criança: se a criança foi concedida ao
 * care team nesta requisição, busca `children.user_id`; caso contrário, exige
 * que a criança pertença a `userId`.
 */
export async function resolveChildOwner(
  db: Pick<Pool | PoolClient, 'query'>,
  childId: string,
  userId: string,
): Promise<string> {
  if (currentScope().careTeamChildIds?.includes(childId)) {
    const { rows } = await db.query<{ user_id: string }>(
      'SELECT user_id FROM children WHERE id = $1',
      [childId],
    );
    if (rows.length === 0) throw new NotFoundError('Criança', childId);
    return rows[0].user_id;
  }
  await assertChildOwned(db, childId, userId);
  return userId;
}
