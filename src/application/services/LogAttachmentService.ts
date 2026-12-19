import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { DailyLog } from '../../domain/entities/DailyLog';
import { LogAttachment } from '../../domain/entities/LogAttachment';
import { LogAttachmentRepository } from '../../domain/repositories/LogAttachmentRepository';
import { S3StorageService } from '../../infrastructure/storage/S3StorageService';
import { deleteOrQueueObject } from '../../infrastructure/storage/deleteOrQueueObject';
import { DailyLogService } from './DailyLogService';
import { AuthorizationError, NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import pool from '../../infrastructure/database/connection';
import { currentScope } from '../../infrastructure/database/requestScope';

export interface RequestAttachmentUploadPayload {
  mimeType: string;
  sizeBytes: number;
}

export interface RequestAttachmentUploadResult {
  attachment: LogAttachment;
  uploadUrl: string;
}

export interface AttachmentWithUrl {
  id: string;
  logId: string;
  mimeType: string;
  sizeBytes: number | null;
  createdAt: Date;
  url: string;
}

/**
 * Photo attachments on a daily log. Read access is enforced through
 * DailyLogService.getById(logId, userId); write operations (upload / remove)
 * additionally require the caller to be the log's owner or author so
 * care-team members cannot mutate attachments on parent or other-author logs.
 */
export class LogAttachmentService {
  constructor(
    private readonly repo: LogAttachmentRepository,
    private readonly dailyLogService: DailyLogService,
    private readonly storage: S3StorageService,
    private readonly dbPool: Pick<Pool, 'query'> = pool,
  ) {}

  private assertCanWriteLog(log: DailyLog, userId: string): void {
    const { actingUserId } = currentScope();
    const actor = actingUserId ?? userId;
    const isOwner = log.getUserId() === userId;
    const isAuthor = log.getAuthorUserId() === actor;
    if (!isOwner && !isAuthor) {
      throw new AuthorizationError('Sem permissão para alterar anexos deste registro');
    }
  }

  async requestUpload(
    logId: string,
    payload: RequestAttachmentUploadPayload,
    userId: string,
  ): Promise<RequestAttachmentUploadResult> {
    const log = await this.dailyLogService.getById(logId, userId);
    this.assertCanWriteLog(log, userId);

    const id = uuidv7();
    const storageKey = `log-attachments/${log.getUserId()}/${log.getChildId()}/${logId}/${id}`;
    const uploadUrl = await this.storage.getUploadUrl(storageKey, payload.mimeType, payload.sizeBytes);

    const attachment = await this.repo.save({
      id,
      logId,
      storageKey,
      mimeType: payload.mimeType,
      sizeBytes: payload.sizeBytes,
    });

    return { attachment, uploadUrl };
  }

  async listForLog(logId: string, userId: string): Promise<LogAttachment[]> {
    await this.dailyLogService.getById(logId, userId);
    return this.repo.findByLogId(logId);
  }

  /** Batched attachments-with-download-URLs for a set of logs, keyed by logId. */
  async listForLogsBatched(logIds: string[]): Promise<Map<string, AttachmentWithUrl[]>> {
    const attachments = await this.repo.findByLogIds(logIds);
    const withUrls = await this.attachUrls(attachments);

    const byLogId = new Map<string, AttachmentWithUrl[]>();
    for (const a of withUrls) {
      const list = byLogId.get(a.logId) ?? [];
      list.push(a);
      byLogId.set(a.logId, list);
    }
    return byLogId;
  }

  async listForLogWithUrls(logId: string, userId: string): Promise<AttachmentWithUrl[]> {
    const attachments = await this.listForLog(logId, userId);
    return this.attachUrls(attachments);
  }

  /**
   * Lists storage keys for a log only if the caller is allowed to mutate it
   * (owner or author). Used by DailyLogController.remove so attachment keys
   * are collected before the DB row cascades them away, while actual S3
   * deletion waits until after the DB delete succeeds.
   */
  async listKeysForWritableLog(logId: string, userId: string): Promise<string[]> {
    const log = await this.dailyLogService.getById(logId, userId);
    this.assertCanWriteLog(log, userId);
    const attachments = await this.repo.findByLogId(logId);
    return attachments.map((a) => a.getStorageKey());
  }

  /**
   * Deletes attachment S3 objects best-effort via `pending_storage_deletions`
   * retry queue fallback. Intended to run strictly after the DB delete commits.
   */
  async deleteStorageObjects(logId: string, storageKeys: string[]): Promise<void> {
    await Promise.all(
      storageKeys.map((key) =>
        deleteOrQueueObject(this.dbPool, this.storage, key, {
          context: 'LogAttachmentService',
          resourceId: logId,
        }),
      ),
    );
  }

  /**
   * Deletes every attachment's S3 object for a log after verifying write
   * permission (`assertCanWriteLog`). Routes failures through
   * `pending_storage_deletions` via `deleteOrQueueObject`.
   */
  async removeAllForLog(logId: string, userId: string): Promise<void> {
    const storageKeys = await this.listKeysForWritableLog(logId, userId);
    await this.deleteStorageObjects(logId, storageKeys);
  }

  async remove(logId: string, attachmentId: string, userId: string): Promise<void> {
    const log = await this.dailyLogService.getById(logId, userId);
    this.assertCanWriteLog(log, userId);

    const attachment = await this.repo.findById(attachmentId);
    if (!attachment || attachment.getLogId() !== logId) {
      throw new NotFoundError('Anexo', attachmentId);
    }

    await this.repo.delete(attachmentId);
    await deleteOrQueueObject(this.dbPool, this.storage, attachment.getStorageKey(), {
      context: 'LogAttachmentService',
      resourceId: logId,
    });
  }

  private async attachUrls(attachments: LogAttachment[]): Promise<AttachmentWithUrl[]> {
    return Promise.all(
      attachments.map(async (a) => ({
        ...a.toJSON(),
        url: await this.storage.getDownloadUrl(a.getStorageKey()),
      })),
    );
  }
}
