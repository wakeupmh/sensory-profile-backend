/**
 * Padrões de crise contra o Postgres de verdade: a duração média e "o que mais
 * ajudou" saem de `data.durationMinutes` e `data.helped` dos registros ABC.
 * Formatos estranhos (texto no lugar de número, objeto no lugar de lista) são
 * ignorados em vez de quebrar a consulta.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { BehaviorInsightsService } from 'application/services/BehaviorInsightsService';

const tag = randomUUID().slice(0, 8);
const owner = `crisis-owner-${tag}`;
const childId = randomUUID();
const emptyChildId = randomUUID();
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

const crisis = (data: Record<string, unknown>, when = daysAgo(1)) => ({
  data: { antecedent: 'não informado', behavior: 'Crise', consequence: 'não informado', ...data },
  when,
});

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Lia', '2019-01-01'), ($3, $2, 'Téo', '2020-01-01')`,
    [childId, owner, emptyChildId],
  );
  const rows = [
    crisis({ durationMinutes: 10, helped: ['Luz baixa', 'Cobertor'] }),
    crisis({ durationMinutes: 20, helped: ['luz baixa '] }),
    crisis({ durationMinutes: 'muito', helped: { a: 1 } }),
    crisis({ helped: ['Luz baixa', ''] }),
    // Fora do período: não conta.
    crisis({ durationMinutes: 300, helped: ['Música'] }, daysAgo(90)),
  ];
  for (const r of rows) {
    await pool.query(
      `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at, data, notes)
       VALUES ($1, $2, $3, 'abc', $4, $5, NULL)`,
      [randomUUID(), owner, childId, r.when, JSON.stringify(r.data)],
    );
  }
});

afterAll(async () => {
  await pool.query(`DELETE FROM daily_logs WHERE user_id = $1`, [owner]);
  await pool.query(`DELETE FROM children WHERE user_id = $1`, [owner]);
  await pool.end();
});

describe('padrões de crise', () => {
  const service = new BehaviorInsightsService(pool);

  it('calcula a duração média e o que mais ajudou, ignorando formatos estranhos', async () => {
    const insights = await service.getInsights(childId, owner, 30);
    expect(insights.totalIncidents).toBe(4);
    expect(insights.averageDurationMinutes).toBe(15);
    expect(insights.topHelped).toEqual([
      { value: 'Luz baixa', count: 3 },
      { value: 'Cobertor', count: 1 },
    ]);
  });

  it('sem crises com esses dados, devolve vazio', async () => {
    const insights = await service.getInsights(emptyChildId, owner, 30);
    expect(insights.averageDurationMinutes).toBeNull();
    expect(insights.topHelped).toEqual([]);
  });
});
