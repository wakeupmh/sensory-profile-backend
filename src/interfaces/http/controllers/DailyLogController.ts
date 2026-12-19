import { Request, Response } from 'express';
import { DailyLogService } from '../../../application/services/DailyLogService';
import { LogAttachmentService } from '../../../application/services/LogAttachmentService';
import { DailyLogSummary } from '../../../domain/entities/DailyLog';
import {
  createLogSchema,
  updateLogSchema,
  listFiltersSchema,
} from '../validations/dailyLogValidation';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

/**
 * The app's offline outbox sends an `Idempotency-Key` with each log; a resend
 * with the same key returns the stored log. Malformed keys are ignored.
 */
export function idempotencyKey(req: Request): string | undefined {
  const raw = req.get('idempotency-key')?.trim();
  return raw && /^[\w.:-]{8,128}$/.test(raw) ? raw : undefined;
}

export class DailyLogController {
  constructor(
    private readonly service: DailyLogService,
    private readonly attachmentService: LogAttachmentService,
  ) {}

  list = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId, logType, from, to, page, limit } = listFiltersSchema.parse(req.query);
    logger.info(`[dailyLog.list] userId=${userId}`);

    const result = await this.service.list(userId, {
      childId,
      logType,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      page,
      limit,
    });

    // Batched attachment lookup (+ presigned URLs, which are local signing
    // operations, not network calls) so the list can show thumbnails
    // without an N+1 request per log.
    const attachmentsByLogId = await this.attachmentService.listForLogsBatched(
      result.data.map((log: DailyLogSummary) => log.id),
    );
    const dataWithAttachments = result.data.map((log: DailyLogSummary) => ({
      ...log,
      attachments: attachmentsByLogId.get(log.id) ?? [],
    }));

    jsonResponse(res, dataWithAttachments, 200, {
      total: result.total,
      page: result.page,
      limit: result.limit,
    });
  });

  getById = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    assertValidId(id, 'log ID');
    const userId = requireUserId(req);
    logger.info(`[dailyLog.getById] id=${id} userId=${userId}`);

    const log = await this.service.getById(id, userId);
    const attachments = await this.attachmentService.listForLogWithUrls(id, userId);

    jsonResponse(res, { ...log.toJSON(), attachments });
  });

  create = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const parsed = createLogSchema.parse(req.body);
    logger.info(`[dailyLog.create] userId=${userId}`);

    const log = await this.service.create(
      { ...parsed, occurredAt: new Date(parsed.occurredAt), clientRequestId: idempotencyKey(req) },
      userId,
    );

    jsonResponse(res, log, 201, { message: 'Daily log created successfully' });
  });

  update = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    assertValidId(id, 'log ID');
    const userId = requireUserId(req);
    const parsed = updateLogSchema.parse(req.body);
    logger.info(`[dailyLog.update] id=${id} userId=${userId}`);

    const payload = {
      ...parsed,
      occurredAt: parsed.occurredAt ? new Date(parsed.occurredAt) : undefined,
    };

    const log = await this.service.update(id, payload, userId);

    jsonResponse(res, log, 200, { message: 'Daily log updated successfully' });
  });

  remove = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    assertValidId(id, 'log ID');
    const userId = requireUserId(req);
    logger.info(`[dailyLog.remove] id=${id} userId=${userId}`);

    const attachmentKeys = await this.attachmentService.listKeysForWritableLog(id, userId);
    await this.service.remove(id, userId);
    await this.attachmentService.deleteStorageObjects(id, attachmentKeys);

    res.status(204).send();
  });
}
