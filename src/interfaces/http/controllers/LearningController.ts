import { Request, Response } from 'express';
import { LearningService } from '../../../application/services/LearningService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import {
  createLearningSchema,
  extractLearningsSchema,
  listLearningFiltersSchema,
  updateLearningSchema,
} from '../validations/learningValidation';
import { jsonResponse } from '../utils/response';
import { assertValidId, requireUserId } from './controllerUtils';
import { CrudController, crudController } from './crudController';

export class LearningController extends CrudController {
  constructor(private readonly learningService: LearningService) {
    super(
      crudController({
        service: learningService,
        label: 'learning',
        resolveUserId: requireUserId,
        serialize: 'toJSON',
        list: {
          shape: 'paginated',
          query: listLearningFiltersSchema,
          toFilters: (parsed) => ({
            ...parsed,
            from: parsed.from ? new Date(parsed.from) : undefined,
            to: parsed.to ? new Date(parsed.to) : undefined,
          }),
        },
        create: {
          schema: createLearningSchema,
          message: 'Aprendizado registrado com sucesso',
          toPayload: (parsed) => ({
            ...parsed,
            learnedAt: parsed.learnedAt ? new Date(parsed.learnedAt) : undefined,
          }),
        },
        update: {
          schema: updateLearningSchema,
          message: 'Aprendizado atualizado com sucesso',
          toPayload: (parsed) => ({
            ...parsed,
            learnedAt: parsed.learnedAt ? new Date(parsed.learnedAt) : undefined,
          }),
        },
      }),
    );
  }

  recordApplied = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    const userId = requireUserId(req);
    logger.info(`[learning.recordApplied] userId=${userId} id=${req.params.id}`);
    const entity = await this.learningService.recordApplication(req.params.id, userId);
    jsonResponse(res, entity.toJSON(), 200, { message: 'Aplicação registrada com sucesso' });
  });

  extract = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const { childId, periodDays } = extractLearningsSchema.parse(req.body);
    logger.info(`[learning.extract] userId=${userId} childId=${childId}`);
    const suggestions = await this.learningService.extractSuggestions(childId, userId, periodDays);
    jsonResponse(res, suggestions);
  });
}
