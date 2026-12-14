import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { AuthenticationError, NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { CaregiverCheckInService } from '../../../application/services/CaregiverCheckInService';
import { UUID_REGEX } from './controllerUtils';
import { jsonResponse } from '../utils/response';
import { CaregiverCheckIn } from '../../../domain/entities/CaregiverCheckIn';

/**
 * Deliberately reads `req.userId`, NOT `requireUserId`: under caregiver
 * delegation `requireUserId` returns the child's OWNER, and a carer's
 * check-in must never be reachable by anyone acting on their behalf.
 */
function ownUserId(req: Request): string {
  if (!req.userId) throw new AuthenticationError();
  return req.userId;
}

export class CaregiverCheckInController {
  constructor(private readonly service: CaregiverCheckInService) {}

  list = asyncHandler(async (req: Request, res: Response) => {
    const out = await this.service.list(ownUserId(req));
    jsonResponse(res, { ...out, entries: out.entries.map((e) => new CaregiverCheckIn(e).toJSON()) });
  });

  create = asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { level?: unknown; note?: unknown };
    const entry = await this.service.create(ownUserId(req), body.level, body.note);
    jsonResponse(res, new CaregiverCheckIn(entry).toJSON(), 201);
  });

  remove = asyncHandler(async (req: Request, res: Response) => {
    const userId = ownUserId(req);
    const { id } = req.params;
    // A malformed id is just "not yours": same 404 as someone else's entry.
    if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Registro não encontrado');
    await this.service.remove(userId, id);
    res.status(204).send();
  });
}
