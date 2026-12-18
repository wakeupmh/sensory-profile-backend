/**
 * Unit tests for document Zod validation schemas.
 *
 * Covers:
 *  1. requestUploadSchema — valid payload, bad mimeType, oversized title,
 *     oversized mimeType, oversized sizeBytes, non-uuid childId/resourceId,
 *     expiresAt (valid/null/omitted/malformed)
 *  2. updateDocumentSchema — partial updates, empty object, oversized title,
 *     expiresAt (partial update/null-clears/malformed)
 *  3. listDocumentFiltersSchema — defaults, invalid childId, invalid resourceId
 *
 * All tests work directly against the exported Zod schemas — no running
 * server needed.
 */

import {
  requestUploadSchema,
  updateDocumentSchema,
  listDocumentFiltersSchema,
  analyzeDocumentSchema,
} from '../documentValidation';

const VALID_CHILD_ID = '018f4e8a-1234-7abc-8def-0123456789ab';

function makeUploadPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    childId: VALID_CHILD_ID,
    title: 'Laudo neurológico',
    mimeType: 'application/pdf',
    sizeBytes: 1_000_000,
    ...overrides,
  };
}

describe('requestUploadSchema', () => {
  test('valid PDF payload passes', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload());
    expect(result.success).toBe(true);
  });

  test('valid image payload passes', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ mimeType: 'image/jpeg' }));
    expect(result.success).toBe(true);
  });

  test('valid video payload with sizeBytes passes', () => {
    const result = requestUploadSchema.safeParse(
      makeUploadPayload({ mimeType: 'video/mp4', sizeBytes: 5_000_000 }),
    );
    expect(result.success).toBe(true);
  });

  test('unsupported mimeType is rejected', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ mimeType: 'text/html' }));
    expect(result.success).toBe(false);
  });

  test.each([
    'image/png',
    'image/webp',
    'image/gif',
    'video/webm',
    'audio/mp3',
    'audio/wav',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ])('allowlisted mimeType %s passes', (mimeType) => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ mimeType }));
    expect(result.success).toBe(true);
  });

  test.each([
    'image/svg+xml',
    'application/vnd.ms-htmlhelp',
    'application/vnd.oasis.opendocument.text',
    'text/javascript',
    'application/x-msdownload',
  ])('blocked or non-allowlisted mimeType %s is rejected', (mimeType) => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ mimeType }));
    expect(result.success).toBe(false);
  });

  test('mimeType longer than 150 chars is rejected (matches VARCHAR(150))', () => {
    const result = requestUploadSchema.safeParse(
      makeUploadPayload({ mimeType: 'application/' + 'x'.repeat(140) }),
    );
    expect(result.success).toBe(false);
  });

  test('title longer than 255 chars is rejected', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ title: 'a'.repeat(256) }));
    expect(result.success).toBe(false);
  });

  test('sizeBytes over 50MB is rejected', () => {
    const result = requestUploadSchema.safeParse(
      makeUploadPayload({ sizeBytes: 50 * 1024 * 1024 + 1 }),
    );
    expect(result.success).toBe(false);
  });

  test('sizeBytes exactly 50MB passes', () => {
    const result = requestUploadSchema.safeParse(
      makeUploadPayload({ sizeBytes: 50 * 1024 * 1024 }),
    );
    expect(result.success).toBe(true);
  });

  test('missing sizeBytes is rejected', () => {
    const { sizeBytes: _omit, ...payload } = makeUploadPayload();
    expect(requestUploadSchema.safeParse(payload).success).toBe(false);
  });

  test('null sizeBytes is rejected', () => {
    expect(requestUploadSchema.safeParse(makeUploadPayload({ sizeBytes: null })).success).toBe(false);
  });

  test.each([0, -1, 1.5])('non-positive or non-integer sizeBytes %p is rejected', (sizeBytes) => {
    expect(requestUploadSchema.safeParse(makeUploadPayload({ sizeBytes })).success).toBe(false);
  });

  test('non-uuid childId is rejected', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ childId: 'not-a-uuid' }));
    expect(result.success).toBe(false);
  });

  test('non-uuid resourceId is rejected', () => {
    const result = requestUploadSchema.safeParse(
      makeUploadPayload({ resourceId: 'not-a-uuid' }),
    );
    expect(result.success).toBe(false);
  });

  test('valid expiresAt date passes', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ expiresAt: '2025-12-31' }));
    expect(result.success).toBe(true);
  });

  test('null expiresAt passes', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ expiresAt: null }));
    expect(result.success).toBe(true);
  });

  test('omitted expiresAt passes', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload());
    expect(result.success).toBe(true);
  });

  test('malformed expiresAt (not YYYY-MM-DD) is rejected', () => {
    const result = requestUploadSchema.safeParse(makeUploadPayload({ expiresAt: '31/12/2025' }));
    expect(result.success).toBe(false);
  });
});

