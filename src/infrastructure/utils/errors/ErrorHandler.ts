import { randomUUID } from 'crypto';
import { captureException } from '@sentry/node';
import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import {
  RequestBodyError,
  ConflictError,
  BaseError,
  ValidationError,
  InternalServerError,
  serializeError
} from './CustomErrors';
import logger from '../logger';

const REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

// Links públicos levam um token de acesso no caminho (/shared/:token,
// /public/:token, /calendar/:token.ics). Quem tem o token lê dados da
// criança, então ele não pode ir para logs nem para o Sentry.
export function sanitizeUrlForLogging(rawUrl?: string | null): string {
  const pathOnly = (rawUrl ?? '/').split('?')[0] || '/';
  return pathOnly
    .replace(/(\/shared\/)(?!(?:children|notes)(?:\/|$))[^/]+/g, '$1[REDACTED]')
    .replace(/(\/(?:public|calendar)\/)[^/]+/g, '$1[REDACTED]');
}

export function sanitizeValidationDetails(details: unknown): unknown {
  if (Array.isArray(details)) {
    const sanitized = details
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        ...(typeof item.field === 'string' && { field: item.field }),
        ...(typeof item.message === 'string' && { message: item.message }),
        ...(typeof item.code === 'string' && { code: item.code }),
      }))
      .filter((item) => Object.keys(item).length > 0);
    return sanitized.length > 0 ? sanitized : undefined;
  }
  if (typeof details === 'object' && details !== null) {
    const record = details as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    if (typeof record.field === 'string') sanitized.field = record.field;
    if (typeof record.message === 'string') sanitized.message = record.message;
    if (typeof record.code === 'string') sanitized.code = record.code;
    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
  }
  return undefined;
}

// Convert Zod errors to ValidationError
const handleZodError = (error: ZodError): ValidationError => {
  const details = error.errors.map(err => ({
    field: err.path.join('.'),
    message: err.message,
    code: err.code,
    received: 'received' in err ? err.received : undefined
  }));

  const message = `Dados inválidos: ${details.map(d => `${d.field}: ${d.message}`).join(', ')}`;
  return new ValidationError(message, details);
};

/**
 * Erros do node-postgres carregam o SQLSTATE em `.code` (cinco caracteres).
 * Detectar por aí, e não pelo nome da classe: o `name` que o driver define é
 * só `'error'`, e a checagem anterior comparava com `QueryFailedError`, que é
 * o nome do TypeORM — um ORM que este projeto não usa. Na prática o mapeador
 * nunca executou, e toda violação de constraint virava 500 (com alerta) em
 * vez do 4xx que ela é.
 */
function pgErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

const handleDatabaseError = (error: Error): BaseError => {
  switch (pgErrorCode(error)) {
    case '23505': // unique_violation
      return new ConflictError('Este registro já existe');
    case '23503': // foreign_key_violation
      return new ValidationError('O registro referenciado não existe', { sqlState: pgErrorCode(error) });
    case '23502': // not_null_violation
      return new ValidationError('Campo obrigatório ausente', { sqlState: pgErrorCode(error) });
    case '23514': // check_violation
      return new ValidationError('Valor fora do permitido para este campo', { sqlState: pgErrorCode(error) });
    case '22P02': // invalid_text_representation (ex.: uuid malformado)
      return new ValidationError('Formato de valor inválido', { sqlState: pgErrorCode(error) });
    case '40001': // serialization_failure
    case '40P01': // deadlock_detected
      return new ConflictError('Conflito de concorrência, tente novamente');
    default:
      return new InternalServerError('Não foi possível concluir a operação. Tente novamente.', error);
  }
};

