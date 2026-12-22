import rateLimit from 'express-rate-limit';
import { Request } from 'express';
import type { Pool } from 'pg';
import pool from '../../../infrastructure/database/connection';
import { PgRateLimitStore } from '../../../infrastructure/rateLimit/PgRateLimitStore';

/**
 * Ambientes em que é aceitável afrouxar as proteções. Explícito de propósito:
 * antes, tudo que **não fosse** `production` desligava rate limiting e CSP, o
 * que significa que um deploy que esquecesse `NODE_ENV` subia saudável, passava
 * no health check e ficava sem nenhuma das duas — sem nada nos logs dizendo isso.
 * Invertido, o padrão de um valor ausente ou digitado errado é o seguro.
 */
export function isRelaxedEnvironment(): boolean {
  return process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
}

export interface PerUserLimiterOptions {
  windowMs: number;
  max: number;
  message: string;
  /**
   * When set, backs the limiter with `PgRateLimitStore` in non-relaxed
   * environments (or against the explicitly injected `pool`) so quotas persist
   * across Lambda cold starts and container scale-out.
   */
  name?: string;
  pool?: Pick<Pool, 'query'> | null;
}

/**
 * Limitador por usuário autenticado (caindo para o IP), que é o recorte certo
 * para operações caras: o limite global por IP não protege de um único usuário
 * legítimo, e num NAT corporativo pune vários usuários por causa de um.
 *
 * Limitadores com `name` usam o store fixo em Postgres (`rate_limit_buckets`)
 * fora de `development`/`test` (com fallback em memória em caso de falha
 * transitória), mantendo cotas consistentes entre cold starts e instâncias
 * concorrentes da Lambda.
 */
export function perUserLimiter(options: PerUserLimiterOptions) {
  const storePool = options.pool !== undefined
    ? options.pool
    : options.name && !isRelaxedEnvironment()
      ? pool
      : null;

  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => req.userId ?? req.ip ?? 'unknown',
    skip: () => isRelaxedEnvironment(),
    ...(options.name && storePool ? { store: new PgRateLimitStore(options.name, storePool) } : {}),
    message: {
      success: false,
      error: {
        type: 'RateLimitError',
        message: options.message,
        statusCode: 429,
      },
    },
  });
}

const HOUR = 60 * 60 * 1000;

/**
 * Cada chamada inicia um job cobrado no AWS Transcribe. Sem limite, um único
 * usuário autenticado podia disparar tantos quantos o teto global de IP
 * permitisse (600/15min).
 */
/** Live dictation: one per field filled by voice, so roomier than a full transcription. */
export const liveTranscriptionLimiter = perUserLimiter({
  name: 'live-transcription',
  windowMs: HOUR,
  max: 90,
  message: 'Muitos ditados seguidos. Tente novamente em uma hora.',
});

export const transcriptPolishLimiter = perUserLimiter({
  name: 'transcript-polish',
  windowMs: HOUR,
  max: 90,
  message: 'Muitos ditados seguidos. Tente novamente em uma hora.',
});

export const speechSortLimiter = perUserLimiter({
  name: 'speech-sort',
  windowMs: HOUR,
  max: 60,
  message: 'Muitas falas seguidas. Tente novamente em uma hora.',
});

export const transcriptionLimiter = perUserLimiter({
  name: 'transcription',
  windowMs: HOUR,
  max: 30,
  message: 'Muitas transcrições. Tente novamente em uma hora.',
});

/**
 * Uma exportação varre a conta inteira — dezenas de consultas por criança —
 * e escreve um JSON completo no S3. É direito do titular (LGPD Art. 18), então
 * o limite é generoso; o que ele impede é o uso repetido como negação de
 * serviço contra o pool de conexões, que é de 10.
 */
export const accountExportLimiter = perUserLimiter({
  windowMs: HOUR,
  max: 5,
  message: 'Muitas exportações. Tente novamente em uma hora.',
});

/**
 * Cada URL pré-assinada permite um PUT de tamanho não verificado no bucket.
 * O limite é alto o bastante para um envio em lote de fotos e baixo o
 * bastante para não virar armazenamento gratuito de terceiros.
 */
export const uploadUrlLimiter = perUserLimiter({
  windowMs: HOUR,
  max: 120,
  message: 'Muitos envios. Tente novamente em uma hora.',
});

/**
 * Shared per-IP limiter for unauthenticated public share links
 * (`/shared/:token`, `/public/:token`). Mirrors `calendarFeedRoutes`'s 60/15min cap.
 */
export const publicLinkLimiter = perUserLimiter({
  name: 'public-link',
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: 'Muitas leituras deste link. Tente novamente em alguns minutos.',
});
