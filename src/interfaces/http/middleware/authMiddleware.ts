import { Request, Response, NextFunction } from 'express';
import { jwtVerify, createRemoteJWKSet } from 'jose';
import { AuthenticationError } from '../../../infrastructure/utils/errors/CustomErrors';
import { PgUserProfileRepository } from '../../../infrastructure/repositories/PgUserProfileRepository';
import logger from '../../../infrastructure/utils/logger';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const supabaseUrl = process.env.SUPABASE_URL;
if (!supabaseUrl) throw new Error('SUPABASE_URL not set');

const JWKS = createRemoteJWKSet(
  new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`)
);

// There is no local "users" table — auth lives entirely in Supabase and no
// service-role Supabase Admin API credentials are configured. This is the
// only place the app ever sees a user's email, so it's captured here,
// best-effort and non-blocking, so reminder digests (and any future
// email-based feature) have somewhere to send to. A user's email becomes
// known to us the first time they make an authenticated request after this
// was added, not necessarily immediately.
const userProfileRepository = new PgUserProfileRepository();

const EMAIL_UPSERT_TTL_MS = 10 * 60 * 1000;
const EMAIL_CACHE_MAX_SIZE = 5000;
const recentEmailUpserts = new Map<string, number>();

function shouldUpsertEmail(userId: string, email: string, now = Date.now()): boolean {
  const key = `${userId}:${email}`;
  const expiresAt = recentEmailUpserts.get(key);
  if (expiresAt !== undefined && expiresAt > now) {
    return false;
  }
  if (recentEmailUpserts.size >= EMAIL_CACHE_MAX_SIZE) {
    // Evict oldest entry (Map preserves insertion order)
    const firstKey = recentEmailUpserts.keys().next().value;
    if (firstKey !== undefined) {
      recentEmailUpserts.delete(firstKey);
    }
  }
  recentEmailUpserts.set(key, now + EMAIL_UPSERT_TTL_MS);
  return true;
}

export const authMiddleware = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return next(new AuthenticationError());
  }

  const token = authHeader.slice(7);

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      audience: 'authenticated',
      issuer: `${supabaseUrl}/auth/v1`,
      // Só chaves assimétricas do JWKS do Supabase; exp e sub obrigatórios.
      algorithms: ['ES256', 'RS256'],
      requiredClaims: ['exp', 'sub'],
      clockTolerance: 15,
    });
    if (!payload.sub) {
      return next(new AuthenticationError());
    }
    req.userId = payload.sub;

    if (typeof payload.email === 'string' && shouldUpsertEmail(payload.sub, payload.email)) {
      userProfileRepository.upsertEmail(payload.sub, payload.email).catch((error) => {
        recentEmailUpserts.delete(`${payload.sub}:${payload.email}`);
        logger.warn('[authMiddleware] failed to upsert user profile email', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    return next();
  } catch {
    return next(new AuthenticationError());
  }
};
