import { NextFunction, Request, RequestHandler, Response } from 'express';
import { ConsentService } from '../../../application/services/ConsentService';
import { PgConsentRepository } from '../../../infrastructure/repositories/PgConsentRepository';
import { AuthenticationError, AuthorizationError } from '../../../infrastructure/utils/errors/CustomErrors';

/** How long a confirmed acceptance is trusted without asking the database again. */
const ACCEPTED_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED = 5000;

export const CONSENT_REQUIRED_MESSAGE =
  'Para usar este recurso, aceite o termo de consentimento do Vela (Configurações > Privacidade).';

/**
 * Refuses a request unless the account that owns the data accepted the
 * current consent term (LGPD Art. 11 and 14). The app's ConsentGate asks
 * before anything else, but that is the client: this is the server-side
 * check for what actually sends a child's data somewhere else — the AI,
 * the transcription service, or a link someone else opens.
 *
 * Under delegation the owner's acceptance is what counts: the data, and the
 * consent for it, are the guardian's.
 *
 * Only acceptances are cached (a refusal is re-read every time, so accepting
 * takes effect at once). The cache is per instance and short-lived.
 */
export function makeRequireConsent(service: ConsentService, now: () => number = Date.now): RequestHandler {
  const accepted = new Map<string, number>();

  return (req: Request, _res: Response, next: NextFunction): void => {
    const userId = req.effectiveUserId ?? req.userId;
    if (!userId) {
      next(new AuthenticationError());
      return;
    }
    const until = accepted.get(userId);
    if (until !== undefined && until > now()) {
      next();
      return;
    }
    service
      .hasAcceptedCurrent(userId)
      .then((ok) => {
        if (!ok) {
          accepted.delete(userId);
          next(new AuthorizationError(CONSENT_REQUIRED_MESSAGE, 'consent'));
          return;
        }
        if (accepted.size >= MAX_CACHED) accepted.clear();
        accepted.set(userId, now() + ACCEPTED_TTL_MS);
        next();
      })
      .catch(next);
  };
}

export const requireConsent = makeRequireConsent(new ConsentService(new PgConsentRepository()));
