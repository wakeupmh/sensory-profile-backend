import { Request, Response } from 'express';
import { CalendarFeedService, CALENDAR_TOKEN_PATTERN } from '../../../application/services/CalendarFeedService';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { resolvePublicApiOrigin } from '../../../infrastructure/config/publicApi';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { jsonResponse } from '../utils/response';
import { requireOwnUserId } from './controllerUtils';
import { PublicReadRecorder } from '../../../application/services/AccessLogService';

export class CalendarFeedController {
  constructor(
    private readonly service: CalendarFeedService,
    private readonly publicReads: PublicReadRecorder,
  ) {}

  private feedUrl(req: Request, token: string): string {
    return `${resolvePublicApiOrigin(req)}/calendar/${token}.ics`;
  }

  get = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const token = await this.service.getActiveToken(userId);
    jsonResponse(res, { url: token ? this.feedUrl(req, token) : null });
  });

  rotate = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const token = await this.service.rotate(userId);
    jsonResponse(res, { url: this.feedUrl(req, token) }, 200, {
      message: 'Novo link do calendário criado. O link anterior deixou de funcionar.',
    });
  });

  revoke = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    await this.service.revoke(userId);
    res.status(204).end();
  });

  /** Público: quem tem o link (e só quem tem) lê o feed. Sem sessão. */
  publicFeed = asyncHandler(async (req: Request, res: Response) => {
    const file = String(req.params.file ?? '');
    const token = file.endsWith('.ics') ? file.slice(0, -'.ics'.length) : '';
    if (!CALENDAR_TOKEN_PATTERN.test(token)) throw new NotFoundError('Calendário');

    const feed = await this.service.openFeedByToken(token);
    if (feed === null) throw new NotFoundError('Calendário');
    await this.publicReads.recordPublicRead({ resourceType: 'calendar_feeds', resourceId: feed.feedId, childId: null });

    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Cache-Control', 'private, max-age=900');
    res.status(200).send(feed.ics);
  });
}
