/**
 * "Dei agora" contra o Postgres de verdade: a dose é do dono da criança, a
 * autoria é de quem deu, só quem deu desfaz, o horário não vai para o futuro,
 * e a dose aparece no resumo do Passar o turno.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { MedicationDoseService } from 'application/services/MedicationDoseService';
import { CareHandoffService } from 'application/services/CareHandoffService';
import { PgCareHandoffRepository } from 'infrastructure/repositories/PgCareHandoffRepository';
import { runWithScope } from 'infrastructure/database/requestScope';

const owner = 'dose-owner-' + randomUUID().slice(0, 8);
const nanny = 'dose-nanny-' + randomUUID().slice(0, 8);
const stranger = 'dose-stranger-' + randomUUID().slice(0, 8);
const childId = randomUUID();
const medicationId = randomUUID();
const otherChildId = randomUUID();
const otherMedicationId = randomUUID();

const doses = new MedicationDoseService(pool);
const handoffs = new CareHandoffService(new PgCareHandoffRepository(), pool);

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Criança Dose', '2019-01-01'), ($3, $2, 'Outra', '2018-01-01')`,
    [childId, owner, otherChildId],
  );
  await pool.query(
    `INSERT INTO medications (id, user_id, child_id, name, dosage, active) VALUES
       ($1, $2, $3, 'Melatonina', '3 mg', true),
       ($4, $2, $5, 'Outro remédio', NULL, true)`,
    [medicationId, owner, childId, otherMedicationId, otherChildId],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = ANY($1)', [[childId, otherChildId]]);
  await pool.end();
});

test('quem deu a dose fica como autor; a linha é do dono; aparece na lista e no turno', async () => {
  const given = await runWithScope({ actingUserId: nanny }, () => doses.give(childId, owner, medicationId, undefined));
  expect(given).toMatchObject({ medicationId, medicationName: 'Melatonina', dosage: '3 mg', canDelete: true });

  const { rows } = await pool.query('SELECT user_id, author_user_id FROM medication_doses WHERE id = $1', [given.id]);
  expect(rows[0]).toEqual({ user_id: owner, author_user_id: nanny });

  const asOwner = await doses.list(childId, owner);
  expect(asOwner.map((d) => d.id)).toContain(given.id);
  expect(asOwner.find((d) => d.id === given.id)?.canDelete).toBe(false);

  const draft = await handoffs.draft(childId, owner);
  expect(draft.summary.items).toContainEqual(
    expect.objectContaining({ kind: 'medication', params: { name: 'Melatonina', dosage: '3 mg' } }),
  );
});

test('só quem deu desfaz', async () => {
  const given = await doses.give(childId, owner, medicationId, undefined);
  await expect(runWithScope({ actingUserId: nanny }, () => doses.remove(childId, owner, given.id))).rejects.toThrow();
  await doses.remove(childId, owner, given.id);
  const { rows } = await pool.query('SELECT 1 FROM medication_doses WHERE id = $1', [given.id]);
  expect(rows).toHaveLength(0);
});

test('o horário pode ser um pouco antes, nunca no futuro nem muito tempo atrás', async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const earlier = await doses.give(childId, owner, medicationId, twoHoursAgo);
  expect(earlier.givenAt).toBe(twoHoursAgo);
  await expect(doses.give(childId, owner, medicationId, new Date(Date.now() + 60 * 60 * 1000).toISOString())).rejects.toThrow();
  await expect(doses.give(childId, owner, medicationId, new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString())).rejects.toThrow();
  await expect(doses.give(childId, owner, medicationId, 'ontem')).rejects.toThrow();
});

test('medicamento de outra criança ou de outra pessoa não vale; estranho não lê nem grava', async () => {
  await expect(doses.give(childId, owner, otherMedicationId, undefined)).rejects.toThrow();
  await expect(doses.give(childId, stranger, medicationId, undefined)).rejects.toThrow();
  await expect(doses.list(childId, stranger)).rejects.toThrow();
});

test('apagar o medicamento leva as doses junto', async () => {
  await doses.give(otherChildId, owner, otherMedicationId, undefined);
  await pool.query('DELETE FROM medications WHERE id = $1', [otherMedicationId]);
  const { rows } = await pool.query('SELECT 1 FROM medication_doses WHERE medication_id = $1', [otherMedicationId]);
  expect(rows).toHaveLength(0);
});
