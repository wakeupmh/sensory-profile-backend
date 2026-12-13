import { Request, Response } from 'express';
import { ProfessionalService } from '../../../application/services/ProfessionalService';
import { ChildShareRepository } from '../../../domain/repositories/ChildShareRepository';
import { SharedChildDataService } from '../../../application/services/SharedChildDataService';
import { AppointmentPrepService } from '../../../application/services/AppointmentPrepService';
import { AccessLogService } from '../../../application/services/AccessLogService';
import { ChildShareScope } from '../../../domain/entities/ChildShare';
import { NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';
import { buildDashboard } from '../../../domain/services/professionalDashboard';
import logger from '../../../infrastructure/utils/logger';

/**
 * Read-only endpoints for professionals viewing children shared with them at
 * the whole-child level (child_shares), as opposed to the per-resource
 * anamnese/assessment shares served by SharedAccessController. A 404 is
 * returned whenever the required scope is missing, hiding whether the child
 * exists at all. Every successful read is recorded to access_logs for the
 * owner's audit trail.
 */
export class SharedChildController {
  constructor(
    private readonly professionalService: ProfessionalService,
    private readonly childShareRepo: ChildShareRepository,
    private readonly dataService: SharedChildDataService,
    private readonly accessLogService: AccessLogService,
    private readonly appointmentPrepService?: Pick<AppointmentPrepService, 'getPrepForSharedProfessional'>,
  ) {}

  private async myProfessionalIds(userId: string): Promise<string[]> {
    const identities = await this.professionalService.listMyProfessionalIdentities(userId);
    return identities.map((p) => p.id);
  }

  private async assertScope(childId: string, profIds: string[], scope: ChildShareScope): Promise<void> {
    const ok = await this.childShareRepo.hasScope(childId, profIds, scope);
    if (!ok) throw new NotFoundError('Criança', childId);
  }

  private async logRead(userId: string, childId: string, profIds: string[], resourceType: string): Promise<void> {
    const professionalId = await this.childShareRepo.resolveAccessProfessionalId(childId, profIds);
    await this.accessLogService.record({
      actorUserId: userId,
      professionalId,
      childId,
      resourceType,
      action: 'read',
    });
  }

  listSharedChildren = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    if (profIds.length === 0) {
      jsonResponse(res, [], 200, { count: 0 });
      return;
    }

    const access = await this.childShareRepo.listForProfessionalIds(profIds);
    const summaries = await this.dataService.getChildrenSummaries(access.map((a) => a.childId));

    const data = access
      .map((a) => {
        const summary = summaries.get(a.childId);
        if (!summary) return null;
        return { id: a.childId, name: summary.name, birthDate: summary.birthDate, scopes: a.scopes };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    jsonResponse(res, data, 200, { count: data.length });
  });

  /** Multi-patient dashboard: one batched query for every actively shared child. */
  getDashboard = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    if (profIds.length === 0) {
      jsonResponse(res, [], 200, { count: 0 });
      return;
    }
    const data = buildDashboard(await this.dataService.getDashboard(profIds, userId));
    jsonResponse(res, data, 200, { count: data.length });
  });

  /** Records that the professional opened this child (any active share suffices). */
  markSeen = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    const ok = await this.childShareRepo.hasAnyAccess(childId, profIds);
    if (!ok) throw new NotFoundError('Criança', childId);
    await this.dataService.markViewed(userId, childId);
    res.status(204).end();
  });

  getAssessments = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'assessments');
    logger.info(`[sharedChild.assessments] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getAssessments(childId);
    await this.logRead(userId, childId, profIds, 'child_assessments');
    jsonResponse(res, data);
  });

  getDailyLogs = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'daily_logs');
    logger.info(`[sharedChild.dailyLogs] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getDailyLogs(childId);
    await this.logRead(userId, childId, profIds, 'child_daily_logs');
    jsonResponse(res, data);
  });

  getTherapy = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'therapy');
    logger.info(`[sharedChild.therapy] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getTherapy(childId);
    await this.logRead(userId, childId, profIds, 'child_therapy');
    jsonResponse(res, data);
  });

  getMedical = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'medical');
    logger.info(`[sharedChild.medical] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getMedical(childId);
    await this.logRead(userId, childId, profIds, 'child_medical');
    jsonResponse(res, data);
  });

  getDevelopment = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'development');
    logger.info(`[sharedChild.development] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getDevelopment(childId);
    await this.logRead(userId, childId, profIds, 'child_development');
    jsonResponse(res, data);
  });

  /**
   * Preparo de uma consulta, para o profissional com o escopo `medical`. Os
   * outros blocos do resumo só aparecem se o share também os concede.
   */
  getAppointmentPrep = asyncHandler(async (req: Request, res: Response) => {
    const { childId, appointmentId } = req.params;
    assertValidId(childId, 'child ID');
    assertValidId(appointmentId, 'appointment ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'medical');
    if (!this.appointmentPrepService) throw new NotFoundError('Consulta médica', appointmentId);
    const has = (scope: ChildShareScope) => this.childShareRepo.hasScope(childId, profIds, scope);
    const [logs, therapy, development, assessments] = await Promise.all([
      has('daily_logs'),
      has('therapy'),
      has('development'),
      has('assessments'),
    ]);
    logger.info(`[sharedChild.appointmentPrep] childId=${childId} reader=${userId}`);
    const data = await this.appointmentPrepService.getPrepForSharedProfessional(childId, appointmentId, {
      logs,
      therapy,
      goals: therapy || development,
      medical: true,
      assessments,
    });
    await this.logRead(userId, childId, profIds, 'child_appointment_prep');
    jsonResponse(res, data);
  });

  getGoals = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = req.params;
    assertValidId(childId, 'child ID');
    const userId = requireUserId(req);
    const profIds = await this.myProfessionalIds(userId);
    await this.assertScope(childId, profIds, 'goals');
    logger.info(`[sharedChild.goals] childId=${childId} reader=${userId}`);
    const data = await this.dataService.getGoals(childId);
    await this.logRead(userId, childId, profIds, 'child_goals');
    jsonResponse(res, data, 200, { count: data.length });
  });
}
