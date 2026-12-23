/**
 * "Passar o turno": resumo puro do que foi registrado num intervalo.
 *
 * Não escreve texto para a pessoa: devolve itens com uma chave de i18n e
 * parâmetros simples. O frontend localiza. Só usa o que já está em
 * `daily_logs` (sono, refeição, humor, registro de comportamento e notas);
 * outros tipos de registro não entram no resumo.
 */

export const HANDOFF_DEFAULT_LOOKBACK_HOURS = 12;

export type HandoffItemKind = 'sleep' | 'meal' | 'mood' | 'behavior' | 'note' | 'medication';

export type HandoffParamValue = string | number;

export interface HandoffItem {
  kind: HandoffItemKind;
  key: string;
  params: Record<string, HandoffParamValue>;
  at?: string;
}

export interface HandoffSummary {
  items: HandoffItem[];
}

/** Forma mínima de um registro de `daily_logs` que o resumo precisa. */
export interface HandoffLogInput {
  logType: string;
  occurredAt: Date;
  data: Record<string, unknown> | null | undefined;
  notes: string | null;
}

/** Uma dose dada ("Dei agora") no intervalo. */
export interface HandoffDoseInput {
  medicationName: string;
  dosage: string | null;
  givenAt: Date;
}

const MAX_TEXT = 200;

const clip = (text: string): string => {
  const trimmed = text.trim();
  return trimmed.length > MAX_TEXT ? `${trimmed.slice(0, MAX_TEXT - 1)}…` : trimmed;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? clip(v) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const names = (v: unknown): string | null =>
  Array.isArray(v) && v.length > 0 ? clip(v.filter((x) => typeof x === 'string').join(', ')) || null : null;

/** Um turno anterior mais velho que isso não é "o turno de antes": volta ao padrão. */
export const HANDOFF_MAX_LOOKBACK_HOURS = 24;

/**
 * Intervalo: desde o turno anterior, se foi nas últimas 24 horas; senão, as
 * últimas 12 horas (um turno de semana passada não vira um resumo de semana).
 */
export function handoffPeriodStart(lastHandoffAt: Date | null, now: Date): Date {
  const hours = (h: number) => h * 60 * 60 * 1000;
  if (lastHandoffAt && now.getTime() - lastHandoffAt.getTime() <= hours(HANDOFF_MAX_LOOKBACK_HOURS)) {
    return lastHandoffAt;
  }
  return new Date(now.getTime() - hours(HANDOFF_DEFAULT_LOOKBACK_HOURS));
}

function itemsFor(log: HandoffLogInput): HandoffItem[] {
  const at = log.occurredAt.toISOString();
  const data = (log.data ?? {}) as Record<string, unknown>;
  const out: HandoffItem[] = [];

  switch (log.logType) {
    case 'sleep': {
      const bedtime = str(data.bedtime);
      const waketime = str(data.waketime);
      if (bedtime && waketime) {
        out.push({ kind: 'sleep', key: 'handoff.item.sleep.night', params: { bedtime, waketime }, at });
      } else if (bedtime) {
        out.push({ kind: 'sleep', key: 'handoff.item.sleep.bedtime', params: { time: bedtime }, at });
      } else if (waketime) {
        out.push({ kind: 'sleep', key: 'handoff.item.sleep.wake', params: { time: waketime }, at });
      } else {
        out.push({ kind: 'sleep', key: 'handoff.item.sleep.nap', params: {}, at });
      }
      const wakings = num(data.wakings);
      if (wakings && wakings > 0) {
        out.push({ kind: 'sleep', key: 'handoff.item.sleep.wakings', params: { count: wakings }, at });
      }
      break;
    }
    case 'food': {
      const params: Record<string, HandoffParamValue> = { meal: str(data.meal) ?? 'none' };
      const accepted = names(data.accepted);
      const refused = names(data.refused);
      if (accepted) params.accepted = accepted;
      if (refused) params.refused = refused;
      const amount = num(data.amount);
      if (amount !== null) params.amount = amount;
      out.push({ kind: 'meal', key: 'handoff.item.meal', params, at });
      break;
    }
    case 'mood': {
      const level = num(data.level);
      if (level !== null) {
        const params: Record<string, HandoffParamValue> = { level };
        const tags = names(data.tags);
        if (tags) params.tags = tags;
        out.push({ kind: 'mood', key: 'handoff.item.mood', params, at });
      }
      break;
    }
    case 'abc': {
      const behavior = str(data.behavior);
      if (behavior) {
        const params: Record<string, HandoffParamValue> = { behavior };
        const intensity = num(data.intensity);
        if (intensity !== null) params.intensity = intensity;
        out.push({ kind: 'behavior', key: 'handoff.item.behavior', params, at });
      }
      break;
    }
    default:
      // toileting e tipos futuros não entram no resumo de turno.
      break;
  }

  const note = str(log.notes);
  if (note) out.push({ kind: 'note', key: 'handoff.item.note', params: { text: note }, at });
  return out;
}

function doseItem(dose: HandoffDoseInput): HandoffItem {
  const params: Record<string, HandoffParamValue> = { name: clip(dose.medicationName) };
  const dosage = str(dose.dosage);
  if (dosage) params.dosage = dosage;
  return { kind: 'medication', key: 'handoff.item.medication', params, at: dose.givenAt.toISOString() };
}

/** Monta o resumo a partir dos registros e das doses do intervalo, em ordem cronológica. */
export function buildHandoffSummary(logs: HandoffLogInput[], doses: HandoffDoseInput[] = []): HandoffSummary {
  const timeline = [
    ...logs.map((log) => ({ t: log.occurredAt.getTime(), items: () => itemsFor(log) })),
    ...doses.map((dose) => ({ t: dose.givenAt.getTime(), items: () => [doseItem(dose)] })),
  ].sort((a, b) => a.t - b.t);
  return { items: timeline.flatMap((entry) => entry.items()) };
}
