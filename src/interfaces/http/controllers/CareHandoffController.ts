import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { CareHandoffService } from '../../../application/services/CareHandoffService';
import { assertValidId, requireUserId, UUID_REGEX } from './controllerUtils';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { jsonResponse } from '../utils/response';

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

export class CareHandoffController {
  constructor(private readonly service: CareHandoffService) {}

  draft = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId);
    jsonResponse(res, await this.service.draft(childId, requireUserId(req)));
  });

  create = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId);
    const body = (req.body ?? {}) as { note?: unknown };
    jsonResponse(res, await this.service.create(childId, requireUserId(req), body.note), 201);
  });

  list = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId);
    const raw = Number(req.query.limit ?? DEFAULT_LIMIT);
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, MAX_LIMIT) : DEFAULT_LIMIT;
    jsonResponse(res, await this.service.list(childId, requireUserId(req), limit));
  });

  remove = asyncHandler(async (req: Request, res: Response) => {
    const { childId, id } = req.params;
    assertValidId(childId);
    // Id malformado é "não é seu": mesma resposta de um id alheio.
    if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Passagem de turno', id);
    await this.service.remove(childId, requireUserId(req), id);
    res.status(204).send();
  });
}
