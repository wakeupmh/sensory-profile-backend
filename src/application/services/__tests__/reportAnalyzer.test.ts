import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Pool } from 'pg';
import { Document, DocumentProps } from '../../../domain/entities/Document';
import { LEARNING_CATEGORIES, LEARNING_OUTCOMES } from '../../../domain/entities/Learning';
import { DocumentRepository } from '../../../domain/repositories/DocumentRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../../infrastructure/utils/errors/CustomErrors';
import logger from '../../../infrastructure/utils/logger';
import { createMilestoneSchema } from '../../../interfaces/http/validations/developmentValidation';
import { GOAL_DOMAINS } from '../../../interfaces/http/validations/goalValidation';
import { createLearningSchema } from '../../../interfaces/http/validations/learningValidation';
import { DocumentService } from '../DocumentService';
import {
  CONVERSE_MAX_DOCUMENT_BYTES,
  CONVERSE_MAX_IMAGE_BYTES,
  MAX_HIGHLIGHTS,
  MAX_REPORT_BYTES,
  MAX_SUGGESTED_ITEMS,
  REPORT_GOAL_DOMAINS,
  REPORT_LEARNING_CATEGORIES,
  REPORT_LEARNING_OUTCOMES,
  REPORT_MILESTONE_CATEGORIES,
  REPORT_MILESTONE_STATUSES,
  analyzeReportDocument,
  buildReportSystemPrompt,
  parseReportAnalysisOutput,
  reportAnalysisSchema,
} from '../reportAnalyzer';

