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
  DEFAULT_DAILY_PAGE_LIMIT,
  LEGACY_EXTRACTION_SYSTEM_PROMPT,
  MAX_ORIGINAL_LABEL_LENGTH,
  MAX_PAGES_PER_PARSE_BATCH,
  MAX_SMART_FORM_BYTES,
  SONNET_EXTRACTION_SYSTEM_PROMPT,
  SmartFormService,
  TRUNCATED_ORIGINAL_LABEL_NOTICE,
  accumulateUsage,
  getExtractMaxTokens,
  getExtractionSystemPrompt,
  sanitizeExtractedBatch,
} from '../SmartFormService';
import { estimateBedrockCostUsd } from '../../../infrastructure/ai/bedrockConverse';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import {
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
  ValidationError,
} from '../../../infrastructure/utils/errors/CustomErrors';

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
    getDailyPagesRead: jest.fn().mockResolvedValue(0),
    incrementDailyPagesRead: jest.fn().mockResolvedValue(1),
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

  describe('Step 3: extraction model split, daily page limit, usage/cost tracking, and dependsOn', () => {
    const savedEnv = { ...process.env };
    afterEach(() => {
      process.env = { ...savedEnv };
    });

    it('defaults extraction, compile and conversation to Nova Lite, and lets BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID override ONLY extraction', async () => {
      delete process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID;
      delete process.env.BEDROCK_SMART_FORMS_MODEL_ID;
      delete process.env.BEDROCK_MODEL_ID;
      const { service, repo, bedrockSend } = makeHarness();

      expect(service.getExtractModelId()).toBe('us.amazon.nova-lite-v1:0');
      expect(service.getModelId()).toBe('us.amazon.nova-lite-v1:0');

      process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID = 'us.anthropic.claude-sonnet-4-6';
      expect(service.getExtractModelId()).toBe('us.anthropic.claude-sonnet-4-6');
      expect(service.getModelId()).toBe('us.amazon.nova-lite-v1:0');

      let current = makeTemplate({ pageCount: 1, pageS3Keys: ['k1'], parsedPagesCount: 0, status: 'parsing' });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 1,
          pageS3Keys: ['k1'],
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });

      bedrockSend
        .mockResolvedValueOnce({
          output: { message: { content: [{ text: JSON.stringify({ sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }] }) }] } },
          stopReason: 'end_turn',
          usage: { inputTokens: 1500, outputTokens: 300, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
        })
        .mockResolvedValueOnce({
          output: { message: { content: [{ text: JSON.stringify({ fields: [{ id: 'f1', plainQuestion: null, audience: 'caregiver' }] }) }] } },
          stopReason: 'end_turn',
          usage: { inputTokens: 400, outputTokens: 100, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
        });

      // Extract turn uses Sonnet 4.6
      const afterExtract = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(bedrockSend.mock.calls[0][0].input.modelId).toBe('us.anthropic.claude-sonnet-4-6');
      expect(afterExtract.getSchemaJson()?.usageSummary?.extractModelId).toBe('us.anthropic.claude-sonnet-4-6');
      expect(afterExtract.getSchemaJson()?.usageSummary?.extractTokens.inputTokens).toBe(1500);

      // Compile turn stays on Nova Lite and accumulates total cost
      const afterCompile = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(bedrockSend.mock.calls[1][0].input.modelId).toBe('us.amazon.nova-lite-v1:0');
      const summary = afterCompile.getSchemaJson()?.usageSummary;
      expect(summary?.compileModelId).toBe('us.amazon.nova-lite-v1:0');
      expect(summary?.compileCalls).toBe(1);
      expect(summary?.estimatedCostUsd).toBeGreaterThan(0.008);
    });

    it('uses legacy prompt and 5000 maxTokens for Nova Lite, and Step 3 prompt and 7000 maxTokens only for Claude', async () => {
      expect(getExtractionSystemPrompt('us.amazon.nova-lite-v1:0')).toBe(LEGACY_EXTRACTION_SYSTEM_PROMPT);
      expect(getExtractMaxTokens('us.amazon.nova-lite-v1:0')).toBe(5000);
      expect(getExtractionSystemPrompt('us.anthropic.claude-sonnet-4-6')).toBe(SONNET_EXTRACTION_SYSTEM_PROMPT);
      expect(getExtractMaxTokens('us.anthropic.claude-sonnet-4-6')).toBe(7000);
      expect(SONNET_EXTRACTION_SYSTEM_PROMPT).toContain('Na dúvida, extraia');
    });

    it('keeps repeated labels on the same page ONLY for Claude and deduplicates for Nova Lite', async () => {
      const therapistsPayload = {
        sections: [
          {
            id: 's1',
            title: 'Profissionais',
            pageStart: 1,
            fields: [
              { id: 'f1', label: 'Psicologia', type: 'boolean', target: { page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.03 } } },
              { id: 'f2', label: 'N.º de sessões semanais:', type: 'text', target: { page: 1, box: { x: 0.4, y: 0.1, w: 0.1, h: 0.03 } } },
              { id: 'f3', label: 'Tipo de terapia:', type: 'text', target: { page: 1, box: { x: 0.6, y: 0.1, w: 0.2, h: 0.03 } } },
              { id: 'f4', label: 'Fonoaudiologia', type: 'boolean', target: { page: 1, box: { x: 0.1, y: 0.2, w: 0.2, h: 0.03 } } },
              { id: 'f5', label: 'N.º de sessões semanais:', type: 'text', target: { page: 1, box: { x: 0.4, y: 0.2, w: 0.1, h: 0.03 } } },
              { id: 'f6', label: 'Tipo de terapia:', type: 'text', target: { page: 1, box: { x: 0.6, y: 0.2, w: 0.2, h: 0.03 } } },
              { id: 'f7', label: 'Terapia Ocupacional', type: 'boolean', target: { page: 1, box: { x: 0.1, y: 0.3, w: 0.2, h: 0.03 } } },
              { id: 'f8', label: 'N.º de sessões semanais:', type: 'text', target: { page: 1, box: { x: 0.4, y: 0.3, w: 0.1, h: 0.03 } } },
              { id: 'f9', label: 'Tipo de terapia:', type: 'text', target: { page: 1, box: { x: 0.6, y: 0.3, w: 0.2, h: 0.03 } } },
              { id: 'f10', label: 'Nutricionista', type: 'boolean', target: { page: 1, box: { x: 0.1, y: 0.4, w: 0.2, h: 0.03 } } },
              { id: 'f11', label: 'N.º de sessões semanais:', type: 'text', target: { page: 1, box: { x: 0.4, y: 0.4, w: 0.1, h: 0.03 } } },
              { id: 'f12', label: 'Tipo de terapia:', type: 'text', target: { page: 1, box: { x: 0.6, y: 0.4, w: 0.2, h: 0.03 } } },
            ],
          },
        ],
      };

      const runWithModel = async (extractModel?: string) => {
        if (extractModel) process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID = extractModel;
        else delete process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID;
        const { service, repo, bedrockSend } = makeHarness();
        let current = makeTemplate({ pageCount: 1, pageS3Keys: ['k1'], parsedPagesCount: 0, status: 'parsing' });
        repo.findTemplateById.mockImplementation(async () => current);
        repo.claimParsingBatch.mockImplementation(async () => current);
        repo.finishParsingBatch.mockImplementation(async (_id, input) => {
          current = makeTemplate({
            pageCount: 1,
            pageS3Keys: ['k1'],
            parsedPagesCount: input.parsedPagesCount,
            schemaJson: input.schemaJson,
            status: input.status,
          });
          return current;
        });
        bedrockSend.mockResolvedValueOnce({
          output: { message: { content: [{ text: JSON.stringify(therapistsPayload) }] } },
          stopReason: 'end_turn',
        });
        const res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        return res.getSchemaJson()?.sections[0].fields.map((f) => f.label) ?? [];
      };

      // Claude preserves all 4 repeated therapist rows (distinct boxes)
      const claudeLabels = await runWithModel('us.anthropic.claude-sonnet-4-6');
      expect(claudeLabels.filter((l) => l === 'N.º de sessões semanais:')).toHaveLength(4);
      expect(claudeLabels.filter((l) => l === 'Tipo de terapia:')).toHaveLength(4);

      // Nova Lite (default) keeps original deduplication behavior
      const liteLabels = await runWithModel(undefined);
      expect(liteLabels.filter((l) => l === 'N.º de sessões semanais:')).toHaveLength(1);
      expect(liteLabels.filter((l) => l === 'Tipo de terapia:')).toHaveLength(1);
    });

    it('collapses a 30x loop response (same label and same box repeated 30 times) to a single field on both Claude and Nova Lite', async () => {
      const loopFields = Array.from({ length: 30 }, (_, idx) => ({
        id: `loop_${idx + 1}`,
        label: 'Observação clínica',
        originalLabel: 'OBSERVAÇÃO CLÍNICA:',
        type: 'text',
        target: { page: 1, box: { x: 0.12, y: 0.45, w: 0.7, h: 0.04 } },
      }));
      const loopPayload = {
        sections: [{ id: 's_loop', title: 'Notas', pageStart: 1, fields: loopFields }],
      };

      for (const model of ['us.anthropic.claude-sonnet-4-6', undefined]) {
        if (model) process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID = model;
        else delete process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID;
        const { service, repo, bedrockSend } = makeHarness();
        let current = makeTemplate({ pageCount: 1, pageS3Keys: ['k1'], parsedPagesCount: 0, status: 'parsing' });
        repo.findTemplateById.mockImplementation(async () => current);
        repo.claimParsingBatch.mockImplementation(async () => current);
        repo.finishParsingBatch.mockImplementation(async (_id, input) => {
          current = makeTemplate({
            pageCount: 1,
            pageS3Keys: ['k1'],
            parsedPagesCount: input.parsedPagesCount,
            schemaJson: input.schemaJson,
            status: input.status,
          });
          return current;
        });
        bedrockSend.mockResolvedValueOnce({
          output: { message: { content: [{ text: JSON.stringify(loopPayload) }] } },
          stopReason: 'end_turn',
        });

        const res = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        expect(res.getSchemaJson()?.sections[0].fields).toHaveLength(1);
      }
      delete process.env.BEDROCK_SMART_FORMS_EXTRACT_MODEL_ID;
    });

    it('counts retryFailedPages against the daily cap and halts safely back to ready if the cap runs out mid-retry without losing pages or answers', async () => {
      process.env.SMART_FORMS_DAILY_PAGE_LIMIT = '5';
      const { service, repo, bedrockSend } = makeHarness();
      let persistedDailyPages = 4; // Only 1 page left in today's cap!
      repo.getDailyPagesRead.mockImplementation(async () => persistedDailyPages);
      repo.incrementDailyPagesRead.mockImplementation(async (_u, _d, pages) => {
        persistedDailyPages += pages;
        return persistedDailyPages;
      });

      const existingPage1Field = {
        id: 'fld_p1_name',
        label: 'Nome da criança',
        originalLabel: 'Nome da criança:',
        type: 'text' as const,
        target: { page: 1, box: { x: 0.1, y: 0.1, w: 0.6, h: 0.04 } },
      };

      let current = makeTemplate({
        pageCount: 4,
        pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
        parsedPagesCount: 4,
        status: 'ready',
        schemaJson: {
          sections: [{ id: 'sec_p1', title: 'Identificação', pageStart: 1, fields: [existingPage1Field] }],
          failedPages: [
            { page: 2, reason: 'parse_error' },
            { page: 4, reason: 'truncated' },
          ],
        },
      });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.updateTemplate.mockImplementation(async (_id, _u, input) => {
        current = makeTemplate({
          pageCount: 4,
          pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
          parsedPagesCount: input.parsedPagesCount ?? current.getParsedPagesCount(),
          schemaJson: input.schemaJson !== undefined ? input.schemaJson : current.getSchemaJson(),
          status: input.status ?? current.getStatus(),
          errorMessage: input.errorMessage !== undefined ? input.errorMessage : current.getErrorMessage(),
        });
        return current;
      });
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 4,
          pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
          errorMessage: input.errorMessage,
        });
        return current;
      });

      // Queue retry of failed pages [2, 4] (1 page left in cap -> allowed to start)
      const queued = await service.retryFailedPages(TEMPLATE_ID, USER_ID);
      expect(queued.getStatus()).toBe('parsing');
      expect(queued.getSchemaJson()?.retryPages).toEqual([2, 4]);

      // 1st poll: page 2 succeeds, increments daily usage to 5/5, preserves page 1 and adds page 2
      bedrockSend.mockResolvedValueOnce({
        output: {
          message: {
            content: [
              {
                text: JSON.stringify({
                  sections: [
                    {
                      id: 'sec_p2',
                      title: 'Gestação',
                      pageStart: 2,
                      fields: [
                        {
                          id: 'fld_p2_gest',
                          label: 'Tempo de gestação',
                          originalLabel: 'Tempo de gestação:',
                          type: 'text',
                          target: { page: 2, box: { x: 0.1, y: 0.2, w: 0.5, h: 0.04 } },
                        },
                      ],
                    },
                  ],
                }),
              },
            ],
          },
        },
        stopReason: 'end_turn',
      });
      const afterPage2 = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(persistedDailyPages).toBe(5);
      expect(afterPage2.getStatus()).toBe('parsing');
      expect(afterPage2.getSchemaJson()?.failedPages).toEqual([{ page: 4, reason: 'truncated' }]);
      expect(afterPage2.getSchemaJson()?.retryPages).toEqual([4]);

      // 2nd poll: page 4 hits the 5/5 daily cap mid-retry!
      // Must resolve: the client stops polling on the first failed request.
      await expect(service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID)).resolves.toBeDefined();

      // CRITICAL INVARIANTS:
      // 1) Never turned into 'failed'; queues compilation of already-read fields (p1 + p2)
      expect(repo.failTemplateParsing).not.toHaveBeenCalled();
      expect(current.getStatus()).toBe('parsing');
      expect(current.getSchemaJson()?.compile?.status).toBe('pending');
      expect(current.getParsedPagesCount()).toBe(4);
      // 2) Both existing page 1 fields AND newly recovered page 2 fields are preserved
      const allFieldIds = current.getSchemaJson()?.sections.flatMap((s) => s.fields.map((f) => f.id)) ?? [];
      expect(allFieldIds).toEqual(['fld_p1_name', 'fld_p2_gest']);
      // 3) Un-retried page 4 remains in failedPages (and retryPages is cleared)
      expect(current.getSchemaJson()?.failedPages).toEqual([{ page: 4, reason: 'truncated' }]);
      expect(current.getSchemaJson()?.retryPages).toBeUndefined();

      // 3rd poll (still Day 1 with 5/5 cap full): compiles already-read fields without touching page cap!
      bedrockSend.mockResolvedValueOnce({
        output: {
          message: {
            content: [
              {
                text: JSON.stringify({
                  fields: [
                    { id: 'c0', plainQuestion: 'Qual o nome completo de {crianca}?', audience: 'caregiver' },
                    { id: 'c1', plainQuestion: 'Quantas semanas durou a gravidez?', audience: 'caregiver' },
                  ],
                }),
              },
            ],
          },
        },
        stopReason: 'end_turn',
      });
      const compiledAfterCap = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      expect(compiledAfterCap.getStatus()).toBe('ready');
      expect(compiledAfterCap.getSchemaJson()?.compile?.status).toBe('done');
      expect(compiledAfterCap.getSchemaJson()?.sections[1].fields[0].plainQuestion).toBe(
        'Quantas semanas durou a gravidez?',
      );
      expect(compiledAfterCap.getSchemaJson()?.failedPages).toEqual([{ page: 4, reason: 'truncated' }]);
      expect(persistedDailyPages).toBe(5);

      // Calling retryFailedPages again when cap is already 5/5 throws 429 and leaves template 'ready'
      await expect(service.retryFailedPages(TEMPLATE_ID, USER_ID)).rejects.toThrow(TooManyRequestsError);
      expect(current.getStatus()).toBe('ready');

      // Once the cap frees up, the same form accepts the retry again (never stuck in 'parsing')
      persistedDailyPages = 0;
      const requeued = await service.retryFailedPages(TEMPLATE_ID, USER_ID);
      expect(requeued.getSchemaJson()?.retryPages).toEqual([4]);

      delete process.env.SMART_FORMS_DAILY_PAGE_LIMIT;
    });

    it('marks all unread pages as failedPages on mid-initial-parse cap, compiles already-read pages, and finishes all 4 pages without duplicates after day rollover', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-25T15:00:00Z')); // Day 1 in São Paulo
        process.env.SMART_FORMS_DAILY_PAGE_LIMIT = '4';
        const { service, repo, bedrockSend } = makeHarness();

        // Track daily page usage strictly per usage_day (just like smart_form_daily_page_usage)
        const usageByDay = new Map<string, number>();
        repo.getDailyPagesRead.mockImplementation(async (_u, day) => usageByDay.get(day) ?? 0);
        repo.incrementDailyPagesRead.mockImplementation(async (_u, day, pages) => {
          const next = (usageByDay.get(day) ?? 0) + pages;
          usageByDay.set(day, next);
          return next;
        });

        let current = makeTemplate({
          pageCount: 4,
          pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
          parsedPagesCount: 0,
          status: 'parsing',
          schemaJson: { sections: [] },
        });
        repo.findTemplateById.mockImplementation(async () => current);
        repo.updateTemplate.mockImplementation(async (_id, _u, input) => {
          current = makeTemplate({
            pageCount: 4,
            pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
            parsedPagesCount: input.parsedPagesCount ?? current.getParsedPagesCount(),
            schemaJson: input.schemaJson !== undefined ? input.schemaJson : current.getSchemaJson(),
            status: input.status ?? current.getStatus(),
            errorMessage: input.errorMessage !== undefined ? input.errorMessage : current.getErrorMessage(),
          });
          return current;
        });
        repo.claimParsingBatch.mockImplementation(async () => current);
        repo.finishParsingBatch.mockImplementation(async (_id, input) => {
          current = makeTemplate({
            pageCount: 4,
            pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
            parsedPagesCount: input.parsedPagesCount,
            schemaJson: input.schemaJson,
            status: input.status,
            errorMessage: input.errorMessage,
          });
          return current;
        });

        const pageReply = (page: number, title: string, fieldId: string, label: string, truncated = false) => ({
          output: {
            message: {
              content: [
                {
                  text: JSON.stringify({
                    sections: [
                      {
                        id: `sec_p${page}`,
                        title,
                        pageStart: page,
                        fields: [
                          {
                            id: fieldId,
                            label,
                            originalLabel: label,
                            type: 'text',
                            target: { page, box: { x: 0.1, y: 0.2, w: 0.6, h: 0.04 } },
                          },
                        ],
                      },
                    ],
                  }),
                },
              ],
            },
          },
          stopReason: truncated ? 'max_tokens' : 'end_turn',
        });

        // Day 1: Page 1 is extracted (and suppose another template had already used 2 pages on Day 1)
        usageByDay.set('2026-12-25', 2);
        // Simulate page 1 already had a prior 'truncated' warning after continuations or reads cleanly,
        // and page 2 succeeds, exhausting the 4-page Day 1 cap (2 + 1 + 1 = 4/4).
        // Also seed a prior failedPage on page 1 (truncated) to prove existing failedPages are preserved.
        bedrockSend.mockResolvedValueOnce(pageReply(1, 'Identificação', 'fld_p1', 'Nome do paciente'));
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        // Mark page 1 as truncated (e.g. partial page) before page 2 completes to ensure existing failedPages are kept
        current = makeTemplate({
          pageCount: 4,
          pageS3Keys: ['p1', 'p2', 'p3', 'p4'],
          parsedPagesCount: 1,
          status: 'parsing',
          schemaJson: {
            ...current.getSchemaJson()!,
            failedPages: [{ page: 1, reason: 'truncated' }],
          },
        });

        bedrockSend.mockResolvedValueOnce(pageReply(2, 'Histórico', 'fld_p2', 'Motivo da consulta'));
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        expect(usageByDay.get('2026-12-25')).toBe(4);
        expect(current.getParsedPagesCount()).toBe(2);

        // Poll 3 on Day 1: tries page 3 -> hits 4/4 daily cap mid-first-parse!
        // Must resolve: the client stops polling on the first failed request.
        await expect(service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID)).resolves.toBeDefined();
        expect(repo.failTemplateParsing).not.toHaveBeenCalled();
        // Existing failedPage (1: truncated) preserved AND unread pages (3, 4) added!
        expect(current.getSchemaJson()?.failedPages).toEqual([
          { page: 1, reason: 'truncated' },
          { page: 3, reason: 'parse_error' },
          { page: 4, reason: 'parse_error' },
        ]);
        expect(current.getParsedPagesCount()).toBe(4);
        expect(current.getStatus()).toBe('parsing');
        expect(current.getSchemaJson()?.compile?.status).toBe('pending');

        // Poll 4 on Day 1 (cap STILL 4/4): compiles already-read pages 1 & 2 and settles in 'ready'
        bedrockSend.mockResolvedValueOnce({
          output: {
            message: {
              content: [
                {
                  text: JSON.stringify({
                    fields: [
                      { id: 'c0', plainQuestion: 'Qual o nome de {crianca}?', audience: 'caregiver' },
                      { id: 'c1', plainQuestion: 'Por que procurou atendimento?', audience: 'caregiver' },
                    ],
                  }),
                },
              ],
            },
          },
          stopReason: 'end_turn',
        });
        const readyDay1 = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        expect(readyDay1.getStatus()).toBe('ready');
        expect(readyDay1.getSchemaJson()?.compile?.status).toBe('done');
        expect(readyDay1.getSchemaJson()?.sections.map((s) => s.fields[0].plainQuestion)).toEqual([
          'Qual o nome de {crianca}?',
          'Por que procurou atendimento?',
        ]);
        expect(readyDay1.getSchemaJson()?.failedPages).toEqual([
          { page: 1, reason: 'truncated' },
          { page: 3, reason: 'parse_error' },
          { page: 4, reason: 'parse_error' },
        ]);

        // Day rolls over to 2026-12-26 -> daily cap resets cleanly for the new day!
        jest.setSystemTime(new Date('2026-12-26T15:00:00Z'));

        const queuedDay2 = await service.retryFailedPages(TEMPLATE_ID, USER_ID);
        expect(queuedDay2.getStatus()).toBe('parsing');
        expect(queuedDay2.getSchemaJson()?.retryPages).toEqual([1, 3, 4]);

        // Retry page 1: returns existing 'Nome do paciente' PLUS newly recovered 'Data de nascimento'
        bedrockSend.mockResolvedValueOnce({
          output: {
            message: {
              content: [
                {
                  text: JSON.stringify({
                    sections: [
                      {
                        id: 'sec_p1_retry',
                        title: 'Identificação',
                        pageStart: 1,
                        fields: [
                          {
                            id: 'fld_p1_dup',
                            label: 'Nome do paciente',
                            originalLabel: 'Nome do paciente',
                            type: 'text',
                            target: { page: 1, box: { x: 0.1, y: 0.2, w: 0.6, h: 0.04 } },
                          },
                          {
                            id: 'fld_p1_dob',
                            label: 'Data de nascimento',
                            originalLabel: 'Data de nascimento',
                            type: 'date',
                            target: { page: 1, box: { x: 0.1, y: 0.3, w: 0.4, h: 0.04 } },
                          },
                        ],
                      },
                    ],
                  }),
                },
              ],
            },
          },
          stopReason: 'end_turn',
        });
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

        // Retry page 3
        bedrockSend.mockResolvedValueOnce(pageReply(3, 'Desenvolvimento', 'fld_p3', 'Com que idade andou?'));
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

        // Retry page 4
        bedrockSend.mockResolvedValueOnce(pageReply(4, 'Assinatura', 'fld_p4', 'Assinatura do responsável'));
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);

        expect(usageByDay.get('2026-12-26')).toBe(3);
        expect(current.getStatus()).toBe('parsing');
        expect(current.getSchemaJson()?.compile?.status).toBe('pending');
        expect(current.getSchemaJson()?.failedPages).toBeUndefined();

        // Final compile poll on Day 2
        bedrockSend.mockResolvedValueOnce({
          output: {
            message: {
              content: [
                {
                  text: JSON.stringify({
                    fields: [
                      { id: 'c0', plainQuestion: 'Qual o nome de {crianca}?', audience: 'caregiver' },
                      { id: 'c1', plainQuestion: 'Quando {crianca} nasceu?', audience: 'caregiver' },
                      { id: 'c2', plainQuestion: 'Por que procurou atendimento?', audience: 'caregiver' },
                      { id: 'c3', plainQuestion: 'Com quantos meses {crianca} começou a andar?', audience: 'caregiver' },
                      { id: 'c4', plainQuestion: null, audience: 'caregiver' },
                    ],
                  }),
                },
              ],
            },
          },
          stopReason: 'end_turn',
        });
        const finalTpl = await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        expect(finalTpl.getStatus()).toBe('ready');
        expect(finalTpl.getSchemaJson()?.failedPages).toBeUndefined();
        expect(finalTpl.getSchemaJson()?.compile?.status).toBe('done');

        // All 4 pages present in order, ZERO duplicates, original fld_p1 ID preserved!
        const sections = finalTpl.getSchemaJson()?.sections ?? [];
        expect(sections.map((s) => s.pageStart)).toEqual([1, 2, 3, 4]);
        const fieldIds = sections.flatMap((s) => s.fields.map((f) => f.id));
        const labels = sections.flatMap((s) => s.fields.map((f) => f.label));
        expect(fieldIds).toEqual(['fld_p1', 'fld_p1_dob', 'fld_p2', 'fld_p3', 'fld_p4']);
        expect(labels.filter((l) => l === 'Nome do paciente')).toHaveLength(1);
      } finally {
        jest.useRealTimers();
        delete process.env.SMART_FORMS_DAILY_PAGE_LIMIT;
      }
    });

    it('still answers 429 and fails the template when the cap is reached before anything was read', async () => {
      const { service, repo } = makeHarness();
      repo.getDailyPagesRead.mockResolvedValue(DEFAULT_DAILY_PAGE_LIMIT);
      const empty = makeTemplate({ pageCount: 2, pageS3Keys: ['p1', 'p2'], parsedPagesCount: 0, status: 'parsing', schemaJson: null });
      repo.findTemplateById.mockResolvedValue(empty);
      repo.claimParsingBatch.mockResolvedValue(empty);

      await expect(service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID)).rejects.toThrow(TooManyRequestsError);
      expect(repo.failTemplateParsing).toHaveBeenCalledTimes(1);
      expect(repo.finishParsingBatch).not.toHaveBeenCalled();
    });

    it('enforces the persistent daily page cap across 5 re-reads and after deleting + re-uploading', async () => {
      process.env.SMART_FORMS_DAILY_PAGE_LIMIT = '10';
      const { service, repo, bedrockSend } = makeHarness();
      expect(service.getDailyPageLimit()).toBe(10);

      // Stateful persistent counter (never cleared by deleteTemplate or startParsing)
      let dailyPages = 0;
      repo.getDailyPagesRead.mockImplementation(async () => dailyPages);
      repo.incrementDailyPagesRead.mockImplementation(async (_uid, _day, n) => {
        dailyPages += n;
        return dailyPages;
      });

      let current = makeTemplate({ pageCount: 3, pageS3Keys: ['k1', 'k2', 'k3'], parsedPagesCount: 0, status: 'uploading' });
      repo.findTemplateById.mockImplementation(async () => current);
      repo.updateTemplate.mockImplementation(async (_id, _uid, patch) => {
        current = makeTemplate({
          pageCount: 3,
          pageS3Keys: ['k1', 'k2', 'k3'],
          parsedPagesCount: patch.parsedPagesCount ?? current.getParsedPagesCount(),
          schemaJson: patch.schemaJson ?? current.getSchemaJson(),
          status: patch.status ?? current.getStatus(),
        });
        return current;
      });
      repo.claimParsingBatch.mockImplementation(async () => current);
      repo.finishParsingBatch.mockImplementation(async (_id, input) => {
        current = makeTemplate({
          pageCount: 3,
          pageS3Keys: ['k1', 'k2', 'k3'],
          parsedPagesCount: input.parsedPagesCount,
          schemaJson: input.schemaJson,
          status: input.status,
        });
        return current;
      });
      repo.deleteTemplate.mockResolvedValue(true);

      bedrockSend.mockResolvedValue({
        output: {
          message: {
            content: [{ text: JSON.stringify({ sections: [{ id: 's', title: 'S', fields: [{ id: 'f1', label: 'Nome', type: 'text' }] }] }) }],
          },
        },
        stopReason: 'end_turn',
      });

      // Re-read 5 times: 3 + 3 + 3 = 9 pages succeed; 4th and 5th re-reads hit the 10-page cap.
      for (let run = 1; run <= 3; run += 1) {
        await service.startParsing(TEMPLATE_ID, USER_ID);
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
        await service.getTemplateWithAdvance(TEMPLATE_ID, USER_ID);
      }
      expect(dailyPages).toBe(9);
      await expect(service.startParsing(TEMPLATE_ID, USER_ID)).rejects.toThrow(TooManyRequestsError);
      await expect(service.startParsing(TEMPLATE_ID, USER_ID)).rejects.toThrow(
        /limite diário de 10 páginas \(9 já lidas hoje\)/i,
      );

      // Deleting the template MUST NOT reset the daily counter when re-uploading.
      await service.deleteTemplate(TEMPLATE_ID, USER_ID);
      expect(dailyPages).toBe(9);
      await expect(
        service.requestTemplateUpload(
          { title: 'Novo', sourceFilename: 'n.pdf', sourceMime: 'application/pdf', pageCount: 2, sizeBytes: 1024 },
          USER_ID,
        ),
      ).rejects.toThrow(TooManyRequestsError);

      delete process.env.SMART_FORMS_DAILY_PAGE_LIMIT;
      expect(service.getDailyPageLimit()).toBe(DEFAULT_DAILY_PAGE_LIMIT);
    });

    it('strips usageSummary from SmartFormTemplate.toJSON API responses while keeping it internally', () => {
      const tpl = makeTemplate({
        status: 'ready',
        schemaJson: {
          sections: [],
          usageSummary: {
            extractModelId: 'us.anthropic.claude-sonnet-4-6',
            compileModelId: 'us.amazon.nova-lite-v1:0',
            extractCalls: 2,
            compileCalls: 1,
            extractTokens: { inputTokens: 1000, outputTokens: 500, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
            compileTokens: { inputTokens: 200, outputTokens: 100, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
            estimatedCostUsd: 0.012,
            pageLatenciesMs: [4000, 5000],
            truncatedCalls: 0,
          },
        },
      });
      expect(tpl.getSchemaJson()?.usageSummary?.estimatedCostUsd).toBe(0.012);
      const serialized = tpl.toJSON();
      expect(serialized.schemaJson).toBeDefined();
      expect('usageSummary' in (serialized.schemaJson ?? {})).toBe(false);
    });

    it('estimates Bedrock cost accurately per model and accumulates stage usage', () => {
      const sonnetCost = estimateBedrockCostUsd('us.anthropic.claude-sonnet-4-6', {
        inputTokens: 10_000,
        outputTokens: 2_000,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
      });
      expect(sonnetCost).toBeCloseTo(0.06, 5); // $0.03 + $0.03

      const novaCost = estimateBedrockCostUsd('us.amazon.nova-lite-v1:0', {
        inputTokens: 10_000,
        outputTokens: 2_000,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
      });
      expect(novaCost).toBeCloseTo(0.00108, 5);

      const u1 = accumulateUsage(
        undefined,
        'extract',
        'us.anthropic.claude-sonnet-4-6',
        { inputTokens: 1000, outputTokens: 500, cacheReadInputTokens: 0, cacheWriteInputTokens: 0 },
        4200,
        false,
      );
      expect(u1.extractCalls).toBe(1);
      expect(u1.pageLatenciesMs).toEqual([4200]);
      expect(u1.estimatedCostUsd).toBeGreaterThan(0.01);
    });

    it('sanitizes dependsOn cleanly and keeps anti-hallucination rules in Sonnet prompt', () => {
      expect(SONNET_EXTRACTION_SYSTEM_PROMPT).toContain('"sections": []');
      expect(SONNET_EXTRACTION_SYSTEM_PROMPT).toContain('NUNCA SEPARE AS ALTERNATIVAS DA MESMA PERGUNTA');

      const batch = sanitizeExtractedBatch(
        {
          sections: [
            {
              id: 's1',
              title: 'Saúde',
              pageStart: 2,
              fields: [
                { id: 'fld_1', label: 'Toma medicação?', type: 'boolean', options: null },
                {
                  id: 'fld_2',
                  label: 'Qual medicação?',
                  type: 'text',
                  options: null,
                  dependsOn: { fieldId: 'fld_1', equals: true },
                },
                {
                  id: 'fld_3',
                  label: 'Praxia Verbal',
                  type: 'scale',
                  options: [
                    { value: '1', label: 'Preservada', box: null },
                    { value: '2', label: 'Prejudicada', box: null },
                  ],
                },
              ],
            },
          ],
        },
        1,
      );
      expect(batch?.sections[0].fields).toHaveLength(3);
      expect(batch?.sections[0].fields[0].options).toBeUndefined();
      expect(batch?.sections[0].fields[1].dependsOn).toEqual({ fieldId: 'fld_1', equals: true });
      expect(batch?.sections[0].fields[2].options).toEqual([
        { value: '1', label: 'Preservada' },
        { value: '2', label: 'Prejudicada' },
      ]);
    });

    it('strips ALL option boxes on a field when any option box is invalid, while keeping valid fields and all-valid sibling fields', () => {
      const batch = sanitizeExtractedBatch(
        {
          sections: [
            {
              id: 's1',
              title: 'Rodapé',
              pageStart: 1,
              fields: [
                {
                  id: 'fld_overflow_target',
                  label: 'Dosagem',
                  originalLabel: 'DOSAGEM',
                  type: 'text',
                  target: { page: 1, box: { x: 0.15, y: 1.04, w: 0.75, h: 0.03 } },
                },
                {
                  id: 'fld_overflow_opt',
                  label: 'Mímica Facial',
                  type: 'single_choice',
                  target: { page: 1, box: { x: 0.1, y: 0.9, w: 0.8, h: 0.05 } },
                  options: [
                    { value: 'total', label: 'Total', box: { x: 0.3, y: 1.02, w: 0.03, h: 0.03 } },
                    { value: 'parcial', label: 'Parcial', box: { x: 0.5, y: 0.95, w: 0.03, h: 0.03 } },
                  ],
                },
                {
                  id: 'fld_malformed_opt',
                  label: 'Qualidade Vocal',
                  type: 'multi_choice',
                  options: [
                    { value: 'tremula', label: 'Trêmula', box: { x: 0.1, y: 0.2, w: 0.03, h: 0.03 } },
                    { value: 'presbifonica', label: 'Presbifônica', box: { x: '0.42', y: 0.2, w: 0.03, h: 0.03 } },
                  ],
                },
                {
                  id: 'fld_all_valid_opts',
                  label: 'Lateralidade',
                  type: 'single_choice',
                  options: [
                    { value: 'd', label: 'Direita', box: { x: 0.1, y: 0.5, w: 0.03, h: 0.03 } },
                    { value: 'e', label: 'Esquerda', box: { x: 0.3, y: 0.5, w: 0.03, h: 0.03 } },
                  ],
                },
              ],
            },
          ],
        },
        0,
      );

      expect(batch?.sections[0].fields).toHaveLength(4);
      expect(batch?.sections[0].fields[0]).toMatchObject({
        id: 'fld_overflow_target',
        label: 'Dosagem',
        target: null,
      });
      // Both options lose their box because one option box drifted out of [0, 1]
      expect(batch?.sections[0].fields[1].options).toEqual([
        { value: 'total', label: 'Total' },
        { value: 'parcial', label: 'Parcial' },
      ]);
      // Both options lose their box because one option box had a string coordinate
      expect(batch?.sections[0].fields[2].options).toEqual([
        { value: 'tremula', label: 'Trêmula' },
        { value: 'presbifonica', label: 'Presbifônica' },
      ]);
      // Sibling field where every option box is valid keeps all boxes intact
      expect(batch?.sections[0].fields[3].options).toEqual([
        { value: 'd', label: 'Direita', box: { x: 0.1, y: 0.5, w: 0.03, h: 0.03 } },
        { value: 'e', label: 'Esquerda', box: { x: 0.3, y: 0.5, w: 0.03, h: 0.03 } },
      ]);
    });

    it('keeps originalLabel intact up to 5000 chars and appends a visible incomplete notice above 5000 chars', () => {
      const intactConsent = 'Termo de consentimento escolar completo. '.repeat(25).trim(); // ~1024 chars (< 5000)
      const exact5000 = 'a'.repeat(MAX_ORIGINAL_LABEL_LENGTH);
      const over5000 = `Declaro ciência integral. ${'Cláusula de autorização detalhada. '.repeat(160)}`;
      expect(over5000.length).toBeGreaterThan(MAX_ORIGINAL_LABEL_LENGTH);

      const batch = sanitizeExtractedBatch(
        {
          sections: [
            {
              id: 's1',
              title: 'Termos',
              pageStart: 1,
              fields: [
                {
                  id: 'fld_intact',
                  label: 'Autorizo participação',
                  originalLabel: intactConsent,
                  type: 'boolean',
                },
                {
                  id: 'fld_exact_5000',
                  label: 'Termo limite',
                  originalLabel: exact5000,
                  type: 'boolean',
                },
                {
                  id: 'fld_over_5000',
                  label: 'Termo muito longo',
                  originalLabel: over5000,
                  type: 'boolean',
                },
              ],
            },
          ],
        },
        0,
      );

      expect(batch?.sections[0].fields).toHaveLength(3);
      expect(batch?.sections[0].fields[0].originalLabel).toBe(intactConsent);
      expect(batch?.sections[0].fields[1].originalLabel).toBe(exact5000);
      const truncated = batch?.sections[0].fields[2].originalLabel ?? '';
      expect(truncated.length).toBeLessThanOrEqual(MAX_ORIGINAL_LABEL_LENGTH);
      expect(truncated.endsWith(TRUNCATED_ORIGINAL_LABEL_NOTICE)).toBe(true);
      expect(truncated).toContain('Declaro ciência integral.');
    });
  });
});
