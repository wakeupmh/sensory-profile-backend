import pool from '../../database/connection';
import { PgDailyLogRepository } from '../PgDailyLogRepository';

jest.mock('../../database/connection', () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

const mockedQuery = pool.query as jest.Mock;

describe('PgDailyLogRepository.findAllByUser', () => {
  const repo = new PgDailyLogRepository();

  beforeEach(() => {
    mockedQuery.mockReset();
  });

  it('returns rows and total in a single query using COUNT(*) OVER()', async () => {
    const now = new Date('2026-12-10T10:00:00.000Z');
    mockedQuery.mockResolvedValueOnce({
      rows: [
        {
          id: 'log-1',
          child_id: 'child-1',
          log_type: 'mood',
          occurred_at: now,
          data: { level: 4 },
          notes: 'Calmo',
          created_at: now,
          __total_count: 42,
        },
      ],
    });

    const result = await repo.findAllByUser('user-1', { page: 1, limit: 20 });

    expect(mockedQuery).toHaveBeenCalledTimes(1);
    expect(mockedQuery.mock.calls[0][0]).toContain('COUNT(*) OVER()::int AS __total_count');
    expect(result.total).toBe(42);
    expect(result.data).toHaveLength(1);
    expect(result.data[0].id).toBe('log-1');
  });

  it('returns total 0 in a single query when page 1 is empty', async () => {
    mockedQuery.mockResolvedValueOnce({ rows: [] });

    const result = await repo.findAllByUser('user-1', { page: 1, limit: 20 });

    expect(mockedQuery).toHaveBeenCalledTimes(1);
    expect(result.total).toBe(0);
    expect(result.data).toEqual([]);
  });

  it('falls back to COUNT(*) only when a page past the end returns 0 rows', async () => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: '15' }] });

    const result = await repo.findAllByUser('user-1', { page: 5, limit: 20 });

    expect(mockedQuery).toHaveBeenCalledTimes(2);
    expect(mockedQuery.mock.calls[1][0]).toContain('SELECT COUNT(*) FROM daily_logs');
    expect(result.total).toBe(15);
    expect(result.data).toEqual([]);
  });
});
