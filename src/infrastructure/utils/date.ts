/**
 * Date utilities shared across services.
 */

/**
 * Normalize a Date / ISO string / null / undefined into a 'YYYY-MM-DD' string
 * (or null when the input is missing or invalid).
 *
 * - Date instances: serialized via toISOString() then sliced to date portion.
 * - Strings: parsed via the Date constructor; invalid strings → null.
 * - null / undefined → null.
 */
export function calculateAgeUTC(birthDateStr: string): number {
  const [y, m, d] = birthDateStr.split('-').map(Number);
  const today = new Date();
  let age = today.getUTCFullYear() - y;
  const monthDiff = (today.getUTCMonth() + 1) - m;
  if (monthDiff < 0 || (monthDiff === 0 && today.getUTCDate() < d)) {
    age--;
  }
  return age;
}

export function formatDateString(date: Date | string | null | undefined): string | null {
  if (date == null) return null;
  if (date instanceof Date) {
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().slice(0, 10);
  }
  if (typeof date === 'string') {
    // If already in YYYY-MM-DD form, return as-is.
    if (/^\d{4}-\d{2}-\d{2}/.test(date)) return date.slice(0, 10);
    const parsed = new Date(date);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * The families using Vela live in Brazil, but the server runs in UTC. Between
 * 21:00 and midnight in São Paulo the UTC calendar is already on tomorrow, so
 * anything that means "today" for a person is computed in this zone instead.
 * Brazil has no daylight saving time since 2019, but the offset is still read
 * from Intl rather than hard-coded.
 */
export const APP_TIME_ZONE = 'America/Sao_Paulo';

const ymdFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Calendar day ('YYYY-MM-DD') in São Paulo for an instant. */
export function appDay(at: Date = new Date()): string {
  return ymdFormatter.format(at);
}

/** Adds whole days to a 'YYYY-MM-DD' day. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function offsetMinutesAt(at: Date): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: APP_TIME_ZONE, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  const match = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name ?? '');
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === '-' ? -minutes : minutes;
}

/** The instant a São Paulo calendar day starts. */
export function startOfAppDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  return new Date(utcMidnight - offsetMinutesAt(new Date(utcMidnight)) * 60_000);
}

/** Start of the São Paulo day `daysAgo` days before today. */
export function startOfAppDayDaysAgo(daysAgo: number, now: Date = new Date()): Date {
  return startOfAppDay(addDays(appDay(now), -daysAgo));
}

/** dd/mm/aaaa as a person in Brazil reads it, whatever the server zone. */
export function formatAppDate(at: Date | string): string {
  return new Date(at).toLocaleDateString('pt-BR', { timeZone: APP_TIME_ZONE });
}

/**
 * dd/mm/aaaa for a calendar date stored without time (a 'YYYY-MM-DD' or a
 * pg DATE read as UTC midnight): formatted in UTC so it is never shifted.
 */
export function formatCalendarDate(day: Date | string): string {
  const ymd = formatDateString(day);
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}
