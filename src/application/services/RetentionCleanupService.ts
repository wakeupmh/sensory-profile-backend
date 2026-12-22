import { Pool } from 'pg';
import { S3StorageService } from '../../infrastructure/storage/S3StorageService';
import logger from '../../infrastructure/utils/logger';

const DEFAULT_ACCESS_LOG_RETENTION_DAYS = 180;
const DEFAULT_REMINDER_NOTIFICATION_RETENTION_DAYS = 90;
// Um ditado existe para virar texto num campo e ser esquecido. Uma semana já é
// folga generosa para um cliente que ficou offline no meio do processo.
const DEFAULT_VOICE_NOTE_RETENTION_DAYS = 7;

export interface RetentionCleanupResult {
  accessLogsDeleted: number;
  reminderNotificationsDeleted: number;
  dailyReportAudiosExpired: number;
  voiceNotesDeleted: number;
  /** Garrafas de turno: links vencidos há mais de um mês. */
  handoffBottlesDeleted: number;
  /** Files an erasure could not delete at the time, deleted now. */
  pendingStorageDeleted: number;
}

/** One run's share of the retry queue: enough to drain it, small enough for the Lambda timeout. */
const PENDING_STORAGE_BATCH = 200;

function retentionDays(envVar: string, fallback: number): number {
  const raw = process.env[envVar];
  const parsed = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * access_logs and reminder_notifications have no retention policy today —
 * both grow forever, which sits awkwardly with LGPD's data-minimization
 * principle (Art. 6 III) even though neither is core clinical data.
 * access_logs is the caregiver-facing audit trail ("who looked at this
 * child's data") so it gets a generous default (6 months); reminder
 * notifications are purely a dedup guard against re-sending an already-sent
 * reminder and are safe to drop much sooner.
 *
 * Triggered by an external scheduler the same way ReminderDigestService is
 * — see RetentionCleanupController.
 */
export class RetentionCleanupService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: S3StorageService = new S3StorageService(),
  ) {}

  async run(): Promise<RetentionCleanupResult> {
    const accessLogDays = retentionDays('ACCESS_LOG_RETENTION_DAYS', DEFAULT_ACCESS_LOG_RETENTION_DAYS);
    const reminderNotificationDays = retentionDays(
      'REMINDER_NOTIFICATION_RETENTION_DAYS',
      DEFAULT_REMINDER_NOTIFICATION_RETENTION_DAYS,
    );

    const [accessLogsResult, reminderNotificationsResult] = await Promise.all([
      this.pool.query(`DELETE FROM access_logs WHERE created_at < NOW() - ($1 || ' days')::interval`, [accessLogDays]),
      this.pool.query(`DELETE FROM reminder_notifications WHERE sent_at < NOW() - ($1 || ' days')::interval`, [
        reminderNotificationDays,
      ]),
    ]);

    return {
      accessLogsDeleted: accessLogsResult.rowCount ?? 0,
      reminderNotificationsDeleted: reminderNotificationsResult.rowCount ?? 0,
      dailyReportAudiosExpired: await this.expireDailyReportAudio(),
      voiceNotesDeleted: await this.deleteExpiredVoiceNotes(),
      handoffBottlesDeleted:
        (await this.pool.query(`DELETE FROM handoff_bottles WHERE expires_at < NOW() - INTERVAL '30 days'`)).rowCount ?? 0,
      pendingStorageDeleted: await this.retryPendingStorageDeletions(),
    };
  }

  /**
   * Second chance for files an account or child erasure could not delete
   * (see AccountErasureService.deleteStorageKeys). A key leaves the queue
   * only once S3 confirms; otherwise its attempt count goes up and the next
   * run tries again, oldest first.
   */
  private async retryPendingStorageDeletions(): Promise<number> {
    const { rows } = await this.pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM pending_storage_deletions
        ORDER BY last_tried_at NULLS FIRST, created_at
        LIMIT ${PENDING_STORAGE_BATCH}`,
    );
    let deleted = 0;
    for (const { storage_key: key } of rows) {
      try {
        await this.storage.deleteObject(key);
        await this.pool.query(`DELETE FROM pending_storage_deletions WHERE storage_key = $1`, [key]);
        deleted += 1;
      } catch (e) {
        await this.pool.query(
          `UPDATE pending_storage_deletions
              SET attempts = attempts + 1, last_error = $2, last_tried_at = CURRENT_TIMESTAMP
            WHERE storage_key = $1`,
          [key, (e instanceof Error ? e.message : String(e)).slice(0, 500)],
        );
      }
    }
    if (rows.length > deleted) {
      logger.warn('[RetentionCleanup] storage objects still pending deletion', { count: rows.length - deleted });
    }
    return deleted;
  }

  /**
   * Ditados avulsos são descartáveis por construção: o áudio já foi apagado
   * quando a transcrição saiu, e o texto já foi para o campo que o pediu.
   * O que sobra aqui é rastro — inclusive os `draft` abandonados, cujo áudio
   * nunca chegou a ser transcrito e por isso ainda está no bucket.
   */
  private async deleteExpiredVoiceNotes(): Promise<number> {
    const days = retentionDays('VOICE_NOTE_RETENTION_DAYS', DEFAULT_VOICE_NOTE_RETENTION_DAYS);
    const { rows } = await this.pool.query<{
      id: string;
      audio_storage_key: string | null;
      transcript_key: string | null;
    }>(
      `SELECT id, audio_storage_key, transcript_key FROM voice_notes
        WHERE created_at < NOW() - ($1 || ' days')::interval`,
      [days],
    );
    if (rows.length === 0) return 0;

    // Ao contrário do relato do dia, um objeto que não sai do S3 não impede o
    // DELETE: a linha não é a única referência — a chave é derivada do id
    // (`voice-notes/<userId>/<id>/...`) e a varredura do bucket a encontra.
    // Manter a linha só para tentar de novo guardaria a transcrição por mais
    // tempo, que é justamente o que esta limpeza existe para evitar.
    const keys = rows.flatMap((r) =>
      [r.audio_storage_key, r.transcript_key].filter((k): k is string => k !== null),
    );
    const results = await Promise.allSettled(keys.map((key) => this.storage.deleteObject(key)));
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) logger.warn('[RetentionCleanup] some voice note objects could not be deleted', { failed });

    const deleted = await this.pool.query(
      `DELETE FROM voice_notes WHERE created_at < NOW() - ($1 || ' days')::interval`,
      [days],
    );
    return deleted.rowCount ?? 0;
  }

  /**
   * The spoken daily report keeps its original recording for a window
   * (DailyReportService.AUDIO_RETENTION_DAYS) so the caregiver can re-listen
   * or a bad transcription can be re-run. After that the audio and the raw
   * Transcribe JSON are deleted — the report itself (transcript + structured
   * output) is the durable record and stays.
   *
   * Rows still `transcribing` are skipped: the job is actively reading those
   * objects, and a stalled job is a far smaller problem than deleting the
   * input out from under a running one.
   */
  private async expireDailyReportAudio(): Promise<number> {
    const { rows } = await this.pool.query<{
      id: string;
      audio_storage_key: string | null;
      transcript_key: string | null;
    }>(
      `SELECT id, audio_storage_key, transcript_key
         FROM daily_reports
        WHERE audio_storage_key IS NOT NULL
          AND audio_expires_at IS NOT NULL
          AND audio_expires_at < NOW()
          AND status <> 'transcribing'`,
    );
    if (rows.length === 0) return 0;

    let expired = 0;
    for (const row of rows) {
      const keys = [row.audio_storage_key, row.transcript_key].filter((k): k is string => k !== null);
      const results = await Promise.allSettled(keys.map((key) => this.storage.deleteObject(key)));
      // Só limpa as colunas quando o objeto realmente saiu do S3; caso
      // contrário a linha perderia a única referência à chave e o arquivo
      // ficaria órfão no bucket para sempre. Falhou? Tenta de novo na
      // próxima execução.
      if (results.some((r) => r.status === 'rejected')) {
        logger.warn('[RetentionCleanup] failed to delete daily report audio', { reportId: row.id });
        continue;
      }
      await this.pool.query(
        `UPDATE daily_reports
            SET audio_storage_key = NULL, audio_mime_type = NULL, audio_expires_at = NULL, transcript_key = NULL
          WHERE id = $1`,
        [row.id],
      );
      expired += 1;
    }
    return expired;
  }
}
