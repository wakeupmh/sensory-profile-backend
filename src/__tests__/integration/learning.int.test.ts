import { randomUUID } from 'crypto';
import request from 'supertest';
import express, { NextFunction, Request, Response } from 'express';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import pool from 'infrastructure/database/connection';
import { runWithScope } from 'infrastructure/database/requestScope';
import { PgLearningRepository } from 'infrastructure/repositories/PgLearningRepository';
import { LearningService } from 'application/services/LearningService';
import { LearningController } from 'interfaces/http/controllers/LearningController';
import { errorHandler } from 'infrastructure/utils/errors/ErrorHandler';
import { NotFoundError, ServiceUnavailableError } from 'infrastructure/utils/errors/CustomErrors';

const ownerA = `owner-a-${randomUUID().slice(0, 8)}`;
const ownerB = `owner-b-${randomUUID().slice(0, 8)}`;
const memberA = `member-a-${randomUUID().slice(0, 8)}`;
const childA = randomUUID();
const childB = randomUUID();
const childOtherOwner = randomUUID();

const repo = new PgLearningRepository();
const service = new LearningService(repo, pool);

beforeAll(async () => {
  await pool.query(
    `INSERT INTO children (id, user_id, name, birth_date) VALUES
      ($1, $2, 'Criança A', '2020-01-01'),
      ($3, $2, 'Criança B', '2021-05-10'),
      ($4, $5, 'Criança Outro', '2019-03-15')`,
    [childA, ownerA, childB, childOtherOwner, ownerB],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM children WHERE id = ANY($1::uuid[])`, [
    [childA, childB, childOtherOwner],
  ]);
  await pool.end();
});

describe('LearningService + PgLearningRepository (Postgres integration)', () => {
  test('CRUD lifecycle, defaults, search escaping (%, _, \\), pagination, and clear-on-null', async () => {
    const created = await runWithScope({ actingUserId: ownerA }, () =>
      service.create(
        {
          childId: childA,
          category: 'sensory',
          title: '50% menos ruído com abafador',
          summary: 'Usar abafador_acústico\\v2 reduziu crises no mercado.',
          context: 'Supermercado movimentado',
          actionTaken: 'Colocar abafador antes da entrada',
          tags: ['auditivo', 'mercado'],
          confidence: 5,
        },
        ownerA,
      ),
    );

    expect(created.getUserId()).toBe(ownerA);
    expect(created.getAuthorUserId()).toBeNull();
    expect(created.getStatus()).toBe('active');
    expect(created.getOutcome()).toBe('effective');
    expect(created.getSourceType()).toBe('manual');
    expect(created.getAppliedCount()).toBe(0);
    expect(created.getLastAppliedAt()).toBeNull();
    expect(created.getLearnedAt()).toBeInstanceOf(Date);
    expect(created.getTags()).toEqual(['auditivo', 'mercado']);

    // Second item for pagination & search discrimination
    const second = await service.create(
      {
        childId: childA,
        category: 'routine',
        outcome: 'hypothesis',
        title: 'Quadro visual matinal',
        summary: 'Testando rotina com cartões antes da escola.',
        learnedAt: new Date(Date.now() - 60_000),
      },
      ownerA,
    );

    // Search escaping: literal '50%' should match ONLY the first entry, not act as wildcard
    const percentSearch = await service.list(ownerA, { childId: childA, search: '50%' });
    expect(percentSearch.total).toBe(1);
    expect(percentSearch.data.map((l) => l.getId())).toEqual([created.getId()]);

    // Literal '_' and '\' escaping
    const underscoreSearch = await service.list(ownerA, { childId: childA, search: 'acústico\\v2' });
    expect(underscoreSearch.total).toBe(1);
    expect(underscoreSearch.data[0].getId()).toBe(created.getId());

    // Pagination
    const page1 = await service.list(ownerA, { childId: childA, page: 1, limit: 1 });
    expect(page1.total).toBe(2);
    expect(page1.data).toHaveLength(1);
    expect(page1.data[0].getId()).toBe(created.getId());

    const page2 = await service.list(ownerA, { childId: childA, page: 2, limit: 1 });
    expect(page2.total).toBe(2);
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0].getId()).toBe(second.getId());

    // Update: status -> archived, clear-on-null context -> null, preserve title
    const updated = await service.update(
      created.getId(),
      { status: 'archived', context: null },
      ownerA,
    );
    expect(updated.getStatus()).toBe('archived');
    expect(updated.getContext()).toBeNull();
    expect(updated.getTitle()).toBe('50% menos ruído com abafador');

    // recordApplication increments appliedCount and sets lastAppliedAt
    const applied = await service.recordApplication(created.getId(), ownerA);
    expect(applied.getAppliedCount()).toBe(1);
    expect(applied.getLastAppliedAt()).toBeInstanceOf(Date);

    // Delete
    await service.remove(created.getId(), ownerA);
    await service.remove(second.getId(), ownerA);
    await expect(service.getById(created.getId(), ownerA)).rejects.toThrow(NotFoundError);
  });

  test('delegation scope isolates reads, updates, recordApplication, and deletes to delegated child', async () => {
    const learningA = await service.create(
      {
        childId: childA,
        category: 'behavior',
        title: 'Aprendizado A',
        summary: 'Resumo A',
      },
      ownerA,
    );
    const learningB = await service.create(
      {
        childId: childB,
        category: 'behavior',
        title: 'Aprendizado B',
        summary: 'Resumo B',
      },
      ownerA,
    );

    await runWithScope({ restrictedToChildId: childA, actingUserId: 'caregiver-1' }, async () => {
      const listRes = await service.list(ownerA, { childId: childA });
      expect(listRes.data.map((l) => l.getId())).toContain(learningA.getId());
      expect(listRes.data.map((l) => l.getId())).not.toContain(learningB.getId());

      await expect(service.getById(learningB.getId(), ownerA)).rejects.toThrow(NotFoundError);
      await expect(service.recordApplication(learningB.getId(), ownerA)).rejects.toThrow(NotFoundError);
      await expect(service.update(learningB.getId(), { title: 'X' }, ownerA)).rejects.toThrow(NotFoundError);
      await expect(service.remove(learningB.getId(), ownerA)).rejects.toThrow(NotFoundError);

      const appliedA = await service.recordApplication(learningA.getId(), ownerA);
      expect(appliedA.getAppliedCount()).toBe(1);
    });

    await service.remove(learningA.getId(), ownerA);
    await service.remove(learningB.getId(), ownerA);
  });

  test('care-team scope stamps authorUserId on create, allows read/apply, restricts write/delete to own authored rows', async () => {
    const ownerEntry = await service.create(
      {
        childId: childA,
        category: 'medical',
        title: 'Registro dos pais',
        summary: 'Criado pelo responsável',
      },
      ownerA,
    );

    let memberEntryId = '';
    await runWithScope({ careTeamChildIds: [childA], actingUserId: memberA }, async () => {
      const memberEntry = await service.create(
        {
          childId: childA,
          category: 'therapy',
          title: 'Registro da fono',
          summary: 'Criado pela equipe de cuidado',
        },
        memberA,
      );
      memberEntryId = memberEntry.getId();

      // Owner remains ownerA; authorUserId is memberA
      expect(memberEntry.getUserId()).toBe(ownerA);
      expect(memberEntry.getAuthorUserId()).toBe(memberA);

      // Member can list and apply owner's learning
      const listRes = await service.list(memberA, { childId: childA });
      expect(listRes.data.map((l) => l.getId())).toEqual(
        expect.arrayContaining([ownerEntry.getId(), memberEntryId]),
      );

      const appliedOwner = await service.recordApplication(ownerEntry.getId(), memberA);
      expect(appliedOwner.getAppliedCount()).toBe(1);

      // Member cannot edit or delete owner's entry (including empty PATCH {})
      await expect(service.update(ownerEntry.getId(), { title: 'Hack' }, memberA)).rejects.toThrow(NotFoundError);
      await expect(service.update(ownerEntry.getId(), {}, memberA)).rejects.toThrow(NotFoundError);
      await expect(service.remove(ownerEntry.getId(), memberA)).rejects.toThrow(NotFoundError);

      // Member can edit (including empty PATCH {}) and delete their own authored entry
      const noopOwn = await service.update(memberEntryId, {}, memberA);
      expect(noopOwn.getId()).toBe(memberEntryId);
      const updatedOwn = await service.update(memberEntryId, { status: 'archived' }, memberA);
      expect(updatedOwn.getStatus()).toBe('archived');
      await service.remove(memberEntryId, memberA);
    });

    await service.remove(ownerEntry.getId(), ownerA);
  });

  test('extractSuggestions queries child records, strips markdown fences, validates JSON, and maps Bedrock failures to 503', async () => {
    // Rejects unauthorized child
    await expect(service.extractSuggestions(childOtherOwner, ownerA, 30)).rejects.toThrow(NotFoundError);

    // Returns [] when child has no recent logs/sessions/reports
    const emptySuggestions = await service.extractSuggestions(childA, ownerA, 30);
    expect(emptySuggestions).toEqual([]);

    // Insert a daily_log so Bedrock invocation path executes
    const logId = randomUUID();
    await pool.query(
      `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at, data, notes)
       VALUES ($1, $2, $3, 'mood', NOW(), '{"level": 4}'::jsonb, 'Ficou calmo com música suave')`,
      [logId, ownerA, childA],
    );

    try {
      // Missing AWS_REGION maps to ServiceUnavailableError('bedrock')
      const prevRegion = process.env.AWS_REGION;
      const prevDefaultRegion = process.env.AWS_DEFAULT_REGION;
      delete process.env.AWS_REGION;
      delete process.env.AWS_DEFAULT_REGION;
      const noRegionService = new LearningService(repo, pool);
      await expect(noRegionService.extractSuggestions(childA, ownerA, 30)).rejects.toThrow(
        ServiceUnavailableError,
      );
      if (prevRegion !== undefined) process.env.AWS_REGION = prevRegion;
      if (prevDefaultRegion !== undefined) process.env.AWS_DEFAULT_REGION = prevDefaultRegion;

      // Markdown fenced valid JSON succeeds
      const fencedPayload = [
        '```json',
        JSON.stringify([
          {
            category: 'sensory',
            outcome: 'effective',
            title: 'Música suave ajuda na regulação',
            summary: 'Ambiente com música suave manteve humor estável (nível 4).',
            context: 'Final da tarde',
            actionTaken: 'Colocar música instrumental baixa',
            tags: ['auditivo', 'regulação'],
            confidence: 4,
            sourceType: 'daily_log',
            sourceId: logId,
          },
        ]),
        '```',
      ].join('\n');

      const okClient = {
        send: jest.fn().mockResolvedValue({
          output: { message: { role: 'assistant', content: [{ text: fencedPayload }] } },
        }),
      } as unknown as BedrockRuntimeClient;

      const aiService = new LearningService(repo, pool, okClient);
      const suggestions = await aiService.extractSuggestions(childA, ownerA, 30);
      expect(suggestions).toHaveLength(1);
      expect(suggestions[0]).toMatchObject({
        category: 'sensory',
        outcome: 'effective',
        title: 'Música suave ajuda na regulação',
        sourceType: 'daily_log',
        sourceId: logId,
      });

      // Explanatory prose wrapping JSON array + non-UUID sourceId + tags: null are tolerated cleanly
      const proseWrappedPayload = [
        'Com base nos registros recentes, seguem os aprendizados:',
        JSON.stringify([
          {
            category: 'routine',
            outcome: 'effective',
            title: 'Aviso prévio reduz resistência',
            summary: 'Avisar 5 minutos antes de trocar de atividade facilitou a transição.',
            tags: null,
            sourceType: 'daily_log',
            sourceId: '',
          },
          {
            category: 'sensory',
            outcome: 'hypothesis',
            title: 'Luz baixa à noite',
            summary: 'Diminuir luzes antes de dormir pode ajudar no sono.',
            tags: ['sono'],
            sourceType: 'ai_extracted',
            sourceId: 'daily_log-not-a-uuid',
          },
        ]),
        'Essas sugestões foram extraídas dos últimos 30 dias.',
      ].join('\n\n');

      const resilientClient = {
        send: jest.fn().mockResolvedValue({
          output: { message: { role: 'assistant', content: [{ text: proseWrappedPayload }] } },
        }),
      } as unknown as BedrockRuntimeClient;

      const resilientService = new LearningService(repo, pool, resilientClient);
      const resilientSuggestions = await resilientService.extractSuggestions(childA, ownerA, 30);
      expect(resilientSuggestions).toHaveLength(2);
      expect(resilientSuggestions[0]).toMatchObject({
        title: 'Aviso prévio reduz resistência',
        tags: [],
        sourceId: null,
      });
      expect(resilientSuggestions[1]).toMatchObject({
        title: 'Luz baixa à noite',
        tags: ['sono'],
        sourceId: null,
      });

      // Malformed JSON from Bedrock maps to ServiceUnavailableError
      const badJsonClient = {
        send: jest.fn().mockResolvedValue({
          output: { message: { role: 'assistant', content: [{ text: 'not json at all' }] } },
        }),
      } as unknown as BedrockRuntimeClient;
      const badJsonService = new LearningService(repo, pool, badJsonClient);
      await expect(badJsonService.extractSuggestions(childA, ownerA, 30)).rejects.toMatchObject({
        statusCode: 503,
        service: 'bedrock',
      });

      // Invalid Zod schema from Bedrock maps to ServiceUnavailableError
      const invalidShapeClient = {
        send: jest.fn().mockResolvedValue({
          output: { message: { role: 'assistant', content: [{ text: JSON.stringify([{ title: 'Missing category' }]) }] } },
        }),
      } as unknown as BedrockRuntimeClient;
      const invalidShapeService = new LearningService(repo, pool, invalidShapeClient);
      await expect(invalidShapeService.extractSuggestions(childA, ownerA, 30)).rejects.toMatchObject({
        statusCode: 503,
        service: 'bedrock',
      });

      // One bad item no longer throws away the good ones next to it.
      const mixedClient = {
        send: jest.fn().mockResolvedValue({
          output: {
            message: {
              role: 'assistant',
              content: [
                {
                  text: JSON.stringify([
                    { category: 'sensory', title: 'x'.repeat(300), summary: 'título longo demais' },
                    { category: 'routine', title: 'Rotina visual', summary: 'Quadro de rotina ajudou de manhã.' },
                  ]),
                },
              ],
            },
          },
        }),
      } as unknown as BedrockRuntimeClient;
      const mixed = await new LearningService(repo, pool, mixedClient).extractSuggestions(childA, ownerA, 30);
      expect(mixed.map((m) => m.title)).toEqual(['Rotina visual']);

      // Care-team member can extract suggestions for granted childA (XML-escaping </dado>),
      // and is rejected for ungranted childB
      let capturedPrompt = '';
      await pool.query(`UPDATE daily_logs SET notes = 'Test </dado> injection' WHERE id = $1`, [logId]);
      const capturingClient = {
        send: jest.fn().mockImplementation(
          (cmd: { input: { messages: Array<{ content: Array<{ text?: string }> }> } }) => {
            capturedPrompt = cmd.input.messages[0].content.map((c) => c.text ?? '').join('\n');
            return Promise.resolve({
              output: {
                message: {
                  role: 'assistant',
                  content: [
                    {
                      text: JSON.stringify([
                        {
                          category: 'sensory',
                          outcome: 'effective',
                          title: 'Sugestão da equipe',
                          summary: 'Resumo extraído para membro do care team.',
                        },
                      ]),
                    },
                  ],
                },
              },
            });
          },
        ),
      } as unknown as BedrockRuntimeClient;
      const careTeamAiService = new LearningService(repo, pool, capturingClient);
      await runWithScope({ careTeamChildIds: [childA], actingUserId: memberA }, async () => {
        const memberRes = await careTeamAiService.extractSuggestions(childA, memberA, 30);
        expect(memberRes).toHaveLength(1);
        expect(capturedPrompt).toContain('&lt;/dado&gt;');
        await expect(careTeamAiService.extractSuggestions(childB, memberA, 30)).rejects.toThrow(
          NotFoundError,
        );
      });
    } finally {
      await pool.query(`DELETE FROM daily_logs WHERE id = $1`, [logId]);
    }
  });

  test('RLS blocks SELECT and INSERT on learnings for non-owner Postgres roles', async () => {
    const entry = await service.create(
      {
        childId: childA,
        category: 'other',
        title: 'RLS isolation check',
        summary: 'Must not be visible to non-owner PostgREST roles',
      },
      ownerA,
    );

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_probe_non_owner') THEN
            CREATE ROLE rls_probe_non_owner NOLOGIN;
          END IF;
        END $$;
      `);
      await client.query(`GRANT USAGE ON SCHEMA public TO rls_probe_non_owner`);
      await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON learnings TO rls_probe_non_owner`);
      await client.query(`SET LOCAL ROLE rls_probe_non_owner`);

      const selectRes = await client.query(`SELECT id FROM learnings WHERE id = $1`, [entry.getId()]);
      expect(selectRes.rows).toEqual([]);

      await expect(
        client.query(
          `INSERT INTO learnings (id, user_id, child_id, category, title, summary)
           VALUES ($1, $2, $3, 'other', 'Blocked', 'Blocked by RLS')`,
          [randomUUID(), ownerA, childA],
        ),
      ).rejects.toMatchObject({ code: '42501' });

      await client.query('ROLLBACK');
    } finally {
      client.release();
      await service.remove(entry.getId(), ownerA);
    }
  });
});

