import { Request, Response } from 'express';
import { NoticedService } from '../../../application/services/NoticedService';
import { patternsQuerySchema } from '../validations/dailyLogValidation';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export class NoticedController {
  constructor(private readonly service: NoticedService) {}

  getNoticed = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    const { tzOffset } = patternsQuerySchema.parse(req.query);
    jsonResponse(res, await this.service.getNoticed(childId, userId, tzOffset));
  });
}
