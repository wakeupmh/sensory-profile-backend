import { Request, Response } from 'express';
import { SmartFormService } from '../../../application/services/SmartFormService';
import { SmartFormSubmission } from '../../../domain/entities/SmartFormSubmission';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import {
  converseSubmissionSchema,
  createSubmissionSchema,
  listSubmissionFiltersSchema,
  requestTemplateUploadSchema,
  updateSubmissionSchema,
} from '../validations/smartFormValidation';
import { jsonMessage, jsonResponse } from '../utils/response';
import { assertValidId, requireOwnUserId, requireUserId } from './controllerUtils';

export class SmartFormController {
  constructor(private readonly smartFormService: SmartFormService) {}

  requestTemplateUpload = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const parsed = requestTemplateUploadSchema.parse(req.body);
    logger.info(`[smartForm.requestTemplateUpload] userId=${userId} pageCount=${parsed.pageCount}`);
    const result = await this.smartFormService.requestTemplateUpload(parsed, userId);
    jsonResponse(
      res,
      {
        template: result.template.toJSON(),
        sourceUploadUrl: result.sourceUploadUrl,
        pageUploadUrls: result.pageUploadUrls,
      },
      201,
      { message: 'URL de upload criada com sucesso' },
    );
  });

  listTemplates = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const templates = await this.smartFormService.listTemplates(userId);
    jsonResponse(
      res,
      templates.map((t) => t.toJSON()),
      200,
      { count: templates.length },
    );
  });

  startParsing = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'template');
    const userId = requireOwnUserId(req);
    logger.info(`[smartForm.startParsing] userId=${userId} templateId=${req.params.id}`);
    const template = await this.smartFormService.startParsing(req.params.id, userId);
    jsonResponse(res, template.toJSON(), 202, {
      message: 'Análise do formulário iniciada',
    });
  });

  retryFailedPages = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'template');
    const userId = requireOwnUserId(req);
    logger.info(`[smartForm.retryFailedPages] userId=${userId} templateId=${req.params.id}`);
    const template = await this.smartFormService.retryFailedPages(req.params.id, userId);
    jsonResponse(res, template.toJSON(), 202, {
      message: 'Releitura das páginas com falha iniciada',
    });
  });

  getTemplate = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'template');
    const userId = requireOwnUserId(req);
    const template = await this.smartFormService.getTemplateWithAdvance(req.params.id, userId);
    jsonResponse(res, template.toJSON());
  });

  getTemplateSourceUrls = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'template');
    const userId = requireOwnUserId(req);
    const urls = await this.smartFormService.getTemplateSourceUrls(req.params.id, userId);
    jsonResponse(res, urls);
  });

  deleteTemplate = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'template');
    const userId = requireOwnUserId(req);
    logger.info(`[smartForm.deleteTemplate] userId=${userId} templateId=${req.params.id}`);
    await this.smartFormService.deleteTemplate(req.params.id, userId);
    jsonMessage(res, 'Modelo de formulário removido com sucesso');
  });

  listSubmissions = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const filters = listSubmissionFiltersSchema.parse(req.query);
    const submissions = (await this.smartFormService.list(userId, filters)) as SmartFormSubmission[];
    jsonResponse(
      res,
      submissions.map((s) => s.toJSON()),
      200,
      { count: submissions.length },
    );
  });

  createSubmission = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const parsed = createSubmissionSchema.parse(req.body);
    logger.info(
      `[smartForm.createSubmission] userId=${userId} childId=${parsed.childId} templateId=${parsed.templateId}`,
    );
    const submission = await this.smartFormService.create(parsed, userId);
    jsonResponse(res, submission.toJSON(), 201, {
      message: 'Formulário criado com sucesso',
    });
  });

  getSubmission = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'submission');
    const userId = requireUserId(req);
    const context = await this.smartFormService.getSubmissionWithContext(req.params.id, userId);
    jsonResponse(res, {
      submission: context.submission.toJSON(),
      template: context.template.toJSON(),
      sourceDownloadUrl: context.sourceDownloadUrl,
      pageDownloadUrls: context.pageDownloadUrls,
    });
  });

  updateSubmission = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'submission');
    const userId = requireUserId(req);
    const parsed = updateSubmissionSchema.parse(req.body);
    const updated = await this.smartFormService.updateSubmission(req.params.id, userId, parsed);
    jsonResponse(res, updated.toJSON(), 200, {
      message: 'Formulário atualizado com sucesso',
    });
  });

  completeSubmission = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'submission');
    const userId = requireUserId(req);
    logger.info(`[smartForm.completeSubmission] userId=${userId} id=${req.params.id}`);
    const completed = await this.smartFormService.completeSubmission(req.params.id, userId);
    jsonResponse(res, completed.toJSON(), 200, {
      message: 'Formulário concluído com sucesso',
    });
  });

  converseSubmission = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'submission');
    const userId = requireUserId(req);
    const parsed = converseSubmissionSchema.parse(req.body);
    logger.info(`[smartForm.converseSubmission] userId=${userId} id=${req.params.id} mode=${parsed.mode}`);
    const result = await this.smartFormService.converseOnSubmission(req.params.id, userId, parsed);
    jsonResponse(res, result, 200);
  });

  deleteSubmission = asyncHandler(async (req: Request, res: Response) => {
    assertValidId(req.params.id, 'submission');
    const userId = requireUserId(req);
    logger.info(`[smartForm.deleteSubmission] userId=${userId} id=${req.params.id}`);
    await this.smartFormService.remove(req.params.id, userId);
    jsonMessage(res, 'Formulário removido com sucesso');
  });
}
