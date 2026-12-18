import { perUserLimiter, transcriptionLimiter, uploadUrlLimiter } from '../middleware/rateLimiters';
import { domainRouter } from './domainRouter';
import pool from '../../../infrastructure/database/connection';

import { DailyReportController } from '../controllers/DailyReportController';
import { DailyReportService } from '../../../application/services/DailyReportService';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';
import { TranscriptionService } from '../../../infrastructure/transcription/TranscriptionService';
import { AISummaryService } from '../../../application/services/AISummaryService';
import { ConsolidatedReportService } from '../../../application/services/ConsolidatedReportService';
import { requireConsent } from '../middleware/consentMiddleware';

const aiService = new AISummaryService(new ConsolidatedReportService(pool));
const dailyReportService = new DailyReportService(
  pool,
  new S3StorageService(),
  new TranscriptionService(),
  aiService,
);
const controller = new DailyReportController(dailyReportService);

const aiDailyReportLimiter = perUserLimiter({
  name: 'ai-daily-report',
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: 'Muitas análises de IA. Tente novamente em uma hora.',
});

const router = domainRouter();

router.get('/', controller.list.bind(controller));
router.post('/', uploadUrlLimiter, controller.create.bind(controller));
router.get('/:id', controller.getById.bind(controller));
router.patch('/:id', aiDailyReportLimiter, requireConsent, controller.update.bind(controller));
router.post('/:id/transcribe', transcriptionLimiter, requireConsent, controller.start.bind(controller));
router.get('/:id/audio', controller.getAudioUrl.bind(controller));
router.delete('/:id', controller.remove.bind(controller));

export default router;
