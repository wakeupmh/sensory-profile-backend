import { z } from 'zod';
import { audioMimeSchema } from './dailyReportValidation';

/** Dictation is a short clip; 25MB is well past a few minutes of webm/opus. */
export const MAX_VOICE_NOTE_BYTES = 25 * 1024 * 1024;

export const createVoiceNoteSchema = z.object({
  mimeType: audioMimeSchema,
  // Opcional por compatibilidade com apps ainda em cache: o áudio é lido pelo
  // Transcribe, não pela API, então sem tamanho não há risco de memória.
  sizeBytes: z.number().int().positive().max(MAX_VOICE_NOTE_BYTES).optional(),
});

/** A dictation's text, sent back for the punctuation pass after live transcription. */
export const MAX_POLISH_CHARS = 8000;

export const polishTranscriptSchema = z.object({
  text: z.string().trim().min(1).max(MAX_POLISH_CHARS),
});
