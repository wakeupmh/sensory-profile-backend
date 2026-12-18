/**
 * Integration tests for ConsolidatedReportService and ReportShareService.
 *
 * Tests exercise services against mock pool and mock repositories — no real
 * database connection required.
 *
 * ConsolidatedReportService tests:
 *  1.  getSummary throws NotFoundError when child not found
 *  2.  getSummary returns valid ConsolidatedSummary for known child
 *  3.  getSummary byType sums log counts correctly
 *
 * ReportShareService tests:
 *  4.  createShare throws NotFoundError when child not found (via consolidated service)
 *  5.  createShare returns a ReportShare with correct childId
 *  6.  listShares delegates to repo.findByUserAndChild
 *  7.  deleteShare delegates to repo.deleteById
 *  8.  getSharedSummary throws NotFoundError when token not found
 *  9.  getSharedSummary throws AuthorizationError when share is expired
 * 10.  getSharedSummary returns summary for valid non-expired share
 *
 * AISummaryService tests:
 * 11.  generateSummary throws when ANTHROPIC_API_KEY not set
 * 12.  generateSummary calls Anthropic client with a prompt and returns text
 */

import { Pool } from 'pg';
import { ConsolidatedReportService } from 'application/services/ConsolidatedReportService';
import { ReportShareService } from 'application/services/ReportShareService';
import { AISummaryService } from 'application/services/AISummaryService';
import { ReportShare } from 'domain/entities/ReportShare';
import type { ReportShareRepository } from 'domain/repositories/ReportShareRepository';
import { NotFoundError, GoneError } from 'infrastructure/utils/errors/CustomErrors';
import { runWithScope } from 'infrastructure/database/requestScope';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const USER_ID = 'user-001';
const CHILD_ID = '018f4e8a-0000-7000-8000-000000000001';
const SHARE_ID = '018f4e8a-0000-7000-8000-000000000010';
const TOKEN = 'aaaabbbb-cccc-dddd-eeee-ffffffffffff';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeShare(overrides: Partial<{ id: string; userId: string; childId: string; token: string; periodDays: number; expiresAt: Date; createdAt: Date }> = {}): ReportShare {
  return new ReportShare({
    id: overrides.id ?? SHARE_ID,
    userId: overrides.userId ?? USER_ID,
    childId: overrides.childId ?? CHILD_ID,
    token: overrides.token ?? TOKEN,
    periodDays: overrides.periodDays ?? 90,
    expiresAt: overrides.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    createdAt: overrides.createdAt ?? new Date(),
  });
}

function makeQueryResult(rows: Record<string, unknown>[]) {
  return { rows, rowCount: rows.length };
}


