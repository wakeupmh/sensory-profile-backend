/**
 * "Você reparou?": uma observação gentil por semana, comparando os últimos
 * 7 dias com os 7 anteriores. Função pura sobre registros já lidos.
 *
 * Nunca afirma causa, nunca fala de perda sem um enquadramento de cuidado, e
 * devolve só a PRIMEIRA observação que vale a pena (ou nenhuma). Padrões vêm
 * de `analyzePatterns`, com a mesma régua de confiança.
 */
import { analyzePatterns, PatternLogInput } from '../patterns/patternAnalysis';

export const NOTICED_WINDOW_DAYS = 7;
export const MIN_CRISES_LAST_WEEK = 2;
export const MIN_CALM_DAYS_THIS_WEEK = 2;
/** Dia "calmo": média de humor 4 ou 5 (escala 1–5). */
export const CALM_MOOD_MIN = 4;
export const MIN_NIGHTS_PER_WEEK = 3;
export const SLEEP_GAIN_MINUTES = 20;
/** Janela usada para procurar padrões (igual à do painel de padrões, sem o parâmetro). */
export const NOTICED_PATTERN_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

export type NoticedKey =
  | 'noticed.fewer_crises'
  | 'noticed.calm_days'
  | 'noticed.longer_sleep'
  | `noticed.pattern.${string}`;

export interface Noticed {
  key: NoticedKey;
  params: Record<string, string | number>;
  /** `YYYY-MM-DD` do primeiro dia da semana observada (chave de dispensa no cliente). */
  weekStart: string;
}

export interface NoticedInput {
  now: Date;
  /** Mesma convenção de `Date#getTimezoneOffset()` (minutos; Brasil = 180). */
  tzOffsetMinutes: number;
  logs: PatternLogInput[];
}

interface WeekStats {
  crises: number;
  calmDays: number;
  sleepMinutes: number[];
}

const shiftedDate = (d: Date, tzOffsetMinutes: number) => new Date(d.getTime() - tzOffsetMinutes * 60_000);

function addDays(dayKey: string, n: number): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

function parseClock(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Minutos dormidos (deitar → acordar, atravessando a meia-noite); `null` se inválido. */
function sleepMinutes(bedtime: unknown, waketime: unknown): number | null {
  const bed = parseClock(bedtime);
  const wake = parseClock(waketime);
  if (bed == null || wake == null) return null;
  const diff = (wake - bed + 24 * 60) % (24 * 60);
  return diff === 0 ? null : diff;
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function computeNoticed(input: NoticedInput): Noticed | null {
  const { now, tzOffsetMinutes, logs } = input;
  const today = shiftedDate(now, tzOffsetMinutes).toISOString().slice(0, 10);
  const thisWeekStart = addDays(today, -(NOTICED_WINDOW_DAYS - 1));
  const lastWeekStart = addDays(today, -(2 * NOTICED_WINDOW_DAYS - 1));
  const weekOf = (dayKey: string): 'this' | 'last' | null => {
    if (dayKey >= thisWeekStart && dayKey <= today) return 'this';
    if (dayKey >= lastWeekStart && dayKey < thisWeekStart) return 'last';
    return null;
  };

  const crisesByDay = new Map<string, number>();
  const moodByDay = new Map<string, number[]>();
  const sleepByNight = new Map<string, number>();

  for (const log of logs) {
    const shifted = shiftedDate(log.occurredAt, tzOffsetMinutes);
    const dayKey = shifted.toISOString().slice(0, 10);
    const hour = shifted.getUTCHours();
    const data = log.data ?? {};

    if (log.logType === 'abc') {
      crisesByDay.set(dayKey, (crisesByDay.get(dayKey) ?? 0) + 1);
    } else if (log.logType === 'mood') {
      const level = typeof data.level === 'number' ? data.level : null;
      if (level != null && level >= 1 && level <= 5) {
        const arr = moodByDay.get(dayKey) ?? [];
        arr.push(level);
        moodByDay.set(dayKey, arr);
      }
    } else if (log.logType === 'sleep') {
      // Mesma convenção de `analyzePatterns`: registro de dia fala da noite anterior; à noite, da próxima.
      const night = hour < 15 ? dayKey : addDays(dayKey, 1);
      const duration = sleepMinutes(data.bedtime, data.waketime);
      if (duration != null) sleepByNight.set(night, duration);
    }
  }

  const stats: Record<'this' | 'last', WeekStats> = {
    this: { crises: 0, calmDays: 0, sleepMinutes: [] },
    last: { crises: 0, calmDays: 0, sleepMinutes: [] },
  };
  for (const [day, n] of crisesByDay) {
    const w = weekOf(day);
    if (w) stats[w].crises += n;
  }
  for (const [day, levels] of moodByDay) {
    const w = weekOf(day);
    if (w && avg(levels) >= CALM_MOOD_MIN) stats[w].calmDays += 1;
  }
  for (const [night, duration] of sleepByNight) {
    const w = weekOf(night);
    if (w) stats[w].sleepMinutes.push(duration);
  }

  const weekStart = thisWeekStart;
  const thisWeek = stats.this;
  const lastWeek = stats.last;

  // 1. Menos crises que na semana anterior (só com um mínimo na anterior).
  if (lastWeek.crises >= MIN_CRISES_LAST_WEEK && thisWeek.crises < lastWeek.crises) {
    return { key: 'noticed.fewer_crises', params: { thisWeek: thisWeek.crises, lastWeek: lastWeek.crises }, weekStart };
  }

  // 2. Mais dias calmos.
  if (thisWeek.calmDays >= MIN_CALM_DAYS_THIS_WEEK && thisWeek.calmDays > lastWeek.calmDays) {
    return { key: 'noticed.calm_days', params: { thisWeek: thisWeek.calmDays, lastWeek: lastWeek.calmDays }, weekStart };
  }

  // 3. Noites mais longas (mínimo de noites em cada semana).
  if (thisWeek.sleepMinutes.length >= MIN_NIGHTS_PER_WEEK && lastWeek.sleepMinutes.length >= MIN_NIGHTS_PER_WEEK) {
    const thisAvg = Math.round(avg(thisWeek.sleepMinutes));
    const lastAvg = Math.round(avg(lastWeek.sleepMinutes));
    if (thisAvg - lastAvg >= SLEEP_GAIN_MINUTES) {
      return {
        key: 'noticed.longer_sleep',
        params: { gainMinutes: thisAvg - lastAvg, thisWeek: thisAvg, lastWeek: lastAvg },
        weekStart,
      };
    }
  }

  // 4. Um padrão já confiável (médio ou alto), dito com cuidado.
  const analysis = analyzePatterns(logs, { periodDays: NOTICED_PATTERN_DAYS, now, tzOffsetMinutes });
  const pattern = analysis.findings.find((f) => f.confidence === 'medium' || f.confidence === 'high');
  if (pattern) {
    return { key: `noticed.pattern.${pattern.kind}`, params: {}, weekStart };
  }

  return null;
}
