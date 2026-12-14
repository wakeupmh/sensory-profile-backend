/**
 * "Pedir a outra pessoa" against real Postgres: the link shows only the chosen
 * questions, keeps only the token hash, takes one answer, fills only blank
 * fields as "to confirm", and strangers cannot create or list.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { SmartFormPartService } from 'application/services/SmartFormPartService';

const owner = 'part-owner-' + randomUUID().slice(0, 8);
const stranger = 'part-stranger-' + randomUUID().slice(0, 8);
const childId = randomUUID();
const templateId = randomUUID();
const submissionId = randomUUID();

const schema = {
  sections: [
    {
      id: 's1',
      title: 'Escola',
      fields: [
        { id: 'f_text', label: 'Como {crianca} brinca no recreio?', type: 'textarea' },
        { id: 'f_choice', label: 'Fica sozinho?', type: 'single_choice', options: [{ value: 'sim', label: 'Sim' }, { value: 'nao', label: 'Não' }] },
        { id: 'f_family', label: 'Nome da mãe', type: 'text' },
        { id: 'f_sign', label: 'Assinatura', type: 'signature' },
        { id: 'f_office', label: 'Uso da clínica', type: 'text', audience: 'office' },
      ],
    },
  ],
};

const parts = new SmartFormPartService(pool);

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia Teste', '2019-01-01')`, [childId, owner]);
  await pool.query(
    `INSERT INTO smart_form_templates (id, user_id, title, source_filename, source_mime, source_s3_key, schema_json, status)
     VALUES ($1, $2, 'Ficha da escola', 'f.pdf', 'application/pdf', $3, $4, 'ready')`,
    [templateId, owner, `k/${templateId}`, JSON.stringify(schema)],
  );
  await pool.query(
    `INSERT INTO smart_form_submissions (id, template_id, child_id, user_id, title, answers_json)
     VALUES ($1, $2, $3, $4, 'Ficha da escola', $5)`,
    [submissionId, templateId, childId, owner, JSON.stringify({ f_choice: 'nao' })],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM smart_form_templates WHERE id = $1', [templateId]);
  await pool.query('DELETE FROM children WHERE id = $1', [childId]);
  await pool.end();
});

test('the link shows only the chosen questions, personalized, and stores only the hash', async () => {
  const created = await parts.create(submissionId, owner, { fieldIds: ['f_text', 'f_choice'], recipientLabel: 'Professora Ana' });
  expect(created.token).toMatch(/^[A-Za-z0-9_-]{32}$/);

  const { rows } = await pool.query('SELECT token_hash FROM smart_form_parts WHERE id = $1', [created.id]);
  expect(rows[0].token_hash).not.toContain(created.token);

  const pub = await parts.getPublic(created.token);
  expect(pub).toMatchObject({ formTitle: 'Ficha da escola', childFirstName: 'Lia', recipientLabel: 'Professora Ana', answered: false });
  expect(pub.questions.map((q) => q.id)).toEqual(['f_text', 'f_choice']);
  expect(pub.questions[0].question).toBe('Como Lia brinca no recreio?');
});

test('signature and office fields cannot be sent; strangers cannot create or list', async () => {
  await expect(parts.create(submissionId, owner, { fieldIds: ['f_sign'], recipientLabel: 'X' })).rejects.toThrow();
  await expect(parts.create(submissionId, owner, { fieldIds: ['f_office'], recipientLabel: 'X' })).rejects.toThrow();
  await expect(parts.create(submissionId, owner, { fieldIds: ['f_text'], recipientLabel: '' })).rejects.toThrow();
  await expect(parts.create(submissionId, stranger, { fieldIds: ['f_text'], recipientLabel: 'X' })).rejects.toThrow();
  await expect(parts.list(submissionId, stranger)).rejects.toThrow();
});

test('one answer per link; only blank fields are filled, marked to confirm', async () => {
  const created = await parts.create(submissionId, owner, { fieldIds: ['f_text', 'f_choice'], recipientLabel: 'Professora Ana' });
  await expect(parts.answerPublic(created.token, { answers: { f_choice: 'talvez' } })).rejects.toThrow();
  await expect(parts.answerPublic(created.token, { answers: {} })).rejects.toThrow();

  const res = await parts.answerPublic(created.token, { answers: { f_text: 'Brinca com dois colegas', f_choice: 'sim', f_family: 'hack' } });
  expect(res.answered).toBe(2);
  await expect(parts.answerPublic(created.token, { answers: { f_text: 'de novo' } })).rejects.toThrow();

  const { rows } = await pool.query('SELECT answers_json, prefill_meta_json FROM smart_form_submissions WHERE id = $1', [submissionId]);
  expect(rows[0].answers_json).toMatchObject({ f_text: 'Brinca com dois colegas', f_choice: 'nao' });
  expect(rows[0].answers_json.f_family).toBeUndefined();
  expect(rows[0].prefill_meta_json.f_text).toEqual({ prefillKey: 'form.helper', sourceLabel: 'Professora Ana', verified: false });
  expect(rows[0].prefill_meta_json.f_choice).toBeUndefined();

  const list = await parts.list(submissionId, owner);
  const mine = list.find((p) => p.id === created.id);
  expect(mine?.answeredAt).toBeTruthy();
  expect(mine?.answers).toEqual({ f_text: 'Brinca com dois colegas', f_choice: 'sim' });
});

test('expired or unknown links are not found; the owner can revoke', async () => {
  const created = await parts.create(submissionId, owner, { fieldIds: ['f_text'], recipientLabel: 'Pai' });
  const later = new SmartFormPartService(pool, () => new Date(Date.now() + 15 * 86_400_000));
  await expect(later.getPublic(created.token)).rejects.toThrow();
  await expect(parts.getPublic('x'.repeat(32))).rejects.toThrow();
  await parts.remove(submissionId, owner, created.id);
  await expect(parts.getPublic(created.token)).rejects.toThrow();
});
