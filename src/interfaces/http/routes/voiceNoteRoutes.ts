import { Router } from 'express';
import { transcriptionLimiter, uploadUrlLimiter } from '../middleware/rateLimiters';
import { authMiddleware } from '../middleware/authMiddleware';
import pool from '../../../infrastructure/database/connection';

import { VoiceNoteController } from '../controllers/VoiceNoteController';
import { VoiceNoteService } from '../../../application/services/VoiceNoteService';
import { createTranscriptPolisher } from '../../../application/services/transcriptPolish';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { TranscriptionService } from '../../../infrastructure/transcription/TranscriptionService';
import { requireConsent } from '../middleware/consentMiddleware';

const controller = new VoiceNoteController(
  new VoiceNoteService(pool, new S3StorageService(), new TranscriptionService(), createTranscriptPolisher()),
);

const router = Router();

// Sem delegationMiddleware, ao contrário das outras rotas: um ditado não
// pertence a nenhuma criança, então não há escopo de delegação a verificar —
// e resolver a delegação aqui só criaria a chance de gravar o ditado na conta
// errada. O ditado é sempre de quem falou.
router.use(authMiddleware);

router.post('/', uploadUrlLimiter, controller.create.bind(controller));
router.post('/:id/transcribe', transcriptionLimiter, requireConsent, controller.start.bind(controller));
router.get('/:id', controller.getById.bind(controller));

export default router;
