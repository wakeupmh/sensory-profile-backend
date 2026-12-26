/**
 * Every upload service must bind the client's declared size into the
 * presigned PUT (the 4th-arg-less form used to leave it unbound).
 *
 * Covers DocumentService, LogAttachmentService, VoiceNoteService,
 * DailyReportService and SmartFormService.requestTemplateUpload: each one
 * must pass the declared sizeBytes to getUploadUrl.
 */

import { Pool } from 'pg';
import { DocumentService } from '../DocumentService';
import { LogAttachmentService } from '../LogAttachmentService';
import { VoiceNoteService } from '../VoiceNoteService';
import { DailyReportService } from '../DailyReportService';
import { SmartFormService } from '../SmartFormService';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';

const USER = '018f4e8a-1234-7abc-8def-000000000001';
const CHILD = '018f4e8a-1234-7abc-8def-000000000002';
const SIZE = 3 * 1024 * 1024;

function makeStorage() {
  return {
    getUploadUrl: jest.fn().mockResolvedValue('https://s3.test/put'),
    getUnsizedUploadUrl: jest.fn().mockResolvedValue('https://s3.test/put'),
    getDownloadUrl: jest.fn().mockResolvedValue('https://s3.test/get'),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<S3StorageService>;
}

describe('upload services bind the declared size into the presigned PUT', () => {
  test('DocumentService.requestUpload', async () => {
    const storage = makeStorage();
    const pool = { query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) } as unknown as Pool;
    const repo = { save: jest.fn(async (input: unknown) => input) };
    const service = new DocumentService(repo as never, storage, pool);

    await service.requestUpload(
      { childId: CHILD, title: 't', mimeType: 'application/pdf', sizeBytes: SIZE },
      USER,
    );

    expect(storage.getUploadUrl).toHaveBeenCalledWith(expect.any(String), 'application/pdf', SIZE);
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ sizeBytes: SIZE }));
  });

  test('LogAttachmentService.requestUpload', async () => {
    const storage = makeStorage();
    const log = {
      getUserId: () => USER,
      getChildId: () => CHILD,
      getAuthorUserId: () => USER,
    };
    const dailyLogService = { getById: jest.fn().mockResolvedValue(log) };
    const repo = { save: jest.fn(async (input: unknown) => input) };
    const service = new LogAttachmentService(repo as never, dailyLogService as never, storage);

    await service.requestUpload('log-1', { mimeType: 'image/jpeg', sizeBytes: SIZE }, USER);

    expect(storage.getUploadUrl).toHaveBeenCalledWith(expect.any(String), 'image/jpeg', SIZE);
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ sizeBytes: SIZE }));
  });

  test('VoiceNoteService.createDraft', async () => {
    const storage = makeStorage();
    const pool = {
      query: jest.fn().mockResolvedValue({
        rows: [{ id: 'n1', status: 'draft', transcript: null, error: null, created_at: new Date() }],
      }),
    } as unknown as Pool;
    const service = new VoiceNoteService(pool, storage, {} as never);

    await service.createDraft(USER, 'audio/webm', SIZE);

    expect(storage.getUploadUrl).toHaveBeenCalledWith(expect.any(String), 'audio/webm', SIZE);
  });

  test('DailyReportService.createDraft', async () => {
    const storage = makeStorage();
    const now = new Date();
    const reportRow = {
      id: 'r1', user_id: USER, child_id: CHILD, report_date: '2026-08-20', status: 'draft',
      transcript: null, structured: null, error: null, audio_storage_key: 'k', audio_expires_at: null,
      transcribe_job_name: null, transcript_key: null, author_user_id: null, created_at: now, updated_at: now,
    };
    const pool = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('FROM children')) return { rows: [{ '?column?': 1 }] };
        if (sql.includes('SELECT audio_storage_key')) return { rows: [] };
        if (sql.includes('INSERT INTO daily_reports')) return { rows: [{ id: 'r1' }] };
        return { rows: [reportRow] };
      }),
    } as unknown as Pool;
    const service = new DailyReportService(pool, storage, {} as never, {} as never);

    await service.createDraft(USER, CHILD, '2026-08-20', 'audio/webm', SIZE);

    expect(storage.getUploadUrl).toHaveBeenCalledWith(expect.any(String), 'audio/webm', SIZE);
  });

  test('SmartFormService.requestTemplateUpload binds the source size', async () => {
    const storage = makeStorage();
    const repo = {
      saveTemplate: jest.fn(async (input: Record<string, unknown>) => ({ ...input })),
      getDailyPagesRead: jest.fn().mockResolvedValue(0),
      incrementDailyPagesRead: jest.fn().mockResolvedValue(1),
    };
    const service = new SmartFormService(repo as never, storage, {} as never, {} as never);

    await service.requestTemplateUpload(
      { title: 'f', sourceFilename: 'f.pdf', sourceMime: 'application/pdf', pageCount: 1, sizeBytes: SIZE },
      USER,
    );

    expect(storage.getUploadUrl).toHaveBeenCalledWith(expect.stringContaining('source.pdf'), 'application/pdf', SIZE);
  });
});
