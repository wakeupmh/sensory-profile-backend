import { randomUUID } from 'crypto';
import { v7 as uuidv7 } from 'uuid';
import { Pool } from 'pg';
import { ReportShare } from '../../domain/entities/ReportShare';
import { ReportShareRepository } from '../../domain/repositories/ReportShareRepository';
import { ConsolidatedReportService, ConsolidatedSummary } from './ConsolidatedReportService';
import { NotFoundError, GoneError } from '../../infrastructure/utils/errors/CustomErrors';
import { assertChildOwned } from './childAccess';

export class ReportShareService {
  constructor(
    private readonly repo: ReportShareRepository,
    private readonly consolidatedService: ConsolidatedReportService,
    private readonly pool: Pool,
  ) {}

  async createShare(userId: string, childId: string, expiresInDays: number, periodDays: number = 90): Promise<ReportShare> {
    // Cheap ownership check (avoid running full consolidated summary)
    await assertChildOwned(this.pool, childId, userId);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000);

    const share = new ReportShare({
      id: uuidv7(),
      userId,
      childId,
      token: randomUUID(),
      periodDays,
      expiresAt,
      createdAt: now,
    });

    await this.repo.create(share);
    return share;
  }

  listShares(userId: string, childId: string): Promise<ReportShare[]> {
    return this.repo.findByUserAndChild(userId, childId);
  }

  /**
   * Um compartilhamento do próprio dono, com o token. Existe para a tela poder
   * montar o link sem que a listagem inteira carregue os tokens.
   */
  async getOwnShare(id: string, userId: string): Promise<ReportShare> {
    const share = await this.repo.findById(id, userId);
    if (!share) throw new NotFoundError('Compartilhamento não encontrado', id);
    return share;
  }

  deleteShare(id: string, userId: string): Promise<void> {
    return this.repo.deleteById(id, userId);
  }

  async getSharedSummary(token: string): Promise<ConsolidatedSummary> {
    return (await this.openSharedSummary(token)).summary;
  }

  /** Mesmo que `getSharedSummary`, mais o id do compartilhamento e a criança, para a trilha de acesso. */
  async openSharedSummary(
    token: string,
  ): Promise<{ summary: ConsolidatedSummary; shareId: string; childId: string }> {
    const share = await this.repo.findByToken(token);
    if (!share) throw new NotFoundError('Relatório não encontrado');
    if (share.getExpiresAt() < new Date()) throw new GoneError('Link expirado');
    const summary = await this.consolidatedService.getSummary(share.getUserId(), share.getChildId(), share.getPeriodDays());
    return { summary, shareId: share.getId(), childId: share.getChildId() };
  }
}
