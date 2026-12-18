import { perUserLimiter, uploadUrlLimiter } from '../middleware/rateLimiters';
import { requireConsent } from '../middleware/consentMiddleware';
import { domainRouter } from './domainRouter';
import pool from '../../../infrastructure/database/connection';

import { DocumentController } from '../controllers/DocumentController';
import { DocumentService } from '../../../application/services/DocumentService';
import { PgDocumentRepository } from '../../../infrastructure/repositories/PgDocumentRepository';
import { S3StorageService } from '../../../infrastructure/storage/S3StorageService';

const documentRepository = new PgDocumentRepository();
const storageService = new S3StorageService();
const documentService = new DocumentService(documentRepository, storageService, pool);
const documentController = new DocumentController(documentService);

const reportAnalyzeLimiter = perUserLimiter({
  name: 'report-analyze',
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: 'Muitas leituras de relatório. Tente novamente em uma hora.',
});

const router = domainRouter();

router.get('/', documentController.list.bind(documentController));
router.post('/upload-url', uploadUrlLimiter, documentController.requestUpload.bind(documentController));
router.get('/:id', documentController.getById.bind(documentController));
router.get('/:id/download-url', documentController.getDownloadUrl.bind(documentController));
router.post(
  '/:id/analyze',
  reportAnalyzeLimiter,
  requireConsent,
  documentController.analyze.bind(documentController),
);
router.patch('/:id', documentController.update.bind(documentController));
router.delete('/:id', documentController.remove.bind(documentController));

export default router;
