/**
 * Black-box HTTP & LGPD acceptance test for the Learnings capability.
 *
 * Exercises the full Express app (`createApp(pool)`), `authMiddleware` verifying
 * RS256 JWTs against an ephemeral local JWKS HTTP server, `delegationMiddleware`
 * + `careTeamScopeMiddleware`, PostgreSQL persistence, `DataExportService`
 * (LGPD Art. 18 §1), and `AccountErasureService` (LGPD Art. 18 VI).
 */
import http from 'node:http';
import crypto, { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import { DataExportService } from '../../application/services/DataExportService';
import { AccountErasureService } from '../../application/services/AccountErasureService';
import { S3StorageService } from '../../infrastructure/storage/S3StorageService';
import { CURRENT_CONSENT_VERSION } from '../../domain/entities/Consent';

// `jose` v6 ships pure ESM; bridge `createRemoteJWKSet` + `jwtVerify` in Jest's
// CJS runtime with real HTTP JWKS fetching and Node `crypto` RS256 verification
// so `authMiddleware` executes its full verification path unmodified.
jest.mock('jose', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeCrypto = require('node:crypto') as typeof import('node:crypto');
  return {
    createRemoteJWKSet: (url: URL) => {
      return async (protectedHeader: { kid?: string }) => {
        const res = await fetch(url.toString());
        if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
        const body = (await res.json()) as { keys: Array<Record<string, unknown>> };
        const jwk = body.keys.find((k) => k.kid === protectedHeader.kid);
        if (!jwk) throw new Error('Matching JWK not found');
        return jwk;
      };
    },
    jwtVerify: async (
      token: string,
      getKey: (header: { kid?: string; alg?: string }) => Promise<Record<string, unknown>>,
      options: { audience?: string; issuer?: string; clockTolerance?: number },
    ) => {
      const parts = token.split('.');
      if (parts.length !== 3) throw new Error('Malformed JWT');
      const [hB64, pB64, sB64] = parts;
      const header = JSON.parse(Buffer.from(hB64, 'base64url').toString('utf8')) as {
        kid?: string;
        alg?: string;
      };
      const payload = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8')) as {
        sub?: string;
        aud?: string;
        iss?: string;
        exp?: number;
      };
      const jwk = await getKey(header);
      const publicKey = nodeCrypto.createPublicKey({
        key: jwk as unknown as import('node:crypto').JsonWebKey,
        format: 'jwk',
      });
      const valid = nodeCrypto.verify(
        'sha256',
        Buffer.from(`${hB64}.${pB64}`),
        publicKey,
        Buffer.from(sB64, 'base64url'),
      );
      if (!valid) throw new Error('Invalid JWT signature');
      if (options.audience && payload.aud !== options.audience) throw new Error('Invalid audience');
      if (options.issuer && payload.iss !== options.issuer) throw new Error('Invalid issuer');
      const now = Math.floor(Date.now() / 1000);
      if (typeof payload.exp === 'number' && payload.exp + (options.clockTolerance ?? 0) < now) {
        throw new Error('JWT expired');
      }
      return { payload };
    },
  };
});

const prevSupabaseUrl = process.env.SUPABASE_URL;
const prevAwsRegion = process.env.AWS_REGION;
const prevAwsDefaultRegion = process.env.AWS_DEFAULT_REGION;

const KID = 'acceptance-test-key-1';
let jwksServer: http.Server;
let issuerBaseUrl: string;
let privateKey: crypto.KeyObject;
let app: Express;
let dbPool: Pool;

const ownerUserId = `accept-owner-${randomUUID().slice(0, 8)}`;
const memberUserId = `accept-member-${randomUUID().slice(0, 8)}`;
const childId = randomUUID();
const careTeamMemberRowId = randomUUID();

function signJwt(sub: string): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID })).toString(
    'base64url',
  );
  const now = Math.floor(Date.now() / 1000);
  const payloadB64 = Buffer.from(
    JSON.stringify({
      sub,
      aud: 'authenticated',
      iss: `${issuerBaseUrl}/auth/v1`,
      iat: now,
      exp: now + 300,
    }),
  ).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigB64 = crypto.sign('sha256', Buffer.from(signingInput), privateKey).toString('base64url');
  return `${signingInput}.${sigB64}`;
}

