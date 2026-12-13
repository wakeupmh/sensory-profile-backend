import { Request, Response } from 'express';
import { PatternService } from '../../../application/services/PatternService';
import { patternsQuerySchema } from '../validations/dailyLogValidation';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export class PatternController {
  constructor(private readonly service: PatternService) {}

  getPatterns = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    const { days, tzOffset } = patternsQuerySchema.parse(req.query);
    logger.info(`[patterns.get] userId=${userId} childId=${childId} days=${days}`);
    const result = await this.service.getPatterns(childId, userId, days, tzOffset);
    jsonResponse(res, result);
  });
}
