import { Request, Response } from 'express';
import { MomentsService } from '../../../application/services/MomentsService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export class MomentsController {
  constructor(private readonly service: MomentsService) {}

  getMoments = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    jsonResponse(res, await this.service.getMoments(childId, userId));
  });
}
