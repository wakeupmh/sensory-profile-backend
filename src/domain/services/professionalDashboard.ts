/**
 * Pure rules for the professional multi-patient dashboard: whether a child
 * "needs attention" and in which order rows are shown. Kept free of I/O so
 * they can be tested directly.
 */

export interface DashboardChildRaw {
  childId: string;
  name: string;
  birthDate: string | null;
  scopes: string[];
  lastViewedAt: string | null;
  /** null when the professional has no scope covering that data. */
  newLogs: number | null;
  newCrises: number | null;
  crisesLast7Days: number | null;
  crisesPrior28Days: number | null;
  newGoalProgress: number | null;
  newDocuments: number | null;
  nextAppointment: { at: string; label: string | null } | null;
  lastActivityAt: string | null;
}

export type AttentionReason = 'more_crises_than_usual' | 'new_crises';

export interface DashboardChild extends Omit<DashboardChildRaw, 'crisesLast7Days' | 'crisesPrior28Days'> {
  needsAttention: boolean;
  attentionReasons: AttentionReason[];
}

/**
 * "More crises than usual": the last 7 days have at least 3 crises and more
 * than 1.5x the weekly average of the previous 4 weeks. New crises since the
 * last visit are flagged too, but only as a softer reason.
 */
export function attentionReasons(raw: DashboardChildRaw): AttentionReason[] {
  const reasons: AttentionReason[] = [];
  const recent = raw.crisesLast7Days ?? 0;
  const weeklyBaseline = (raw.crisesPrior28Days ?? 0) / 4;
  if (recent >= 3 && recent > weeklyBaseline * 1.5) reasons.push('more_crises_than_usual');
  if ((raw.newCrises ?? 0) > 0) reasons.push('new_crises');
  return reasons;
}

export function buildDashboard(rows: DashboardChildRaw[]): DashboardChild[] {
  const items = rows.map(({ crisesLast7Days: _a, crisesPrior28Days: _b, ...rest }) => {
    const reasons = attentionReasons({ ...rest, crisesLast7Days: _a, crisesPrior28Days: _b });
    return { ...rest, attentionReasons: reasons, needsAttention: reasons.length > 0 };
  });
  return items.sort((a, b) => {
    if (a.needsAttention !== b.needsAttention) return a.needsAttention ? -1 : 1;
    const ta = a.lastActivityAt ? Date.parse(a.lastActivityAt) : 0;
    const tb = b.lastActivityAt ? Date.parse(b.lastActivityAt) : 0;
    if (ta !== tb) return tb - ta;
    return a.name.localeCompare(b.name);
  });
}
