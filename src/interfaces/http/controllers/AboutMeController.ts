import { Request, Response } from 'express';
import { AboutMeService } from '../../../application/services/AboutMeService';
import { PublicReadRecorder } from '../../../application/services/AccessLogService';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import logger from '../../../infrastructure/utils/logger';
import { aboutContentSchema, createAboutShareSchema } from '../validations/aboutValidation';
import { jsonResponse } from '../utils/response';
import { assertDelegatedChildMatches, assertValidId, requireOwnUserId, requireUserId, UUID_REGEX } from './controllerUtils';

/** Dependências mínimas da visão do profissional (evita ciclo de imports). */
export interface ProfessionalAccessDeps {
  myProfessionalIds(userId: string): Promise<string[]>;
  hasAnyAccess(childId: string, professionalIds: string[]): Promise<boolean>;
  logRead(userId: string, childId: string, professionalIds: string[]): Promise<void>;
}

function childParam(req: Request): string {
  const { childId } = req.params;
  assertValidId(childId, 'child ID');
  assertDelegatedChildMatches(req, childId);
  return childId;
}

export class AboutMeController {
  constructor(
    private readonly service: AboutMeService,
    private readonly publicReads: PublicReadRecorder,
  ) {}

  get = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    jsonResponse(res, await this.service.get(requireUserId(req), childId));
  });

  save = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    const content = aboutContentSchema.parse(req.body);
    const userId = requireUserId(req);
    logger.info(`[about.save] userId=${userId} childId=${childId}`);
    jsonResponse(res, await this.service.save(userId, childId, content));
  });

  suggestions = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    jsonResponse(res, await this.service.suggestions(requireUserId(req), childId));
  });

  listShares = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    jsonResponse(res, await this.service.listShares(requireOwnUserId(req), childId));
  });

  createShare = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    const { expiresInDays } = createAboutShareSchema.parse(req.body ?? {});
    const userId = requireOwnUserId(req);
    logger.info(`[about.createShare] userId=${userId} childId=${childId}`);
    jsonResponse(res, await this.service.createShare(userId, childId, expiresInDays), 201);
  });

  revealToken = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    assertValidId(req.params.id, 'share ID');
    const token = await this.service.revealToken(requireOwnUserId(req), childId, req.params.id);
    jsonResponse(res, { token });
  });

  revokeShare = asyncHandler(async (req: Request, res: Response) => {
    const childId = childParam(req);
    assertValidId(req.params.id, 'share ID');
    const userId = requireOwnUserId(req);
    logger.info(`[about.revokeShare] userId=${userId} childId=${childId} id=${req.params.id}`);
    await this.service.revokeShare(userId, childId, req.params.id);
    res.status(204).end();
  });

  /** Pública, sem sessão. Token malformado é o mesmo "não encontrado". */
  getPublic = asyncHandler(async (req: Request, res: Response) => {
    const { token } = req.params;
    if (!token || !UUID_REGEX.test(token)) throw new NotFoundError('Página');
    const { page, shareId, childId } = await this.service.openByToken(token);
    await this.publicReads.recordPublicRead({ resourceType: 'about_shares', resourceId: shareId, childId });
    res.setHeader('Cache-Control', 'no-store');
    jsonResponse(res, page);
  });

  /** GET /api/shared/children/:childId/about — profissional com compartilhamento ativo. */
  sharedView(deps: ProfessionalAccessDeps) {
    return asyncHandler(async (req: Request, res: Response) => {
      const { childId } = req.params;
      assertValidId(childId, 'child ID');
      if (!req.userId) throw new NotFoundError('Criança', childId);
      const profIds = await deps.myProfessionalIds(req.userId);
      if (profIds.length === 0 || !(await deps.hasAnyAccess(childId, profIds))) {
        throw new NotFoundError('Criança', childId);
      }
      const page = await this.service.getForProfessional(childId);
      await deps.logRead(req.userId, childId, profIds);
      jsonResponse(res, page);
    });
  }
}
