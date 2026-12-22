import { z } from 'zod';
import { SPEECH_MAX_CHARS } from '../../../application/services/speechSort';
import { audioMimeSchema } from './dailyReportValidation';

/** Dictation is a short clip; 25MB is well past a few minutes of webm/opus. */
export const MAX_VOICE_NOTE_BYTES = 25 * 1024 * 1024;

/**
 * iOS Safari occasionally labels AAC-in-MP4 audio blobs as `video/mp4` and
 * some browsers report `video/webm`. Normalize those before checking the audio
 * allowlist so cached or quirky mobile clients are never rejected with 400.
 */
const voiceNoteMimeSchema = z
  .string()
  .max(150)
  .transform((val) => {
    const base = val.split(';')[0].trim().toLowerCase();
    if (base === 'video/mp4') return 'audio/mp4';
    if (base === 'video/webm') return 'audio/webm';
    return val;
  })
  .pipe(audioMimeSchema);

export const createVoiceNoteSchema = z.object({
  mimeType: voiceNoteMimeSchema,
  // Opcional por compatibilidade com apps ainda em cache: o áudio é lido pelo
  // Transcribe, não pela API, então sem tamanho não há risco de memória.
  sizeBytes: z.number().int().positive().max(MAX_VOICE_NOTE_BYTES).optional(),
});

/** A dictation's text, sent back for the punctuation pass after live transcription. */
export const MAX_POLISH_CHARS = 8000;

export const polishTranscriptSchema = z.object({
  text: z.string().trim().min(1).max(MAX_POLISH_CHARS),
});

/** "Conta pra Vela": a fala inteira e o dia no aparelho de quem falou. */
export const sortSpeechSchema = z.object({
  text: z.string().trim().min(2).max(SPEECH_MAX_CHARS),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** O app sabe mostrar uma dose para confirmar. */
  doses: z.boolean().optional(),
});
