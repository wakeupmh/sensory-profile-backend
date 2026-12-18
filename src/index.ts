import dotenv from 'dotenv';
import { createApp } from './app';
import { setupGracefulShutdown } from './infrastructure/utils/errors/ErrorHandler';
import logger from './infrastructure/utils/logger';
import pool from './infrastructure/database/connection';
import { initSentry } from './infrastructure/observability/sentry';
import { runMigrations } from './migrate';

dotenv.config();
initSentry();

function validateEnv() {
  const required: string[] = [];
  if (!process.env.DATABASE_URL) required.push('DATABASE_URL');
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.SUPABASE_URL) required.push('SUPABASE_URL');
    if (!process.env.FRONTEND_URL) required.push('FRONTEND_URL');
  }
  if (required.length > 0) {
    console.error(`Missing required env vars: ${required.join(', ')}`);
    process.exit(1);
  }
}
validateEnv();

const app = createApp();
const PORT = process.env.PORT || 3000;

async function start() {
  // Run migrations in-process instead of spawning a separate node dist/migrate.js
  // process in Dockerfile CMD — avoids a second Node boot and second TLS/DB
  // session-pooler handshake on every Lambda cold start.
  // Ops/CI pipelines that run migrations externally can set RUN_MIGRATIONS_ON_START=false.
  if (process.env.RUN_MIGRATIONS_ON_START !== 'false') {
    await runMigrations(pool);
  }

  // Start server
  const server = app.listen(PORT, () => {
    logger.info(`🚀 Server started successfully`, {
      port: PORT,
      environment: process.env.NODE_ENV || 'development',
      nodeVersion: process.version,
      uptime: process.uptime(),
    });
  });

  setupGracefulShutdown(server, () => pool.end());

  // Handle server startup errors
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.syscall !== 'listen') {
      throw error;
    }

    const bind = typeof PORT === 'string' ? 'Pipe ' + PORT : 'Port ' + PORT;

    switch (error.code) {
      case 'EACCES':
        logger.error(`${bind} requires elevated privileges`);
        process.exit(1);
        break;
      case 'EADDRINUSE':
        logger.error(`${bind} is already in use`);
        process.exit(1);
        break;
      default:
        throw error;
    }
  });
}

start().catch((error) => {
  console.error('Server startup failed:', error);
  process.exit(1);
});

export { createApp };
export default app;