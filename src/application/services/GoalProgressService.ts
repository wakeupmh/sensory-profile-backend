import { v7 as uuidv7 } from 'uuid';
import { GoalProgressEntry } from '../../domain/entities/GoalProgressEntry';
import { GoalStatus } from '../../domain/entities/Goal';
import { GoalProgressEntryRepository } from '../../domain/repositories/GoalProgressEntryRepository';
import { GoalRepository } from '../../domain/repositories/GoalRepository';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import { currentScope } from '../../infrastructure/database/requestScope';

export interface CreateGoalProgressPayload {
  recordedAt: Date;
  value?: number | null;
  statusSnapshot?: GoalStatus | null;
  notes?: string | null;
  therapySessionId?: string | null;
}

export interface GoalProgressSummary {
  goalId: string;
  baselineValue: number | null;
  targetValue: number | null;
  latestValue: number | null;
  latestRecordedAt: Date | null;
  entryCount: number;
  deltaFromBaseline: number | null;
}

/**
 * Progress entries are a sub-resource of goals: every operation first
 * verifies the parent goal belongs to the caller (mirrors how AssessmentService
 * validates ownership of related entities before touching child records).
 */
export class GoalProgressService {
  constructor(
    private readonly progressRepo: GoalProgressEntryRepository,
    private readonly goalRepo: GoalRepository,
  ) {}

  /**
   * Devolve a meta (já filtrada pelo escopo de quem pede: dono ou concessão do
   * care team) e o `user_id` do DONO dela. Os lançamentos são do dono, então
   * todas as consultas abaixo usam o dono — e não quem pediu, que para um
   * membro do care team não é dono de nada disto.
   */
  private async assertGoalOwnership(goalId: string, userId: string) {
    const goal = await this.goalRepo.findById(goalId, userId);
    if (!goal) throw new NotFoundError('Meta', goalId);
    return { goal, ownerId: goal.getUserId() };
  }

  async list(goalId: string, userId: string): Promise<GoalProgressEntry[]> {
    const { ownerId } = await this.assertGoalOwnership(goalId, userId);
    return this.progressRepo.findAllByGoal(goalId, ownerId);
  }

  async create(goalId: string, payload: CreateGoalProgressPayload, userId: string): Promise<GoalProgressEntry> {
    const { ownerId } = await this.assertGoalOwnership(goalId, userId);
    // Não passa por BaseDomainService, então a mesma derivação de autoria
    // (ver BaseDomainService.create) é repetida aqui: `user_id` é o DONO da
    // meta; `author_user_id` só é gravado quando quem age é outra pessoa, e
    // vem depois do `...payload` para não poder ser forjada pelo corpo.
    const { actingUserId } = currentScope();
    const authorUserId = actingUserId && actingUserId !== ownerId ? actingUserId : undefined;
    return this.progressRepo.save({
      id: uuidv7(),
      userId: ownerId,
      goalId,
      ...payload,
      authorUserId,
    });
  }

  async remove(goalId: string, entryId: string, userId: string): Promise<void> {
    const { ownerId } = await this.assertGoalOwnership(goalId, userId);
    // O lançamento não tem `child_id`: só a meta da URL passa pelo escopo de
    // criança, então ele precisa ser dessa meta.
    const entry = await this.progressRepo.findById(entryId, ownerId);
    if (entry?.getGoalId() !== goalId || !(await this.progressRepo.delete(entryId, ownerId))) {
      throw new NotFoundError('Registro de progresso', entryId);
    }
  }

  async getSummary(goalId: string, userId: string): Promise<GoalProgressSummary> {
    const { goal, ownerId } = await this.assertGoalOwnership(goalId, userId);
    const entries = await this.progressRepo.findAllByGoal(goalId, ownerId);
    const latest = entries[0] ?? null; // findAllByGoal orders recorded_at DESC

    const baselineValue = goal.getBaselineValue();
    const latestValue = latest?.getValue() ?? null;

    return {
      goalId,
      baselineValue,
      targetValue: goal.getTargetValue(),
      latestValue,
      latestRecordedAt: latest?.getRecordedAt() ?? null,
      entryCount: entries.length,
      deltaFromBaseline:
        baselineValue != null && latestValue != null ? Math.round((latestValue - baselineValue) * 100) / 100 : null,
    };
  }
}