beforeAll(async () => {
  const { publicKey, privateKey: privKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  privateKey = privKey;
  const publicJwk = publicKey.export({ format: 'jwk' });
  const jwksPayload = JSON.stringify({
    keys: [{ ...publicJwk, kid: KID, alg: 'RS256', use: 'sig' }],
  });

  jwksServer = http.createServer((req, res) => {
    if (req.url === '/auth/v1/.well-known/jwks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(jwksPayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    jwksServer.listen(0, '127.0.0.1', () => resolve());
  });
  const address = jwksServer.address() as AddressInfo;
  issuerBaseUrl = `http://127.0.0.1:${address.port}`;
  process.env.SUPABASE_URL = issuerBaseUrl;

  // Dynamic require ensures authMiddleware reads the ephemeral SUPABASE_URL.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const connMod = require('../../infrastructure/database/connection') as { default: Pool };
  dbPool = connMod.default;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const appMod = require('../../app') as { createApp: (p?: Pool) => Express };
  app = appMod.createApp(dbPool);

  await dbPool.query(
    `INSERT INTO children (id, user_id, name, birth_date)
     VALUES ($1, $2, 'Criança Aceitação', '2020-04-12')`,
    [childId, ownerUserId],
  );
  await dbPool.query(
    `INSERT INTO care_team_members (id, child_id, member_user_id, member_name, role, granted_by_user_id, accepted_at)
     VALUES ($1, $2, $3, 'Terapeuta Teste', 'terapia_ocupacional', $4, NOW())`,
    [careTeamMemberRowId, childId, memberUserId, ownerUserId],
  );
  // Sending a child's data to the AI needs the owner's consent.
  await dbPool.query(
    `INSERT INTO consents (id, user_id, version) VALUES (gen_random_uuid(), $1, $2)`,
    [ownerUserId, CURRENT_CONSENT_VERSION],
  );
}, 30000);

afterAll(async () => {
  try {
    await dbPool?.query(`DELETE FROM children WHERE id = $1`, [childId]);
    await dbPool?.query(`DELETE FROM consents WHERE user_id = $1`, [ownerUserId]);
    await dbPool?.end();
  } finally {
    await new Promise<void>((resolve) => {
      jwksServer?.close(() => resolve());
    });
    if (prevSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevSupabaseUrl;
    if (prevAwsRegion === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = prevAwsRegion;
    if (prevAwsDefaultRegion === undefined) delete process.env.AWS_DEFAULT_REGION;
    else process.env.AWS_DEFAULT_REGION = prevAwsDefaultRegion;
  }
}, 15000);

describe('Learnings black-box HTTP & LGPD acceptance', () => {
  test('full HTTP lifecycle: 401 -> create -> list/filter/search/paginate -> get -> patch/archive -> apply -> extract(503) -> delete -> 404', async () => {
    const ownerToken = signJwt(ownerUserId);

    // 1. Unauthenticated & invalid-token requests are rejected with 401
    const unauthList = await request(app).get('/api/learnings');
    expect(unauthList.status).toBe(401);

    const invalidTokenRes = await request(app)
      .get('/api/learnings')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalidTokenRes.status).toBe(401);

    // 2. Create two learnings
    const create1 = await request(app)
      .post('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        childId,
        category: 'sensory',
        outcome: 'effective',
        title: 'Abafador reduz sobrecarga 100%',
        summary: 'Usar abafador no shopping evitou desregulação.',
        context: 'Ambiente com música alta',
        actionTaken: 'Oferecer fones antes de entrar',
        tags: ['auditivo', 'shopping'],
        confidence: 5,
      });
    expect(create1.status).toBe(201);
    expect(create1.body.success).toBe(true);
    expect(create1.body.data.appliedCount).toBe(0);
    expect(create1.body.data.lastAppliedAt).toBeNull();
    expect(create1.body.data.status).toBe('active');
    const id1 = create1.body.data.id as string;

    const create2 = await request(app)
      .post('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        childId,
        category: 'routine',
        outcome: 'hypothesis',
        title: 'Timer visual na transição',
        summary: 'Avisar 5 minutos antes da troca de atividade.',
        tags: ['transição'],
        confidence: 3,
      });
    expect(create2.status).toBe(201);
    const id2 = create2.body.data.id as string;

    // 3. List, filter, search, and pagination
    const listAll = await request(app)
      .get('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ childId, page: 1, limit: 1 });
    expect(listAll.status).toBe(200);
    expect(listAll.body.success).toBe(true);
    expect(listAll.body.total).toBe(2);
    expect(listAll.body.page).toBe(1);
    expect(listAll.body.limit).toBe(1);
    expect(listAll.body.data).toHaveLength(1);

    const listPage2 = await request(app)
      .get('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ childId, page: 2, limit: 1 });
    expect(listPage2.status).toBe(200);
    expect(listPage2.body.total).toBe(2);
    expect(listPage2.body.data).toHaveLength(1);
    expect(listPage2.body.data[0].id).not.toBe(listAll.body.data[0].id);

    const searchFiltered = await request(app)
      .get('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ childId, category: 'sensory', outcome: 'effective', search: '100%' });
    expect(searchFiltered.status).toBe(200);
    expect(searchFiltered.body.total).toBe(1);
    expect(searchFiltered.body.data[0].id).toBe(id1);

    // 4. Get by ID
    const getRes = await request(app)
      .get(`/api/learnings/${id1}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.id).toBe(id1);
    expect(getRes.body.data.tags).toEqual(['auditivo', 'shopping']);

    // 5. Patch & archive (and verify appliedCount cannot be spoofed via PATCH)
    const patchRes = await request(app)
      .patch(`/api/learnings/${id1}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        status: 'archived',
        summary: 'Resumo atualizado após validação em 3 passeios.',
        appliedCount: 99,
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.status).toBe('archived');
    expect(patchRes.body.data.summary).toBe('Resumo atualizado após validação em 3 passeios.');
    expect(patchRes.body.data.appliedCount).toBe(0);

    const archivedList = await request(app)
      .get('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .query({ childId, status: 'archived' });
    expect(archivedList.status).toBe(200);
    expect(archivedList.body.data.map((item: { id: string }) => item.id)).toEqual([id1]);

    // 6. POST /:id/apply increments appliedCount and sets lastAppliedAt
    const applyRes = await request(app)
      .post(`/api/learnings/${id1}/apply`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({});
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.data.appliedCount).toBe(1);
    expect(applyRes.body.data.lastAppliedAt).toBeTruthy();

    // 7. POST /extract returns 503 when recent records exist and Bedrock is unconfigured
    const logId = randomUUID();
    await dbPool.query(
      `INSERT INTO daily_logs (id, user_id, child_id, log_type, occurred_at, data, notes)
       VALUES ($1, $2, $3, 'mood', NOW(), '{"level": 4}'::jsonb, 'Ficou bem com abafador')`,
      [logId, ownerUserId, childId],
    );
    delete process.env.AWS_REGION;
    delete process.env.AWS_DEFAULT_REGION;
    try {
      const extractRes = await request(app)
        .post('/api/learnings/extract')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ childId, periodDays: 30 });
      expect(extractRes.status).toBe(503);
    } finally {
      await dbPool.query(`DELETE FROM daily_logs WHERE id = $1`, [logId]);
    }

    // 8. Delete -> 204, then GET -> 404
    const del1 = await request(app)
      .delete(`/api/learnings/${id1}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(del1.status).toBe(204);

    const afterDelete = await request(app)
      .get(`/api/learnings/${id1}`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(afterDelete.status).toBe(404);

    await request(app)
      .delete(`/api/learnings/${id2}`)
      .set('Authorization', `Bearer ${ownerToken}`);
  });

  test('DataExportService includes learnings and AccountErasureService neutralizes authorship & cascades owner wipe', async () => {
    const ownerToken = signJwt(ownerUserId);
    const memberToken = signJwt(memberUserId);

    // Owner creates one learning and care-team member creates another
    const ownerLearningRes = await request(app)
      .post('/api/learnings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        childId,
        category: 'communication',
        title: 'Cartões PECS para pedidos',
        summary: 'Facilita comunicação de necessidades.',
      });
    expect(ownerLearningRes.status).toBe(201);
    const ownerLearningId = ownerLearningRes.body.data.id as string;

    const memberLearningRes = await request(app)
      .post('/api/learnings')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({
        childId,
        category: 'therapy',
        title: 'Pausa sensorial entre atividades',
        summary: 'Melhora engajamento na sessão de TO.',
      });
    expect(memberLearningRes.status).toBe(201);
    expect(memberLearningRes.body.data.userId).toBe(ownerUserId);
    expect(memberLearningRes.body.data.authorUserId).toBe(memberUserId);
    const memberLearningId = memberLearningRes.body.data.id as string;

    // LGPD DataExportService includes learnings in child export
    const putObject = jest.fn().mockResolvedValue(undefined);
    const mockStorage = {
      putObject,
      getDownloadUrl: jest.fn().mockResolvedValue('https://s3.example.com/export.json'),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    } as unknown as S3StorageService;

    const exportService = new DataExportService(dbPool, mockStorage);
    await exportService.exportChild(ownerUserId, childId);

    expect(putObject).toHaveBeenCalledTimes(1);
    const exportedJson = JSON.parse(putObject.mock.calls[0][1] as string);
    expect(Array.isArray(exportedJson.learnings)).toBe(true);
    const exportedIds = exportedJson.learnings.map((row: { id: string }) => row.id);
    expect(exportedIds).toEqual(expect.arrayContaining([ownerLearningId, memberLearningId]));

    // LGPD AccountErasureService for member neutralizes author_user_id without deleting family's row
    const erasureService = new AccountErasureService(dbPool, mockStorage);
    await erasureService.eraseAccount(memberUserId);

    const memberRowAfterMemberErase = await dbPool.query(
      `SELECT user_id, author_user_id FROM learnings WHERE id = $1`,
      [memberLearningId],
    );
    expect(memberRowAfterMemberErase.rows).toHaveLength(1);
    expect(memberRowAfterMemberErase.rows[0].user_id).toBe(ownerUserId);
    expect(memberRowAfterMemberErase.rows[0].author_user_id).toBeNull();

    // LGPD AccountErasureService for owner cascades child & deletes all learnings
    await erasureService.eraseAccount(ownerUserId);

    const remainingLearnings = await dbPool.query(
      `SELECT id FROM learnings WHERE id = ANY($1::uuid[])`,
      [[ownerLearningId, memberLearningId]],
    );
    expect(remainingLearnings.rows).toHaveLength(0);
  });
});