jest.mock('../../../infrastructure/utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHILD_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';

function makeDocument(overrides: Partial<DocumentProps> = {}): Document {
  return new Document({
    id: DOC_ID,
    userId: USER_ID,
    authorUserId: null,
    childId: CHILD_ID,
    title: 'Relatório quadrimestral de fono',
    description: null,
    storageKey: `documents/${USER_ID}/${CHILD_ID}/${DOC_ID}`,
    mimeType: 'application/pdf',
    sizeBytes: 2048,
    resourceType: null,
    resourceId: null,
    expiresAt: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });
}

function bedrockReply(text: string | undefined, stopReason = 'end_turn') {
  return {
    output: { message: { role: 'assistant', content: text === undefined ? [] : [{ text }] } },
    stopReason,
    usage: { inputTokens: 120, outputTokens: 240, cacheReadInputTokens: 60 },
  };
}

function makeSamplePayload(overrides: Record<string, unknown> = {}) {
  return {
    summary:
      'Nestes últimos 4 meses houve avanços bonitos na comunicação funcional. A criança está usando mais gestos e palavras curtas para pedir ajuda.',
    specialty: 'fonoaudiologia',
    professionalName: 'Dra. Beatriz Lima',
    reportDate: '2026-12-01',
    nextReviewDate: '2027-04-01',
    highlights: [
      'Aumentou o uso de pedidos espontâneos em casa e na clínica.',
      'Respondeu muito bem a pistas visuais na hora da transição.',
    ],
    suggestedGoals: [
      {
        title: 'Ampliar frases de duas palavras em pedidos cotidianos',
        domain: 'comunicacao',
        description: 'Praticar durante as refeições e brincadeiras preferidas.',
      },
    ],
    suggestedMilestones: [
      {
        title: 'Aponta e nomeia objetos desejados',
        category: 'communication',
        status: 'achieved',
        notes: 'Observado consistentemente nas últimas sessões.',
      },
    ],
    suggestedLearnings: [
      {
        title: 'Pistas visuais facilitam transições',
        category: 'communication',
        description: 'Mostrar o cartão antes de encerrar a brincadeira reduziu frustração.',
        outcome: 'effective',
      },
    ],
    suggestedReminder: {
      title: 'Revisar próxima devolutiva de fonoaudiologia',
      dueDate: '2027-04-01',
    },
    ...overrides,
  };
}

describe('reportAnalyzer enum parity with existing Vela schemas', () => {
  it('matches goal domains, milestone enums, and learning enums exactly', () => {
    expect(REPORT_GOAL_DOMAINS).toEqual(GOAL_DOMAINS);
    expect(REPORT_LEARNING_CATEGORIES).toEqual(LEARNING_CATEGORIES);
    expect(REPORT_LEARNING_OUTCOMES).toEqual(LEARNING_OUTCOMES);

    // Every emitted milestone category/status must pass createMilestoneSchema.
    for (const category of REPORT_MILESTONE_CATEGORIES) {
      for (const status of REPORT_MILESTONE_STATUSES) {
        const check = createMilestoneSchema.safeParse({
          childId: CHILD_ID,
          title: 'Test milestone',
          category,
          status,
        });
        expect(check.success).toBe(true);
      }
    }

    // Every emitted learning category/outcome must pass createLearningSchema.
    for (const category of REPORT_LEARNING_CATEGORIES) {
      for (const outcome of REPORT_LEARNING_OUTCOMES) {
        const check = createLearningSchema.safeParse({
          childId: CHILD_ID,
          title: 'Test learning',
          summary: 'Details',
          category,
          outcome,
          sourceType: 'ai_extracted',
        });
        expect(check.success).toBe(true);
      }
    }
  });
});

describe('buildReportSystemPrompt', () => {
  it('is static per locale for Bedrock prompt caching and references exact enums', () => {
    const pt = buildReportSystemPrompt('pt-BR');
    const en = buildReportSystemPrompt('en-US');

    expect(pt).toContain('O que este relatório diz');
    expect(pt).toContain('comunicacao');
    expect(pt).toContain('effective');
    expect(pt).toContain('in_progress');
    expect(en).toContain('What this report says');
    expect(en).toContain('comunicacao');
    expect(en).toContain('effective');
    expect(en).toContain('in_progress');
    // Identical across calls (cacheable).
    expect(buildReportSystemPrompt('pt-BR')).toBe(pt);
    expect(buildReportSystemPrompt('en-US')).toBe(en);
  });
});

describe('parseReportAnalysisOutput', () => {
  it('parses and strictly validates a complete report analysis JSON', () => {
    const result = parseReportAnalysisOutput(JSON.stringify(makeSamplePayload()));
    expect(reportAnalysisSchema.safeParse(result).success).toBe(true);
    expect(result.specialty).toBe('fonoaudiologia');
    expect(result.reportDate).toBe('2026-12-01');
    expect(result.nextReviewDate).toBe('2027-04-01');
    expect(result.suggestedGoals).toHaveLength(1);
    expect(result.suggestedMilestones).toHaveLength(1);
    expect(result.suggestedLearnings).toHaveLength(1);
    expect(result.suggestedReminder).toEqual({
      title: 'Revisar próxima devolutiva de fonoaudiologia',
      dueDate: '2027-04-01',
    });
  });

  it('accepts JSON wrapped in markdown fences and tolerates surrounding prose', () => {
    const raw = `Segue o resumo:\n\`\`\`json\n${JSON.stringify(makeSamplePayload())}\n\`\`\``;
    expect(parseReportAnalysisOutput(raw).specialty).toBe('fonoaudiologia');
  });

  it('normalizes unknown specialty/domain/category, maps emerging -> in_progress, and drops invalid outcomes', () => {
    const result = parseReportAnalysisOutput(
      JSON.stringify(
        makeSamplePayload({
          specialty: 'musicoterapia_inexistente',
          reportDate: '2026-02-30',
          nextReviewDate: 'em breve',
          suggestedGoals: [
            { title: 'Meta válida', domain: 'desconhecido', description: 'Teste' },
            { title: '   ', domain: 'social', description: 'Sem título' },
          ],
          suggestedMilestones: [
            { title: 'Marco emergente', category: 'invalida', status: 'emerging', notes: 'Quase lá' },
            { title: 'Marco ruim', category: 'social', status: 'unknown_status', notes: '' },
          ],
          suggestedLearnings: [
            { title: 'Aprendizado válido', category: 'invalida', description: 'Desc', outcome: 'hypothesis' },
            { title: 'Outcome inválido', category: 'sensory', description: 'Desc', outcome: 'helped_calm' },
          ],
          suggestedReminder: { title: 'Retorno', dueDate: '2027-02-30' },
        }),
      ),
    );

    expect(result.specialty).toBe('outro');
    expect(result.reportDate).toBeNull();
    expect(result.nextReviewDate).toBeNull();
    expect(result.suggestedGoals).toEqual([
      { title: 'Meta válida', domain: 'outro', description: 'Teste' },
    ]);
    expect(result.suggestedMilestones).toEqual([
      { title: 'Marco emergente', category: 'other', status: 'in_progress', notes: 'Quase lá' },
    ]);
    expect(result.suggestedLearnings).toEqual([
      { title: 'Aprendizado válido', category: 'other', description: 'Desc', outcome: 'hypothesis' },
    ]);
    expect(result.suggestedReminder).toBeNull();
  });

  it('caps highlights and suggestion arrays and clamps long strings', () => {
    const result = parseReportAnalysisOutput(
      JSON.stringify(
        makeSamplePayload({
          summary: 's'.repeat(1500),
          highlights: Array.from({ length: 10 }, (_, i) => `Destaque ${i} ` + 'x'.repeat(300)),
          suggestedGoals: Array.from({ length: 12 }, (_, i) => ({
            title: `Meta ${i} ` + 't'.repeat(300),
            domain: 'social',
            description: 'd'.repeat(2500),
          })),
          suggestedMilestones: Array.from({ length: 12 }, (_, i) => ({
            title: `Marco ${i}`,
            category: 'social',
            status: 'achieved',
            notes: 'n'.repeat(2500),
          })),
          suggestedLearnings: Array.from({ length: 12 }, (_, i) => ({
            title: `Aprendizado ${i} ` + 'l'.repeat(250),
            category: 'sensory',
            description: 'd'.repeat(6000),
            outcome: 'effective',
          })),
        }),
      ),
    );

    expect(result.summary.length).toBe(1200);
    expect(result.highlights).toHaveLength(MAX_HIGHLIGHTS);
    expect(result.highlights[0].length).toBe(280);
    expect(result.suggestedGoals).toHaveLength(MAX_SUGGESTED_ITEMS);
    expect(result.suggestedGoals[0].title.length).toBe(255);
    expect(result.suggestedGoals[0].description.length).toBe(2000);
    expect(result.suggestedMilestones).toHaveLength(MAX_SUGGESTED_ITEMS);
    expect(result.suggestedMilestones[0].notes.length).toBe(2000);
    expect(result.suggestedLearnings).toHaveLength(MAX_SUGGESTED_ITEMS);
    expect(result.suggestedLearnings[0].title.length).toBe(200);
    expect(result.suggestedLearnings[0].description.length).toBe(5000);
  });

  it('recovers a truncated JSON object when stopReason is max_tokens', () => {
    const truncated =
      '{"summary":"Resumo bom do relatório.","specialty":"escola","highlights":["Avançou muito"],"suggestedGoals":[{"title":"Meta 1","domain":"academico","description":"ok"}],"suggestedMilestones":[{"title":"cortado';
    const result = parseReportAnalysisOutput(truncated, { truncated: true });
    expect(result.summary).toBe('Resumo bom do relatório.');
    expect(result.specialty).toBe('escola');
    expect(result.highlights).toEqual(['Avançou muito']);
    expect(result.suggestedGoals).toHaveLength(1);
    expect(result.suggestedMilestones).toEqual([]);
  });

  it('throws ServiceUnavailableError on unparseable output or missing summary', () => {
    expect(() => parseReportAnalysisOutput('não consegui ler nada')).toThrow(ServiceUnavailableError);
    expect(() => parseReportAnalysisOutput(JSON.stringify({ summary: '   ' }))).toThrow(
      ServiceUnavailableError,
    );
  });
});

describe('analyzeReportDocument', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.BEDROCK_REPORT_MODEL_ID;
    delete process.env.BEDROCK_MODEL_ID;
  });

  it('sends a PDF as a Converse document block using default Nova Lite model and logs counts only', async () => {
    const send = jest.fn().mockResolvedValue(bedrockReply(JSON.stringify(makeSamplePayload())));
    const bedrockClient = { send } as unknown as BedrockRuntimeClient;

    const result = await analyzeReportDocument({
      buffer: Buffer.from('%PDF-1.4 fake'),
      mimeType: 'application/pdf',
      documentTitle: 'Devolutiva Fono Dez',
      childName: 'Lucas',
      locale: 'pt-BR',
      bedrockClient,
    });

    expect(result.specialty).toBe('fonoaudiologia');
    const commandInput = send.mock.calls[0][0].input;
    expect(commandInput.modelId).toBe('us.amazon.nova-lite-v1:0');
    expect(commandInput.messages[0].content[0].document).toMatchObject({
      format: 'pdf',
      name: 'relatorio',
    });
    expect(commandInput.messages[0].content[0].document.source.bytes).toBeInstanceOf(Uint8Array);
    expect(commandInput.messages[0].content[1].text).toContain('Criança: Lucas');
    expect(commandInput.system[0].text).toContain('O que este relatório diz');
    // Prompt cachePoint attached automatically for Nova Lite.
    expect(commandInput.system[1]).toEqual({ cachePoint: { type: 'default' } });

    const allLogs = [
      ...(logger.info as jest.Mock).mock.calls,
      ...(logger.warn as jest.Mock).mock.calls,
    ]
      .map((c) => String(c[0]))
      .join('\n');
    expect(allLogs).toContain('goals=1');
    expect(allLogs).toContain('milestones=1');
    expect(allLogs).toContain('learnings=1');
    expect(allLogs).not.toContain('Lucas');
    expect(allLogs).not.toContain('Dra. Beatriz Lima');
    expect(allLogs).not.toContain('Devolutiva Fono Dez');
  });

  it.each([
    ['image/jpeg', 'jpeg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
  ])('sends %s as a Converse image block (%s) and honors en-US locale', async (mimeType, format) => {
    const send = jest.fn().mockResolvedValue(bedrockReply(JSON.stringify(makeSamplePayload())));
    const bedrockClient = { send } as unknown as BedrockRuntimeClient;

    await analyzeReportDocument({
      buffer: Buffer.from('img-bytes'),
      mimeType,
      locale: 'en-US',
      childName: 'Maya',
      bedrockClient,
    });

    const commandInput = send.mock.calls[0][0].input;
    expect(commandInput.messages[0].content[0].image.format).toBe(format);
    expect(commandInput.system[0].text).toContain('What this report says');
    expect(commandInput.messages[0].content[1].text).toContain('Child: Maya');
  });

  it('rejects unsupported mime types and oversized PDF/image blocks before calling Bedrock', async () => {
    const send = jest.fn();
    const bedrockClient = { send } as unknown as BedrockRuntimeClient;

    await expect(
      analyzeReportDocument({
        buffer: Buffer.from('plain'),
        mimeType: 'text/plain',
        bedrockClient,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      analyzeReportDocument({
        buffer: Buffer.alloc(CONVERSE_MAX_DOCUMENT_BYTES + 1),
        mimeType: 'application/pdf',
        bedrockClient,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      analyzeReportDocument({
        buffer: Buffer.alloc(CONVERSE_MAX_IMAGE_BYTES + 1),
        mimeType: 'image/jpeg',
        bedrockClient,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(send).not.toHaveBeenCalled();
  });

  it('maps Bedrock errors to 503 without leaking error message content', async () => {
    const err = Object.assign(new Error('sensitive child note'), { name: 'ThrottlingException' });
    const send = jest.fn().mockRejectedValue(err);
    const bedrockClient = { send } as unknown as BedrockRuntimeClient;

    await expect(
      analyzeReportDocument({
        buffer: Buffer.from('pdf'),
        mimeType: 'application/pdf',
        bedrockClient,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    const warnLogs = (logger.warn as jest.Mock).mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnLogs).toContain('ThrottlingException');
    expect(warnLogs).not.toContain('sensitive child note');
  });
});

describe('DocumentService.analyze', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function makeService(opts: { document?: Document | null; reply?: unknown } = {}) {
    const repo = {
      findById: jest.fn().mockResolvedValue(opts.document === undefined ? makeDocument() : opts.document),
    } as unknown as jest.Mocked<DocumentRepository>;
    const storage = {
      getObjectBufferCapped: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4')),
    } as unknown as jest.Mocked<S3StorageService>;
    const pool = {} as Pool;
    const send = jest.fn().mockResolvedValue(opts.reply ?? bedrockReply(JSON.stringify(makeSamplePayload())));
    const bedrockClient = { send } as unknown as BedrockRuntimeClient;
    const service = new DocumentService(repo, storage, pool, bedrockClient);
    return { service, repo, storage, send };
  }

  it('fetches the owned document capped at 15MB and returns validated analysis', async () => {
    const { service, repo, storage } = makeService();
    const result = await service.analyze(DOC_ID, USER_ID, { locale: 'pt-BR', childName: 'Lucas' });

    expect(repo.findById).toHaveBeenCalledWith(DOC_ID, USER_ID);
    expect(storage.getObjectBufferCapped).toHaveBeenCalledWith(
      `documents/${USER_ID}/${CHILD_ID}/${DOC_ID}`,
      MAX_REPORT_BYTES,
    );
    expect(result.specialty).toBe('fonoaudiologia');
    expect(result.suggestedGoals).toHaveLength(1);
  });

  it('throws NotFoundError when document does not exist or is not owned, without reading S3', async () => {
    const { service, storage, send } = makeService({ document: null });
    await expect(service.analyze(DOC_ID, USER_ID)).rejects.toBeInstanceOf(NotFoundError);
    expect(storage.getObjectBufferCapped).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects unsupported MIME and declared size > 15MB before downloading from S3', async () => {
    const badMime = makeService({ document: makeDocument({ mimeType: 'video/mp4' }) });
    await expect(badMime.service.analyze(DOC_ID, USER_ID)).rejects.toBeInstanceOf(ValidationError);
    expect(badMime.storage.getObjectBufferCapped).not.toHaveBeenCalled();

    const tooBig = makeService({ document: makeDocument({ sizeBytes: MAX_REPORT_BYTES + 1 }) });
    await expect(tooBig.service.analyze(DOC_ID, USER_ID)).rejects.toBeInstanceOf(ValidationError);
    expect(tooBig.storage.getObjectBufferCapped).not.toHaveBeenCalled();
  });

  it('propagates capped-read ValidationError from S3 without calling Bedrock', async () => {
    const { service, storage, send } = makeService();
    storage.getObjectBufferCapped.mockRejectedValueOnce(new ValidationError('Arquivo grande demais'));
    await expect(service.analyze(DOC_ID, USER_ID)).rejects.toBeInstanceOf(ValidationError);
    expect(send).not.toHaveBeenCalled();
  });
});
