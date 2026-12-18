import { v7 as uuidv7 } from 'uuid';
import pool from '../../infrastructure/database/connection';
import { currentScope } from '../../infrastructure/database/requestScope';
import { AiSummary } from '../../domain/entities/AiSummary';
import { AiSummaryRepository, AiSummaryListResult } from '../../domain/repositories/AiSummaryRepository';
import { AISummaryService } from './AISummaryService';
import { resolveChildOwner } from './childAccess';

/**
 * Wraps AISummaryService.generateSummary with persistence, so the care team
 * can compare quarter-over-quarter instead of the text being thrown away
 * after each request (which is what the original /ai-summary endpoint did).
 *
 * O resumo pertence ao DONO da criança (`user_id = ownerId`), igual a todo
 * dado clínico. Quem gerou fica em `author_user_id`. A concessão é checada
 * antes de gerar e antes de listar: um membro revogado não gera nem lê.
 */
export class AiSummaryHistoryService {
  constructor(
    private readonly repo: AiSummaryRepository,
    private readonly aiService: AISummaryService,
  ) {}

  async generateAndSave(
    userId: string,
    childId: string,
    periodDays: number,
    options?: { forceRefresh?: boolean },
  ): Promise<AiSummary> {
    const ownerId = await resolveChildOwner(pool, childId, userId);
    const { actingUserId } = currentScope();
    const authorUserId = actingUserId && actingUserId !== ownerId ? actingUserId : undefined;

    const { content, periodFrom, periodTo } = await this.aiService.generateSummaryWithMeta(
      userId,
      childId,
      periodDays,
      options,
    );

    return this.repo.save({
      id: uuidv7(),
      userId: ownerId,
      authorUserId,
      childId,
      periodFrom,
      periodTo,
      modelId: this.aiService.getModelId(),
      content,
    });
  }

  async list(childId: string, userId: string, page: number, limit: number): Promise<AiSummaryListResult> {
    const ownerId = await resolveChildOwner(pool, childId, userId);
    return this.repo.findAllByChild(childId, ownerId, page, limit);
  }
}
