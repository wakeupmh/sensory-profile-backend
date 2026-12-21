import { Request } from 'express';
import { AuthenticationError, AuthorizationError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidId(id: string | undefined, entityName = 'ID'): asserts id is string {
  if (!id || !UUID_REGEX.test(id)) {
    throw new ValidationError(`Identificador inválido (${entityName})`);
  }
}

/**
 * Returns req.effectiveUserId when the caller delegated via
 * X-Delegate-Child-Id (see delegationMiddleware) and it was verified against
 * caregiver_shares, otherwise the caller's own userId. Every controller
 * calls this instead of reading req.userId directly, so caregiver
 * delegation works transparently across the whole app without each
 * controller needing to know about it.
 */
export function requireUserId(req: Request): string {
  if (req.effectiveUserId) return req.effectiveUserId;
  if (!req.userId) throw new AuthenticationError();
  return req.userId;
}

/**
 * Delegation-scope guard for routes where the child id is the route's own
 * `:id` (e.g. /api/children/:id), not `:childId`. delegationMiddleware's
 * generic check only compares against a literal `childId` field, so it
 * cannot catch a caregiver delegated to child A requesting
 * `/api/children/<B>` — this closes that one remaining gap explicitly.
 * No-op when the request wasn't delegated.
 */
export function assertDelegatedChildMatches(req: Request, id: string): void {
  if (req.delegatedChildId && req.delegatedChildId !== id) {
    throw new AuthorizationError('O acesso delegado não cobre esta criança');
  }
}

/**
 * Para operações que são do TITULAR da conta, não da criança: exportação,
 * eliminação, e a gestão de quem mais tem acesso. Recusa se a requisição
 * chegou por delegação — um cuidador convidado para uma criança não pode
 * agir como o dono da conta, nem sobre a criança dele.
 */
export function requireOwnUserId(req: Request): string {
  if (req.effectiveUserId) {
    throw new AuthorizationError('Account-level operations are not available through delegated access');
  }
  if (!req.userId) throw new AuthenticationError();
  return req.userId;
}

/**
 * Deliberately reads `req.userId`, NOT `requireUserId`: under caregiver
 * delegation `requireUserId` returns the child's OWNER, and what a
 * carer keeps for themselves (check-ins, bottles, replies) must never be
 * reachable by anyone acting on their behalf.
 */
export function ownUserId(req: Request): string {
  if (!req.userId) throw new AuthenticationError();
  return req.userId;
}
