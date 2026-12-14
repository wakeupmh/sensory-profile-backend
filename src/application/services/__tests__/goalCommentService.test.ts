import { GoalCommentService, GoalCommentAccess } from '../GoalCommentService';
import { GoalCommentRepository } from '../../../domain/repositories/GoalCommentRepository';
import { GoalRepository } from '../../../domain/repositories/GoalRepository';
import { ChildShareRepository } from '../../../domain/repositories/ChildShareRepository';
import { GoalComment, GoalCommentProps } from '../../../domain/entities/GoalComment';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import { NotFoundError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';

const OWNER = 'owner-sub';
const CAREGIVER = 'caregiver-sub';
const MEMBER = 'member-sub';
const PRO_USER = 'pro-sub';
const PRO_ID = '55555555-5555-4555-8555-555555555555';
const CHILD = '22222222-2222-4222-8222-222222222222';
const OTHER_CHILD = '99999999-9999-4999-8999-999999999999';
const GOAL = '33333333-3333-4333-8333-333333333333';
const ENTRY = '44444444-4444-4444-8444-444444444444';

const goalEntity = {
  getId: () => GOAL,
  getUserId: () => OWNER,
  getChildId: () => CHILD,
};

function comment(overrides: Partial<GoalCommentProps> = {}): GoalComment {
  return new GoalComment({
    id: 'c1',
    goalId: GOAL,
    progressEntryId: null,
    authorUserId: OWNER,
    authorRole: 'family',
    authorName: null,
    authorSpecialty: null,
    content: 'oi',
    createdAt: new Date('2026-12-01T10:00:00Z'),
    updatedAt: new Date('2026-12-01T10:00:00Z'),
    ...overrides,
  });
}

function setup() {
  const repo: jest.Mocked<GoalCommentRepository> = {
    listByGoal: jest.fn().mockResolvedValue([comment(), comment({ id: 'c2', authorUserId: PRO_USER })]),
    save: jest.fn().mockImplementation(async ({ professionalId: _p, userId: _u, ...input }) => comment(input)),
    updateOwn: jest.fn(),
    deleteOwn: jest.fn(),
    progressEntryBelongsToGoal: jest.fn().mockResolvedValue(true),
    findGoalForChild: jest.fn().mockImplementation(async (goalId: string, childId: string) =>
      goalId === GOAL && childId === CHILD ? { id: GOAL, userId: OWNER, childId: CHILD } : null,
    ),
    findCareTeamMember: jest.fn().mockResolvedValue({ name: 'Bia', role: 'fonoaudiologia' }),
    findProfessional: jest.fn().mockResolvedValue({ name: 'Dra. Carla', profession: 'Terapeuta ocupacional' }),
    thanksSummary: jest.fn().mockResolvedValue(new Map([['c2', { count: 2, mine: true }]])),
    findComment: jest.fn().mockImplementation(async (commentId: string, goalId: string) =>
      goalId === GOAL && commentId === 'c1'
        ? { id: 'c1', authorUserId: OWNER }
        : goalId === GOAL && commentId === 'c2'
          ? { id: 'c2', authorUserId: PRO_USER }
          : null,
    ),
    addThank: jest.fn().mockResolvedValue(undefined),
    removeThank: jest.fn().mockResolvedValue(undefined),
  };
  const goalRepo = {
    findById: jest.fn().mockImplementation(async (id: string, userId: string) =>
      id === GOAL && (userId === OWNER || userId === MEMBER) ? goalEntity : null,
    ),
  } as unknown as jest.Mocked<GoalRepository>;
  const childShareRepo = {
    hasScope: jest.fn().mockImplementation(async (childId: string, ids: string[], scope: string) =>
      childId === CHILD && ids.includes(PRO_ID) && scope === 'goals',
    ),
    resolveAccessProfessionalId: jest.fn().mockResolvedValue(PRO_ID),
  } as unknown as jest.Mocked<ChildShareRepository>;
  return { repo, goalRepo, childShareRepo, service: new GoalCommentService(repo, goalRepo, childShareRepo) };
}

const owner: GoalCommentAccess = { kind: 'household', userId: OWNER };
const pro: GoalCommentAccess = { kind: 'shared', userId: PRO_USER, childId: CHILD, professionalIds: [PRO_ID] };

describe('GoalCommentService', () => {
  test('owner lists the thread; isMine marks only their own comments and hides author sub', async () => {
    const { service } = setup();
    const list = await service.list(GOAL, owner);
    expect(list.map((c) => c.isMine)).toEqual([true, false]);
    expect(list[0]).not.toHaveProperty('authorUserId');
  });

  test('owner creates a family comment linked to a progress entry of the goal', async () => {
    const { service, repo } = setup();
    const created = await service.create(GOAL, { content: 'ótimo', progressEntryId: ENTRY }, owner);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: OWNER,
        authorUserId: OWNER,
        authorRole: 'family',
        authorName: null,
        professionalId: null,
        progressEntryId: ENTRY,
      }),
    );
    expect(created.isMine).toBe(true);
  });

  test('rejects a progress entry from another goal', async () => {
    const { service, repo } = setup();
    repo.progressEntryBelongsToGoal.mockResolvedValue(false);
    await expect(service.create(GOAL, { content: 'x', progressEntryId: ENTRY }, owner)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(repo.save).not.toHaveBeenCalled();
  });

  test('a delegated caregiver writes as themselves, on the owner row', async () => {
    const { service, repo } = setup();
    await runWithScope({ actingUserId: CAREGIVER, restrictedToChildId: CHILD }, () =>
      service.create(GOAL, { content: 'oi' }, owner),
    );
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OWNER, authorUserId: CAREGIVER, authorRole: 'family' }),
    );
  });

  test('a care-team member gets the professional badge with their role', async () => {
    const { service, repo } = setup();
    await runWithScope({ actingUserId: MEMBER, careTeamChildIds: [CHILD] }, () =>
      service.create(GOAL, { content: 'oi' }, { kind: 'household', userId: MEMBER }),
    );
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ authorUserId: MEMBER, authorRole: 'professional', authorSpecialty: 'fonoaudiologia' }),
    );
  });

  test('household caller without access to the goal gets 404', async () => {
    const { service, repo } = setup();
    await expect(service.list(GOAL, { kind: 'household', userId: 'stranger' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.create(GOAL, { content: 'x' }, { kind: 'household', userId: 'stranger' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(repo.listByGoal).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  test('shared professional with the goals scope comments as professional', async () => {
    const { service, repo } = setup();
    await service.create(GOAL, { content: 'boa evolução' }, pro);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: OWNER,
        authorUserId: PRO_USER,
        authorRole: 'professional',
        authorName: 'Dra. Carla',
        authorSpecialty: 'Terapeuta ocupacional',
        professionalId: PRO_ID,
      }),
    );
  });

  test('shared professional whose share does not cover goals gets 404', async () => {
    const { service, repo, childShareRepo } = setup();
    childShareRepo.hasScope.mockResolvedValue(false);
    await expect(service.list(GOAL, pro)).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.findGoalForChild).not.toHaveBeenCalled();
  });

  test('revoked share (no professional identity) gets 404', async () => {
    const { service } = setup();
    await expect(service.list(GOAL, { ...pro, professionalIds: [] })).rejects.toBeInstanceOf(NotFoundError);
  });

  test('shared professional cannot reach a goal of another child through their child', async () => {
    const { service, childShareRepo } = setup();
    childShareRepo.hasScope.mockResolvedValue(true);
    await expect(service.list(GOAL, { ...pro, childId: OTHER_CHILD })).rejects.toBeInstanceOf(NotFoundError);
  });

  test('update/delete are keyed by the caller as author; someone else gets 404', async () => {
    const { service, repo } = setup();
    repo.updateOwn.mockResolvedValue(null);
    repo.deleteOwn.mockResolvedValue(false);
    await expect(service.update(GOAL, 'c1', 'novo', pro)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.remove(GOAL, 'c1', pro)).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.updateOwn).toHaveBeenCalledWith('c1', GOAL, PRO_USER, 'novo');
    expect(repo.deleteOwn).toHaveBeenCalledWith('c1', GOAL, PRO_USER);
  });

  test('author edits and deletes their own comment', async () => {
    const { service, repo } = setup();
    repo.updateOwn.mockResolvedValue(comment({ content: 'novo', updatedAt: new Date('2026-12-01T11:00:00Z') }));
    repo.deleteOwn.mockResolvedValue(true);
    const updated = await service.update(GOAL, 'c1', 'novo', owner);
    expect(updated).toMatchObject({ content: 'novo', edited: true, isMine: true });
    await expect(service.remove(GOAL, 'c1', owner)).resolves.toBeUndefined();
  });

  test('list returns thanksCount and thankedByMe per comment, never who thanked', async () => {
    const { service, repo } = setup();
    const list = await service.list(GOAL, owner);
    expect(repo.thanksSummary).toHaveBeenCalledWith(GOAL, OWNER);
    expect(list[1]).toMatchObject({ id: 'c2', thanksCount: 2, thankedByMe: true });
    expect(list[0]).toMatchObject({ id: 'c1', thanksCount: 0, thankedByMe: false });
    for (const c of list) {
      expect(c).not.toHaveProperty('authorUserId');
      expect(c).not.toHaveProperty('thankedBy');
    }
  });

  test('family thanks a professional note; the thank is keyed by the caller', async () => {
    const { service, repo } = setup();
    await service.thank(GOAL, 'c2', owner);
    expect(repo.addThank).toHaveBeenCalledWith('c2', OWNER);
  });

  test('professional thanks a family note through the shared door', async () => {
    const { service, repo } = setup();
    await service.thank(GOAL, 'c1', pro);
    expect(repo.addThank).toHaveBeenCalledWith('c1', PRO_USER);
  });

  test('cannot thank your own comment (400)', async () => {
    const { service, repo } = setup();
    await expect(service.thank(GOAL, 'c1', owner)).rejects.toBeInstanceOf(ValidationError);
    expect(repo.addThank).not.toHaveBeenCalled();
  });

  test('thanking a comment that is not on this goal is 404', async () => {
    const { service, repo } = setup();
    await expect(service.thank(GOAL, 'missing', owner)).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.addThank).not.toHaveBeenCalled();
  });

  test('thank without access to the goal is 404 and writes nothing', async () => {
    const { service, repo, childShareRepo } = setup();
    childShareRepo.hasScope.mockResolvedValue(false);
    await expect(service.thank(GOAL, 'c1', pro)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.unthank(GOAL, 'c1', { kind: 'household', userId: 'stranger' })).rejects.toBeInstanceOf(NotFoundError);
    expect(repo.addThank).not.toHaveBeenCalled();
    expect(repo.removeThank).not.toHaveBeenCalled();
  });

  test('unthank removes the caller\'s own thank', async () => {
    const { service, repo } = setup();
    await service.unthank(GOAL, 'c2', owner);
    expect(repo.removeThank).toHaveBeenCalledWith('c2', OWNER);
  });
});
