import { Request, Response } from 'express';
import { ChildService } from '../../../application/services/ChildService';
import { ChildProfileService } from '../../../application/services/ChildProfileService';
import { AccountErasureService } from '../../../application/services/AccountErasureService';
import { createChildSchema, updateChildSchema, profileQuerySchema, timelineQuerySchema } from '../validations/childValidation';
import {
  NotFoundError,
  ConflictError,
} from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { assertDelegatedChildMatches, assertValidId, requireOwnUserId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export class ChildController {
  constructor(
    private readonly service: ChildService,
    private readonly profileService: ChildProfileService,
    private readonly erasureService: AccountErasureService,
  ) {}

  list = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    logger.info(`[child.list] userId=${userId}`);
    const children = await this.service.list(userId);
    // Sob delegação `userId` é o do dono, então esta lista traria TODAS as
    // crianças dele — inclusive as que o cuidador não pode ver, entregando os
    // ids delas de bandeja. A lista não tem filtro por criança para o
    // middleware preencher, então o recorte é aqui.
    const visible = req.delegatedChildId
      ? children.filter((c) => c.getId() === req.delegatedChildId)
      : children;
    jsonResponse(res, visible.map(c => c.toJSON()));
  });

  get = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { id } = req.params;
    assertValidId(id);
    assertDelegatedChildMatches(req, id);
    logger.info(`[child.get] userId=${userId} id=${id}`);
    const child = await this.service.get(id, userId);
    if (!child) throw new NotFoundError('Criança', id);
    jsonResponse(res, child.toJSON());
  });

  create = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireOwnUserId(req);
    const body = createChildSchema.parse(req.body);
    // Sem o nome: o printf do winston emite apenas a `message`, então isso
    // colocava o nome de uma criança nos arquivos de log e no stdout, que num
    // PaaS vai para um agregador de terceiros com retenção própria. Todos os
    // outros controllers registram só UUIDs.
    logger.info(`[child.create] userId=${userId}`);
    const child = await this.service.create(userId, body);
    jsonResponse(res, child.toJSON(), 201);
  });

  update = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireOwnUserId(req);
    const { id } = req.params;
    assertValidId(id);
    assertDelegatedChildMatches(req, id);
    const body = updateChildSchema.parse(req.body);
    logger.info(`[child.update] userId=${userId} id=${id}`);
    const child = await this.service.update(id, userId, body);
    if (!child) throw new NotFoundError('Criança', id);
    jsonResponse(res, child.toJSON());
  });

  delete = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireOwnUserId(req);
    const { id } = req.params;
    assertValidId(id);
    assertDelegatedChildMatches(req, id);
    logger.info(`[child.delete] userId=${userId} id=${id}`);
    // Collect S3 keys before deleting — the rows they point at cascade
    // away with the child, and there's no getting them back after.
    const storageKeys = await this.erasureService.collectChildStorageKeys(userId, id);
    const deleted = await this.service.delete(id, userId);
    if (deleted === false) {
      // repo returns false when child has assessments
      const child = await this.service.get(id, userId);
      if (!child) throw new NotFoundError('Criança', id);
      throw new ConflictError(
        'Não é possível excluir esta criança pois ela possui avaliações associadas.',
        'Child'
      );
    }
    await this.erasureService.deleteStorageKeys(storageKeys);
    res.status(204).send();
  });

  getProfile = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    const { periodDays } = profileQuerySchema.parse(req.query);
    logger.info(`[child.getProfile] userId=${userId} childId=${childId} periodDays=${periodDays}`);
    const profile = await this.profileService.getProfile(childId, userId, periodDays);
    jsonResponse(res, profile);
  });

  getTimeline = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { childId } = req.params;
    assertValidId(childId);
    const { page, limit, from, to } = timelineQuerySchema.parse(req.query);
    logger.info(`[child.getTimeline] userId=${userId} childId=${childId} page=${page} limit=${limit}`);
    const result = await this.profileService.getTimeline(childId, userId, page, limit, from, to);
    jsonResponse(res, result.data, 200, {
      total: result.total,
      page: result.page,
      limit: result.limit,
    });
  });
}
