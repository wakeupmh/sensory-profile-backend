import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { Pool } from 'pg';
import { Document, DocumentProps } from '../../../domain/entities/Document';
import { DocumentRepository } from '../../../domain/repositories/DocumentRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';
import logger from '../../../infrastructure/utils/logger';
import {
  MAX_PRESCRIPTION_BYTES,
  MAX_PRESCRIPTION_MEDICATIONS,
  PrescriptionReaderService,
  parsePrescriptionModelOutput,
} from '../PrescriptionReaderService';

jest.mock('../../../infrastructure/utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHILD_ID = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const FOREIGN_CHILD_ID = '44444444-4444-4444-8444-444444444444';

function makeDocument(overrides: Partial<DocumentProps> = {}): Document {
  return new Document({
    id: DOC_ID,
    userId: USER_ID,
    authorUserId: null,
    childId: CHILD_ID,
    title: 'Receita',
    description: null,
    storageKey: `documents/${USER_ID}/${CHILD_ID}/${DOC_ID}`,
    mimeType: 'application/pdf',
    sizeBytes: 1000,
    resourceType: null,
    resourceId: null,
    expiresAt: null,
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });
}

function bedrockReply(text: string | undefined) {
  return {
    output: { message: { role: 'assistant', content: text === undefined ? [] : [{ text }] } },
    stopReason: 'end_turn',
    usage: { inputTokens: 10, outputTokens: 10 },
  };
}

function makeHarness(opts: { document?: Document | null; childOwned?: boolean; reply?: unknown } = {}) {
  const documentRepo = {
    findById: jest.fn().mockResolvedValue(opts.document === undefined ? makeDocument() : opts.document),
  } as unknown as jest.Mocked<DocumentRepository>;
  const storage = {
    getObjectBufferCapped: jest.fn().mockResolvedValue(Buffer.from('fake-bytes')),
  } as unknown as jest.Mocked<S3StorageService>;
  const pool = {
    query: jest.fn().mockResolvedValue({ rows: opts.childOwned === false ? [] : [{ '?column?': 1 }] }),
  } as unknown as Pool;
  const send = jest.fn().mockResolvedValue(opts.reply ?? bedrockReply(undefined));
  const bedrock = { send } as unknown as BedrockRuntimeClient;
  const service = new PrescriptionReaderService(documentRepo, storage, pool, bedrock);
  return { service, documentRepo, storage, pool, send };
}

function modelJson(obj: unknown): string {
  return JSON.stringify(obj);
}

describe('PrescriptionReaderService.readFromDocument', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reads a PDF prescription and returns suggestions (document block sent)', async () => {
    const text = modelJson({
      medications: [
        { name: 'Amoxicilina', dosage: '500 mg', frequency: 'de 8 em 8 horas', durationDays: 7, instructions: 'Tomar após as refeições' },
      ],
      doctorName: 'Dra. Ana Souza',
      prescriptionDate: '2026-12-10',
      validUntil: '2027-01-10',
      unreadable: false,
    });
    const { service, send, storage } = makeHarness({ reply: bedrockReply(text) });

    const result = await service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID);

    expect(result).toEqual({
      medications: [
        { name: 'Amoxicilina', dosage: '500 mg', frequency: 'de 8 em 8 horas', durationDays: 7, instructions: 'Tomar após as refeições' },
      ],
      doctorName: 'Dra. Ana Souza',
      prescriptionDate: '2026-12-10',
      validUntil: '2027-01-10',
      unreadable: false,
    });
    expect(storage.getObjectBufferCapped).toHaveBeenCalledWith(
      `documents/${USER_ID}/${CHILD_ID}/${DOC_ID}`,
      MAX_PRESCRIPTION_BYTES,
    );
    const input = send.mock.calls[0][0].input;
    // Converse API: the same request shape for every model family.
    expect(input.messages[0].content[0].document).toMatchObject({ format: 'pdf', name: 'receita' });
    expect(input.messages[0].content[0].document.source.bytes).toBeInstanceOf(Uint8Array);
    expect(input.system[0].text).toContain('Extraia SOMENTE');
    expect(input.inferenceConfig).toMatchObject({ maxTokens: 2000, temperature: 0 });
  });

  it('reads a photo (image block) for image/png', async () => {
    const text = modelJson({ medications: [{ name: 'Dipirona' }], unreadable: false });
    const { service, send } = makeHarness({
      document: makeDocument({ mimeType: 'image/png' }),
      reply: bedrockReply(text),
    });

    const result = await service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID);

    expect(result.medications).toEqual([
      { name: 'Dipirona', dosage: null, frequency: null, durationDays: null, instructions: null },
    ]);
    const input = send.mock.calls[0][0].input;
    expect(input.messages[0].content[0].image.format).toBe('png');
  });

  it('returns unreadable: true when the model output is junk', async () => {
    const { service } = makeHarness({ reply: bedrockReply('não consigo ler isso, desculpe') });
    const result = await service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID);
    expect(result).toEqual({
      medications: [],
      doctorName: null,
      prescriptionDate: null,
      validUntil: null,
      unreadable: true,
    });
  });

  it('maps an empty model reply to 503 (a service hiccup, not an unreadable prescription)', async () => {
    const { service } = makeHarness({ reply: bedrockReply(undefined) });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('refuses a photo larger than one Converse image block, before calling the model', async () => {
    const { service, storage, send } = makeHarness({ document: makeDocument({ mimeType: 'image/jpeg', sizeBytes: null }) });
    storage.getObjectBufferCapped.mockResolvedValueOnce(Buffer.alloc(3_750_001));
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(send).not.toHaveBeenCalled();
  });

  it('404s for a child the user cannot access, without calling the model', async () => {
    const { service, send, documentRepo } = makeHarness({ childOwned: false });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: FOREIGN_CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(documentRepo.findById).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('404s when the document does not belong to the given child', async () => {
    const { service, send } = makeHarness({ document: makeDocument({ childId: FOREIGN_CHILD_ID }) });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(send).not.toHaveBeenCalled();
  });

  it('404s when the document does not exist', async () => {
    const { service } = makeHarness({ document: null });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('rejects an unsupported mime type with a 400-class error', async () => {
    const { service, send } = makeHarness({
      document: makeDocument({ mimeType: 'text/plain' }),
    });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects a document over the size limit before downloading it', async () => {
    const { service, storage } = makeHarness({
      document: makeDocument({ sizeBytes: MAX_PRESCRIPTION_BYTES + 1 }),
    });
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(storage.getObjectBufferCapped).not.toHaveBeenCalled();
  });

  it('propagates the capped-read rejection when the stored object is too large', async () => {
    const { service, storage, send } = makeHarness();
    storage.getObjectBufferCapped.mockRejectedValueOnce(new ValidationError('Arquivo grande demais'));
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(send).not.toHaveBeenCalled();
  });

  it('maps a Bedrock failure (e.g. timeout) to 503 and logs only the error name', async () => {
    const err = Object.assign(new Error('secret prescription text'), { name: 'TimeoutError' });
    const { service } = makeHarness();
    (service as unknown as { bedrockClient: { send: jest.Mock } }).bedrockClient!.send.mockRejectedValueOnce(err);
    await expect(
      service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    const warnCalls = (logger.warn as jest.Mock).mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnCalls).toContain('TimeoutError');
    expect(warnCalls).not.toContain('secret prescription text');
  });

  it('logs only counts and flags, never prescription content', async () => {
    const text = modelJson({
      medications: [{ name: 'Fluoxetina', dosage: '20 mg', frequency: 'diária', durationDays: null, instructions: null }],
      doctorName: 'Dr. Fulano',
      unreadable: false,
    });
    const { service } = makeHarness({ reply: bedrockReply(text) });
    await service.readFromDocument({ documentId: DOC_ID, childId: CHILD_ID }, USER_ID);

    const allLogs = [
      ...(logger.info as jest.Mock).mock.calls,
      ...(logger.warn as jest.Mock).mock.calls,
      ...(logger.error as jest.Mock).mock.calls,
    ]
      .map((c) => String(c[0]))
      .join('\n');
    expect(allLogs).toContain('medications=1');
    expect(allLogs).not.toContain('Fluoxetina');
    expect(allLogs).not.toContain('Dr. Fulano');
    expect(allLogs).not.toContain('20 mg');
  });
});

describe('parsePrescriptionModelOutput', () => {
  it('caps the number of medications and clamps text lengths', () => {
    const meds = Array.from({ length: 30 }, (_, i) => ({
      name: `Med ${i} ` + 'x'.repeat(200),
      dosage: 'd'.repeat(500),
      frequency: 'f'.repeat(500),
      durationDays: 3,
      instructions: 'i'.repeat(1000),
    }));
    const result = parsePrescriptionModelOutput(modelJson({ medications: meds, unreadable: false }));

    expect(result.medications).toHaveLength(MAX_PRESCRIPTION_MEDICATIONS);
    const first = result.medications[0];
    expect(first.name.length).toBe(120);
    expect(first.dosage!.length).toBe(120);
    expect(first.frequency!.length).toBe(160);
    expect(first.instructions!.length).toBe(300);
  });

  it('drops malformed items and nulls out-of-range durations and invalid dates', () => {
    const result = parsePrescriptionModelOutput(
      modelJson({
        medications: [
          { name: '   ' },
          { dosage: '10 mg' },
          { name: 'Ok', durationDays: 9999 },
          { name: 'Ok2', durationDays: 0 },
          { name: 42 },
          'não é objeto',
        ],
        prescriptionDate: '2026-02-30',
        validUntil: 'amanhã',
        unreadable: false,
      }),
    );
    expect(result.medications.map((m) => m.name)).toEqual(['Ok', 'Ok2']);
    expect(result.medications.every((m) => m.durationDays === null)).toBe(true);
    expect(result.prescriptionDate).toBeNull();
    expect(result.validUntil).toBeNull();
    expect(result.unreadable).toBe(false);
  });

  it('accepts JSON wrapped in a code fence', () => {
    const raw = '```json\n' + modelJson({ medications: [{ name: 'Ibuprofeno' }], unreadable: false }) + '\n```';
    expect(parsePrescriptionModelOutput(raw).medications[0].name).toBe('Ibuprofeno');
  });

  it('returns unreadable when the model flags it, even with medications present', () => {
    const result = parsePrescriptionModelOutput(
      modelJson({ medications: [{ name: 'Algo' }], unreadable: true }),
    );
    expect(result.unreadable).toBe(true);
    expect(result.medications).toEqual([]);
  });

  it('never throws on non-object or non-array shapes', () => {
    expect(parsePrescriptionModelOutput('[1,2,3]').unreadable).toBe(true);
    expect(parsePrescriptionModelOutput('{"medications":"x"}').unreadable).toBe(true);
    expect(parsePrescriptionModelOutput('{"medications":[],"unreadable":false').unreadable).toBe(true);
  });
});
