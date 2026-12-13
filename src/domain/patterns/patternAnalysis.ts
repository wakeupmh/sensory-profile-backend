/**
 * "Gatilhos e padrões": associações simples e honestas entre os registros de
 * comportamento (ABC) e o que a família já anota — sono da noite anterior,
 * humor do dia, dia da semana e período do dia.
 *
 * Função pura: recebe os registros, devolve achados. Nada aqui afirma causa;
 * um achado só diz "no período, X costumou acontecer mais (ou menos) quando Y",
 * com as duas taxas, os tamanhos de amostra e um nível de confiança.
 *
 * Medicação ficou de fora de propósito: o app guarda a prescrição (ativa,
 * início, fim), não se a dose foi dada ou esquecida em cada dia — não há o que
 * comparar sem inventar dado.
 */

export interface PatternLogInput {
  logType: string;
  occurredAt: Date;
  data: Record<string, unknown>;
}

export interface PatternAnalysisOptions {
  periodDays: number;
  now: Date;
  /** Mesma convenção de `Date#getTimezoneOffset()` (minutos; Brasil = 180). */
  tzOffsetMinutes: number;
}

export type PatternKind = 'sleep_short' | 'mood_low' | 'weekend' | 'time_of_day';
export type PatternConfidence = 'low' | 'medium' | 'high';
export type TimeOfDay = 'night' | 'morning' | 'afternoon' | 'evening';

export interface PatternGroup {
  /** Eventos de comportamento por dia (ou, em `time_of_day`, por período). */
  rate: number;
  /** Tamanho da amostra: dias (ou eventos, em `time_of_day`). */
  sample: number;
  events: number;
}

export interface PatternFinding {
  kind: PatternKind;
  /** Chave i18n; o frontend localiza. */
  key: string;
  params: Record<string, string | number>;
  direction: 'more' | 'less';
  unit: 'days' | 'events';
  exposed: PatternGroup;
  comparison: PatternGroup;
  /** maior taxa / menor taxa; `null` quando a menor é zero. */
  ratio: number | null;
  confidence: PatternConfidence;
}

export interface PatternGap {
  kind: PatternKind | 'behavior';
  /** O que registrar para destravar. */
  need: 'sleep' | 'mood' | 'behavior' | 'more_days';
  have: number;
  required: number;
}

export interface PatternAnalysis {
  status: 'ok' | 'no_patterns' | 'insufficient_data';
  periodDays: number;
  loggedDays: number;
  totalEvents: number;
  findings: PatternFinding[];
  insufficient: PatternGap[];
  /** Comparações feitas com amostra suficiente, mas sem diferença relevante. */
  noAssociation: PatternKind[];
}

export const MIN_DAYS_PER_GROUP = 5;
export const MIN_RATIO = 1.5;
export const MIN_EVENTS_FOR_COMPARISON = 3;
export const MIN_EVENTS_FOR_TIME_OF_DAY = 10;
/** Noite "curta": uma hora abaixo da mediana da própria criança. */
export const SHORT_SLEEP_MARGIN_MINUTES = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

function localParts(date: Date, tzOffsetMinutes: number) {
  const shifted = new Date(date.getTime() - tzOffsetMinutes * 60_000);
  return {
    dayKey: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    weekday: shifted.getUTCDay(),
    shifted,
  };
}

function nextDayKey(dayKey: string): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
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

