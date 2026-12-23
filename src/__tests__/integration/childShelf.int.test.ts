/**
 * A tela única da criança só mostra o que tem conteúdo: a contagem precisa
 * bater com o banco de verdade, e nunca somar outra criança ou outro dono.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { ChildProfileService } from 'application/services/ChildProfileService';

const owner = 'shelf-owner-' + randomUUID().slice(0, 8);
const childId = randomUUID();
const siblingId = randomUUID();
const service = new ChildProfileService(pool);

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Com coisas', '2019-01-01'), ($3, $2, 'Sem nada', '2018-01-01')`,
    [childId, owner, siblingId],
  );
  await pool.query(
    `INSERT INTO medications (id, user_id, child_id, name, active) VALUES ($1, $3, $4, 'Melatonina', true), ($2, $3, $4, 'Antigo', false)`,
    [randomUUID(), randomUUID(), owner, childId],
  );
  // Muito além do período das estatísticas: ainda é conteúdo.
  await pool.query(
    `INSERT INTO therapy_sessions (id, user_id, child_id, therapy_type, occurred_at) VALUES ($1, $2, $3, 'fono', NOW() - INTERVAL '2 years')`,
    [randomUUID(), owner, childId],
  );
});

afterAll(async () => {
  await pool.query('DELETE FROM children WHERE id = ANY($1)', [[childId, siblingId]]);
  await pool.end();
});

test('conta o que existe, desde sempre, e só o que vale agora', async () => {
  const { shelf, stats } = await service.getProfile(childId, owner);
  expect(shelf).toEqual({
    logs: 0, assessments: 0, medications: 1, conditions: 0, appointments: 0, therapySessions: 1, educationPlans: 0,
    schoolMessages: 0, goals: 0, learnings: 0, milestones: 0, documents: 0, forms: 0,
  });
  expect(stats.therapySessionCount).toBe(0);
});

test('a outra criança do mesmo dono continua vazia', async () => {
  const { shelf } = await service.getProfile(siblingId, owner);
  expect(Object.values(shelf).every((n) => n === 0)).toBe(true);
});
