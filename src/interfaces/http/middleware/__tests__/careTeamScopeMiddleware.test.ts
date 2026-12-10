import { NextFunction, Request, Response } from 'express';
import {
  CareTeamGrantSource,
  createCareTeamScopeMiddleware,
  invalidateCareTeamGrantsCache,
} from '../careTeamScopeMiddleware';
import { currentScope } from '../../../../infrastructure/database/requestScope';

describe('careTeamScopeMiddleware cache (A1)', () => {
  const CHILD_1 = '11111111-1111-4111-8111-111111111111';
  const CHILD_2 = '22222222-2222-4222-8222-222222222222';

  test('caches grants within TTL and invalidates on invalidateCareTeamGrantsCache', async () => {
    let rowsToReturn = [{ child_id: CHILD_1 }];
    const query = jest.fn().mockImplementation(async () => ({ rows: rowsToReturn }));
    const db: CareTeamGrantSource = { query };
    const middleware = createCareTeamScopeMiddleware(db, 30_000);

    const run = async (userId: string): Promise<string[] | undefined> => {
      let seen: string[] | undefined;
      await middleware({ userId } as Request, {} as Response, (() => {
        seen = currentScope().careTeamChildIds;
      }) as NextFunction);
      return seen;
    };

    expect(await run('member-1')).toEqual([CHILD_1]);
    expect(await run('member-1')).toEqual([CHILD_1]);
    expect(query).toHaveBeenCalledTimes(1);

    rowsToReturn = [{ child_id: CHILD_1 }, { child_id: CHILD_2 }];
    invalidateCareTeamGrantsCache('member-1');

    expect(await run('member-1')).toEqual([CHILD_1, CHILD_2]);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
