/**
 * Integration tests for SearchService.
 *
 * Tests exercise the service against a mock pg Pool — no real database
 * connection required.
 *
 * Covers:
 *  1.  search() executes a single CTE query (pool-safe under DB_POOL_MAX=2)
 *  2.  search() scopes the query to the given userId and optional childId
 *  3.  search() returns children, logs, and documents shaped per their result types
 *  4.  search() sends a %pattern% built from the query to the underlying query
 *  5.  search() escapes %, _, and \ in the query before building the LIKE pattern
 *  6.  a notes value longer than the snippet limit is truncated with an ellipsis
 *  7.  a notes value at or under the snippet limit is returned unmodified
 *  8.  logs matching structured `data` with null notes produce a safe readable snippet
 *  9.  an empty logs result doesn't affect children/documents
 *  10. careTeamChildIds and restrictedToChildId scoping behave correctly
 */

import { Pool } from 'pg';
import { SearchService } from 'application/services/SearchService';
import { runWithScope } from 'infrastructure/database/requestScope';

const USER_ID = 'user-001';

interface MockPoolConfig {
  children?: Record<string, unknown>[];
  logs?: Record<string, unknown>[];
  documents?: Record<string, unknown>[];
}

function makePool(config: MockPoolConfig = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const mockQuery = jest.fn().mockImplementation((sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    if (sql.includes('matched_children') && sql.includes('matched_logs') && sql.includes('matched_documents')) {
      return Promise.resolve({
        rows: [
          {
            children: config.children ?? [],
            logs: config.logs ?? [],
            documents: config.documents ?? [],
          },
        ],
        rowCount: 1,
      });
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const pool = { query: mockQuery } as unknown as Pool;
  return { pool, calls };
}

describe('SearchService', () => {
  test('collapses all categories into a single CTE query scoped to userId', async () => {
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await service.search(USER_ID, 'febre');

    expect(calls).toHaveLength(1);
    expect(calls[0].params[0]).toBe(USER_ID);
    expect(calls[0].params[2]).toBe(8);
    expect(calls[0].params[3]).toBeNull();
  });

  test('passes optional childId filter into the query', async () => {
    const childId = '018f4e8a-0000-7000-8000-aaaaaaaaaaaa';
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await service.search(USER_ID, 'febre', childId);

    expect(calls).toHaveLength(1);
    expect(calls[0].params[3]).toBe(childId);
  });

  test('searches indexed daily_logs.data text fields instead of casting raw JSON keys', async () => {
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await service.search(USER_ID, 'barulho');

    const { sql } = calls[0];
    expect(sql).not.toContain('data::text');
    expect(sql).toContain("dl.data->>'antecedent'");
    expect(sql).toContain("dl.data->>'behavior'");
    expect(sql).toContain("dl.data->>'consequence'");
    expect(sql).toContain("dl.data->>'location'");
    expect(sql).toContain("dl.data->>'meal'");
  });

  test('returns children, logs, and documents shaped per their result types (Date or ISO string)', async () => {
    const occurredAt = new Date('2026-06-01T12:00:00.000Z');
    const createdAt = '2026-05-15T09:00:00.000Z';
    const { pool } = makePool({
      children: [{ id: 'child-1', name: 'Ana Febre' }],
      logs: [{ id: 'log-1', child_id: 'child-1', child_name: 'Ana', log_type: 'mood', occurred_at: occurredAt, notes: 'Febre alta à noite' }],
      documents: [{ id: 'doc-1', child_id: 'child-1', child_name: 'Ana', title: 'Exame de febre', created_at: createdAt }],
    });
    const service = new SearchService(pool);

    const result = await service.search(USER_ID, 'febre');

    expect(result.children).toEqual([{ id: 'child-1', name: 'Ana Febre' }]);
    expect(result.logs).toEqual([
      { id: 'log-1', childId: 'child-1', childName: 'Ana', logType: 'mood', occurredAt: occurredAt.toISOString(), notesSnippet: 'Febre alta à noite' },
    ]);
    expect(result.documents).toEqual([
      { id: 'doc-1', childId: 'child-1', childName: 'Ana', title: 'Exame de febre', createdAt },
    ]);
  });

  test('builds a readable snippet from structured data when notes is null', async () => {
    const { pool } = makePool({
      logs: [
        {
          id: 'log-1',
          child_id: 'child-1',
          child_name: 'Ana',
          log_type: 'abc',
          occurred_at: '2026-06-01T12:00:00.000Z',
          notes: null,
          data: { antecedent: 'Barulho alto', behavior: 'Tampou os ouvidos', consequence: 'Saiu da sala' },
        },
        {
          id: 'log-2',
          child_id: 'child-1',
          child_name: 'Ana',
          log_type: 'sleep',
          occurred_at: '2026-06-01T10:00:00.000Z',
          notes: null,
          data: {},
        },
      ],
    });
    const service = new SearchService(pool);

    const result = await service.search(USER_ID, 'barulho');

    expect(result.logs[0].notesSnippet).toBe('Barulho alto · Tampou os ouvidos · Saiu da sala');
    expect(result.logs[1].notesSnippet).toBe('');
  });

  test('sends a %pattern% built from the query to the underlying query', async () => {
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await service.search(USER_ID, 'febre');

    expect(calls[0].params[1]).toBe('%febre%');
  });

  test('escapes %, _, and \\ in the query before building the LIKE pattern', async () => {
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await service.search(USER_ID, '50%_a\\b');

    expect(calls[0].params[1]).toBe('%50\\%\\_a\\\\b%');
  });

  test('truncates a notes value longer than the snippet limit with an ellipsis', async () => {
    const longNotes = 'x'.repeat(200);
    const { pool } = makePool({
      logs: [{ id: 'log-1', child_id: 'child-1', child_name: 'Ana', log_type: 'mood', occurred_at: new Date(), notes: longNotes }],
    });
    const service = new SearchService(pool);

    const result = await service.search(USER_ID, 'x');

    expect(result.logs[0].notesSnippet.length).toBeLessThan(longNotes.length);
    expect(result.logs[0].notesSnippet.endsWith('…')).toBe(true);
  });

  test('returns a notes value at or under the snippet limit unmodified', async () => {
    const shortNotes = 'Febre alta à noite';
    const { pool } = makePool({
      logs: [{ id: 'log-1', child_id: 'child-1', child_name: 'Ana', log_type: 'mood', occurred_at: new Date(), notes: shortNotes }],
    });
    const service = new SearchService(pool);

    const result = await service.search(USER_ID, 'febre');

    expect(result.logs[0].notesSnippet).toBe(shortNotes);
  });

  test('an empty logs result does not affect children/documents results', async () => {
    const { pool } = makePool({
      children: [{ id: 'child-1', name: 'Ana' }],
      logs: [],
      documents: [{ id: 'doc-1', child_id: 'child-1', child_name: 'Ana', title: 'Ana laudo', created_at: new Date() }],
    });
    const service = new SearchService(pool);

    const result = await service.search(USER_ID, 'ana');

    expect(result.children).toHaveLength(1);
    expect(result.logs).toHaveLength(0);
    expect(result.documents).toHaveLength(1);
  });

  test('includes careTeamChildIds in scope across all three CTEs when present without delegation', async () => {
    const grantedIds = ['018f4e8a-0000-7000-8000-bbbbbbbbbbbb'];
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await runWithScope({ careTeamChildIds: grantedIds }, () => service.search(USER_ID, 'ana'));

    expect(calls).toHaveLength(1);
    const { sql, params } = calls[0];
    expect(sql.match(/ANY\(\$5::uuid\[\]\)/g)).toHaveLength(3);
    expect(params[4]).toEqual(grantedIds);
  });

  test('ignores careTeamChildIds when restrictedToChildId delegation is active', async () => {
    const { pool, calls } = makePool();
    const service = new SearchService(pool);

    await runWithScope(
      { restrictedToChildId: 'child-delegated', careTeamChildIds: ['child-other'] },
      () => service.search(USER_ID, 'ana', 'child-delegated'),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].sql).not.toContain('ANY($5::uuid[])');
    expect(calls[0].params).toHaveLength(4);
  });
});
