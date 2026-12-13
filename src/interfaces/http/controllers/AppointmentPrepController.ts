import { Request, Response } from 'express';
import { AppointmentPrepService } from '../../../application/services/AppointmentPrepService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import {
  createAppointmentQuestionSchema,
  updateAppointmentQuestionSchema,
} from '../validations/appointmentPrepValidation';
import { jsonResponse } from '../utils/response';
import { assertValidId, requireUserId } from './controllerUtils';

export class AppointmentPrepController {
  constructor(private readonly service: AppointmentPrepService) {}

  getPrep = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    const userId = requireUserId(req);
    logger.info(`[appointmentPrep.get] userId=${userId} id=${req.params.id}`);
    jsonResponse(res, await this.service.getPrep(req.params.id, userId));
  });

  listQuestions = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    const userId = requireUserId(req);
    const questions = await this.service.listQuestions(req.params.id, userId);
    jsonResponse(res, questions.map((q) => q.toJSON()));
  });

  addQuestion = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    const userId = requireUserId(req);
    const payload = createAppointmentQuestionSchema.parse(req.body);
    const q = await this.service.addQuestion(req.params.id, payload, userId);
    jsonResponse(res, q.toJSON(), 201, { message: 'Pergunta adicionada' });
  });

  updateQuestion = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    assertValidId(req.params.questionId, 'question ID');
    const userId = requireUserId(req);
    const payload = updateAppointmentQuestionSchema.parse(req.body);
    const q = await this.service.updateQuestion(req.params.id, req.params.questionId, payload, userId);
    jsonResponse(res, q.toJSON());
  });

  removeQuestion = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id);
    assertValidId(req.params.questionId, 'question ID');
    const userId = requireUserId(req);
    await this.service.removeQuestion(req.params.id, req.params.questionId, userId);
    res.status(204).send();
  });
}
