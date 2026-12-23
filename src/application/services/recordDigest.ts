import type { Pool } from 'pg';
import { resolveChildOwner } from './childAccess';
import { APP_TIME_ZONE, addDays, appDay, startOfAppDayDaysAgo } from '../../infrastructure/utils/date';

/**
 * O que a família anotou, em texto curto, para a IA responder com base em
 * registros e não em contagens ("humor: 12x" não diz qual humor).
 *
 * Minimização: só o que ajuda a responder sai daqui, com limite de linhas e de
 * tamanho; sem nomes de quem escreveu, sem ids. O texto diz quantos registros
 * ficaram de fora, para o modelo não tratar uma amostra como o todo.
 */

const MAX_LOGS = 600;
const MAX_CRISES = 15;
const MAX_NOTES = 12;
const MAX_LEARNINGS = 12;
const MAX_FOODS = 8;
const MAX_WEEKS = 13;
const MAX_TEXT = 160;

export interface DigestLog {
  log_type: string;
  occurred_at: Date;
  data: Record<string, unknown> | null;
  notes: string | null;
}
export interface DigestLearning {
  title: string;
  outcome: string;
  action_taken: string | null;
  applied_count: number;
}
export interface DigestDose {
  name: string;
  doses: number;
  days: number;
}
export interface DigestInput {
  logs: DigestLog[];
  totalLogs: number;
  learnings: DigestLearning[];
  doses: DigestDose[];
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Texto de quem usa o app vai marcado como dado, nunca como instrução. */
const tag = (value: string): string => {
  const flat = value.replace(/\s+/g, ' ').trim();
  return `<dado>${escapeXml(flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT - 1)}…` : flat)}</dado>`;
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);
const oneDecimal = (n: number) => n.toFixed(1).replace('.', ',');
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

const stampFormat = new Intl.DateTimeFormat('pt-BR', {
  timeZone: APP_TIME_ZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});
const stamp = (d: Date) => stampFormat.format(d).replace(',', '');
const shortDay = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;

/** Segunda-feira da semana, no calendário de São Paulo. */
function weekOf(at: Date): string {
  const day = appDay(at);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** Horas entre "21:30" e "06:10"; null se faltar um lado ou o resultado não fizer sentido. */
export function sleepHours(bedtime: unknown, waketime: unknown): number | null {
  const minutes = (v: unknown) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(str(v) ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const bed = minutes(bedtime);
  const wake = minutes(waketime);
  if (bed === null || wake === null) return null;
  const span = (wake - bed + 24 * 60) % (24 * 60);
  return span > 0 && span <= 16 * 60 ? span / 60 : null;
}

function top(values: string[], limit: number): string {
  const counts = new Map<string, { label: string; n: number }>();
  for (const v of values) {
    const key = v.trim().toLocaleLowerCase('pt-BR');
    const entry = counts.get(key) ?? { label: v.trim(), n: 0 };
    entry.n += 1;
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, limit)
    .map((e) => `${tag(e.label)} (${e.n}x)`)
    .join(', ');
}

/** Função pura: linhas entram (mais novas primeiro), texto sai. */
export function buildRecordDigest(input: DigestInput): string {
  const { logs, totalLogs, learnings, doses } = input;
  const of = (type: string) => logs.filter((l) => l.log_type === type);
  const parts: string[] = [];

  if (totalLogs > logs.length) {
    parts.push(`(Detalhes dos ${logs.length} registros mais recentes, de ${totalLogs} no período.)`);
  }

  const weeks = new Map<string, { mood: number[]; hours: number[]; wakings: number[]; crises: number }>();
  const week = (at: Date) => {
    const key = weekOf(at);
    const w = weeks.get(key) ?? { mood: [], hours: [], wakings: [], crises: 0 };
    weeks.set(key, w);
    return w;
  };
  for (const log of logs) {
    const at = new Date(log.occurred_at);
    const data = log.data ?? {};
    if (log.log_type === 'mood') {
      const level = num(data.level);
      if (level !== null) week(at).mood.push(level);
    } else if (log.log_type === 'sleep') {
      const hours = sleepHours(data.bedtime, data.waketime);
      const wakings = num(data.wakings);
      if (hours !== null) week(at).hours.push(hours);
      if (wakings !== null) week(at).wakings.push(wakings);
    } else if (log.log_type === 'abc') {
      week(at).crises += 1;
    }
  }
  if (weeks.size > 0) {
    const lines = [...weeks.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, MAX_WEEKS)
      .map(([monday, w]) => {
        const facts = [
          w.mood.length ? `humor médio ${oneDecimal(mean(w.mood))} (${w.mood.length} registros)` : null,
          w.hours.length ? `sono médio ${oneDecimal(mean(w.hours))} h (${w.hours.length} noites)` : null,
          w.wakings.length ? `acordou em média ${oneDecimal(mean(w.wakings))}x por noite` : null,
          w.crises ? `${w.crises} registro(s) de comportamento ou crise` : null,
        ].filter(Boolean);
        return `- Semana de ${shortDay(monday)}: ${facts.length ? facts.join('; ') : 'sem humor, sono ou crise com detalhe'}`;
      });
    parts.push(`SEMANA A SEMANA (humor de 1, muito difícil, a 5, muito bem):\n${lines.join('\n')}`);
  }

  const crises = of('abc');
  if (crises.length > 0) {
    const lines = crises.slice(0, MAX_CRISES).map((log) => {
      const d = log.data ?? {};
      const helped = list(d.helped);
      const facts = [
        str(d.antecedent) ? `antes: ${tag(str(d.antecedent) as string)}` : null,
        str(d.behavior) ? `o que aconteceu: ${tag(str(d.behavior) as string)}` : null,
        str(d.consequence) ? `depois: ${tag(str(d.consequence) as string)}` : null,
        num(d.intensity) !== null ? `intensidade ${num(d.intensity)}/5` : null,
        helped.length ? `o que ajudou: ${helped.map(tag).join(', ')}` : null,
      ].filter(Boolean);
      return `- ${stamp(new Date(log.occurred_at))}: ${facts.join('; ') || 'sem detalhes'}`;
    });
    const more = crises.length > MAX_CRISES ? ` (as ${MAX_CRISES} mais recentes de ${crises.length})` : '';
    parts.push(`COMPORTAMENTO E CRISES${more}:\n${lines.join('\n')}`);
  }

  const accepted = top(of('food').flatMap((l) => list(l.data?.accepted)), MAX_FOODS);
  const refused = top(of('food').flatMap((l) => list(l.data?.refused)), MAX_FOODS);
  const ate = (n: number) => of('food').filter((l) => num(l.data?.amount) === n).length;
  const meals = ate(1) + ate(2) + ate(3);
  const amounts = meals > 0 && `- Refeições anotadas: comeu bem ${ate(3)}, comeu pouco ${ate(2)}, recusou ${ate(1)}`;
  if (accepted || refused || amounts) {
    parts.push(`ALIMENTAÇÃO:\n${[amounts, accepted && `- Aceitou: ${accepted}`, refused && `- Recusou: ${refused}`].filter(Boolean).join('\n')}`);
  }

  if (learnings.length > 0) {
    const labels: Record<string, string> = { effective: 'funcionou', ineffective: 'não funcionou' };
    const lines = learnings.slice(0, MAX_LEARNINGS).map((l) => {
      const action = l.action_taken ? `; o que foi feito: ${tag(l.action_taken)}` : '';
      return `- ${labels[l.outcome] ?? 'sem conclusão'}: ${tag(l.title)}${action}${l.applied_count > 0 ? `; usado ${l.applied_count}x` : ''}`;
    });
    parts.push(`O QUE A FAMÍLIA JÁ APRENDEU:\n${lines.join('\n')}`);
  }

  if (doses.length > 0) {
    parts.push(
      `DOSES MARCADAS COMO DADAS (a falta de marca não significa dose esquecida):\n${doses
        .map((d) => `- ${tag(d.name)}: ${d.doses} dose(s) em ${d.days} dia(s)`)
        .join('\n')}`,
    );
  }

  const notes = logs.filter((l) => str(l.notes)).slice(0, MAX_NOTES);
  if (notes.length > 0) {
    parts.push(`ANOTAÇÕES RECENTES:\n${notes.map((l) => `- ${stamp(new Date(l.occurred_at))}: ${tag(l.notes as string)}`).join('\n')}`);
  }

  return parts.join('\n\n');
}

export interface RecordDigestSource {
  digest(userId: string, childId: string, periodDays: number): Promise<string>;
}

export class RecordDigestService implements RecordDigestSource {
  constructor(private readonly pool: Pick<Pool, 'query'>) {}

  async digest(userId: string, childId: string, periodDays: number): Promise<string> {
    const ownerId = await resolveChildOwner(this.pool, childId, userId);
    const params = [ownerId, childId, startOfAppDayDaysAgo(periodDays).toISOString()];
    const logs = await this.pool.query<DigestLog & { total: string }>(
      `SELECT log_type, occurred_at, data, notes, COUNT(*) OVER () AS total
         FROM daily_logs WHERE user_id = $1 AND child_id = $2 AND occurred_at >= $3
        ORDER BY occurred_at DESC LIMIT ${MAX_LOGS}`,
      params,
    );
    const learnings = await this.pool.query<DigestLearning>(
      `SELECT title, outcome, action_taken, applied_count FROM learnings
        WHERE user_id = $1 AND child_id = $2 AND status = 'active'
        ORDER BY applied_count DESC, learned_at DESC LIMIT ${MAX_LEARNINGS}`,
      params.slice(0, 2),
    );
    const doses = await this.pool.query<DigestDose>(
      `SELECT m.name, COUNT(*)::int AS doses,
              COUNT(DISTINCT (d.given_at AT TIME ZONE '${APP_TIME_ZONE}')::date)::int AS days
         FROM medication_doses d JOIN medications m ON m.id = d.medication_id
        WHERE d.user_id = $1 AND d.child_id = $2 AND d.given_at >= $3
        GROUP BY m.id, m.name ORDER BY doses DESC LIMIT 10`,
      params,
    );
    return buildRecordDigest({
      logs: logs.rows,
      totalLogs: Number(logs.rows[0]?.total ?? 0),
      learnings: learnings.rows,
      doses: doses.rows,
    });
  }
}