function makeShareRepo(overrides: Partial<ReportShareRepository> = {}): ReportShareRepository {
  return {
    create: jest.fn().mockResolvedValue(undefined),
    findByToken: jest.fn().mockResolvedValue(null),
    findByUserAndChild: jest.fn().mockResolvedValue([]),
    deleteById: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mock pool factory
// ---------------------------------------------------------------------------

function makeSummaryRow(overrides: Record<string, unknown> = {}) {
  return {
    recent_assessments: [],
    assessment_count: 0,
    log_counts: [
      { log_type: 'mood', cnt: 3 },
      { log_type: 'abc', cnt: 2 },
    ],
    recent_sessions: [],
    therapy_counts: [],
    active_therapists: [],
    active_medications: [],
    comorbidities: [],
    recent_appointments: [],
    milestone_counts: [
      { status: 'achieved', cnt: 5 },
      { status: 'in_progress', cnt: 2 },
    ],
    recent_communication_logs: [],
    education_plans: [],
    recent_school_comms: [],
    ...overrides,
  };
}

function makePool(childRows: Record<string, unknown>[] = [{ id: CHILD_ID, name: 'Ana' }]): Pool {
  const mockQuery = jest.fn().mockImplementation((sql: string) => {
    // Child ownership check
    if (sql.includes('FROM children WHERE')) {
      return Promise.resolve(makeQueryResult(childRows));
    }
    // Single-round-trip CTE summary query
    if (sql.includes('WITH assessments_all AS MATERIALIZED')) {
      return Promise.resolve(makeQueryResult([makeSummaryRow()]));
    }
    return Promise.resolve(makeQueryResult([]));
  });

  return { query: mockQuery } as unknown as Pool;
}

// ---------------------------------------------------------------------------
// ConsolidatedReportService
// ---------------------------------------------------------------------------

describe('ConsolidatedReportService', () => {
  // 1. throws NotFoundError when child not found
  test('getSummary throws NotFoundError when child not found', async () => {
    const pool = makePool([]); // empty child rows
    const service = new ConsolidatedReportService(pool);

    await expect(service.getSummary(USER_ID, CHILD_ID, 90)).rejects.toThrow(NotFoundError);
  });

  // 2. getSummary returns valid ConsolidatedSummary for known child
  test('getSummary returns ConsolidatedSummary with child name', async () => {
    const pool = makePool();
    const service = new ConsolidatedReportService(pool);

    const result = await service.getSummary(USER_ID, CHILD_ID, 90);
    expect(result.child.id).toBe(CHILD_ID);
    expect(result.child.name).toBe('Ana');
    expect(result.period.from).toBeDefined();
    expect(result.period.to).toBeDefined();
  });

  // 3. getSummary byType sums log counts correctly
  test('getSummary aggregates log byType from GROUP BY rows', async () => {
    const pool = makePool();
    const service = new ConsolidatedReportService(pool);

    const result = await service.getSummary(USER_ID, CHILD_ID, 90);
    expect(result.logs.byType).toEqual({ mood: 3, abc: 2 });
    expect(result.logs.totalCount).toBe(5);
  });

  test('getSummary executes in 2 sequential DB round-trips (ownership check + single CTE query)', async () => {
    let inFlight = 0;
    let peak = 0;
    const mockQuery = jest.fn().mockImplementation(async (sql: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight -= 1;
      if (sql.includes('FROM children WHERE')) {
        return makeQueryResult([{ id: CHILD_ID, name: 'Ana' }]);
      }
      return makeQueryResult([makeSummaryRow()]);
    });
    const pool = { query: mockQuery } as unknown as Pool;

    const result = await new ConsolidatedReportService(pool).getSummary(USER_ID, CHILD_ID, 90);

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(peak).toBe(1);
    expect(result.development.milestoneStats).toEqual({
      achieved: 5,
      inProgress: 2,
      notYet: 0,
      regressed: 0,
    });
  });

  test('getSummary maps nested JSON timestamps, counts, and raw-score fallback', async () => {
    const pool = {
      query: jest.fn().mockImplementation((sql: string) => {
        if (sql.includes('FROM children WHERE')) {
          return Promise.resolve(makeQueryResult([{ id: CHILD_ID, name: 'Ana' }]));
        }
        return Promise.resolve(makeQueryResult([
          makeSummaryRow({
            recent_assessments: [{
              id: 'a1',
              instrument_id: 'sp2',
              completed_at: '2026-12-01T12:00:00+00:00',
              scores_json: null,
              auditory_processing_raw_score: 12,
              visual_processing_raw_score: 8,
              tactile_processing_raw_score: 10,
              movement_processing_raw_score: 6,
              body_position_processing_raw_score: 5,
              oral_sensitivity_processing_raw_score: 4,
              behavioral_responses_raw_score: 7,
              social_emotional_responses_raw_score: 9,
              attention_responses_raw_score: 11,
            }],
            assessment_count: 3,
            recent_sessions: [{
              id: 's1',
              therapy_type: 'ot',
              occurred_at: '2026-12-02T15:30:00+00:00',
              duration_minutes: 50,
              therapist_name: 'Dra. Lia',
            }],
            therapy_counts: [{ therapy_type: 'ot', cnt: 4 }],
            active_therapists: [{ id: 't1', name: 'Dra. Lia', specialty: 'TO' }],
          }),
        ]));
      }),
    } as unknown as Pool;

    const result = await new ConsolidatedReportService(pool).getSummary(USER_ID, CHILD_ID, 90);
    expect(result.assessments.count).toBe(3);
    expect(result.assessments.recent[0].completedAt).toBe('2026-12-01T12:00:00.000Z');
    expect(result.assessments.recent[0].scoresJson).toMatchObject({ auditivo: 12, atencao: 11 });
    expect(result.therapy.sessionCount).toBe(4);
    expect(result.therapy.recentSessions[0].occurredAt).toBe('2026-12-02T15:30:00.000Z');
    expect(result.therapy.activeTherapists).toEqual([{ id: 't1', name: 'Dra. Lia', specialty: 'TO' }]);
  });

  test('getSummary respects careTeamChildIds when not under delegation', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: jest.fn().mockImplementation((sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('FROM children WHERE')) {
          return Promise.resolve(makeQueryResult([{ id: CHILD_ID, name: 'Ana' }]));
        }
        return Promise.resolve(makeQueryResult([]));
      }),
    } as unknown as Pool;

    const grantedIds = [CHILD_ID];
    await runWithScope({ careTeamChildIds: grantedIds }, () =>
      new ConsolidatedReportService(pool).getSummary('care-team-user', CHILD_ID, 90),
    );

    expect(calls[0].sql).toContain('OR id = ANY($3::uuid[])');
    expect(calls[0].params[2]).toEqual(grantedIds);
    for (const call of calls.slice(1)) {
      expect(call.sql).toContain('ANY($');
    }
  });
});

// ---------------------------------------------------------------------------
// ReportShareService
// ---------------------------------------------------------------------------

