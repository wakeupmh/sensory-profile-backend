/**
 * "Passar o turno" contra o Postgres de verdade: o resumo sai dos registros
 * do dono, a autoria é de quem escreveu (não do dono), só o autor apaga, e
 * quem não tem acesso não lê nem grava.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgCareHandoffRepository } from 'infrastructure/repositories/PgCareHandoffRepository';
import { CareHandoffService } from 'application/services/CareHandoffService';
import { runWithScope } from 'infrastructure/database/requestScope';

const owner = 'handoff-owner-' + randomUUID().slice(0, 8);
const nanny = 'handoff-nanny-' + randomUUID().slice(0, 8);
const stranger = 'handoff-stranger-' + randomUUID().slice(0, 8);
const childId = randomUUID();

const service = new CareHandoffService(new PgCareHandoffRepository(), pool);

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Criança Turno', '2019-01-01')`, [
    childId,
    owner,
  ]);
  await pool.query(
    `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at, data, notes)
     VALUES ($1, $2, $3, 'mood', NOW() - INTERVAL '2 hours', '{"level": 2}'::jsonb, 'Ficou agitado depois do parquinho')`,
    [randomUUID(), owner, childId],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = $1', [childId]);
  await pool.end();
});

test('o resumo vem dos registros do dono e a autoria é de quem passou o turno', async () => {
  const draft = await service.draft(childId, owner);
  expect(draft.summary.items.map((i) => i.key)).toEqual(['handoff.item.mood', 'handoff.item.note']);

  const view = await runWithScope({ actingUserId: nanny }, () =>
    service.create(childId, owner, '  Dormiu cedo  '),
  );
  expect(view).toMatchObject({ childId, note: 'Dormiu cedo', authorName: null, canDelete: true });

  const { rows } = await pool.query('SELECT user_id, author_user_id, summary FROM care_handoffs WHERE id = $1', [view.id]);
  expect(rows[0].user_id).toBe(owner);
  expect(rows[0].author_user_id).toBe(nanny);
  expect(rows[0].summary.items.length).toBe(2);
});

test('o próximo rascunho começa no turno anterior, não nas 12 horas', async () => {
  const draft = await service.draft(childId, owner);
  expect(draft.previousHandoffAt).not.toBeNull();
  expect(draft.summary.items).toEqual([]);
});

test('o dono vê o turno sem poder apagá-lo; só a autora apaga', async () => {
  const [latest] = await service.list(childId, owner, 5);
  expect(latest.canDelete).toBe(false);

  await expect(service.remove(childId, owner, latest.id)).rejects.toThrow();
  await runWithScope({ actingUserId: nanny }, () => service.remove(childId, owner, latest.id));
  const after = await service.list(childId, owner, 5);
  expect(after.find((h) => h.id === latest.id)).toBeUndefined();
});

test('quem não tem acesso à criança não lê, não grava e não apaga', async () => {
  await expect(service.draft(childId, stranger)).rejects.toThrow();
  await expect(service.list(childId, stranger, 5)).rejects.toThrow();
  await expect(service.create(childId, stranger, 'oi')).rejects.toThrow();
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM care_handoffs WHERE child_id = $1', [childId]);
  // O turno da autora foi apagado no teste anterior: nenhum sobrou, e a
  // tentativa do estranho não gravou nada.
  expect(rows[0].n).toBe(0);
});
