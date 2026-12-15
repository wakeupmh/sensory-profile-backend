/**
 * Resumo de IA com dono e autor, contra Postgres real.
 *
 * O membro do care team gera e lê o resumo sob concessão: o dado fica com o
 * DONO (user_id), e quem gerou fica em author_user_id. Um membro revogado não
 * gera nem lê — a checagem da concessão vem antes de qualquer gravação ou
 * consulta.
 */
import { randomUUID } from 'crypto';
import pool from 'infrastructure/database/connection';
import { PgAiSummaryRepository } from 'infrastructure/repositories/PgAiSummaryRepository';
import { AiSummaryHistoryService } from 'application/services/AiSummaryHistoryService';
import { AISummaryService } from 'application/services/AISummaryService';
import { NotFoundError } from 'infrastructure/utils/errors/CustomErrors';
import { runWithScope } from 'infrastructure/database/requestScope';

const owner = 'owner-' + randomUUID().slice(0, 8);
const member = 'member-' + randomUUID().slice(0, 8);
const childId = randomUUID();

const generateSummaryWithMeta = jest.fn(async () => ({
  content: 'resumo gerado',
  periodFrom: new Date('2026-01-01T00:00:00Z'),
  periodTo: new Date('2026-03-31T00:00:00Z'),
}));
const aiService = { generateSummaryWithMeta, getModelId: () => 'test-model' } as unknown as AISummaryService;
const service = new AiSummaryHistoryService(new PgAiSummaryRepository(), aiService);

/** Escopo que o care team monta para um membro com concessão ativa nesta criança. */
const asGranted = <T>(fn: () => Promise<T>) =>
  runWithScope({ actingUserId: member, careTeamChildIds: [childId] }, fn);
/** Mesmo membro, depois da revogação: nenhuma criança concedida. */
const asRevoked = <T>(fn: () => Promise<T>) =>
  runWithScope({ actingUserId: member, careTeamChildIds: [] }, fn);

const rowsFor = async (userId: string) =>
  (await pool.query(`SELECT user_id, author_user_id FROM ai_summaries WHERE child_id = $1 AND user_id = $2`, [
    childId,
    userId,
  ])).rows;

beforeAll(async () => {
  await pool.query(`INSERT INTO children (id, user_id, name, birth_date) VALUES ($1, $2, 'Ana', '2019-01-01')`, [
    childId,
    owner,
  ]);
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = $1`, [childId]);
  await pool.end();
});

describe('resumo de IA: dono e autor', () => {
  it('membro com concessão gera: a linha é do dono e registra o membro como autor', async () => {
    const saved = await asGranted(() => service.generateAndSave(member, childId, 90));
    expect(saved.getChildId()).toBe(childId);
    expect(generateSummaryWithMeta).toHaveBeenCalledTimes(1);

    const rows = (await pool.query(`SELECT user_id, author_user_id FROM ai_summaries WHERE id = $1`, [saved.getId()]))
      .rows;
    expect(rows).toEqual([{ user_id: owner, author_user_id: member }]);
  });

  it('o dono vê o resumo que o membro gerou', async () => {
    const page = await service.list(childId, owner, 1, 20);
    expect(page.total).toBe(1);
    expect(page.data[0].getChildId()).toBe(childId);
  });

  it('o membro com concessão também lista o que gerou', async () => {
    const page = await asGranted(() => service.list(childId, member, 1, 20));
    expect(page.total).toBe(1);
  });

  it('membro revogado não lista o resumo', async () => {
    await expect(asRevoked(() => service.list(childId, member, 1, 20))).rejects.toThrow(NotFoundError);
  });

  it('membro revogado não gera e não grava nada', async () => {
    const before = generateSummaryWithMeta.mock.calls.length;
    await expect(asRevoked(() => service.generateAndSave(member, childId, 90))).rejects.toThrow(NotFoundError);
    expect(generateSummaryWithMeta.mock.calls.length).toBe(before);
    expect(await rowsFor(member)).toEqual([]);
  });

  it('o dono gerando o próprio resumo não grava autor', async () => {
    await service.generateAndSave(owner, childId, 90);
    const own = (await pool.query(
      `SELECT user_id, author_user_id FROM ai_summaries WHERE child_id = $1 AND author_user_id IS NULL`,
      [childId],
    )).rows;
    expect(own).toEqual([{ user_id: owner, author_user_id: null }]);
  });
});