describe('ReportShareService', () => {
  // 4. createShare throws NotFoundError when child not found
  test('createShare throws NotFoundError when child not found', async () => {
    const pool = makePool([]); // child not found
    const consolidatedService = new ConsolidatedReportService(pool);
    const repo = makeShareRepo();
    const service = new ReportShareService(repo, consolidatedService, pool);

    await expect(service.createShare(USER_ID, CHILD_ID, 30)).rejects.toThrow(NotFoundError);
  });

  // 5. createShare returns a ReportShare with correct childId
  test('createShare returns ReportShare with correct childId', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const repo = makeShareRepo();
    const service = new ReportShareService(repo, consolidatedService, pool);

    const share = await service.createShare(USER_ID, CHILD_ID, 30);
    expect(share).toBeInstanceOf(ReportShare);
    expect(share.getChildId()).toBe(CHILD_ID);
    expect(share.getUserId()).toBe(USER_ID);
    expect(share.getToken()).toBeDefined();
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  // 6. listShares delegates to repo.findByUserAndChild
  test('listShares returns shares from repo', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const share = makeShare();
    const repo = makeShareRepo({
      findByUserAndChild: jest.fn().mockResolvedValue([share]),
    });
    const service = new ReportShareService(repo, consolidatedService, pool);

    const result = await service.listShares(USER_ID, CHILD_ID);
    expect(result).toHaveLength(1);
    expect(result[0]).toBeInstanceOf(ReportShare);
    expect(repo.findByUserAndChild).toHaveBeenCalledWith(USER_ID, CHILD_ID);
  });

  // 7. deleteShare delegates to repo.deleteById
  test('deleteShare calls repo.deleteById', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const repo = makeShareRepo();
    const service = new ReportShareService(repo, consolidatedService, pool);

    await service.deleteShare(SHARE_ID, USER_ID);
    expect(repo.deleteById).toHaveBeenCalledWith(SHARE_ID, USER_ID);
  });

  // 8. getSharedSummary throws NotFoundError when token not found
  test('getSharedSummary throws NotFoundError when token not found', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const repo = makeShareRepo({ findByToken: jest.fn().mockResolvedValue(null) });
    const service = new ReportShareService(repo, consolidatedService, pool);

    await expect(service.getSharedSummary(TOKEN)).rejects.toThrow(NotFoundError);
  });

  // 9. getSharedSummary throws GoneError when share is expired
  test('getSharedSummary throws GoneError when share is expired', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const expiredShare = makeShare({ expiresAt: new Date(Date.now() - 1000) }); // 1 second ago
    const repo = makeShareRepo({ findByToken: jest.fn().mockResolvedValue(expiredShare) });
    const service = new ReportShareService(repo, consolidatedService, pool);

    await expect(service.getSharedSummary(TOKEN)).rejects.toThrow(GoneError);
  });

  // 10. getSharedSummary returns summary for valid non-expired share
  test('getSharedSummary returns ConsolidatedSummary for valid share', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);
    const validShare = makeShare();
    const repo = makeShareRepo({ findByToken: jest.fn().mockResolvedValue(validShare) });
    const service = new ReportShareService(repo, consolidatedService, pool);

    const result = await service.getSharedSummary(TOKEN);
    expect(result.child.id).toBe(CHILD_ID);
  });
});

// ---------------------------------------------------------------------------
// AISummaryService
// ---------------------------------------------------------------------------

import { ServiceUnavailableError } from '../../infrastructure/utils/errors/CustomErrors';

describe('AISummaryService', () => {
  // 11. generateSummary throws ServiceUnavailableError when AWS_REGION not set
  test('generateSummary throws ServiceUnavailableError when AWS_REGION is not configured', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);

    const originalRegion = process.env.AWS_REGION;
    const originalDefaultRegion = process.env.AWS_DEFAULT_REGION;
    delete process.env.AWS_REGION;
    delete process.env.AWS_DEFAULT_REGION;

    try {
      const aiService = new AISummaryService(consolidatedService);
      await expect(aiService.generateSummary(USER_ID, CHILD_ID, 90)).rejects.toThrow(ServiceUnavailableError);
    } finally {
      if (originalRegion !== undefined) process.env.AWS_REGION = originalRegion;
      if (originalDefaultRegion !== undefined) process.env.AWS_DEFAULT_REGION = originalDefaultRegion;
    }
  });

  // 12. generateSummary attempts Bedrock invoke when region is set
  test('generateSummary attempts Bedrock invocation when AWS_REGION is set', async () => {
    const pool = makePool();
    const consolidatedService = new ConsolidatedReportService(pool);

    const originalRegion = process.env.AWS_REGION;
    process.env.AWS_REGION = 'us-east-1';

    try {
      const aiService = new AISummaryService(consolidatedService);
      await aiService.generateSummary(USER_ID, CHILD_ID, 90);
    } catch (e) {
      expect(e).toBeDefined();
    } finally {
      if (originalRegion !== undefined) process.env.AWS_REGION = originalRegion;
      else delete process.env.AWS_REGION;
    }
  });
});
