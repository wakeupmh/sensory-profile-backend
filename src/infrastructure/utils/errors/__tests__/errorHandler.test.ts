import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import {
  errorHandler,
  requestIdMiddleware,
  sanitizeUrlForLogging,
  sanitizeValidationDetails,
} from '../ErrorHandler';
import { ValidationError } from '../CustomErrors';

function makeRes() {
  const res: Partial<Response> = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  };
  return res as Response;
}

describe('ErrorHandler — U4 & S11', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  describe('sanitizeValidationDetails', () => {
    test('keeps field, message, code from array details and strips received/stack', () => {
      const result = sanitizeValidationDetails([
        { field: 'name', message: 'Required', code: 'invalid_type', received: 'undefined', stack: 'secret' },
      ]);
      expect(result).toEqual([{ field: 'name', message: 'Required', code: 'invalid_type' }]);
    });

    test('strips raw DB originalError object details', () => {
      expect(sanitizeValidationDetails({ originalError: 'pg constraint detail' })).toBeUndefined();
    });
  });

  describe('errorHandler in production', () => {
    test('returns sanitized Zod ValidationError.details and omits stack', () => {
      process.env.NODE_ENV = 'production';
      const zodErr = new ZodError([
        {
          code: 'too_small',
          minimum: 1,
          type: 'string',
          inclusive: true,
          exact: false,
          message: 'Nome obrigatório',
          path: ['name'],
        },
      ]);
      const req = {
        headers: { 'x-request-id': 'req-123' },
        method: 'POST',
        url: '/api/children?secret=1',
        ip: '127.0.0.1',
      } as unknown as Request;
      const res = makeRes();

      errorHandler(zodErr, req, res, jest.fn() as NextFunction);

      expect(res.status).toHaveBeenCalledWith(400);
      const body = (res.json as jest.Mock).mock.calls[0][0];
      expect(body.error.stack).toBeUndefined();
      expect(body.error.details).toEqual([
        { field: 'name', message: 'Nome obrigatório', code: 'too_small' },
      ]);
    });

    test('omits raw DB error details from ValidationError in production', () => {
      process.env.NODE_ENV = 'production';
      const err = new ValidationError('O registro referenciado não existe', {
        originalError: 'insert or update on table violates foreign key constraint',
      });
      const req = {
        headers: {},
        method: 'POST',
        url: '/api/logs',
        ip: '127.0.0.1',
      } as unknown as Request;
      const res = makeRes();

      errorHandler(err, req, res, jest.fn() as NextFunction);

      const body = (res.json as jest.Mock).mock.calls[0][0];
      expect(body.error.details).toBeUndefined();
      expect(body.error.stack).toBeUndefined();
    });
  });

  describe('requestIdMiddleware', () => {
    test('preserves valid X-Request-ID', () => {
      const req = { headers: { 'x-request-id': 'valid_Req-123' } } as unknown as Request;
      const res = makeRes();
      const next = jest.fn();

      requestIdMiddleware(req, res, next);

      expect(req.headers['x-request-id']).toBe('valid_Req-123');
      expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', 'valid_Req-123');
      expect(next).toHaveBeenCalled();
    });

    test('replaces invalid X-Request-ID with generated UUID', () => {
      const req = { headers: { 'x-request-id': 'bad\nid with spaces!' } } as unknown as Request;
      const res = makeRes();
      const next = jest.fn();

      requestIdMiddleware(req, res, next);

      expect(req.headers['x-request-id']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(res.setHeader).toHaveBeenCalledWith('X-Request-ID', req.headers['x-request-id']);
    });
  });

  describe('sanitizeUrlForLogging', () => {
    test('strips query strings and redacts /shared/:token', () => {
      expect(sanitizeUrlForLogging('/api/consolidated/shared/secret-token-123?foo=bar')).toBe(
        '/api/consolidated/shared/[REDACTED]',
      );
      expect(sanitizeUrlForLogging('/api/anamneses/shared/abc-xyz?x=1')).toBe(
        '/api/anamneses/shared/[REDACTED]',
      );
      expect(sanitizeUrlForLogging('/api/shared/children?childId=1')).toBe('/api/shared/children');
      expect(sanitizeUrlForLogging('/api/shared/notes?childId=1')).toBe('/api/shared/notes');
    });

    test('redacts /public/:token and /calendar/:token.ics', () => {
      expect(sanitizeUrlForLogging('/calendar/abcDEF123.ics')).toBe('/calendar/[REDACTED]');
      expect(sanitizeUrlForLogging('/api/about/public/tok-1')).toBe('/api/about/public/[REDACTED]');
      expect(sanitizeUrlForLogging('/api/smart-forms/parts/public/tok-2')).toBe(
        '/api/smart-forms/parts/public/[REDACTED]',
      );
    });

    test('handles undefined or null rawUrl without throwing', () => {
      expect(sanitizeUrlForLogging(undefined)).toBe('/');
      expect(sanitizeUrlForLogging(null)).toBe('/');
    });
  });
});
