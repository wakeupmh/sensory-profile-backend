import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  resolveIdleTimeoutMs,
  resolvePoolMax,
  resolveSslCa,
  resolveSslConfig,
  sanitizeConnectionString,
} from '../connection';

describe('database connection SSL configuration', () => {
  describe('resolveSslCa', () => {
    it('returns undefined when rawCa is undefined or whitespace', () => {
      expect(resolveSslCa(undefined)).toBeUndefined();
      expect(resolveSslCa('')).toBeUndefined();
      expect(resolveSslCa('   \n  ')).toBeUndefined();
    });

    it('normalizes escaped newlines in inline PEM certificates', () => {
      const escapedPem =
        '-----BEGIN CERTIFICATE-----\\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\\n-----END CERTIFICATE-----';
      expect(resolveSslCa(escapedPem)).toBe(
        '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----',
      );
    });

    it('preserves multiline inline PEM certificates', () => {
      const multilinePem =
        '-----BEGIN CERTIFICATE-----\nABC123\n-----END CERTIFICATE-----';
      expect(resolveSslCa(`  ${multilinePem}  `)).toBe(multilinePem);
    });

    it('reads PEM content from a file path when DB_SSL_CA is a path', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-ssl-ca-'));
      const caPath = path.join(tmpDir, 'ca.pem');
      const pem = '-----BEGIN CERTIFICATE-----\nFILE_CA\n-----END CERTIFICATE-----';
      fs.writeFileSync(caPath, `${pem}\n`, 'utf8');

      try {
        expect(resolveSslCa(caPath)).toBe(pem);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('throws when DB_SSL_CA file path does not exist or is empty', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-ssl-empty-'));
      const emptyPath = path.join(tmpDir, 'empty.pem');
      fs.writeFileSync(emptyPath, '   \n', 'utf8');

      try {
        expect(() => resolveSslCa(path.join(tmpDir, 'missing.pem'))).toThrow();
        expect(() => resolveSslCa(emptyPath)).toThrow(/empty/i);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('resolveSslConfig', () => {
    it('returns false outside production regardless of DB_SSL_CA', () => {
      expect(resolveSslConfig({ NODE_ENV: 'test', DB_SSL_CA: '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----' })).toBe(false);
      expect(resolveSslConfig({ NODE_ENV: 'development' })).toBe(false);
      expect(resolveSslConfig({})).toBe(false);
    });

    it('enforces rejectUnauthorized: true in production without DB_SSL_CA', () => {
      expect(resolveSslConfig({ NODE_ENV: 'production' })).toEqual({
        rejectUnauthorized: true,
      });
    });

    it('includes ca in production when DB_SSL_CA is configured', () => {
      const pem = '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----';
      expect(resolveSslConfig({ NODE_ENV: 'production', DB_SSL_CA: pem })).toEqual({
        rejectUnauthorized: true,
        ca: pem,
      });
    });
  });

  describe('sanitizeConnectionString', () => {
    it('leaves DATABASE_URL untouched outside production', () => {
      const url = 'postgresql://user:pass@localhost:5432/db?sslmode=disable';
      expect(sanitizeConnectionString(url, { NODE_ENV: 'test' })).toBe(url);
      expect(sanitizeConnectionString(url, { NODE_ENV: 'development' })).toBe(url);
    });

    it('strips sslmode in production so pg does not clobber explicit ssl options', () => {
      const url =
        'postgresql://postgres.ref:secret%401@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require&application_name=api';
      const sanitized = sanitizeConnectionString(url, { NODE_ENV: 'production' });
      expect(sanitized).toBe(
        'postgresql://postgres.ref:secret%401@aws-0-us-east-1.pooler.supabase.com:5432/postgres?application_name=api',
      );
    });

    it('strips non-standard ssl query parameters in production alongside sslmode', () => {
      for (const sslValue of ['0', 'false', 'true', '1', 'no-verify']) {
        const url = `postgresql://postgres.ref:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?ssl=${sslValue}&sslmode=require&application_name=api`;
        expect(sanitizeConnectionString(url, { NODE_ENV: 'production' })).toBe(
          'postgresql://postgres.ref:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres?application_name=api',
        );
      }
    });

    it('returns unchanged connection string when sslmode and ssl are absent', () => {
      const url = 'postgresql://postgres.ref:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres';
      expect(sanitizeConnectionString(url, { NODE_ENV: 'production' })).toBe(url);
    });

    it('strips duplicate sslmode query parameters while keeping remaining parameters', () => {
      const url = 'postgresql://postgres.ref:secret@host:5432/postgres?sslmode=no-verify&application_name=api&sslmode=disable';
      expect(sanitizeConnectionString(url, { NODE_ENV: 'production' })).toBe(
        'postgresql://postgres.ref:secret@host:5432/postgres?application_name=api',
      );
    });
  });

  describe('resolvePoolMax and resolveIdleTimeoutMs', () => {
    it('defaults to 2 connections and 5s idle timeout inside AWS Lambda', () => {
      const env = { AWS_LAMBDA_FUNCTION_NAME: 'sensory-profile-backend' };
      expect(resolvePoolMax(env)).toBe(2);
      expect(resolveIdleTimeoutMs(env)).toBe(5000);
    });

    it('defaults to 20 connections and 30s idle timeout outside Lambda', () => {
      expect(resolvePoolMax({})).toBe(20);
      expect(resolveIdleTimeoutMs({})).toBe(30000);
    });

    it('respects explicit DB_POOL_MAX override even in Lambda', () => {
      expect(resolvePoolMax({ AWS_LAMBDA_FUNCTION_NAME: 'fn', DB_POOL_MAX: '4' })).toBe(4);
    });
  });
});
