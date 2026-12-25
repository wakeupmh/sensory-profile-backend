import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Pool } from 'pg';
import {
  SmartFormSchema,
  SmartFormTemplate,
  SmartFormTemplateProps,
} from '../../../domain/entities/SmartFormTemplate';
import {
  SmartFormSubmission,
  SmartFormSubmissionProps,
} from '../../../domain/entities/SmartFormSubmission';
import { SmartFormRepository } from '../../../domain/repositories/SmartFormRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { ConsolidatedReportService } from '../ConsolidatedReportService';
import {
  MAX_PAGES_PER_PARSE_BATCH,
  MAX_SMART_FORM_BYTES,
  SmartFormService,
  sanitizeExtractedBatch,
} from '../SmartFormService';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import { ConflictError, NotFoundError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHILD_ID = '22222222-2222-4222-8222-222222222222';
const TEMPLATE_ID = '33333333-3333-4333-8333-333333333333';
const SUBMISSION_ID = '44444444-4444-4444-8444-444444444444';

function makeTemplate(overrides: Partial<SmartFormTemplateProps> = {}): SmartFormTemplate {
  return new SmartFormTemplate({
    id: TEMPLATE_ID,
    userId: USER_ID,
    title: 'Anamnese Escolar',
    sourceFilename: 'anamnese.pdf',
    sourceMime: 'application/pdf',
    sourceS3Key: `smart-forms/${USER_ID}/${TEMPLATE_ID}/source.pdf`,
    pageCount: 5,
    pageS3Keys: [
      `smart-forms/${USER_ID}/${TEMPLATE_ID}/page-1.jpg`,
      `smart-forms/${USER_ID}/${TEMPLATE_ID}/page-2.jpg`,
      `smart-forms/${USER_ID}/${TEMPLATE_ID}/page-3.jpg`,
      `smart-forms/${USER_ID}/${TEMPLATE_ID}/page-4.jpg`,
      `smart-forms/${USER_ID}/${TEMPLATE_ID}/page-5.jpg`,
    ],
    parsedPagesCount: 0,
    parsingStartedAt: null,
    schemaJson: null,
    hasAcroform: false,
    status: 'parsing',
    errorMessage: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });
}

function makeSubmission(overrides: Partial<SmartFormSubmissionProps> = {}): SmartFormSubmission {
  return new SmartFormSubmission({
    id: SUBMISSION_ID,
    templateId: TEMPLATE_ID,
    childId: CHILD_ID,
    userId: USER_ID,
    authorUserId: null,
    title: 'Anamnese Escolar — Lucas',
    answersJson: {},
    prefillMetaJson: {},
    layoutOverridesJson: {},
    currentStep: 0,
    status: 'draft',
    completedAt: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });
}

function makeHarness() {
  const repo: jest.Mocked<SmartFormRepository> = {
    saveTemplate: jest.fn(),
    findTemplateById: jest.fn(),
    findTemplateByIdAnyOwner: jest.fn(),
    findTemplatesByUser: jest.fn(),
    updateTemplate: jest.fn(),
    claimParsingBatch: jest.fn(),
    finishParsingBatch: jest.fn(),
    failTemplateParsing: jest.fn(),
    deleteTemplate: jest.fn(),
    save: jest.fn(),
    findById: jest.fn(),
    findAllByUser: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };

  const storage = {
    getUploadUrl: jest.fn().mockImplementation((key: string) => Promise.resolve(`https://s3.test/put/${key}`)),
    getUnsizedUploadUrl: jest.fn().mockImplementation((key: string) => Promise.resolve(`https://s3.test/put/${key}`)),
    getDownloadUrl: jest.fn().mockImplementation((key: string) => Promise.resolve(`https://s3.test/get/${key}`)),
    getObjectBufferCapped: jest.fn().mockResolvedValue(Buffer.from('fake-jpeg-bytes')),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<S3StorageService>;

  const consolidatedService = {
    getSummary: jest.fn(),
  } as unknown as jest.Mocked<ConsolidatedReportService>;

  const dbPool = {
    query: jest.fn().mockResolvedValue({ rows: [] }),
  } as unknown as jest.Mocked<Pool>;

  const bedrockSend = jest.fn();
  const bedrockClient = { send: bedrockSend } as unknown as BedrockRuntimeClient;

  const service = new SmartFormService(
    repo,
    storage,
    consolidatedService,
    dbPool,
    bedrockClient,
  );

  return { service, repo, storage, consolidatedService, dbPool, bedrockSend };
}

describe('sanitizeExtractedBatch', () => {
  it('keeps valid fields and drops invalid sibling fields defensively', () => {
    const result = sanitizeExtractedBatch({
      formTitle: 'PEI',
      language: 'pt-BR',
      sections: [
        {
          id: 'sec_1',
          title: 'Identificação',
          fields: [
            {
              id: 'f1',
              label: 'Nome completo',
              type: 'text',
              velaPrefillKey: 'child.name',
              target: { page: 1, box: { x: 0.1, y: 0.2, w: 0.5, h: 0.04 } },
            },
            {
              id: 'f_bad',
              label: 'Invalid box',
              type: 'invalid_type',
            },
            {
              id: 'f2',
              label: 'Observações',
              type: 'textarea',
              velaPrefillKey: 'unknown.key',
            },
          ],
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result!.sections).toHaveLength(1);
    expect(result!.sections[0].fields).toHaveLength(2);
    expect(result!.sections[0].fields[0].velaPrefillKey).toBe('child.name');
    expect(result!.sections[0].fields[1].velaPrefillKey).toBeNull();
  });

  it('returns null when root shape is not valid', () => {
    expect(sanitizeExtractedBatch({ nope: true })).toBeNull();
  });
});

describe('SmartFormService', () => {
  describe('requestTemplateUpload', () => {
    it('generates presigned source + page URLs for PDF and hides raw S3 keys in toJSON()', async () => {
      const { service, repo, storage } = makeHarness();
      repo.saveTemplate.mockImplementation(async (input) => makeTemplate({
        id: input.id,
        title: input.title,
        pageCount: input.pageCount,
        pageS3Keys: input.pageS3Keys,
        sourceS3Key: input.sourceS3Key,
        hasAcroform: Boolean(input.hasAcroform),
        status: 'uploading',
      }));

      const res = await service.requestTemplateUpload(
        {
          title: 'Formulário../../estranho.pdf',
          sourceFilename: '../../secret name.pdf',
          sourceMime: 'application/pdf',
          pageCount: 3,
          sizeBytes: 2 * 1024 * 1024,
          acroformFields: [{ name: 'nome_aluno', type: 'text' }],
        },
        USER_ID,
      );

      expect(res.sourceUploadUrl).toContain('source.pdf');
      expect(res.sourceUploadUrl).not.toContain('secret name');
      expect(res.pageUploadUrls).toHaveLength(3);
      expect(storage.getUploadUrl).toHaveBeenCalledTimes(1);
      expect(storage.getUploadUrl).toHaveBeenCalledWith(
        expect.stringContaining('source.pdf'),
        'application/pdf',
        2 * 1024 * 1024,
      );
      expect(storage.getUnsizedUploadUrl).toHaveBeenCalledTimes(3);
      expect(res.template.getHasAcroform()).toBe(true);

      const serialized = res.template.toJSON() as Record<string, unknown>;
      expect(serialized).not.toHaveProperty('sourceS3Key');
      expect(serialized).not.toHaveProperty('pageS3Keys');
    });

    it('creates single-page template with empty pageUploadUrls for images', async () => {
      const { service, repo } = makeHarness();
      repo.saveTemplate.mockImplementation(async (input) => makeTemplate({
        id: input.id,
        sourceMime: input.sourceMime,
        pageCount: input.pageCount,
        pageS3Keys: input.pageS3Keys,
        sourceS3Key: input.sourceS3Key,
      }));

      const res = await service.requestTemplateUpload(
        {
          title: 'Foto da ficha',
          sourceFilename: 'ficha.png',
          sourceMime: 'image/png',
          pageCount: 4,
          sizeBytes: 500 * 1024,
        },
        USER_ID,
      );

      expect(res.template.getPageCount()).toBe(1);
      expect(res.pageUploadUrls).toEqual([]);
    });

    it('rejects a declared source size over the 25MB cap', async () => {
      const { service, repo } = makeHarness();
      await expect(
        service.requestTemplateUpload(
          {
            title: 'Grande',
            sourceFilename: 'grande.pdf',
            sourceMime: 'application/pdf',
            pageCount: 1,
            sizeBytes: 25 * 1024 * 1024 + 1,
          },
          USER_ID,
        ),
      ).rejects.toThrow('25 MB');
      expect(repo.saveTemplate).not.toHaveBeenCalled();
    });
  });

  describe('getTemplateWithAdvance (stepped claim-and-poll)', () => {
    it('reads one page per poll and merges it into schema_json until ready', async () => {
      const { service, repo, bedrockSend, storage } = makeHarness();
      const batch1Template = makeTemplate({ pageCount: 5, parsedPagesCount: 0, status: 'parsing' });

      repo.findTemplateById.mockResolvedValue(batch1Template);
      repo.claimParsingBatch.mockResolvedValue(batch1Template);
      bedrockSend.mockResolvedValue({
        output: { message: { role: 'assistant', content: [{ text: JSON.stringify({
                  formTitle: 'Anamnese Clínica',
                  language: 'pt-BR',
                  sections: [
                    {
                      id: 'sec_1',
                      title: 'Dados Pessoais',
                      pageStart: 1,
                      fields: [
                        { id: 'f1', label: 'Nome', type: 'text', velaPrefillKey: 'child.name' },
                      ],
                    },
                  ],
                }) }] } },
        stopReason: 'end_turn',
      });
      repo.finishParsingBatch.mockImplementation(async (_id, input) =>
        makeTemplate({
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        }),
      );

      const afterBatch1 = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(afterBatch1.getParsedPagesCount()).toBe(MAX_PAGES_PER_PARSE_BATCH);
      // Page reads go through the capped read, never the unbounded getObjectBuffer.
      expect(storage.getObjectBufferCapped).toHaveBeenCalledWith(expect.any(String), MAX_SMART_FORM_BYTES);
      expect(afterBatch1.getStatus()).toBe('parsing');
      expect(afterBatch1.getSchemaJson()?.sections).toHaveLength(1);
      expect(repo.finishParsingBatch).toHaveBeenCalledWith(
        TEMPLATE_ID,
        expect.objectContaining({
          parsedPagesCount: 1,
          status: 'parsing',
        }),
      );
      // One page image per call, and the full output budget for it.
      const input = bedrockSend.mock.calls[0][0].input;
      expect(input.messages[0].content.filter((b: { image?: unknown }) => b.image)).toHaveLength(1);
      expect(input.inferenceConfig.maxTokens).toBe(5000);
    });

    /** A repo whose template moves with every write, so polls chain like in production. */
    function statefulRepo(repo: ReturnType<typeof makeHarness>['repo'], first: SmartFormTemplate) {
      let current = first;
      repo.findTemplateById.mockImplementation(async () => current);
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: first.getPageCount(),
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });
      repo.failTemplateParsing.mockImplementation(async (_id, msg) => {
        current = makeTemplate({ status: 'failed', errorMessage: msg });
        return current;
      });
      return () => current;
    }
    const reply = (text: string, stopReason = 'end_turn') => ({ output: { message: { content: [{ text }] } }, stopReason });
    const f = (id: string, label: string) => ({ id, label, type: 'text' });

    it('finishes a dense page across polls when the reply is cut, losing no field', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const now = statefulRepo(repo, makeTemplate({ pageCount: 2, parsedPagesCount: 0, status: 'parsing' }));
      const cut = '{"sections":[{"id":"s","title":"Sono","fields":[{"id":"f1","label":"Dorme bem?","type":"text"},{"id":"f2","label":"Acorda à noi';
      bedrockSend
        .mockResolvedValueOnce(reply(cut, 'max_tokens'))
        .mockResolvedValueOnce(
          reply(JSON.stringify({ sections: [{ id: 's', title: 'Sono', fields: [f('f1', 'Dorme bem?'), f('f2', 'Acorda à noite?'), f('f3', 'Range os dentes?')] }] })),
        );

      const first = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(first.getParsedPagesCount()).toBe(0);
      expect(first.getSchemaJson()?.extractProgress).toMatchObject({ page: 0, continuations: 1, labels: ['dorme bem?'] });

      const second = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      const followUp = bedrockSend.mock.calls[1][0].input.messages[0].content;
      expect(followUp[followUp.length - 1].text).toContain('CONTINUAÇÃO');
      expect(followUp[followUp.length - 1].text).toContain('dorme bem?');

      expect(second.getParsedPagesCount()).toBe(1);
      const schema = now().getSchemaJson();
      expect(schema?.extractProgress).toBeUndefined();
      // The repeated field is skipped and the follow-up continues the same section.
      expect(schema?.sections).toHaveLength(1);
      expect(schema?.sections[0].fields.map((x) => x.label)).toEqual(['Dorme bem?', 'Acorda à noite?', 'Range os dentes?']);
      expect(repo.failTemplateParsing).not.toHaveBeenCalled();
    });

    it('stops following up when a cut follow-up brings nothing new and records the page as truncated in failedPages', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      statefulRepo(repo, makeTemplate({ pageCount: 2, parsedPagesCount: 0, status: 'parsing' }));
      const cut = '{"sections":[{"id":"s","title":"S","fields":[{"id":"f1","label":"Nome","type":"text"},{"id":"f2","label":"Esc';
      bedrockSend.mockResolvedValue(reply(cut, 'max_tokens'));

      await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      const after = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(bedrockSend).toHaveBeenCalledTimes(2);
      expect(after.getParsedPagesCount()).toBe(1);
      expect(after.getSchemaJson()?.sections[0].fields.map((x) => x.id)).toEqual(['f1']);
      expect(after.getSchemaJson()?.failedPages).toEqual([{ page: 1, reason: 'truncated' }]);
    });

    it('records a later failed page in failedPages and advances to compile instead of discarding earlier pages', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const now = statefulRepo(repo, makeTemplate({ pageCount: 2, parsedPagesCount: 0, status: 'parsing' }));
      bedrockSend
        .mockResolvedValueOnce(
          reply(JSON.stringify({ sections: [{ id: 's1', title: 'Dados', fields: [f('f1', 'Nome')] }] })),
        )
        .mockRejectedValue(new Error('Invalid JSON on page 2'));

      // Page 1 succeeds
      const afterP1 = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(afterP1.getParsedPagesCount()).toBe(1);

      // Page 2 fails 3 consecutive times -> recorded in failedPages, form moves to compile
      await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      const afterP2 = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(repo.failTemplateParsing).not.toHaveBeenCalled();
      expect(afterP2.getParsedPagesCount()).toBe(2);
      expect(afterP2.getStatus()).toBe('parsing');
      expect(now().getSchemaJson()?.failedPages).toEqual([{ page: 2, reason: 'parse_error' }]);
      expect(now().getSchemaJson()?.compile?.status).toBe('pending');
    });

    it('persists sourceOrigin="photo" for bundled multi-photo PDFs and preserves it across startParsing', async () => {
      const { service, repo } = makeHarness();
      let savedSchema: SmartFormSchema | null = null;
      repo.saveTemplate.mockImplementation(async (input) => {
        savedSchema = input.schemaJson ?? null;
        return makeTemplate({
          id: input.id,
          sourceFilename: input.sourceFilename,
          sourceMime: input.sourceMime,
          pageCount: input.pageCount,
          schemaJson: savedSchema,
          status: 'uploading',
        });
      });
      repo.findTemplateById.mockImplementation(async () =>
        makeTemplate({
          sourceFilename: 'smart-form-photos.pdf',
          sourceMime: 'application/pdf',
          pageCount: 2,
          schemaJson: savedSchema,
          status: 'uploading',
        }),
      );
      repo.updateTemplate.mockImplementation(async (_id, _uid, patch) => {
        savedSchema = patch.schemaJson ?? null;
        return makeTemplate({ schemaJson: savedSchema, status: 'parsing' });
      });

      const uploaded = await service.requestTemplateUpload(
        {
          title: 'Ficha foto',
          sourceFilename: 'smart-form-photos.pdf',
          sourceMime: 'application/pdf',
          sourceOrigin: 'photo',
          pageCount: 2,
          sizeBytes: 1024,
        },
        USER_ID,
      );
      expect(uploaded.template.getSchemaJson()?.sourceOrigin).toBe('photo');

      const started = await service.startParsing(TEMPLATE_ID, USER_ID);
      expect(started.getSchemaJson()?.sourceOrigin).toBe('photo');
    });

    it('re-reads ONLY failed pages via retryFailedPages without losing previously extracted sections', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      let current = makeTemplate({
        pageCount: 3,
        parsedPagesCount: 3,
        status: 'ready',
        schemaJson: {
          sections: [{ id: 's1', title: 'Página 1', pageStart: 1, fields: [f('f1', 'Nome') as never] }],
          failedPages: [{ page: 3, reason: 'parse_error' }],
        },
      });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.updateTemplate.mockImplementation(async (_id, _uid, patch) => {
        current = makeTemplate({
          pageCount: 3,
          parsedPagesCount: patch.parsedPagesCount ?? current.getParsedPagesCount(),
          schemaJson: patch.schemaJson ?? current.getSchemaJson(),
          status: patch.status ?? current.getStatus(),
        });
        return current;
      });
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 3,
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });

      const queued = await service.retryFailedPages(TEMPLATE_ID, USER_ID);
      expect(queued.getStatus()).toBe('parsing');
      expect(queued.getSchemaJson()?.retryPages).toEqual([3]);

      bedrockSend.mockResolvedValueOnce(
        reply(JSON.stringify({ sections: [{ id: 's3', title: 'Página 3', pageStart: 3, fields: [f('f3', 'Assinatura')] }] })),
      );
      const afterRetry = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(bedrockSend).toHaveBeenCalledTimes(1);
      // Must have requested page 3 specifically
      const sentText = JSON.stringify(bedrockSend.mock.calls[0][0].input.messages[0].content);
      expect(sentText).toContain('páginas 3 até 3');
      // Previously extracted page 1 is preserved, page 3 merged, failedPages cleared, compile queued
      expect(afterRetry.getSchemaJson()?.sections.map((s) => s.title)).toEqual(['Página 1', 'Página 3']);
      expect(afterRetry.getSchemaJson()?.failedPages).toBeUndefined();
      expect(afterRetry.getSchemaJson()?.retryPages).toBeUndefined();
      expect(afterRetry.getSchemaJson()?.compile?.status).toBe('pending');
    });

    it('rejects retryFailedPages while template is still parsing', async () => {
      const { service, repo } = makeHarness();
      statefulRepo(
        repo,
        makeTemplate({
          pageCount: 3,
          parsedPagesCount: 1,
          status: 'parsing',
          schemaJson: {
            sections: [],
            failedPages: [{ page: 2, reason: 'parse_error' }],
          },
        }),
      );

      await expect(service.retryFailedPages(TEMPLATE_ID, USER_ID)).rejects.toThrow(ConflictError);
    });

    it('deduplicates a retried truncated page keeping existing field IDs and inserts a retried middle page in order', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      let current = makeTemplate({
        pageCount: 3,
        parsedPagesCount: 3,
        status: 'ready',
        schemaJson: {
          sections: [
            { id: 's1', title: 'Página 1', pageStart: 1, fields: [f('f_p1', 'Nome') as never] },
            {
              id: 's2',
              title: 'Saúde',
              pageStart: 2,
              fields: [
                {
                  ...(f('f_p2_keep', 'Alergias') as never),
                  target: { page: 2, box: { x: 0.1, y: 0.2, w: 0.5, h: 0.05 } },
                },
              ],
            },
            { id: 's3', title: 'Página 3', pageStart: 3, fields: [f('f_p3', 'Assinatura') as never] },
          ],
          failedPages: [{ page: 2, reason: 'truncated' }],
        },
      });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.updateTemplate.mockImplementation(async (_id, _uid, patch) => {
        current = makeTemplate({
          pageCount: 3,
          parsedPagesCount: patch.parsedPagesCount ?? current.getParsedPagesCount(),
          schemaJson: patch.schemaJson ?? current.getSchemaJson(),
          status: patch.status ?? current.getStatus(),
        });
        return current;
      });
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 3,
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });

      await service.retryFailedPages(TEMPLATE_ID, USER_ID);

      // Re-reading page 2 repeats 'Alergias' with a different id, adds 'Medicação' in 'Saúde',
      // and adds a second page-2 section 'Rotina' — must stay before 'Página 3' and keep 'f_p2_keep'.
      bedrockSend.mockResolvedValueOnce(
        reply(
          JSON.stringify({
            sections: [
              {
                id: 's2_retry',
                title: 'Saúde',
                pageStart: 2,
                fields: [f('f_dup', 'Alergias'), f('f_med', 'Medicação')],
              },
              {
                id: 's2_rotina',
                title: 'Rotina',
                pageStart: 2,
                fields: [f('f_sono', 'Sono')],
              },
            ],
          }),
        ),
      );

      const afterRetry = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      const schema = afterRetry.getSchemaJson()!;
      expect(schema.sections.map((s) => s.title)).toEqual(['Página 1', 'Saúde', 'Rotina', 'Página 3']);
      expect(schema.sections[1].fields.map((fld) => ({ id: fld.id, label: fld.label }))).toEqual([
        { id: 'f_p2_keep', label: 'Alergias' },
        { id: 'f_med', label: 'Medicação' },
      ]);
      expect(schema.sections[2].fields.map((fld) => fld.label)).toEqual(['Sono']);
      expect(schema.failedPages).toBeUndefined();
    });

    it('keeps distinct fields that share the same acroformFieldName during normal extraction and only deduplicates on retry when label also matches', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      statefulRepo(repo, makeTemplate({ pageCount: 1, parsedPagesCount: 0, status: 'parsing' }));

      bedrockSend.mockResolvedValueOnce(
        reply(
          JSON.stringify({
            sections: [
              {
                id: 's1',
                title: 'Dados',
                pageStart: 1,
                fields: [
                  { ...f('f1', 'Nome'), acroformFieldName: 'shared_box' },
                  { ...f('f2', 'Telefone'), acroformFieldName: 'shared_box' },
                  { ...f('f3', 'Endereço'), acroformFieldName: 'shared_box' },
                ],
              },
            ],
          }),
        ),
      );

      const afterNormal = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(afterNormal.getSchemaJson()?.sections[0].fields.map((fld) => fld.label)).toEqual([
        'Nome',
        'Telefone',
        'Endereço',
      ]);

      // On retry of page 1: existing 'Nome' with same acroformFieldName is skipped (keeping 'f1'),
      // while a new field 'Email' with the SAME acroformFieldName is kept because its label differs.
      let current = makeTemplate({
        pageCount: 1,
        parsedPagesCount: 1,
        status: 'ready',
        schemaJson: {
          sections: [
            {
              id: 's1',
              title: 'Dados',
              pageStart: 1,
              fields: [{ ...(f('f1', 'Nome') as never), acroformFieldName: 'shared_box' }],
            },
          ],
          failedPages: [{ page: 1, reason: 'truncated' }],
        },
      });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.updateTemplate.mockImplementation(async (_id, _uid, patch) => {
        current = makeTemplate({
          pageCount: 1,
          parsedPagesCount: patch.parsedPagesCount ?? current.getParsedPagesCount(),
          schemaJson: patch.schemaJson ?? current.getSchemaJson(),
          status: patch.status ?? current.getStatus(),
        });
        return current;
      });
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 1,
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });

      await service.retryFailedPages(TEMPLATE_ID, USER_ID);
      bedrockSend.mockResolvedValueOnce(
        reply(
          JSON.stringify({
            sections: [
              {
                id: 's1_retry',
                title: 'Dados',
                pageStart: 1,
                fields: [
                  { ...f('f_dup', 'Nome'), acroformFieldName: 'shared_box' },
                  { ...f('f_email', 'Email'), acroformFieldName: 'shared_box' },
                ],
              },
            ],
          }),
        ),
      );

      const afterRetry = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(afterRetry.getSchemaJson()?.sections[0].fields.map((fld) => ({ id: fld.id, label: fld.label }))).toEqual([
        { id: 'f1', label: 'Nome' },
        { id: 'f_email', label: 'Email' },
      ]);
    });

    it('reads the same page again after a passing AI failure', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      statefulRepo(repo, makeTemplate({ pageCount: 2, parsedPagesCount: 0, status: 'parsing' }));
      bedrockSend
        .mockRejectedValueOnce(new Error('ThrottlingException'))
        .mockResolvedValueOnce(reply(JSON.stringify({ sections: [{ id: 's', title: 'S', fields: [f('f1', 'Nome')] }] })));

      const first = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(first.getStatus()).toBe('parsing');
      expect(first.getParsedPagesCount()).toBe(0);

      const second = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(second.getParsedPagesCount()).toBe(1);
      expect(repo.failTemplateParsing).not.toHaveBeenCalled();
    });

    it('skips Bedrock invocation when another poll already holds the batch claim', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const parsingTemplate = makeTemplate({ status: 'parsing', parsedPagesCount: 0 });
      repo.findTemplateById.mockResolvedValue(parsingTemplate);
      repo.claimParsingBatch.mockResolvedValue(null);

      const res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(res).toBe(parsingTemplate);
      expect(bedrockSend).not.toHaveBeenCalled();
    });

    it('marks template failed with a user-safe message after repeated Bedrock errors', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      statefulRepo(repo, makeTemplate({ status: 'parsing', parsedPagesCount: 0 }));
      bedrockSend.mockRejectedValue(new Error('AWS internal throttling detail'));

      let res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(res.getStatus()).toBe('parsing');
      res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(res.getStatus()).toBe('failed');
      expect(repo.failTemplateParsing).toHaveBeenCalledTimes(1);
      const [failedId, message] = repo.failTemplateParsing.mock.calls[0];
      expect(failedId).toBe(TEMPLATE_ID);
      expect(message).not.toContain('AWS internal');
    });
  });

  describe('form compiler phase', () => {
    const bedrockText = (obj: unknown) => ({
      output: { message: { role: 'assistant', content: [{ text: JSON.stringify(obj) }] } },
      stopReason: 'end_turn',
    });

    it('keeps template parsing after the last page and starts a compile', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const t = makeTemplate({ pageCount: 1, pageS3Keys: ['k1'], parsedPagesCount: 0, status: 'parsing' });
      repo.findTemplateById.mockResolvedValue(t);
      repo.claimParsingBatch.mockResolvedValue(t);
      bedrockSend.mockResolvedValue(
        bedrockText({ sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }] }),
      );
      repo.finishParsingBatch.mockImplementation(async (_id, input) =>
        makeTemplate({ pageCount: 1, parsedPagesCount: input.parsedPagesCount, schemaJson: input.schemaJson, status: input.status }),
      );

      const res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(res.getStatus()).toBe('parsing');
      expect(res.getSchemaJson()?.compile).toMatchObject({ status: 'pending', cursor: 0, total: 1 });
    });

    it('compiles a chunk and becomes ready; a compile failure still ends ready', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }],
        compile: { status: 'pending', cursor: 0, total: 1, version: 1 },
      };
      const t = makeTemplate({ pageCount: 1, parsedPagesCount: 1, status: 'parsing', schemaJson: schema });
      repo.findTemplateById.mockResolvedValue(t);
      repo.claimParsingBatch.mockResolvedValue(t);
      repo.finishParsingBatch.mockImplementation(async (_id, input) =>
        makeTemplate({ pageCount: 1, parsedPagesCount: input.parsedPagesCount, schemaJson: input.schemaJson, status: input.status }),
      );

      bedrockSend.mockResolvedValueOnce(
        bedrockText({ fields: [{ id: 'f1', printed: 'Nome', plainQuestion: 'Qual o nome de {crianca}?', audience: 'caregiver' }] }),
      );
      const ok = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(ok.getStatus()).toBe('ready');
      expect(ok.getSchemaJson()?.sections[0].fields[0].plainQuestion).toBe('Qual o nome de {crianca}?');

      // Passing failures retry; only the third in a row falls back to the classic wizard.
      bedrockSend.mockRejectedValue(new Error('throttled'));
      let failed = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(failed.getStatus()).toBe('parsing');
      expect(failed.getSchemaJson()?.compile).toMatchObject({ status: 'pending', failures: 1 });
      repo.findTemplateById.mockResolvedValue(failed);
      repo.claimParsingBatch.mockResolvedValue(failed);
      failed = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      repo.findTemplateById.mockResolvedValue(failed);
      repo.claimParsingBatch.mockResolvedValue(failed);
      failed = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(failed.getStatus()).toBe('ready');
      expect(failed.getSchemaJson()?.compile?.status).toBe('failed');
      expect(repo.failTemplateParsing).not.toHaveBeenCalled();
    });

    it('halves the compile chunk when a reply is cut instead of dropping it', async () => {
      const { service, repo, bedrockSend } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }],
        compile: { status: 'pending', cursor: 0, total: 1, version: 1 },
      };
      const t = makeTemplate({ pageCount: 1, parsedPagesCount: 1, status: 'parsing', schemaJson: schema });
      repo.findTemplateById.mockResolvedValue(t);
      repo.claimParsingBatch.mockResolvedValue(t);
      repo.finishParsingBatch.mockImplementation(async (_id, input) =>
        makeTemplate({ pageCount: 1, parsedPagesCount: input.parsedPagesCount, schemaJson: input.schemaJson, status: input.status }),
      );
      bedrockSend.mockResolvedValueOnce({ output: { message: { content: [{ text: '{"fields":[' }] } }, stopReason: 'max_tokens' });

      const res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

      expect(res.getStatus()).toBe('parsing');
      expect(res.getSchemaJson()?.compile).toMatchObject({ status: 'pending', cursor: 0, chunkSize: 10 });
    });

    it('pre-fills today and items from the latest ATEC assessment as unverified', async () => {
      const { service, repo, dbPool } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [
          {
            id: 's',
            title: 'S',
            fields: [
              { id: 'd', label: 'Data', type: 'date', autoValue: 'today' },
              {
                id: 'q3',
                label: 'Item 3',
                type: 'single_choice',
                options: [
                  { value: 'o0', label: 'Nunca' },
                  { value: 'o1', label: 'Às vezes' },
                  { value: 'o2', label: 'Quase sempre' },
                ],
                instrumentRef: { instrumentId: 'atec', itemNumber: 3 },
              },
            ],
          },
        ],
      };
      repo.findTemplateByIdAnyOwner.mockResolvedValue(makeTemplate({ status: 'ready', schemaJson: schema }));
      (dbPool.query as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => {
        if (sql.includes('sensory_responses')) {
          expect(params).toEqual([USER_ID, CHILD_ID, ['atec']]);
          return { rows: [{ instrument_id: 'atec', item_id: '2003', response: '2', assessment_date: new Date('2026-11-02T12:00:00Z') }] };
        }
        return { rows: [] };
      });
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);
      repo.save.mockImplementation(async (input) =>
        makeSubmission({ id: input.id, answersJson: input.answersJson, prefillMetaJson: input.prefillMetaJson }),
      );

      const sub = await runWithScope({ actingUserId: USER_ID }, () =>
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      );

      expect(sub.getAnswersJson().q3).toBe('o2');
      expect(sub.getAnswersJson().d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(sub.getPrefillMetaJson().q3).toMatchObject({ prefillKey: 'assessment.item', verified: false });
      expect(sub.getPrefillMetaJson().d).toMatchObject({ prefillKey: 'form.today' });
    });

    it('does not pre-fill from an instrument that was removed (old template refs)', async () => {
      const { service, repo, dbPool } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [
          {
            id: 's',
            title: 'S',
            fields: [
              {
                id: 'q3',
                label: 'Item 3',
                type: 'single_choice',
                options: [{ value: 'y', label: 'Sim' }, { value: 'n', label: 'Não' }],
                instrumentRef: { instrumentId: 'mchat-r', itemNumber: 3 } as unknown as SmartFormSchema['sections'][number]['fields'][number]['instrumentRef'],
              },
            ],
          },
        ],
      };
      repo.findTemplateByIdAnyOwner.mockResolvedValue(makeTemplate({ status: 'ready', schemaJson: schema }));
      (dbPool.query as jest.Mock).mockImplementation(async () => ({ rows: [] }));
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);
      repo.save.mockImplementation(async (input) =>
        makeSubmission({ id: input.id, answersJson: input.answersJson, prefillMetaJson: input.prefillMetaJson }),
      );

      const sub = await runWithScope({ actingUserId: USER_ID }, () =>
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      );

      const queried = (dbPool.query as jest.Mock).mock.calls.some(([sql]) => String(sql).includes('sensory_responses'));
      expect(queried).toBe(false);
      expect(sub.getAnswersJson().q3).toBeUndefined();
    });

    it('queries referenced instruments with a single batched DISTINCT ON statement', async () => {
      const { service, repo, dbPool } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [
          {
            id: 's',
            title: 'S',
            fields: [
              {
                id: 'a3',
                label: 'ATEC 3',
                type: 'single_choice',
                options: [
                  { value: 'o0', label: 'Nunca' },
                  { value: 'o1', label: 'Às vezes' },
                  { value: 'o2', label: 'Quase sempre' },
                ],
                instrumentRef: { instrumentId: 'atec', itemNumber: 3 },
              },
              {
                id: 'a4',
                label: 'ATEC 4',
                type: 'single_choice',
                options: [
                  { value: 'o0', label: 'Nunca' },
                  { value: 'o1', label: 'Às vezes' },
                  { value: 'o2', label: 'Quase sempre' },
                ],
                instrumentRef: { instrumentId: 'atec', itemNumber: 4 },
              },
            ],
          },
        ],
      };
      repo.findTemplateByIdAnyOwner.mockResolvedValue(makeTemplate({ status: 'ready', schemaJson: schema }));
      (dbPool.query as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => {
        if (sql.includes('sensory_responses')) {
          expect(sql).toContain('DISTINCT ON (instrument_id)');
          expect(sql).toContain('ANY($3::text[])');
          expect(params).toEqual([USER_ID, CHILD_ID, ['atec']]);
          return {
            rows: [
              { instrument_id: 'atec', item_id: '2003', response: '2', assessment_date: new Date('2026-11-02T12:00:00Z') },
              { instrument_id: 'atec', item_id: '2004', response: '1', assessment_date: new Date('2026-11-02T12:00:00Z') },
            ],
          };
        }
        return { rows: [] };
      });
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);
      repo.save.mockImplementation(async (input) =>
        makeSubmission({ id: input.id, answersJson: input.answersJson, prefillMetaJson: input.prefillMetaJson }),
      );

      const sub = await runWithScope({ actingUserId: USER_ID }, () =>
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      );

      const respCalls = (dbPool.query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('sensory_responses'));
      expect(respCalls).toHaveLength(1);
      expect(sub.getAnswersJson().a3).toBe('o2');
      expect(sub.getAnswersJson().a4).toBe('o1');
    });

    it('converseOnSubmission does not presign unused S3 template URLs', async () => {
      const { service, repo, storage, bedrockSend } = makeHarness();
      const schema: SmartFormSchema = {
        sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }],
      };
      repo.findById.mockResolvedValue(makeSubmission());
      repo.findTemplateByIdAnyOwner.mockResolvedValue(
        makeTemplate({ status: 'ready', schemaJson: schema, pageS3Keys: ['p1.jpg', 'p2.jpg', 'p3.jpg'] }),
      );
      bedrockSend.mockResolvedValue({
        output: {
          message: {
            content: [{ text: JSON.stringify({ message: 'Oi!', answers: {}, done: false }) }],
          },
        },
        stopReason: 'end_turn',
      });

      await service.converseOnSubmission(SUBMISSION_ID, USER_ID, {
        messages: [{ role: 'user', content: 'oi' }],
      });

      expect(storage.getDownloadUrl).not.toHaveBeenCalled();
    });
  });

  describe('create submission + Smart Pre-fill', () => {
    it('pre-fills matching child profile, medical, education, therapy, and learnings fields', async () => {
      const { service, repo, consolidatedService, dbPool } = makeHarness();
      const readySchema: SmartFormSchema = {
        formTitle: 'PEI Escolar',
        sections: [
          {
            id: 'sec_1',
            title: 'Criança e Saúde',
            fields: [
              { id: 'f_name', label: 'Nome', type: 'text', velaPrefillKey: 'child.name' },
              { id: 'f_meds', label: 'Medicações', type: 'textarea', velaPrefillKey: 'medical.medications' },
              { id: 'f_school', label: 'Escola', type: 'text', velaPrefillKey: 'education.schoolName' },
              { id: 'f_learn', label: 'Estratégias', type: 'textarea', velaPrefillKey: 'learnings.summary' },
              { id: 'f_other', label: 'Observação livre', type: 'text', velaPrefillKey: null },
            ],
          },
        ],
      };

      (dbPool.query as jest.Mock).mockImplementation(async (sql: string) => {
        if (sql.includes('FROM children')) return { rows: [{ id: CHILD_ID }] };
        if (sql.includes('FROM learnings')) {
          return { rows: [{ title: 'Abafador', summary: 'Ajuda no recreio' }] };
        }
        return { rows: [] };
      });

      // Mock assertChildAccess pool call by spying directly on prototype or matching pool:
      // Note BaseDomainService.assertChildAccess uses imported singleton `pool` — let's spy on assertChildAccess for unit isolation.
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);

      repo.findTemplateByIdAnyOwner.mockResolvedValue(
        makeTemplate({ status: 'ready', schemaJson: readySchema }),
      );

      consolidatedService.getSummary.mockResolvedValue({
        child: { id: CHILD_ID, name: 'Lucas', birthDate: '2019-05-10', notes: null },
        generatedAt: '2026-12-01T00:00:00Z',
        period: { from: '2025-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' },
        assessments: { recent: [], count: 0 },
        logs: { byType: {}, totalCount: 0 },
        therapy: { activeTherapists: [], recentSessions: [], sessionCount: 0, byType: {} },
        medical: {
          activeMedications: [
            { id: 'm1', name: 'Melatonina', dosage: '3mg', frequency: 'noite', startDate: null },
          ],
          comorbidities: [],
          recentAppointments: [],
        },
        development: {
          milestoneStats: { achieved: 0, inProgress: 0, notYet: 0, regressed: 0 },
          recentCommunicationLogs: [],
        },
        education: {
          plans: [
            { id: 'e1', schoolName: 'Escola Girassol', planType: 'PEI', academicYear: '2026', startDate: '2026-02-01' },
          ],
          recentComms: [],
        },
      });

      repo.save.mockImplementation(async (input) =>
        makeSubmission({
          id: input.id,
          answersJson: input.answersJson,
          prefillMetaJson: input.prefillMetaJson,
          authorUserId: input.authorUserId ?? null,
        }),
      );

      const submission = await runWithScope({ actingUserId: USER_ID }, () =>
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      );

      expect(submission.getAnswersJson()).toEqual({
        f_name: 'Lucas',
        f_meds: 'Melatonina — 3mg, noite',
        f_school: 'Escola Girassol',
        f_learn: '• Abafador: Ajuda no recreio',
      });
      expect(submission.getPrefillMetaJson().f_name).toEqual({
        prefillKey: 'child.name',
        sourceLabel: 'Perfil da criança',
        verified: false,
      });
    });

    it('rejects creating submission when template is not ready', async () => {
      const { service, repo } = makeHarness();
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);
      repo.findTemplateByIdAnyOwner.mockResolvedValue(makeTemplate({ status: 'parsing' }));

      await expect(
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      ).rejects.toThrow(ValidationError);
    });

    it('rejects template owned by another unrelated user', async () => {
      const { service, repo } = makeHarness();
      jest
        .spyOn(service as unknown as { assertChildAccess: (c: string, u: string) => Promise<string> }, 'assertChildAccess')
        .mockResolvedValue(USER_ID);
      repo.findTemplateByIdAnyOwner.mockResolvedValue(
        makeTemplate({ userId: '99999999-9999-4999-8999-999999999999', status: 'ready' }),
      );

      await expect(
        service.create({ templateId: TEMPLATE_ID, childId: CHILD_ID }, USER_ID),
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('deleteTemplate', () => {
    it('deletes DB row first then deletes S3 source and page objects', async () => {
      const { service, repo, storage } = makeHarness();
      const tpl = makeTemplate();
      repo.findTemplateById.mockResolvedValue(tpl);
      repo.deleteTemplate.mockResolvedValue(true);

      await service.deleteTemplate(TEMPLATE_ID, USER_ID);

      expect(repo.deleteTemplate).toHaveBeenCalledWith(TEMPLATE_ID, USER_ID);
      expect(storage.deleteObject).toHaveBeenCalledTimes(6); // 1 source + 5 pages
    });
  });
});