/** Duração em minutos entre deitar e acordar (atravessando a meia-noite). */
export function sleepDurationMinutes(bedtime: unknown, waketime: unknown): number | null {
  const bed = parseClock(bedtime);
  const wake = parseClock(waketime);
  if (bed == null || wake == null) return null;
  const diff = (wake - bed + 24 * 60) % (24 * 60);
  return diff === 0 ? null : diff;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function confidenceFor(minSample: number, ratio: number | null, unit: 'days' | 'events'): PatternConfidence {
  const scale = unit === 'events' ? 2 : 1;
  const strong = ratio === null || ratio >= 2;
  if (minSample >= 20 * scale && strong) return 'high';
  if (minSample >= 10 * scale) return 'medium';
  return 'low';
}

interface Comparison {
  exposed: PatternGroup;
  comparison: PatternGroup;
  ratio: number | null;
  direction: 'more' | 'less';
}

/** `null` se a diferença não for relevante. */
function compareRates(exposedCounts: number[], otherCounts: number[]): Comparison | null {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const eEvents = sum(exposedCounts);
  const oEvents = sum(otherCounts);
  if (eEvents + oEvents < MIN_EVENTS_FOR_COMPARISON) return null;
  const eRate = eEvents / exposedCounts.length;
  const oRate = otherCounts.length ? oEvents / otherCounts.length : 0;
  const hi = Math.max(eRate, oRate);
  const lo = Math.min(eRate, oRate);
  const ratio = lo === 0 ? null : hi / lo;
  if (ratio !== null && ratio < MIN_RATIO) return null;
  return {
    exposed: { rate: round2(eRate), sample: exposedCounts.length, events: eEvents },
    comparison: { rate: round2(oRate), sample: otherCounts.length, events: oEvents },
    ratio: ratio === null ? null : round2(ratio),
    direction: eRate >= oRate ? 'more' : 'less',
  };
}

export function analyzePatterns(logs: PatternLogInput[], opts: PatternAnalysisOptions): PatternAnalysis {
  const { periodDays, now, tzOffsetMinutes } = opts;
  const today = localParts(now, tzOffsetMinutes).dayKey;
  const windowDays = new Set<string>();
  {
    let key = new Date(Date.parse(`${today}T00:00:00Z`) - (periodDays - 1) * DAY_MS).toISOString().slice(0, 10);
    for (let i = 0; i < periodDays; i++) {
      windowDays.add(key);
      key = nextDayKey(key);
    }
  }

  const loggedDays = new Set<string>();
  const eventsByDay = new Map<string, number>();
  const eventsByPeriod: Record<TimeOfDay, number> = { night: 0, morning: 0, afternoon: 0, evening: 0 };
  const moodByDay = new Map<string, number[]>();
  // Noite que antecede o dia `dayKey`.
  const nightBefore = new Map<string, { duration: number | null; quality: number | null }>();

  for (const log of logs) {
    const { dayKey, hour } = localParts(log.occurredAt, tzOffsetMinutes);
    const data = log.data ?? {};

    if (log.logType === 'sleep') {
      // Registro de manhã/tarde fala da noite que passou; à noite, da que começa.
      const target = hour < 15 ? dayKey : nextDayKey(dayKey);
      const duration = sleepDurationMinutes(data.bedtime, data.waketime);
      const q = typeof data.quality === 'number' && [1, 2, 3].includes(data.quality) ? data.quality : null;
      if ((duration != null || q != null) && windowDays.has(target)) {
        nightBefore.set(target, { duration, quality: q });
      }
    }

    if (!windowDays.has(dayKey)) continue;
    loggedDays.add(dayKey);

    if (log.logType === 'abc') {
      eventsByDay.set(dayKey, (eventsByDay.get(dayKey) ?? 0) + 1);
      const period: TimeOfDay = hour < 6 ? 'night' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
      eventsByPeriod[period] += 1;
    } else if (log.logType === 'mood') {
      const level = typeof data.level === 'number' ? data.level : null;
      if (level != null && level >= 1 && level <= 5) {
        const arr = moodByDay.get(dayKey) ?? [];
        arr.push(level);
        moodByDay.set(dayKey, arr);
      }
    }
  }

  const totalEvents = [...eventsByDay.values()].reduce((a, b) => a + b, 0);
  const days = [...loggedDays];
  const eventsOn = (d: string) => eventsByDay.get(d) ?? 0;

  const findings: PatternFinding[] = [];
  const insufficient: PatternGap[] = [];
  const noAssociation: PatternKind[] = [];

  const minEventsRequired = MIN_EVENTS_FOR_COMPARISON;
  if (totalEvents < minEventsRequired) {
    insufficient.push({ kind: 'behavior', need: 'behavior', have: totalEvents, required: minEventsRequired });
  }

  function pushDayComparison(
    kind: PatternKind,
    need: PatternGap['need'],
    exposedDays: string[],
    otherDays: string[],
    key: string,
    params: Record<string, string | number>,
  ) {
    const have = Math.min(exposedDays.length, otherDays.length);
    if (have < MIN_DAYS_PER_GROUP) {
      insufficient.push({ kind, need, have, required: MIN_DAYS_PER_GROUP });
      return;
    }
    if (totalEvents < minEventsRequired) return;
    const cmp = compareRates(exposedDays.map(eventsOn), otherDays.map(eventsOn));
    if (!cmp) {
      noAssociation.push(kind);
      return;
    }
    findings.push({
      kind,
      key,
      params,
      direction: cmp.direction,
      unit: 'days',
      exposed: cmp.exposed,
      comparison: cmp.comparison,
      ratio: cmp.ratio,
      confidence: confidenceFor(have, cmp.ratio, 'days'),
    });
  }

  // Sono: noite curta em relação à própria criança, ou qualidade "ruim".
  const sleepDays = days.filter((d) => nightBefore.has(d));
  const durations = sleepDays.map((d) => nightBefore.get(d)!.duration).filter((x): x is number => x != null);
  const threshold = durations.length >= MIN_DAYS_PER_GROUP ? median(durations) - SHORT_SLEEP_MARGIN_MINUTES : null;
  const isShort = (d: string) => {
    const n = nightBefore.get(d)!;
    if (threshold != null && n.duration != null && n.duration <= threshold) return true;
    return n.quality === 1;
  };
  pushDayComparison(
    'sleep_short',
    'sleep',
    sleepDays.filter(isShort),
    sleepDays.filter((d) => !isShort(d)),
    'patterns.finding.sleepShort',
    threshold != null ? { thresholdHours: round2(threshold / 60) } : {},
  );

  // Humor: média do dia <= 2 (escala 1–5).
  const moodDays = days.filter((d) => moodByDay.has(d));
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const isLow = (d: string) => avg(moodByDay.get(d)!) <= 2;
  pushDayComparison(
    'mood_low',
    'mood',
    moodDays.filter(isLow),
    moodDays.filter((d) => !isLow(d)),
    'patterns.finding.moodLow',
    {},
  );

  // Fim de semana × dias úteis, só entre dias com algum registro.
  const isWeekend = (d: string) => {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    return wd === 0 || wd === 6;
  };
  pushDayComparison(
    'weekend',
    'more_days',
    days.filter(isWeekend),
    days.filter((d) => !isWeekend(d)),
    'patterns.finding.weekend',
    {},
  );

  // Período do dia: janelas de 6h de mesmo tamanho; o período mais carregado
  // contra a média dos outros três.
  if (totalEvents < MIN_EVENTS_FOR_TIME_OF_DAY) {
    if (totalEvents >= minEventsRequired) {
      insufficient.push({ kind: 'time_of_day', need: 'behavior', have: totalEvents, required: MIN_EVENTS_FOR_TIME_OF_DAY });
    }
  } else {
    const periods = Object.keys(eventsByPeriod) as TimeOfDay[];
    const top = periods.reduce((a, b) => (eventsByPeriod[b] > eventsByPeriod[a] ? b : a));
    const topCount = eventsByPeriod[top];
    const others = totalEvents - topCount;
    const otherRate = others / 3;
    const ratio = otherRate === 0 ? null : topCount / otherRate;
    if (ratio !== null && ratio < MIN_RATIO) {
      noAssociation.push('time_of_day');
    } else {
      findings.push({
        kind: 'time_of_day',
        key: 'patterns.finding.timeOfDay',
        params: { period: top },
        direction: 'more',
        unit: 'events',
        exposed: { rate: topCount, sample: totalEvents, events: topCount },
        comparison: { rate: round2(otherRate), sample: totalEvents, events: others },
        ratio: ratio === null ? null : round2(ratio),
        confidence: confidenceFor(totalEvents, ratio, 'events'),
      });
    }
  }

  const status: PatternAnalysis['status'] =
    findings.length > 0 ? 'ok' : noAssociation.length > 0 ? 'no_patterns' : 'insufficient_data';

  return {
    status,
    periodDays,
    loggedDays: loggedDays.size,
    totalEvents,
    findings,
    insufficient,
    noAssociation,
  };
}