describe('updateDocumentSchema', () => {
  test('partial title update passes', () => {
    const result = updateDocumentSchema.safeParse({ title: 'Novo título' });
    expect(result.success).toBe(true);
  });

  test('partial description update passes', () => {
    const result = updateDocumentSchema.safeParse({ description: 'Atualizado' });
    expect(result.success).toBe(true);
  });

  test('null description passes', () => {
    const result = updateDocumentSchema.safeParse({ description: null });
    expect(result.success).toBe(true);
  });

  test('empty object passes (no-op)', () => {
    const result = updateDocumentSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  test('title longer than 255 chars is rejected', () => {
    const result = updateDocumentSchema.safeParse({ title: 'a'.repeat(256) });
    expect(result.success).toBe(false);
  });

  test('partial expiresAt update passes', () => {
    const result = updateDocumentSchema.safeParse({ expiresAt: '2025-12-31' });
    expect(result.success).toBe(true);
  });

  test('null expiresAt passes (clears the expiry)', () => {
    const result = updateDocumentSchema.safeParse({ expiresAt: null });
    expect(result.success).toBe(true);
  });

  test('malformed expiresAt is rejected', () => {
    const result = updateDocumentSchema.safeParse({ expiresAt: 'not-a-date' });
    expect(result.success).toBe(false);
  });
});

describe('listDocumentFiltersSchema', () => {
  test('empty filters pass', () => {
    const result = listDocumentFiltersSchema.safeParse({});
    expect(result.success).toBe(true);
  });

  test('valid childId filter passes', () => {
    const result = listDocumentFiltersSchema.safeParse({ childId: VALID_CHILD_ID });
    expect(result.success).toBe(true);
  });

  test('invalid childId is rejected', () => {
    const result = listDocumentFiltersSchema.safeParse({ childId: 'not-a-uuid' });
    expect(result.success).toBe(false);
  });

  test('invalid resourceId is rejected', () => {
    const result = listDocumentFiltersSchema.safeParse({ resourceId: 'not-a-uuid' });
    expect(result.success).toBe(false);
  });
});

describe('analyzeDocumentSchema', () => {
  test('empty object defaults locale to pt-BR', () => {
    const result = analyzeDocumentSchema.parse({});
    expect(result).toEqual({ locale: 'pt-BR' });
  });

  test('accepts en-US locale and trimmed childName', () => {
    const result = analyzeDocumentSchema.parse({ locale: 'en-US', childName: '  Lucas  ' });
    expect(result).toEqual({ locale: 'en-US', childName: 'Lucas' });
  });

  test('rejects unsupported locale', () => {
    const result = analyzeDocumentSchema.safeParse({ locale: 'es-ES' });
    expect(result.success).toBe(false);
  });

  test('rejects empty or oversized childName', () => {
    expect(analyzeDocumentSchema.safeParse({ childName: '   ' }).success).toBe(false);
    expect(analyzeDocumentSchema.safeParse({ childName: 'a'.repeat(121) }).success).toBe(false);
  });
});