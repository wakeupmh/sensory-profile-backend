import type { Pool } from 'pg';
import type { S3StorageService } from './S3StorageService';
import logger from '../utils/logger';

export interface DeleteOrQueueOptions {
  /** Caller label for structured log messages (e.g. 'DailyReportService'). */
  context: string;
  /** Optional owning record ID for log correlation. */
  resourceId?: string;
}

/**
 * Deletes an S3 object best-effort; if S3 fails, queues the key in
 * `pending_storage_deletions` (migration 061) so RetentionCleanupService
 * retries until the object is actually removed. Never throws so the
 * caller's DB mutation is never rolled back or reported as failed.
 */
export async function deleteOrQueueObject(
  pool: Pick<Pool, 'query'>,
  storage: Pick<S3StorageService, 'deleteObject'>,
  storageKey: string,
  options: DeleteOrQueueOptions,
): Promise<void> {
  try {
    await storage.deleteObject(storageKey);
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    const meta = options.resourceId
      ? { resourceId: options.resourceId, error }
      : { error };
    logger.warn(`[${options.context}] failed to delete storage object; queueing for retry`, meta);
    try {
      await pool.query(
        `INSERT INTO pending_storage_deletions (storage_key, attempts, last_error, last_tried_at)
         VALUES ($1, 1, $2, CURRENT_TIMESTAMP)
         ON CONFLICT (storage_key) DO NOTHING`,
        [storageKey, error],
      );
    } catch (queueErr) {
      // The DB row no longer references this key, so this log line is the last trace.
      logger.error(`[${options.context}] could not queue undeleted storage object`, {
        ...(options.resourceId ? { resourceId: options.resourceId } : {}),
        error: (queueErr instanceof Error ? queueErr.message : String(queueErr)).slice(0, 500),
      });
    }
  }
}
