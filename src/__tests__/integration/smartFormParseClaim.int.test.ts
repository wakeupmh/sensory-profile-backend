/**
 * The parse claim against real Postgres: a batch writes only while it still
 * holds its claim, so a slow, stale batch cannot overwrite a re-parse.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgSmartFormTemplateRepository } from 'infrastructure/repositories/PgSmartFormTemplateRepository';

const owner = 'claim-owner-' + randomUUID().slice(0, 8);
const templateId = randomUUID();
const repo = new PgSmartFormTemplateRepository();

const schemaWith = (title: string) => ({ sections: [{ id: 's1', title, fields: [] }] });

beforeAll(async () => {
  await pool.query(
    `INSERT INTO smart_form_templates (id, user_id, title, source_filename, source_mime, source_s3_key, status, page_count)
     VALUES ($1, $2, 'Ficha', 'f.pdf', 'application/pdf', $3, 'parsing', 3)`,
    [templateId, owner, `k/${templateId}`],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM smart_form_templates WHERE id = $1`, [templateId]);
  await pool.end();
});

test('the batch holding the claim writes its result', async () => {
  const claimed = await repo.claimParsingBatch(templateId, owner);
  expect(claimed?.getParsingStartedAt()).toBeInstanceOf(Date);

  const done = await repo.finishParsingBatch(templateId, {
    parsedPagesCount: 1,
    schemaJson: schemaWith('Página 1'),
    status: 'parsing',
    claimedAt: claimed!.getParsingStartedAt(),
  });
  expect(done?.getParsedPagesCount()).toBe(1);
});

test('a re-parse makes the stale batch write nothing', async () => {
  const stale = await repo.claimParsingBatch(templateId, owner);
  // The caregiver taps "read again" while that batch is still at the AI.
  await repo.updateTemplate(templateId, owner, {
    status: 'parsing',
    parsedPagesCount: 0,
    parsingStartedAt: null,
    schemaJson: null,
  });

  const late = await repo.finishParsingBatch(templateId, {
    parsedPagesCount: 2,
    schemaJson: schemaWith('Antigo'),
    status: 'parsing',
    claimedAt: stale!.getParsingStartedAt(),
  });
  expect(late).toBeNull();
  expect(await repo.failTemplateParsing(templateId, 'x', stale!.getParsingStartedAt())).toBeNull();

  const now = await repo.findTemplateById(templateId, owner);
  expect(now?.getParsedPagesCount()).toBe(0);
  expect(now?.getStatus()).toBe('parsing');
});

test('a batch whose claim was taken over writes nothing', async () => {
  await repo.claimParsingBatch(templateId, owner);
  // Simulate a claim made 10 minutes ago that timed out before another poll
  // took it. Claims are told apart by their time, so the first one must carry
  // the old time: two real claims here can land on the same millisecond.
  const { rows } = await pool.query<{ parsing_started_at: Date }>(
    `UPDATE smart_form_templates SET parsing_started_at = NOW() - INTERVAL '10 minutes' WHERE id = $1
     RETURNING parsing_started_at`,
    [templateId],
  );
  const firstClaimedAt = rows[0].parsing_started_at;
  const second = await repo.claimParsingBatch(templateId, owner);
  expect(second).not.toBeNull();

  const late = await repo.finishParsingBatch(templateId, {
    parsedPagesCount: 3,
    schemaJson: schemaWith('Antigo'),
    status: 'ready',
    claimedAt: firstClaimedAt,
  });
  expect(late).toBeNull();

  const fresh = await repo.finishParsingBatch(templateId, {
    parsedPagesCount: 1,
    schemaJson: schemaWith('Novo'),
    status: 'parsing',
    claimedAt: second!.getParsingStartedAt(),
  });
  expect(fresh?.getParsedPagesCount()).toBe(1);
});
