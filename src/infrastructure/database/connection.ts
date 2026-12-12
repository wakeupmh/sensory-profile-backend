import fs from 'fs';
import { Pool, types } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

// `date` é dia de calendário, sem fuso. O parser padrão do pg o converte em
// meia-noite LOCAL, e o JSON sai como timestamp UTC ("2026-03-10T00:00:00.000Z")
// — um dia antes no Brasil e "Invalid Date" no front. Mantém o texto do banco.
types.setTypeParser(types.builtins.DATE, (value: string) => value);

export function resolvePoolMax(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number.parseInt(env.DB_POOL_MAX ?? '', 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  // Serverless (Lambda) containers share a small session-pooler budget (e.g. 15 on Supabase Free).
  return env.AWS_LAMBDA_FUNCTION_NAME ? 2 : 20;
}

export function resolveIdleTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return env.AWS_LAMBDA_FUNCTION_NAME ? 5000 : 30000;
}

export type SslConfig = false | { rejectUnauthorized: true; ca?: string };

export function resolveSslCa(rawCa: string | undefined): string | undefined {
  if (!rawCa) return undefined;
  const trimmed = rawCa.trim();
  if (!trimmed) return undefined;

  if (trimmed.includes('-----BEGIN ')) {
    return trimmed.replace(/\\n/g, '\n');
  }

  const content = fs.readFileSync(trimmed, 'utf8').trim();
  if (!content) {
    throw new Error(`DB_SSL_CA file is empty: ${trimmed}`);
  }
  return content;
}

export function resolveSslConfig(env: NodeJS.ProcessEnv = process.env): SslConfig {
  if (env.NODE_ENV !== 'production') {
    return false;
  }

  const ca = resolveSslCa(env.DB_SSL_CA);
  return {
    rejectUnauthorized: true,
    ...(ca ? { ca } : {}),
  };
}

export function sanitizeConnectionString(
  connectionString: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (!connectionString || env.NODE_ENV !== 'production') {
    return connectionString;
  }

  try {
    const parsed = new URL(connectionString);
    // pg's ConnectionParameters merges parse(connectionString) over explicit pool options,
    // and pg-connection-string resets `ssl` whenever `sslmode` or `ssl` is present in the URL,
    // which would silently discard `rejectUnauthorized: true` and `ca`.
    let modified = false;
    for (const param of ['sslmode', 'ssl']) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.delete(param);
        modified = true;
      }
    }
    return modified ? parsed.toString() : connectionString;
  } catch {
    return connectionString;
  }
}

const pool = new Pool({
  connectionString: sanitizeConnectionString(process.env.DATABASE_URL),
  max: resolvePoolMax(),
  idleTimeoutMillis: resolveIdleTimeoutMs(),
  connectionTimeoutMillis: 10000,
  // Conexões ociosas não seguram o processo aberto (encerramento e jest).
  allowExitOnIdle: true,
  // Only production (managed Postgres / Supabase / RDS) requires SSL. Forcing an
  // SSL handshake in other environments breaks against servers that don't offer
  // it at all — e.g. the plain postgres:16 service container used by CI.
  ssl: resolveSslConfig(),
});

export default pool;
