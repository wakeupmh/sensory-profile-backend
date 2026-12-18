import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { AISummaryService } from '../../../application/services/AISummaryService';
import type { ConsolidatedReportService, ConsolidatedSummary } from '../../../application/services/ConsolidatedReportService';
import { AiResponseCache, hashAiContext } from '../AiResponseCache';
import {
  consultationBriefSchema,
  generateAISummarySchema,
} from '../../../interfaces/http/validations/consolidatedReportValidation';

const USER_ID = 'user-1';
const CHILD_ID = '11111111-1111-4111-8111-111111111111';

function makeSummary(totalLogs = 5): ConsolidatedSummary {
  return {
    child: { id: CHILD_ID, name: 'Ana', birthDate: '2020-01-01', notes: null },
    generatedAt: '2026-12-18T12:00:00.000Z',
    period: { from: '2026-09-19T03:00:00.000Z', to: '2026-12-18T12:00:00.000Z' },
    assessments: { recent: [], count: 0 },
    logs: { byType: { mood: totalLogs }, totalCount: totalLogs },
    therapy: { activeTherapists: [], recentSessions: [], sessionCount: 0, byType: {} },
    medical: { activeMedications: [], comorbidities: [], recentAppointments: [] },
    development: { milestoneStats: { achieved: 1, inProgress: 2, notYet: 0, regressed: 0 }, recentCommunicationLogs: [] },
    education: { plans: [], recentComms: [] },
  };
}

function makeInMemoryCachePool() {
  const store = new Map<string, { contextHash: string; responseJson: unknown }>();
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT response_json')) {
      const [childId, kind, periodDays, contextHash] = params as [string, string, number, string];
      const entry = store.get(`${childId}:${kind}:${periodDays}`);
      if (entry && entry.contextHash === contextHash) {
        return { rows: [{ response_json: entry.responseJson }] };
      }
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO ai_response_cache')) {
      const [childId, kind, periodDays, contextHash, responseJson] = params as [string, string, number, string, string];
      store.set(`${childId}:${kind}:${periodDays}`, {
        contextHash,
        responseJson: JSON.parse(responseJson),
      });
      return { rows: [] };
    }
    return { rows: [] };
  });
  return { query, store };
}

describe('AiResponseCache + AISummaryService', () => {
  it('caches generateSummaryWithMeta on miss, serves hit without Bedrock, and bypasses on forceRefresh', async () => {
    const mockPool = makeInMemoryCachePool();
    const cache = new AiResponseCache(mockPool);
    const getSummary = jest.fn().mockResolvedValue(makeSummary(5));
    const bedrockSend = jest.fn().mockResolvedValue({
      output: { message: { content: [{ text: 'Resumo gerado pela IA' }] } },
      stopReason: 'end_turn',
    });

    const service = new AISummaryService(
      { getSummary } as unknown as ConsolidatedReportService,
      { send: bedrockSend } as unknown as BedrockRuntimeClient,
      cache,
    );

    const first = await service.generateSummaryWithMeta(USER_ID, CHILD_ID, 90);
    expect(first.content).toBe('Resumo gerado pela IA');
    expect(first.cached).toBe(false);
    expect(bedrockSend).toHaveBeenCalledTimes(1);

    const second = await service.generateSummaryWithMeta(USER_ID, CHILD_ID, 90);
    expect(second.content).toBe('Resumo gerado pela IA');
    expect(second.cached).toBe(true);
    expect(bedrockSend).toHaveBeenCalledTimes(1);

    const refreshed = await service.generateSummaryWithMeta(USER_ID, CHILD_ID, 90, { forceRefresh: true });
    expect(refreshed.content).toBe('Resumo gerado pela IA');
    expect(refreshed.cached).toBe(false);
    expect(bedrockSend).toHaveBeenCalledTimes(2);
  });

  it('invalidates cached summary automatically when underlying report data changes', async () => {
    const mockPool = makeInMemoryCachePool();
    const cache = new AiResponseCache(mockPool);
    const getSummary = jest.fn()
      .mockResolvedValueOnce(makeSummary(5))
      .mockResolvedValueOnce(makeSummary(6));
    const bedrockSend = jest.fn()
      .mockResolvedValueOnce({
        output: { message: { content: [{ text: 'Versao 1' }] } },
        stopReason: 'end_turn',
      })
      .mockResolvedValueOnce({
        output: { message: { content: [{ text: 'Versao 2' }] } },
        stopReason: 'end_turn',
      });

    const service = new AISummaryService(
      { getSummary } as unknown as ConsolidatedReportService,
      { send: bedrockSend } as unknown as BedrockRuntimeClient,
      cache,
    );

    const first = await service.generateSummaryWithMeta(USER_ID, CHILD_ID, 90);
    const second = await service.generateSummaryWithMeta(USER_ID, CHILD_ID, 90);

    expect(first.content).toBe('Versao 1');
    expect(second.content).toBe('Versao 2');
    expect(second.cached).toBe(false);
    expect(bedrockSend).toHaveBeenCalledTimes(2);
  });

  it('caches consultation brief and skips Bedrock on cache hit', async () => {
    const mockPool = makeInMemoryCachePool();
    const cache = new AiResponseCache(mockPool);
    const getSummary = jest.fn().mockResolvedValue(makeSummary(5));
    const payload = {
      whatChanged: '- Dormiu melhor',
      currentTreatments: '- TO semanal',
      suggestedQuestions: ['Manter a rotina atual?'],
    };
    const bedrockSend = jest.fn().mockResolvedValue({
      output: { message: { content: [{ text: JSON.stringify(payload) }] } },
      stopReason: 'end_turn',
    });

    const service = new AISummaryService(
      { getSummary } as unknown as ConsolidatedReportService,
      { send: bedrockSend } as unknown as BedrockRuntimeClient,
      cache,
    );

    const first = await service.generateConsultationBrief(USER_ID, CHILD_ID, 60);
    const second = await service.generateConsultationBrief(USER_ID, CHILD_ID, 60);

    expect(first).toEqual(payload);
    expect(second).toEqual(payload);
    expect(bedrockSend).toHaveBeenCalledTimes(1);
  });

  it('fails open when Postgres cache reads or writes throw', async () => {
    const failingPool = { query: jest.fn().mockRejectedValue(new Error('db offline')) };
    const cache = new AiResponseCache(failingPool);

    await expect(cache.get(CHILD_ID, 'summary', 90, 'hash')).resolves.toBeNull();
    await expect(cache.set(CHILD_ID, 'summary', 90, 'hash', { content: 'ok' })).resolves.toBeUndefined();
  });

  it('produces distinct SHA-256 hashes for different models or contexts', () => {
    expect(hashAiContext('model-a', 'ctx')).not.toBe(hashAiContext('model-b', 'ctx'));
    expect(hashAiContext('model-a', 'ctx-1')).not.toBe(hashAiContext('model-a', 'ctx-2'));
    expect(hashAiContext('model-a', 'ctx')).toMatch(/^[a-f0-9]{64}$/);
  });

  it('accepts optional forceRefresh flag in consolidated report AI schemas', () => {
    expect(generateAISummarySchema.parse({ childId: CHILD_ID, forceRefresh: true }).forceRefresh).toBe(true);
    expect(consultationBriefSchema.parse({ childId: CHILD_ID, forceRefresh: false }).forceRefresh).toBe(false);
    expect(generateAISummarySchema.parse({ childId: CHILD_ID }).forceRefresh).toBeUndefined();
  });
});