// Erros do body-parser (http-errors) trazem o status 4xx e `expose: true`.
function clientErrorStatus(error: Error): number | undefined {
  const { status, expose } = error as { status?: unknown; expose?: unknown };
  return expose === true && typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

// Main error handling middleware
export const errorHandler = (
  error: Error,
  req: Request,
  res: Response,
  // Não usado, mas obrigatório: o Express identifica um error handler pela
  // aridade 4 da função. Removê-lo faria este handler deixar de ser chamado.
  _next: NextFunction
): void => {
  let customError: BaseError;

  // Convert known error types to custom errors
  if (error instanceof BaseError) {
    customError = error;
  } else if (error instanceof ZodError) {
    customError = handleZodError(error);
  } else if (pgErrorCode(error) !== undefined) {
    customError = handleDatabaseError(error);
  } else if (clientErrorStatus(error) !== undefined) {
    customError = new RequestBodyError(clientErrorStatus(error)!, error);
  } else {
    // Unknown error - treat as internal server error
    customError = new InternalServerError('Ocorreu um erro inesperado. Tente novamente.', error);
  }

  // Log the error with appropriate level
  const errorInfo = serializeError(customError);
  const logContext = {
    requestId: req.headers['x-request-id'] || 'unknown',
    userId: req.userId || 'anonymous',
    method: req.method,
    url: sanitizeUrlForLogging(req.url),
    userAgent: req.headers['user-agent'],
    ip: req.ip,
    error: errorInfo
  };

  if (customError.isOperational) {
    logger.warn('Operational error occurred', logContext);
  } else {
    logger.error('System error occurred', logContext);
  }

  // A no-op until initSentry runs with a DSN. 4xx are the client's mistakes,
  // not ours to page on.
  if (customError.statusCode >= 500) {
    captureException(error, { tags: { requestId: String(logContext.requestId) } });
  }

  // Prepare response
  const response: Record<string, any> = {
    success: false,
    error: {
      type: customError.name,
      message: customError.message,
      statusCode: customError.statusCode,
      timestamp: new Date().toISOString()
    }
  };

  // Add additional details for development environment
  if (process.env.NODE_ENV === 'development') {
    response.error.stack = customError.stack;

    if (customError instanceof ValidationError && customError.details) {
      response.error.details = customError.details;
    }
  } else if (customError instanceof ValidationError && customError.details) {
    const sanitized = sanitizeValidationDetails(customError.details);
    if (sanitized !== undefined) {
      response.error.details = sanitized;
    }
  }

  // Add request ID for tracking
  if (req.headers['x-request-id']) {
    response.error.requestId = req.headers['x-request-id'];
  }

  res.status(customError.statusCode).json(response);
};

// Async error wrapper for route handlers
export const asyncHandler = <T extends Request, U extends Response>(
  fn: (req: T, res: U, next: NextFunction) => Promise<any>
) => {
  return (req: T, res: U, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

// 404 handler for undefined routes
export const notFoundHandler = (req: Request, res: Response): void => {
  const message = `Rota ${req.method} ${req.path} não encontrada`;
  
  logger.warn('Route not found', {
    method: req.method,
    url: sanitizeUrlForLogging(req.url),
    ip: req.ip,
    userAgent: req.headers['user-agent']
  });

  res.status(404).json({
    success: false,
    error: {
      type: 'NotFoundError',
      message,
      statusCode: 404,
      timestamp: new Date().toISOString()
    }
  });
};

/**
 * Stops accepting connections, waits for in-flight requests, then releases
 * resources (the pg pool). In that order: closing the pool first would fail
 * the requests still running.
 */
export const closeGracefully = async (
  server: import('http').Server,
  cleanup: () => Promise<void>,
): Promise<void> => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await cleanup();
};

// Graceful shutdown handler
export const setupGracefulShutdown = (
  server: import('http').Server,
  cleanup: () => Promise<void>,
): void => {
  const gracefulShutdown = (signal: string) => {
    logger.info(`Received ${signal}. Starting graceful shutdown...`);
    setTimeout(() => process.exit(1), 10000).unref();
    closeGracefully(server, cleanup).then(
      () => process.exit(0),
      (error) => {
        logger.error('Graceful shutdown failed', { error: serializeError(error) });
        process.exit(1);
      },
    );
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  
  // Handle uncaught exceptions
  process.on('uncaughtException', (error: Error) => {
    logger.error('Uncaught Exception', { error: serializeError(error) });
    process.exit(1);
  });

  // Handle unhandled promise rejections
  process.on('unhandledRejection', (reason: any) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    logger.error('Unhandled Promise Rejection', { error: serializeError(error) });
    process.exit(1);
  });
};

// Request ID middleware
export const requestIdMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && REQUEST_ID_REGEX.test(incoming)
      ? incoming
      : randomUUID();
  req.headers['x-request-id'] = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
};

// Request logging middleware
export const requestLogger = (req: Request, res: Response, next: NextFunction): void => {
  const startTime = Date.now();
  const safeUrl = sanitizeUrlForLogging(req.url);
  
  // Log request
  logger.info('Request started', {
    requestId: req.headers['x-request-id'],
    method: req.method,
    url: safeUrl,
    userAgent: req.headers['user-agent'],
    ip: req.ip
  });

  // Log response
  res.on('finish', () => {
    const duration = Date.now() - startTime;
    logger.info('Request completed', {
      requestId: req.headers['x-request-id'],
      method: req.method,
      url: safeUrl,
      statusCode: res.statusCode,
      duration: `${duration}ms`
    });
  });

  next();
};