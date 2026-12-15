/**
 * Writes made on someone else's behalf stay inside their lane:
 * - a care-team member cannot re-record (and wipe) the owner's daily report;
 * - a caregiver delegated to one child cannot reach another child's
 *   smart-form requests through the submission id;
 * - only the owner, or the person who created it, can delete a request.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { runWithScope } from 'infrastructure/database/requestScope';
import { DailyReportService } from 'application/services/DailyReportService';
import { SmartFormPartService } from 'application/services/SmartFormPartService';
import type { S3StorageService } from 'infrastructure/storage/S3StorageService';
import type { TranscriptionService } from 'infrastructure/transcription/TranscriptionService';
import type { AISummaryService } from 'application/services/AISummaryService';

const owner = 'ow-' + randomUUID().slice(0, 8);
const member = 'mb-' + randomUUID().slice(0, 8);
const childA = randomUUID();
const childB = randomUUID();
const templateId = randomUUID();
const submissionB = randomUUID();

const deleted: string[] = [];
const storage = {
  getUploadUrl: async () => 'https://s3/put',
  getUnsizedUploadUrl: async () => 'https://s3/put',
  deleteObject: async (key: string) => { deleted.push(key); },
} as unknown as S3StorageService;
const reports = new DailyReportService(pool, storage, {} as TranscriptionService, {} as AISummaryService);
const parts = new SmartFormPartService(pool);

beforeAll(async () => {
  for (const id of [childA, childB]) {
    await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia Teste', '2019-01-01')`, [id, owner]);
  }
  await pool.query(
    `INSERT INTO smart_form_templates (id, user_id, title, source_filename, source_mime, source_s3_key, schema_json, status)
     VALUES ($1, $2, 'Ficha', 'f.pdf', 'application/pdf', $3, $4, 'ready')`,
    [templateId, owner, `k/${templateId}`, JSON.stringify({ sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Pergunta', type: 'text' }] }] })],
  );
  await pool.query(
    `INSERT INTO smart_form_submissions (id, template_id, child_id, user_id, title, answers_json) VALUES ($1, $2, $3, $4, 'Ficha', '{}')`,
    [submissionB, templateId, childB, owner],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM daily_reports WHERE child_id = ANY($1)', [[childA, childB]]);
  await pool.query('DELETE FROM smart_form_templates WHERE id = $1', [templateId]);
  await pool.query('DELETE FROM children WHERE id = ANY($1)', [[childA, childB]]);
  await pool.end();
});

test('a care-team member cannot re-record the owner’s report for the same day', async () => {
  await reports.createDraft(owner, childA, '2026-08-20', 'audio/webm', 1000);
  await pool.query(`UPDATE daily_reports SET transcript = 'relato do dono' WHERE child_id = $1`, [childA]);
  deleted.length = 0;

  const asMember = { careTeamChildIds: [childA], actingUserId: member };
  await expect(
    runWithScope(asMember, () => reports.createDraft(member, childA, '2026-08-20', 'audio/webm', 1000)),
  ).rejects.toMatchObject({ statusCode: 409 });

  const { rows } = await pool.query(`SELECT transcript, author_user_id FROM daily_reports WHERE child_id = $1`, [childA]);
  expect(rows[0]).toMatchObject({ transcript: 'relato do dono', author_user_id: null });
  expect(deleted).toEqual([]);

  // Their own day is fine, and re-recording it again is too.
  await runWithScope(asMember, () => reports.createDraft(member, childA, '2026-08-21', 'audio/webm', 1000));
  await runWithScope(asMember, () => reports.createDraft(member, childA, '2026-08-21', 'audio/webm', 1000));
  // The owner can still replace anything.
  await reports.createDraft(owner, childA, '2026-08-21', 'audio/webm', 1000);
});

test('a caregiver delegated to child A cannot reach child B’s requests by submission id', async () => {
  const delegatedToA = { restrictedToChildId: childA, actingUserId: member };
  await expect(runWithScope(delegatedToA, () => parts.list(submissionB, owner))).rejects.toMatchObject({ statusCode: 404 });
  await expect(
    runWithScope(delegatedToA, () => parts.create(submissionB, owner, { fieldIds: ['f1'], recipientLabel: 'Escola' })),
  ).rejects.toMatchObject({ statusCode: 404 });
});

test('only the owner or the creator can delete a request', async () => {
  const delegatedToB = { restrictedToChildId: childB, actingUserId: member };
  const byOwner = await parts.create(submissionB, owner, { fieldIds: ['f1'], recipientLabel: 'Escola' });
  const byMember = await runWithScope(delegatedToB, () =>
    parts.create(submissionB, owner, { fieldIds: ['f1'], recipientLabel: 'Terapeuta' }),
  );

  await expect(runWithScope(delegatedToB, () => parts.remove(submissionB, owner, byOwner.id))).rejects.toMatchObject({ statusCode: 404 });
  await runWithScope(delegatedToB, () => parts.remove(submissionB, owner, byMember.id));
  await parts.remove(submissionB, owner, byOwner.id);
});
