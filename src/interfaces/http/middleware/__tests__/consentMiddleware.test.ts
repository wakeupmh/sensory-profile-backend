import { Request, Response } from 'express';
import { makeRequireConsent } from '../consentMiddleware';
import { ConsentService } from '../../../../application/services/ConsentService';
import { AuthenticationError, AuthorizationError } from '../../../../infrastructure/utils/errors/CustomErrors';

function run(mw: ReturnType<typeof makeRequireConsent>, req: Partial<Request>): Promise<unknown> {
  return new Promise((resolve) => mw(req as Request, {} as Response, (err?: unknown) => resolve(err)));
}

function service(accepted: Record<string, boolean>) {
  const hasAcceptedCurrent = jest.fn(async (userId: string) => accepted[userId] ?? false);
  return { svc: { hasAcceptedCurrent } as unknown as ConsentService, hasAcceptedCurrent };
}

describe('requireConsent', () => {
  test('lets an account that accepted the current term through', async () => {
    const { svc } = service({ u1: true });
    expect(await run(makeRequireConsent(svc), { userId: 'u1' })).toBeUndefined();
  });

  test('refuses an account that has not accepted, with a 403', async () => {
    const { svc } = service({});
    const err = await run(makeRequireConsent(svc), { userId: 'u1' });
    expect(err).toBeInstanceOf(AuthorizationError);
    expect((err as AuthorizationError).statusCode).toBe(403);
  });

  test("under delegation, checks the owner's acceptance", async () => {
    const { svc, hasAcceptedCurrent } = service({ owner: true });
    const err = await run(makeRequireConsent(svc), { userId: 'helper', effectiveUserId: 'owner' });
    expect(err).toBeUndefined();
    expect(hasAcceptedCurrent).toHaveBeenCalledWith('owner');
  });

  test('without a session it is an authentication error', async () => {
    const { svc } = service({});
    expect(await run(makeRequireConsent(svc), {})).toBeInstanceOf(AuthenticationError);
  });

  test('caches an acceptance for a while, never a refusal', async () => {
    let t = 0;
    const accepted: Record<string, boolean> = {};
    const { svc, hasAcceptedCurrent } = service(accepted);
    const mw = makeRequireConsent(svc, () => t);

    await run(mw, { userId: 'u1' });
    accepted.u1 = true; // accepted just now: takes effect at once
    expect(await run(mw, { userId: 'u1' })).toBeUndefined();
    await run(mw, { userId: 'u1' });
    expect(hasAcceptedCurrent).toHaveBeenCalledTimes(2);

    t = 11 * 60 * 1000;
    await run(mw, { userId: 'u1' });
    expect(hasAcceptedCurrent).toHaveBeenCalledTimes(3);
  });
});
