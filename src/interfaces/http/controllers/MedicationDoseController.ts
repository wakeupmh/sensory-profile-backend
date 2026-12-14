import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { MedicationDoseService } from '../../../application/services/MedicationDoseService';
import { assertValidId, requireUserId, UUID_REGEX } from './controllerUtils';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { jsonResponse } from '../utils/response';

export class MedicationDoseController {
  constructor(private readonly service: MedicationDoseService) {}

  give = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId);
    const body = (req.body ?? {}) as { medicationId?: unknown; givenAt?: unknown };
    if (typeof body.medicationId === 'string' && !UUID_REGEX.test(body.medicationId)) {
      throw new NotFoundError('Medicamento', body.medicationId);
    }
    jsonResponse(res, await this.service.give(childId, requireUserId(req), body.medicationId, body.givenAt), 201);
  });

  list = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId);
    jsonResponse(res, await this.service.list(childId, requireUserId(req), req.query.since));
  });

  remove = asyncHandler(async (req: Request, res: Response) => {
    const { childId, id } = req.params;
    assertValidId(childId);
    if (!id || !UUID_REGEX.test(id)) throw new NotFoundError('Dose', id);
    await this.service.remove(childId, requireUserId(req), id);
    res.status(204).send();
  });
}
