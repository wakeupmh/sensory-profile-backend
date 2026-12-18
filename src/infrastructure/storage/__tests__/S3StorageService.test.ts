/**
 * Unit tests for S3StorageService.
 *
 * Covers:
 *  1. getUploadUrl requires a positive integer size and signs content-length
 *  2. getUnsizedUploadUrl does not sign a size (page images only)
 *  3. getObjectBufferCapped HEADs first and rejects oversized objects without GetObject
 *  4. getObjectBufferCapped stops and rejects when the streamed body exceeds the cap
 *  5. getObjectBufferCapped returns the full body when within the cap
 */

import { GetObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { S3StorageService } from '../S3StorageService';
import { ValidationError } from '../../utils/errors/CustomErrors';

const KEY = 'documents/u/c/d';
const MB = 1024 * 1024;

function signedHeadersOf(url: string): string[] {
  const raw = new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? '';
  return raw.split(';');
}

function streamOf(chunks: Uint8Array[], onDestroy?: () => void) {
  return {
    destroy: jest.fn(() => onDestroy?.()),
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
    },
  };
}

describe('S3StorageService', () => {
  const env = { ...process.env };
  let service: S3StorageService;
  let send: jest.Mock;

  beforeEach(() => {
    process.env = {
      ...env,
      AWS_REGION: 'us-east-1',
      AWS_S3_BUCKET: 'test-bucket',
      AWS_ACCESS_KEY_ID: 'AKIATESTTESTTESTTEST',
      AWS_SECRET_ACCESS_KEY: 'test-secret-key-test-secret-key-000000',
    };
    service = new S3StorageService();
    send = jest.fn();
    (service as unknown as { client: unknown }).client = { send };
  });

  afterAll(() => {
    process.env = env;
  });

  describe('shared client caching', () => {
    test('reuses a single S3Client per region across instances', () => {
      process.env.AWS_REGION = 'sa-east-1';
      const first = new S3StorageService();
      const second = new S3StorageService();
      const getClient = (s: S3StorageService) =>
        (s as unknown as { getClient: () => S3Client }).getClient();

      expect(getClient(first)).toBe(getClient(second));
    });
  });

  describe('getUploadUrl', () => {
    // The presigner needs a real client config (region, credentials), so these
    // use an S3Client with fake static credentials instead of the send stub.
    beforeEach(() => {
      (service as unknown as { client: unknown }).client = new S3Client({
        region: 'us-east-1',
        credentials: { accessKeyId: 'AKIATESTTESTTESTTEST', secretAccessKey: 'test-secret-key-test-secret-key-000000' },
      });
    });

    test('signs content-length in the presigned URL', async () => {
      const url = await service.getUploadUrl(KEY, 'application/pdf', 2 * MB);
      expect(signedHeadersOf(url)).toContain('content-length');
      expect(send).not.toHaveBeenCalled();
    });

    test('rejects a missing-equivalent or invalid size before presigning', async () => {
      await expect(service.getUploadUrl(KEY, 'application/pdf', 0)).rejects.toBeInstanceOf(ValidationError);
      await expect(service.getUploadUrl(KEY, 'application/pdf', -1)).rejects.toBeInstanceOf(ValidationError);
      await expect(service.getUploadUrl(KEY, 'application/pdf', 1.5)).rejects.toBeInstanceOf(ValidationError);
      await expect(service.getUploadUrl(KEY, 'application/pdf', NaN)).rejects.toBeInstanceOf(ValidationError);
    });

    test('does not sign content-length on the unsized variant', async () => {
      const url = await service.getUnsizedUploadUrl(KEY, 'image/jpeg');
      expect(signedHeadersOf(url)).not.toContain('content-length');
    });
  });

  describe('getObjectBufferCapped', () => {
    test('rejects via HeadObject without downloading when the object is over the cap', async () => {
      send.mockResolvedValueOnce({ ContentLength: 26 * MB });

      await expect(service.getObjectBufferCapped(KEY, 25 * MB)).rejects.toBeInstanceOf(ValidationError);

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
      expect(send.mock.calls.some((c) => c[0] instanceof GetObjectCommand)).toBe(false);
    });

    test('aborts mid-stream when the body exceeds the cap despite a small HEAD length', async () => {
      const overflow = streamOf([new Uint8Array(6), new Uint8Array(6)]);
      send
        .mockResolvedValueOnce({ ContentLength: 5 })
        .mockResolvedValueOnce({ Body: overflow });

      await expect(service.getObjectBufferCapped(KEY, 10)).rejects.toBeInstanceOf(ValidationError);
      expect(overflow.destroy).toHaveBeenCalled();
    });

    test('still enforces the cap on the stream when HEAD reports no length', async () => {
      const body = streamOf([new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)]);
      send
        .mockResolvedValueOnce({ ContentLength: undefined })
        .mockResolvedValueOnce({ Body: body });

      await expect(service.getObjectBufferCapped(KEY, 10)).rejects.toBeInstanceOf(ValidationError);
      expect(body.destroy).toHaveBeenCalled();
    });

    test('returns the full body when within the cap', async () => {
      const body = streamOf([Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5])]);
      send
        .mockResolvedValueOnce({ ContentLength: 5 })
        .mockResolvedValueOnce({ Body: body });

      const buf = await service.getObjectBufferCapped(KEY, 5 * MB);
      expect(Buffer.from(buf)).toEqual(Buffer.from([1, 2, 3, 4, 5]));
      expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
    });
  });
});
