import { CalendarFeedService, CALENDAR_TOKEN_PATTERN, appointmentSummary, reminderSummary } from '../CalendarFeedService';

type Call = { sql: string; params?: unknown[] };

/** Fake pool: records every statement and answers from a queue of row sets. */
function fakePool(answers: Array<{ rows: unknown[] }> = []) {
  const calls: Call[] = [];
  const queue = [...answers];
  const run = async (sql: string, params?: unknown[]) => {
    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    return { rows: queue.shift()?.rows ?? [], rowCount: 0 };
  };
  const client = { query: run, release: jest.fn() };
  return {
    calls,
    client,
    query: jest.fn(run),
    connect: jest.fn(async () => client),
  };
}

describe('CalendarFeedService token lifecycle', () => {
  it('getActiveToken reads only the unrevoked row for the user', async () => {
    const db = fakePool([{ rows: [{ token: 'abc' }] }]);
    const svc = new CalendarFeedService(db as never);
    await expect(svc.getActiveToken('user-1')).resolves.toBe('abc');
    expect(db.calls[0].sql).toContain('revoked_at IS NULL');
    expect(db.calls[0].params).toEqual(['user-1']);
  });

  it('getActiveToken returns null when there is no active feed', async () => {
    const svc = new CalendarFeedService(fakePool([{ rows: [] }]) as never);
    await expect(svc.getActiveToken('user-1')).resolves.toBeNull();
  });

  it('rotate revokes the previous feed and inserts a new 256-bit base64url token, in one transaction', async () => {
    const db = fakePool();
    const svc = new CalendarFeedService(db as never);
    const token = await svc.rotate('user-1');

    expect(token).toMatch(CALENDAR_TOKEN_PATTERN);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);

    const sqls = db.calls.map((c) => c.sql);
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls[1]).toContain('pg_advisory_xact_lock');
    expect(sqls[2]).toMatch(/^UPDATE calendar_feeds SET revoked_at = now\(\) WHERE user_id = \$1 AND revoked_at IS NULL/);
    expect(sqls[3]).toMatch(/^INSERT INTO calendar_feeds \(user_id, token\) VALUES \(\$1, \$2\)/);
    expect(db.calls[3].params).toEqual(['user-1', token]);
    expect(sqls[4]).toBe('COMMIT');
    expect(db.client.release).toHaveBeenCalled();
  });

  it('rotate rolls back and rethrows when the insert fails', async () => {
    const db = fakePool();
    db.client.query = jest.fn(async (sql: string) => {
      if (sql.startsWith('INSERT')) throw new Error('boom');
      return { rows: [], rowCount: 0 };
    });
    db.connect.mockResolvedValueOnce(db.client as never);
    const svc = new CalendarFeedService(db as never);
    await expect(svc.rotate('user-1')).rejects.toThrow('boom');
    expect(db.client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(db.client.release).toHaveBeenCalled();
  });

  it('revoke only touches the active row and is a no-op when there is none', async () => {
    const db = fakePool();
    const svc = new CalendarFeedService(db as never);
    await svc.revoke('user-1');
    expect(db.calls[0].sql).toMatch(/^UPDATE calendar_feeds SET revoked_at = now\(\) WHERE user_id = \$1 AND revoked_at IS NULL/);
    expect(db.calls[0].params).toEqual(['user-1']);
  });

  it('buildFeedByToken answers null without touching the database for a malformed token', async () => {
    const db = fakePool();
    const svc = new CalendarFeedService(db as never);
    await expect(svc.buildFeedByToken('../../etc/passwd')).resolves.toBeNull();
    await expect(svc.buildFeedByToken('short')).resolves.toBeNull();
    expect(db.calls).toHaveLength(0);
  });

  it('buildFeedByToken answers null for an unknown or revoked token', async () => {
    const svc = new CalendarFeedService(fakePool([{ rows: [] }]) as never);
    const token = 'a'.repeat(43);
    await expect(svc.buildFeedByToken(token)).resolves.toBeNull();
  });
});

describe('discreet titles', () => {
  it('shows only the first name on appointments', () => {
    expect(appointmentSummary('Ana')).toBe('Consulta · Ana');
  });

  it('truncates the reminder title to 60 characters, counting characters rather than bytes', () => {
    const long = 'ç'.repeat(80);
    const summary = reminderSummary('Bento', long);
    expect(summary).toBe(`Lembrete · Bento: ${'ç'.repeat(60)}`);
  });
});