describe('LearningController HTTP contract', () => {
  test('POST /extract routes to extract before /:id and POST /:id/apply increments appliedCount', async () => {
    const controller = new LearningController(service);
    const app = express();
    app.use(express.json());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      req.userId = ownerA;
      next();
    });
    app.post('/api/learnings/extract', controller.extract.bind(controller));
    app.get('/api/learnings', controller.list.bind(controller));
    app.get('/api/learnings/:id', controller.getById.bind(controller));
    app.post('/api/learnings', controller.create.bind(controller));
    app.patch('/api/learnings/:id', controller.update.bind(controller));
    app.delete('/api/learnings/:id', controller.remove.bind(controller));
    app.post('/api/learnings/:id/apply', controller.recordApplied.bind(controller));
    app.use(errorHandler);

    const extractRes = await request(app)
      .post('/api/learnings/extract')
      .send({ childId: childA, periodDays: 14 });
    expect(extractRes.status).toBe(200);
    expect(extractRes.body.success).toBe(true);
    expect(extractRes.body.data).toEqual([]);

    const createRes = await request(app)
      .post('/api/learnings')
      .send({
        childId: childA,
        category: 'factory',
        title: 'Executar lint antes de build',
        summary: 'Evita regressões de estilo no CI.',
        appliedCount: 999,
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.appliedCount).toBe(0);
    const createdId = createRes.body.data.id as string;

    const applyRes = await request(app).post(`/api/learnings/${createdId}/apply`).send({});
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.data.appliedCount).toBe(1);
    expect(applyRes.body.data.lastAppliedAt).toBeTruthy();

    // Concurrent POST /:id/apply requests increment atomically without lost updates
    const concurrentApply = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post(`/api/learnings/${createdId}/apply`).send({})),
    );
    expect(concurrentApply.every((r) => r.status === 200)).toBe(true);

    const patchRes = await request(app)
      .patch(`/api/learnings/${createdId}`)
      .send({
        status: 'archived',
        appliedCount: 500,
        lastAppliedAt: '2000-01-01T00:00:00.000Z',
        userId: 'spoofed-user',
        authorUserId: 'spoofed-author',
        childId: childB,
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.status).toBe('archived');
    expect(patchRes.body.data.appliedCount).toBe(11);
    expect(patchRes.body.data.userId).toBe(ownerA);
    expect(patchRes.body.data.authorUserId).toBeNull();
    expect(patchRes.body.data.childId).toBe(childA);

    const listRes = await request(app).get('/api/learnings').query({ childId: childA, status: 'archived' });
    expect(listRes.status).toBe(200);
    expect(listRes.body.total).toBe(1);
    expect(listRes.body.data).toHaveLength(1);

    const delRes = await request(app).delete(`/api/learnings/${createdId}`);
    expect(delRes.status).toBe(204);
  });
});
