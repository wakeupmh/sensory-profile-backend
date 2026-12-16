import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  CaregiverCheckInService,
  checkedInToday,
  shouldNudge,
} from '../CaregiverCheckInService';
import { CaregiverCheckInRepository } from '../../../infrastructure/repositories/PgCaregiverCheckInRepository';
import { CaregiverCheckInProps } from '../../../domain/entities/CaregiverCheckIn';

const lv = (...levels: number[]) => levels.map((level) => ({ level }));

describe('nudge rule: 3+ of the last 5 are low (1–2)', () => {
  test('three low among the last five nudges', () => {
    expect(shouldNudge(lv(1, 4, 2, 5, 2))).toBe(true);
  });
  test('two low does not', () => {
    expect(shouldNudge(lv(1, 4, 2, 5, 3))).toBe(false);
  });
  test('only the newest five count', () => {
    expect(shouldNudge(lv(4, 4, 4, 1, 1, 1, 1))).toBe(false);
  });
  test('three entries, all low, is enough', () => {
    expect(shouldNudge(lv(2, 1, 2))).toBe(true);
  });
  test('3 is not low', () => {
    expect(shouldNudge(lv(3, 3, 3, 3, 3))).toBe(false);
  });
});

describe('cadence: checked in today', () => {
  const now = new Date('2026-12-14T15:00:00Z');
  test('an entry today counts', () => {
    expect(checkedInToday([{ createdAt: new Date('2026-12-14T08:00:00Z') }], now)).toBe(true);
  });
  test('yesterday does not', () => {
    expect(checkedInToday([{ createdAt: new Date('2026-12-13T23:00:00Z') }], now)).toBe(false);
  });
  test('at 22:30 in São Paulo, a check-in from this morning still counts (UTC is already tomorrow)', () => {
    const lateEvening = new Date('2026-12-15T01:30:00Z'); // 14/12 22:30 BRT
    expect(checkedInToday([{ createdAt: new Date('2026-12-14T11:00:00Z') }], lateEvening)).toBe(true);
  });
});

function memoryRepo(): CaregiverCheckInRepository & { rows: CaregiverCheckInProps[]; since?: Date } {
  const repo = {
    rows: [] as CaregiverCheckInProps[],
    since: undefined as Date | undefined,
    async create(input: { id: string; userId: string; level: number; note: string | null }) {
      const row = { ...input, createdAt: new Date() };
      repo.rows.unshift(row);
      return row;
    },
    async listSince(userId: string, since: Date) {
      repo.since = since;
      return repo.rows.filter((r) => r.userId === userId);
    },
    async deleteOwn(id: string, userId: string) {
      const i = repo.rows.findIndex((r) => r.id === id && r.userId === userId);
      if (i < 0) return false;
      repo.rows.splice(i, 1);
      return true;
    },
  };
  return repo;
}

describe('CaregiverCheckInService', () => {
  test('validates the level and trims the note', async () => {
    const svc = new CaregiverCheckInService(memoryRepo());
    await expect(svc.create('u', 0, null)).rejects.toThrow();
    await expect(svc.create('u', 6, null)).rejects.toThrow();
    await expect(svc.create('u', 2.5, null)).rejects.toThrow();
    await expect(svc.create('u', 3, 'x'.repeat(281))).rejects.toThrow();
    const e = await svc.create('u', 3, '  cansada  ');
    expect(e.note).toBe('cansada');
    expect((await svc.create('u', 3, '   ')).note).toBeNull();
  });

  test('lists the last 30 days with the flags', async () => {
    const repo = memoryRepo();
    const now = new Date('2026-12-14T12:00:00Z');
    const svc = new CaregiverCheckInService(repo, () => now);
    for (const level of [1, 2, 2]) await svc.create('u', level, null);
    const out = await svc.list('u');
    expect(repo.since?.toISOString()).toBe('2026-11-14T12:00:00.000Z');
    expect(out.entries).toHaveLength(3);
    expect(out.nudge).toBe(true);
  });

  test("another user cannot delete someone else's entry", async () => {
    const repo = memoryRepo();
    const svc = new CaregiverCheckInService(repo);
    const e = await svc.create('a', 2, null);
    await expect(svc.remove('b', e.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await svc.list('b')).entries).toEqual([]);
    await svc.remove('a', e.id);
    expect(repo.rows).toEqual([]);
  });
});

describe('privacy: no share, report or care path reads caregiver_checkins', () => {
  // The only places allowed to name the table: its repository, the user's
  // own export, and account erasure. Anything else (a report, a share, a
  // professional view) would be a leak.
  const ALLOWED = new Set([
    'PgCaregiverCheckInRepository.ts',
    'DataExportService.ts',
    'AccountErasureService.ts',
  ]);
  function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const full = join(dir, d.name);
      if (d.isDirectory()) return d.name === '__tests__' ? [] : files(full);
      return d.name.endsWith('.ts') ? [full] : [];
    });
  }
  test('the table is referenced only where it is allowed', () => {
    const offenders = files(join(__dirname, '../../..'))
      .filter((f) => readFileSync(f, 'utf8').includes('caregiver_checkins'))
      .map((f) => f.split('/').pop()!)
      .filter((name) => !ALLOWED.has(name));
    expect(offenders).toEqual([]);
  });
});
