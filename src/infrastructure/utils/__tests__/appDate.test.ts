import { addDays, appDay, formatAppDate, formatCalendarDate, startOfAppDay, startOfAppDayDaysAgo } from '../date';

describe('São Paulo calendar helpers', () => {
  // 22:30 in São Paulo on 16/12 is already 17/12 in UTC.
  const lateEvening = new Date('2026-12-17T01:30:00Z');

  it('keeps "today" on the São Paulo day after 21:00', () => {
    expect(appDay(lateEvening)).toBe('2026-12-16');
    expect(appDay(new Date('2026-12-17T03:00:00Z'))).toBe('2026-12-17');
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('starts a São Paulo day at 03:00 UTC', () => {
    expect(startOfAppDay('2026-12-16').toISOString()).toBe('2026-12-16T03:00:00.000Z');
    expect(startOfAppDayDaysAgo(30, lateEvening).toISOString()).toBe('2026-11-16T03:00:00.000Z');
  });

  it('formats instants in São Paulo and stored dates without shifting', () => {
    expect(formatAppDate(lateEvening)).toBe('16/12/2026');
    expect(formatCalendarDate(new Date('2026-12-20T00:00:00Z'))).toBe('20/12/2026');
    expect(formatCalendarDate('2026-12-20')).toBe('20/12/2026');
  });
});
