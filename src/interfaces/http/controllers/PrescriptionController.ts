import { Request, Response } from 'express';
import { PrescriptionReaderService } from '../../../application/services/PrescriptionReaderService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { readPrescriptionSchema } from '../validations/prescriptionValidation';
import { jsonResponse } from '../utils/response';
import { requireUserId } from './controllerUtils';

export class PrescriptionController {
  constructor(private readonly service: PrescriptionReaderService) {}

  readPrescription = asyncHandler(async (req: Request, res: Response) => {
    const parsed = readPrescriptionSchema.parse(req.body);
    const userId = requireUserId(req);
    logger.info(`[prescription.read] userId=${userId} documentId=${parsed.documentId}`);
    const result = await this.service.readFromDocument(parsed, userId);
    jsonResponse(res, result);
  });
}
