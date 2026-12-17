import { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../../infrastructure/utils/errors/CustomErrors';
import { S3StorageService } from '../../infrastructure/storage/S3StorageService';
import {
  TranscriptionService,
  mimeToAudioExtension,
  pollTranscriptionJob,
} from '../../infrastructure/transcription/TranscriptionService';
import logger from '../../infrastructure/utils/logger';
import type { TranscriptPolisher } from './transcriptPolish';

export type VoiceNoteStatus = 'draft' | 'transcribing' | 'ready' | 'failed';

export interface VoiceNote {
  id: string;
  status: VoiceNoteStatus;
  transcript: string | null;
  error: string | null;
  createdAt: string;
}

interface VoiceNoteRow {
  id: string;
  user_id: string;
  status: VoiceNoteStatus;
  transcript: string | null;
  error: string | null;
  audio_storage_key: string | null;
  transcribe_job_name: string | null;
  transcript_key: string | null;
  created_at: Date;
}

function toVoiceNote(row: VoiceNoteRow): VoiceNote {
  return {
    id: row.id,
    status: row.status,
    transcript: row.transcript,
    error: row.error,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Ditado avulso — "falar em vez de digitar" em qualquer campo de texto do app.
 *
 * Mesmo maquinário do relato do dia (upload direto ao S3, job assíncrono do
 * Transcribe, polling do cliente), mas com uma diferença deliberada: aqui o
 * áudio é **apagado assim que o texto sai**. No relato do dia a gravação é o
 * registro e o cuidador pode querer reouvi-la; num ditado ela é insumo
 * descartável, e guardá-la seria acumular a voz da pessoa sem motivo.
 *
 * Não estrutura nada por IA: o campo de destino quer texto, não um relatório.
 * Só um polimento opcional (pontuação e termos como TEA, PEI, fono) — que,
 * se falhar, devolve o texto cru.
 */
export class VoiceNoteService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: S3StorageService,
    private readonly transcription: TranscriptionService,
    private readonly polish: TranscriptPolisher = async (raw) => raw,
  ) {}

  async createDraft(
    userId: string,
    mimeType: string,
    sizeBytes: number | undefined,
  ): Promise<{ note: VoiceNote; uploadUrl: string }> {
    const id = uuidv7();
    const extension = mimeToAudioExtension(mimeType);
    const audioKey = `voice-notes/${userId}/${id}/audio.${extension}`;

    const result = await this.pool.query(
      `INSERT INTO voice_notes (id, user_id, status, audio_storage_key, audio_mime_type)
       VALUES ($1, $2, 'draft', $3, $4) RETURNING *`,
      [id, userId, audioKey, mimeType],
    );

    return {
      note: toVoiceNote(result.rows[0] as VoiceNoteRow),
      uploadUrl: sizeBytes
        ? await this.storage.getUploadUrl(audioKey, mimeType, sizeBytes)
        : await this.storage.getUnsizedUploadUrl(audioKey, mimeType),
    };
  }

  async startTranscription(userId: string, noteId: string): Promise<VoiceNote> {
    const row = await this.findRow(userId, noteId);
    // A repeated start (double tap, client retry) must not launch a second job
    // and orphan the first: once started, it just reports where it is.
    if (row.status === 'transcribing' || row.status === 'ready') return toVoiceNote(row);
    if (!row.audio_storage_key) throw new ValidationError('Nenhum áudio foi enviado para este ditado');

    const jobName = `voice-note-${row.id}-${Date.now()}`;
    const transcriptKey = `voice-notes/${userId}/${row.id}/transcript-${Date.now()}.json`;
    // Claim first, so two concurrent starts cannot both call Transcribe.
    const claimed = await this.pool.query(
      `UPDATE voice_notes SET status = 'transcribing', transcribe_job_name = $1, transcript_key = $2, error = NULL
        WHERE id = $3 AND user_id = $4 AND status IN ('draft', 'failed') AND audio_storage_key IS NOT NULL
        RETURNING *`,
      [jobName, transcriptKey, noteId, userId],
    );
    if (claimed.rows.length === 0) return toVoiceNote(await this.findRow(userId, noteId));

    try {
      await this.transcription.startJob(jobName, row.audio_storage_key, transcriptKey);
    } catch (e) {
      await this.pool.query(
        `UPDATE voice_notes SET status = 'draft', transcribe_job_name = NULL, transcript_key = NULL
          WHERE id = $1 AND transcribe_job_name = $2`,
        [row.id, jobName],
      );
      throw e;
    }
    return toVoiceNote(claimed.rows[0] as VoiceNoteRow);
  }

  /** Consultado em loop pelo cliente enquanto o status for `transcribing`. */
  async get(userId: string, noteId: string): Promise<VoiceNote> {
    const row = await this.findRow(userId, noteId);
    if (row.status !== 'transcribing' || !row.transcribe_job_name) return toVoiceNote(row);
    return this.advance(row);
  }

  private async advance(row: VoiceNoteRow): Promise<VoiceNote> {
    try {
      const polled = await pollTranscriptionJob(
        this.transcription,
        this.storage,
        row.transcribe_job_name as string,
        row.transcript_key,
      );

      if (polled.status === 'in-progress' || polled.status === 'claimed-elsewhere') {
        return toVoiceNote(row);
      }
      if (polled.status === 'failed') {
        logger.warn('[VoiceNoteService] transcription job failed', { id: row.id, reason: polled.reason });
        return this.fail(
          row,
          'Não conseguimos transformar a gravação em texto. Tente gravar novamente falando perto do microfone.',
        );
      }
      if (polled.status === 'empty') {
        return this.fail(row, 'A gravação não produziu nenhum texto — o áudio pode estar mudo ou muito curto.');
      }

      const transcript = await this.polish(polled.transcript);
      // Guarded on status: a concurrent poll that already saved the text wins.
      const result = await this.pool.query(
        `UPDATE voice_notes
            SET status = 'ready', transcript = $1, error = NULL,
                audio_storage_key = NULL, audio_mime_type = NULL, transcript_key = NULL
          WHERE id = $2 AND status = 'transcribing' RETURNING *`,
        [transcript, row.id],
      );
      if (result.rows.length === 0) return toVoiceNote(await this.findRow(row.user_id, row.id));
      // Depois do UPDATE, e best-effort: o texto já está salvo, e uma falha do
      // S3 não deve transformar um ditado bem-sucedido em erro para o usuário.
      // A limpeza de abandonados varre o que sobrar.
      void this.discardAudio(row);
      void this.transcription.deleteJob(row.transcribe_job_name as string);
      return toVoiceNote(result.rows[0] as VoiceNoteRow);
    } catch (e) {
      // O detalhe (S3, SDK, SQL) vai para o log; a mensagem gravada em `error`
      // é devolvida ao usuário e não deve expor internos.
      // A Transcribe or AWS hiccup while asking for the job's state is not the
      // dictation failing: leave it transcribing so the next poll asks again.
      // Deleting the audio here lost the caregiver's recording for a blip.
      if (e instanceof ServiceUnavailableError) {
        logger.warn('[VoiceNoteService] transient error while polling; will retry', { id: row.id });
        return toVoiceNote(row);
      }
      logger.warn('[VoiceNoteService] processing failed', {
        id: row.id,
        error: e instanceof Error ? e.message : String(e),
      });
      return this.fail(row, 'Não foi possível processar a gravação. Tente gravar novamente.');
    }
  }

  private async discardAudio(row: VoiceNoteRow): Promise<void> {
    const keys = [row.audio_storage_key, row.transcript_key].filter((k): k is string => k !== null);
    for (const key of keys) {
      try {
        await this.storage.deleteObject(key);
      } catch (e) {
        logger.warn('[VoiceNoteService] failed to discard voice note audio', {
          noteId: row.id,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  }

  private async fail(row: VoiceNoteRow, message: string): Promise<VoiceNote> {
    const result = await this.pool.query(
      // The audio is deleted below, so its keys go too: nothing can later try
      // to transcribe an object that no longer exists.
      `UPDATE voice_notes
          SET status = 'failed', error = $1,
              audio_storage_key = NULL, audio_mime_type = NULL, transcript_key = NULL
        WHERE id = $2 RETURNING *`,
      [message, row.id],
    );
    // Mesmo no erro o áudio vai embora: sem transcrição ele não serve para
    // nada, e reprocessar é regravar (são segundos de fala, não um relato).
    void this.discardAudio(row);
    return toVoiceNote(result.rows[0] as VoiceNoteRow);
  }

  private async findRow(userId: string, noteId: string): Promise<VoiceNoteRow> {
    const result = await this.pool.query(`SELECT * FROM voice_notes WHERE id = $1 AND user_id = $2`, [noteId, userId]);
    if (result.rows.length === 0) throw new NotFoundError('VoiceNote', noteId);
    return result.rows[0] as VoiceNoteRow;
  }
}
