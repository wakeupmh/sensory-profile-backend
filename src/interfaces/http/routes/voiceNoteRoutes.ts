import { Router } from 'express';
import {
  liveTranscriptionLimiter,
  speechSortLimiter,
  transcriptionLimiter,
  transcriptPolishLimiter,
  uploadUrlLimiter,
} from '../middleware/rateLimiters';
import { authMiddleware } from '../middleware/authMiddleware';
import pool from '../../../infrastructure/database/connection';

import { VoiceNoteController } from '../controllers/VoiceNoteController';
import { VoiceNoteService } from '../../../application/services/VoiceNoteService';
import { createSpeechSorter } from '../../../application/services/speechSort';
import { createTranscriptPolisher } from '../../../application/services/transcriptPolish';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { TranscriptionService } from '../../../infrastructure/transcription/TranscriptionService';
import { LiveTranscriptionSigner } from '../../../infrastructure/transcription/LiveTranscriptionSigner';

/** `VOICE_LIVE_TRANSCRIPTION=off` sends every dictation through upload + batch job again. */
function liveEnabled(): boolean {
  return (process.env.VOICE_LIVE_TRANSCRIPTION ?? 'on').toLowerCase() !== 'off';
}
import { requireConsent } from '../middleware/consentMiddleware';

const polish = createTranscriptPolisher();
let signer: LiveTranscriptionSigner | null = null;
const controller = new VoiceNoteController(
  new VoiceNoteService(pool, new S3StorageService(), new TranscriptionService(), polish),
  {
    // Built on first use: a missing region must not take the batch path down with it.
    createSession: liveEnabled()
      ? () => (signer ??= new LiveTranscriptionSigner()).createSession()
      : null,
    polish,
  },
  createSpeechSorter(),
);

const router = Router();

// Sem delegationMiddleware, ao contrário das outras rotas: um ditado não
// pertence a nenhuma criança, então não há escopo de delegação a verificar —
// e resolver a delegação aqui só criaria a chance de gravar o ditado na conta
// errada. O ditado é sempre de quem falou.
router.use(authMiddleware);

router.post('/', uploadUrlLimiter, controller.create.bind(controller));
// Registered before '/:id' so 'live' and 'polish' are not read as ids.
router.post('/live', liveTranscriptionLimiter, requireConsent, controller.startLive.bind(controller));
router.post('/polish', transcriptPolishLimiter, requireConsent, controller.polish.bind(controller));
router.post('/sort', speechSortLimiter, requireConsent, controller.sort.bind(controller));
router.post('/:id/transcribe', transcriptionLimiter, requireConsent, controller.start.bind(controller));
router.get('/:id', controller.getById.bind(controller));

export default router;
