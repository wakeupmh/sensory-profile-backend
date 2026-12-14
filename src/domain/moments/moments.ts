/**
 * "Pequenas vitórias" e "Há um ano…": cálculo puro sobre registros já lidos.
 * Nada aqui gera mensagem de perda — só momentos bons, com id estável para o
 * cliente lembrar o que já foi visto.
 */

export const CALM_STREAK_STEPS = [3, 7, 14, 30] as const;
export const WIN_WINDOW_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

export type WinKind = 'goal_progress' | 'milestone' | 'calm_streak' | 'first_log';

export interface Win {
  id: string;
  kind: WinKind;
  date: string;
  title?: string;
  days?: number;
  logType?: string;
  refId?: string;
}

export type MemoryKind = 'learning' | 'milestone' | 'goal_progress' | 'daily_log';

export interface Memory {
  id: string;
  kind: MemoryKind;
  refId: string;
  date: string;
  title?: string;
  text: string;
  monthsAgo: 12 | 6;
}

export interface ProgressRow {
  id: string;
  goalId: string;
  goalTitle: string;
  baseline: number | null;
  target: number | null;
  value: number | null;
  recordedAt: Date;
}

export interface MilestoneRow {
  id: string;
  title: string;
  achievedDate: Date | null;
}

export interface MemoryCandidate {
  kind: MemoryKind;
  refId: string;
  date: Date;
  title?: string;
  text: string;
}

export interface WinInputs {
  now: Date;
  progress: ProgressRow[];
  milestones: MilestoneRow[];
  lastCrisis: { id: string; occurredAt: Date } | null;
  firstLogs: { logType: string; firstAt: Date }[];
  hasEarlierLogs: boolean;
}

const iso = (d: Date) => d.toISOString();

/** Entradas de progresso que chegam mais perto da meta que a anterior (ou o baseline). */
function goalWins(progress: ProgressRow[], since: Date): Win[] {
  const byGoal = new Map<string, ProgressRow[]>();
  for (const p of progress) {
    const list = byGoal.get(p.goalId) ?? [];
    list.push(p);
    byGoal.set(p.goalId, list);
  }
  const wins: Win[] = [];
  for (const list of byGoal.values()) {
    list.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
    let prev: number | null = list[0]?.baseline ?? null;
    for (const p of list) {
      if (p.value == null || p.target == null) continue;
      if (prev != null && p.recordedAt >= since && Math.abs(p.target - p.value) < Math.abs(p.target - prev)) {
        wins.push({ id: `goal:${p.id}`, kind: 'goal_progress', date: iso(p.recordedAt), title: p.goalTitle, refId: p.goalId });
      }
      prev = p.value;
    }
  }
  return wins;
}

export function computeWins(input: WinInputs): Win[] {
  const since = new Date(input.now.getTime() - WIN_WINDOW_DAYS * DAY);
  const wins: Win[] = goalWins(input.progress, since);

  for (const m of input.milestones) {
    if (m.achievedDate && m.achievedDate >= since && m.achievedDate <= input.now) {
      wins.push({ id: `milestone:${m.id}`, kind: 'milestone', date: iso(m.achievedDate), title: m.title, refId: m.id });
    }
  }

  // Só faz sentido para quem já teve crise; nunca fala do que se perdeu.
  if (input.lastCrisis) {
    const calmDays = Math.floor((input.now.getTime() - input.lastCrisis.occurredAt.getTime()) / DAY);
    const step = [...CALM_STREAK_STEPS].reverse().find((n) => calmDays >= n);
    if (step) {
      wins.push({
        id: `calm:${input.lastCrisis.id}:${step}`,
        kind: 'calm_streak',
        date: iso(new Date(input.lastCrisis.occurredAt.getTime() + step * DAY)),
        days: step,
      });
    }
  }

  // "Primeiro registro de um tipo": só quando a família já registrava antes.
  if (input.hasEarlierLogs) {
    for (const f of input.firstLogs) {
      // Um primeiro registro de crise não é vitória.
      if (f.logType !== 'abc' && f.firstAt >= since) {
        wins.push({ id: `first-log:${f.logType}`, kind: 'first_log', date: iso(f.firstAt), logType: f.logType });
      }
    }
  }

  return wins.sort((a, b) => b.date.localeCompare(a.date));
}

/** O candidato mais próximo do alvo (um ano atrás, ou seis meses). */
export function pickMemory(candidates: MemoryCandidate[], target: Date, monthsAgo: 12 | 6): Memory | null {
  const valid = candidates.filter((c) => c.text.trim().length > 0);
  if (valid.length === 0) return null;
  valid.sort(
    (a, b) => Math.abs(a.date.getTime() - target.getTime()) - Math.abs(b.date.getTime() - target.getTime()),
  );
  const c = valid[0];
  return {
    id: `${c.kind}:${c.refId}`,
    kind: c.kind,
    refId: c.refId,
    date: iso(c.date),
    ...(c.title ? { title: c.title } : {}),
    text: c.text.trim().slice(0, 280),
    monthsAgo,
  };
}

export function memoryTarget(now: Date, monthsAgo: 12 | 6): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - monthsAgo);
  return d;
}

export const MEMORY_WINDOW_DAYS = 3;
export const DAY_MS = DAY;
