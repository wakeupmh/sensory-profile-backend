import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { ConsolidatedReportService } from '../../../application/services/ConsolidatedReportService';
import { ReportShareService } from '../../../application/services/ReportShareService';
import { AISummaryService } from '../../../application/services/AISummaryService';
import { PublicReadRecorder } from '../../../application/services/AccessLogService';
import {
  getSummaryQuerySchema,
  createShareSchema,
  listSharesQuerySchema,
  generateAISummarySchema,
} from '../validations/consolidatedReportValidation';
import { assertValidId, requireOwnUserId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export class ConsolidatedReportController {
  constructor(
    private readonly consolidatedService: ConsolidatedReportService,
    private readonly shareService: ReportShareService,
    private readonly aiService: AISummaryService,
    private readonly publicReads: PublicReadRecorder,
  ) {}

  getSummary = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const parsed = getSummaryQuerySchema.parse(req.query);
    logger.info(`[consolidatedReport.getSummary] userId=${userId} childId=${parsed.childId}`);
    const summary = await this.consolidatedService.getSummary(userId, parsed.childId, parsed.periodDays);
    jsonResponse(res, summary);
  });

  createShare = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const parsed = createShareSchema.parse(req.body);
    logger.info(`[consolidatedReport.createShare] userId=${userId} childId=${parsed.childId}`);
    const share = await this.shareService.createShare(userId, parsed.childId, parsed.expiresInDays, parsed.periodDays);
    jsonResponse(res, {
      share: share.toJSON(),
      shareUrl: `${process.env.FRONTEND_URL}/consolidated/shared/${share.getToken()}`,
    }, 201);
  });

  listShares = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const parsed = listSharesQuerySchema.parse(req.query);
    logger.info(`[consolidatedReport.listShares] userId=${userId} childId=${parsed.childId}`);
    const shares = await this.shareService.listShares(userId, parsed.childId);
    jsonResponse(res, { shares: shares.map((s) => s.toJSON()) });
  });

  /**
   * O token de UM compartilhamento, quando o dono clica em copiar. A listagem
   * deixou de carregá-los todos; este endpoint entrega um de cada vez.
   */
  revealShareToken = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const { id } = req.params;
    assertValidId(id, 'share ID');
    const share = await this.shareService.getOwnShare(id, userId);
    jsonResponse(res, { token: share.toOwnerView().token });
  });

  deleteShare = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireOwnUserId(req);
    const { id } = req.params;
    assertValidId(id);
    logger.info(`[consolidatedReport.deleteShare] userId=${userId} id=${id}`);
    await this.shareService.deleteShare(id, userId);
    res.status(204).send();
  });

  getSharedSummary = asyncHandler(async (req: Request, res: Response) => {
    const { token } = req.params;
    logger.info('[consolidatedReport.getSharedSummary]');
    const { summary, shareId, childId } = await this.shareService.openSharedSummary(token);
    await this.publicReads.recordPublicRead({ resourceType: 'report_shares', resourceId: shareId, childId });
    jsonResponse(res, summary);
  });

  generateAISummary = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const parsed = generateAISummarySchema.parse(req.body);
    logger.info(`[consolidatedReport.generateAISummary] userId=${userId} childId=${parsed.childId}`);
    const result = await this.aiService.generateSummaryWithMeta(
      userId,
      parsed.childId,
      parsed.periodDays,
      { forceRefresh: parsed.forceRefresh },
    );
    res.setHeader('X-AI-Cache', result.cached ? 'HIT' : 'MISS');
    jsonResponse(res, { summary: result.content });
  });
}
