import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { SmartFormPartService } from '../../../application/services/SmartFormPartService';
import { PublicReadRecorder } from '../../../application/services/AccessLogService';
import { assertValidId, requireUserId, UUID_REGEX } from './controllerUtils';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { jsonResponse } from '../utils/response';

export class SmartFormPartController {
  constructor(
    private readonly service: SmartFormPartService,
    private readonly publicReads: PublicReadRecorder,
  ) {}

  list = asyncHandler(async (req: Request, res: Response) => {
    const { submissionId } = req.params;
    assertValidId(submissionId);
    jsonResponse(res, await this.service.list(submissionId, requireUserId(req)));
  });

  create = asyncHandler(async (req: Request, res: Response) => {
    const { submissionId } = req.params;
    assertValidId(submissionId);
    jsonResponse(res, await this.service.create(submissionId, requireUserId(req), req.body ?? {}), 201);
  });

  remove = asyncHandler(async (req: Request, res: Response) => {
    const { submissionId, id } = req.params;
    assertValidId(submissionId);
    if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Pedido', id);
    await this.service.remove(submissionId, requireUserId(req), id);
    res.status(204).send();
  });

  /** GET /public/:token: whoever has the link, no session. */
  getPublic = asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const { page, partId, childId } = await this.service.openPublic(req.params.token ?? '');
    await this.publicReads.recordPublicRead({ resourceType: 'smart_form_parts', resourceId: partId, childId });
    jsonResponse(res, page);
  });

  answerPublic = asyncHandler(async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    jsonResponse(res, await this.service.answerPublic(req.params.token ?? '', req.body));
  });
}
