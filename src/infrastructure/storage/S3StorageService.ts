import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ServiceUnavailableError, ValidationError } from '../utils/errors/CustomErrors';

const UPLOAD_URL_TTL_SECONDS = 5 * 60; // 5 minutes to start the PUT
// Exported so callers that report an expiry to the client (e.g. the LGPD
// data export's `expiresAt`) derive it from the real TTL instead of
// restating the number and silently lying the day it's tuned.
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60; // 15 minutes to view/download

/**
 * Thin wrapper around S3 presigned URLs. The backend never proxies file
 * bytes: it hands the client a presigned PUT URL to upload directly to the
 * bucket, and a presigned GET URL to read it back. Mirrors the lazy-init
 * pattern used by AISummaryService for Bedrock — a missing AWS_REGION or
 * AWS_S3_BUCKET only fails the specific request that needs it, not server
 * boot.
 */
// Share one S3Client per region across all route-level S3StorageService
// instances so Lambda reuses a single credential chain and HTTP keep-alive pool.
const sharedClients = new Map<string, S3Client>();

export class S3StorageService {
  private client: S3Client | null = null;

  private getClient(): S3Client {
    if (this.client) return this.client;
    const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
    if (!region) {
      throw new ServiceUnavailableError(
        'Serviço de armazenamento temporariamente indisponível',
        's3',
      );
    }
    let shared = sharedClients.get(region);
    if (!shared) {
      shared = new S3Client({ region });
      sharedClients.set(region, shared);
    }
    this.client = shared;
    return this.client;
  }

  private getBucket(): string {
    const bucket = process.env.AWS_S3_BUCKET;
    if (!bucket) {
      throw new ServiceUnavailableError(
        'Serviço de armazenamento temporariamente indisponível (AWS_S3_BUCKET não configurada)',
        's3',
      );
    }
    return bucket;
  }

  /**
   * Presigned PUT for a client upload. `contentLength` is the size the client
   * declared; it is always set on the command and `content-length` is kept in
   * the signed headers, so S3 rejects any PUT whose body length differs from
   * the declared size (a bare presign does not bind the size at all).
   *
   * `content-type` is deliberately NOT signed: the voice-note clients send
   * codec-suffixed types (e.g. `audio/webm;codecs=opus`) that the backend
   * normalizes before signing, and signing it would make those PUTs fail.
   */
  async getUploadUrl(key: string, contentType: string, contentLength: number): Promise<string> {
    if (!Number.isInteger(contentLength) || contentLength <= 0) {
      throw new ValidationError('Tamanho do arquivo inválido');
    }
    const command = new PutObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    });
    return getSignedUrl(this.getClient(), command, {
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      signableHeaders: new Set(['content-length']),
    });
  }

  /**
   * Presigned PUT with no declared size. Only for uploads whose size the
   * client does not report (smart-form page images); nothing on the URL
   * bounds the body, so the read path must enforce the cap instead.
   */
  async getUnsizedUploadUrl(key: string, contentType: string): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(this.getClient(), command, { expiresIn: UPLOAD_URL_TTL_SECONDS });
  }

  async getDownloadUrl(key: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
      ResponseContentDisposition: 'attachment',
    });
    return getSignedUrl(this.getClient(), command, { expiresIn: DOWNLOAD_URL_TTL_SECONDS });
  }

  async deleteObject(key: string): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
    });
    await this.getClient().send(command);
  }

  /**
   * Server-side upload, unlike getUploadUrl's client-side presigned PUT.
   * Used for content the backend itself generates (e.g. a data export
   * JSON file) rather than a file the client is sending.
   */
  async putObject(key: string, body: string | Buffer, contentType: string): Promise<void> {
    const command = new PutObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
      Body: body,
      ContentType: contentType,
    });
    await this.getClient().send(command);
  }

  /**
   * Reads an object the backend itself needs to look at — as opposed to
   * getDownloadUrl, which hands the bytes straight to the client. Used for
   * the JSON the Transcribe job writes into our bucket. Only for small,
   * backend-generated objects: it buffers the whole body in memory.
   */
  async getObjectText(key: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
    });
    const response = await this.getClient().send(command);
    if (!response.Body) throw new Error(`Empty S3 object: ${key}`);
    return response.Body.transformToString();
  }

  /**
   * Reads a binary object into memory (used for feeding uploaded smart-form
   * page images or small PDFs into Bedrock Claude multimodal calls).
   * Unbounded: only call on backend-generated objects. For anything a user
   * uploaded, use getObjectBufferCapped.
   */
  async getObjectBuffer(key: string): Promise<Buffer> {
    const command = new GetObjectCommand({
      Bucket: this.getBucket(),
      Key: key,
    });
    const response = await this.getClient().send(command);
    if (!response.Body) throw new Error(`Empty S3 object: ${key}`);
    const bytes = await response.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  /**
   * Reads a user-uploaded object into memory, refusing anything over
   * `maxBytes`. The declared size is not trusted (the presigned PUT used to
   * leave it unbound), so this HEADs first and rejects without downloading
   * when the stored object is too large, then also counts bytes while
   * streaming in case the stored length is missing or wrong.
   */
  async getObjectBufferCapped(key: string, maxBytes: number): Promise<Buffer> {
    const bucket = this.getBucket();
    const head = await this.getClient().send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (head.ContentLength !== undefined && head.ContentLength > maxBytes) {
      throw new ValidationError('Arquivo grande demais');
    }

    const response = await this.getClient().send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!response.Body) throw new Error(`Empty S3 object: ${key}`);

    const chunks: Buffer[] = [];
    let total = 0;
    const body = response.Body as AsyncIterable<Uint8Array> & { destroy?: () => void };
    for await (const chunk of body) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        body.destroy?.();
        throw new ValidationError('Arquivo grande demais');
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks, total);
  }
}
