import { CareHandoffService, cleanHandoffNote, HANDOFF_NOTE_MAX } from '../CareHandoffService';
import { CareHandoffRepository, NewCareHandoff } from '../../../infrastructure/repositories/PgCareHandoffRepository';
import { CareHandoffProps } from '../../../domain/entities/CareHandoff';
import { HandoffLogInput } from '../../../domain/handoff/handoffSummary';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import { NotFoundError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';

const CHILD = '11111111-2222-4333-8444-555555555555';
const OWNER = 'owner-1';
const NANNY = 'nanny-1';
const NOW = new Date('2026-12-14T18:00:00Z');

function fakeRepo(seed: CareHandoffProps[] = [], logs: HandoffLogInput[] = []) {
  const rows = [...seed];
  const repo = {
    rows,
    logsCalls: [] as Array<[string, string, Date, Date]>,
    listLogsBetween: jest.fn(async (o: string, c: string, from: Date, to: Date) => {
      repo.logsCalls.push([o, c, from, to]);
      return logs;
    }),
    listDosesBetween: jest.fn(async () => []),
    lastHandoffAt: jest.fn(async () => (rows[0] ? rows[0].createdAt : null)),
    create: jest.fn(async (input: NewCareHandoff) => {
      const row: CareHandoffProps = { ...input, createdAt: NOW };
      rows.unshift(row);
      return row;
    }),
    listForChild: jest.fn(async () => rows),
    deleteAuthored: jest.fn(async (id: string, _o: string, _c: string, author: string) => {
      const i = rows.findIndex((r) => r.id === id && r.authorUserId === author);
      if (i >= 0) rows.splice(i, 1);
      return i >= 0;
    }),
    careTeamMemberName: jest.fn(async () => 'Tia Ana'),
  };
  return repo;
}

const pool = {
  query: jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM children WHERE id = $1 AND user_id = $2')) {
      return { rows: params[0] === CHILD && params[1] === OWNER ? [{ '?column?': 1 }] : [] };
    }
    throw new Error(`unexpected: ${sql}`);
  }),
};

const LOGS: HandoffLogInput[] = [
  { logType: 'mood', occurredAt: new Date('2026-12-14T15:00:00Z'), data: { level: 2 }, notes: null },
];

describe('cleanHandoffNote', () => {
  test('aceita ausente, nulo e vazio como sem recado', () => {
    expect(cleanHandoffNote(undefined)).toBeNull();
    expect(cleanHandoffNote(null)).toBeNull();
    expect(cleanHandoffNote('   ')).toBeNull();
  });
  test('recusa tipo errado e tamanho acima do limite', () => {
    expect(() => cleanHandoffNote(3)).toThrow(ValidationError);
    expect(() => cleanHandoffNote('x'.repeat(HANDOFF_NOTE_MAX + 1))).toThrow(ValidationError);
    expect(cleanHandoffNote('x'.repeat(HANDOFF_NOTE_MAX))).toHaveLength(HANDOFF_NOTE_MAX);
  });
});

describe('CareHandoffService', () => {
  beforeEach(() => pool.query.mockClear());

  test('draft: período desde as 12 horas quando não há turno anterior, sem gravar', async () => {
    const repo = fakeRepo([], LOGS);
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    const draft = await service.draft(CHILD, OWNER);
    expect(draft.periodStart).toBe('2026-12-14T06:00:00.000Z');
    expect(draft.previousHandoffAt).toBeNull();
    expect(repo.logsCalls[0]).toEqual([OWNER, CHILD, new Date('2026-12-14T06:00:00Z'), NOW]);
    expect(repo.create).not.toHaveBeenCalled();
  });

  test('draft: período começa no turno anterior quando existe', async () => {
    const last = { id: 'a', userId: OWNER, childId: CHILD, authorUserId: OWNER, authorName: null, periodStart: NOW, periodEnd: NOW, summary: { items: [] }, note: null, createdAt: new Date('2026-12-14T15:30:00Z') };
    const repo = fakeRepo([last], LOGS);
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    const draft = await service.draft(CHILD, OWNER);
    expect(draft.periodStart).toBe('2026-12-14T15:30:00.000Z');
    expect(draft.previousHandoffAt).toBe('2026-12-14T15:30:00.000Z');
  });

  test('create: monta o resumo no servidor e grava a autoria com o nome da equipe', async () => {
    const repo = fakeRepo([], LOGS);
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    const view = await runWithScope({ actingUserId: NANNY }, () => service.create(CHILD, OWNER, 'Ficou agitado'));
    const saved = repo.create.mock.calls[0][0] as NewCareHandoff;
    expect(saved).toMatchObject({ userId: OWNER, childId: CHILD, authorUserId: NANNY, authorName: 'Tia Ana', note: 'Ficou agitado' });
    expect(saved.summary.items.map((i) => i.key)).toEqual(['handoff.item.mood']);
    expect(view).toMatchObject({ canDelete: true, authorName: 'Tia Ana' });
  });

  test('create: o dono não recebe nome de autor (família)', async () => {
    const repo = fakeRepo();
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    await service.create(CHILD, OWNER, undefined);
    expect(repo.create.mock.calls[0][0]).toMatchObject({ authorUserId: OWNER, authorName: null, note: null });
    expect(repo.careTeamMemberName).not.toHaveBeenCalled();
  });

  test('access: criança alheia é 404 antes de qualquer leitura', async () => {
    const repo = fakeRepo([], LOGS);
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    await expect(service.draft(CHILD, 'intruso')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.create(CHILD, 'intruso', 'oi')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.list(CHILD, 'intruso', 5)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.remove(CHILD, 'intruso', 'id')).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.listLogsBetween).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.deleteAuthored).not.toHaveBeenCalled();
  });

  test('remove: só o autor apaga; de outro autor vira 404', async () => {
    const row = { id: 'h1', userId: OWNER, childId: CHILD, authorUserId: NANNY, authorName: null, periodStart: NOW, periodEnd: NOW, summary: { items: [] }, note: null, createdAt: NOW };
    const repo = fakeRepo([row]);
    const service = new CareHandoffService(repo as unknown as CareHandoffRepository, pool, () => NOW);
    await expect(service.remove(CHILD, OWNER, 'h1')).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.rows).toHaveLength(1);
    await runWithScope({ actingUserId: NANNY }, () => service.remove(CHILD, OWNER, 'h1'));
    expect(repo.rows).toHaveLength(0);
  });
});
