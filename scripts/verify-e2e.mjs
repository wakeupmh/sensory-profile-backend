#!/usr/bin/env node
/**
 * Automated end-to-end verification against live AWS (CloudFront + App Runner)
 * and live Supabase (Auth + Postgres).
 *
 * Uses Node 22 built-in fetch — zero external dependencies required.
 *
 * Required environment variables:
 *   FRONTEND_URL           CloudFront URL (e.g. https://dxxxx.cloudfront.net)
 *   BACKEND_URL            App Runner URL (e.g. https://xxxx.us-east-1.awsapprunner.com)
 *   VITE_SUPABASE_URL      Supabase project URL (or SUPABASE_URL)
 *   VITE_SUPABASE_ANON_KEY Supabase anon/publishable key (or SUPABASE_ANON_KEY)
 *
 * Authentication (one of):
 *   E2E_USER_EMAIL + E2E_USER_PASSWORD (signs in via Supabase password grant)
 *   E2E_JWT_TOKEN                      (pre-issued Supabase user JWT)
 *   (or leave unset to attempt ephemeral Supabase signup when confirmations are off)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

function trimTrailingSlash(url) {
  return url.replace(/\/+$/, '');
}

function requireEnv(names) {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  throw new Error(`Missing required environment variable: ${names.join(' or ')}`);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(res) {
  const text = await res.text();
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    return { text, json: null };
  }
}

function logStep(name) {
  console.log(`\n==> ${name}`);
}

async function verifyFrontend(frontendUrl, expectedBackendUrl, expectedSupabaseUrl) {
  logStep(`1. Verify CloudFront frontend (${frontendUrl})`);
  const res = await fetchWithTimeout(`${frontendUrl}/`, { redirect: 'follow' });
  assert.equal(res.status, 200, `Expected HTTP 200 from ${frontendUrl}/, got ${res.status}`);

  const hsts = res.headers.get('strict-transport-security') ?? '';
  assert.ok(hsts.includes('max-age=63072000') && hsts.includes('preload'), `Invalid HSTS header: ${hsts}`);

  assert.equal(
    (res.headers.get('x-content-type-options') ?? '').toLowerCase(),
    'nosniff',
    'Missing X-Content-Type-Options: nosniff',
  );
  assert.equal(
    (res.headers.get('referrer-policy') ?? '').toLowerCase(),
    'no-referrer',
    'Missing Referrer-Policy: no-referrer',
  );
  assert.equal(
    (res.headers.get('x-frame-options') ?? '').toUpperCase(),
    'DENY',
    'Missing X-Frame-Options: DENY',
  );

  const permissions = res.headers.get('permissions-policy') ?? '';
  assert.ok(permissions.includes('microphone=(self)'), `Invalid Permissions-Policy: ${permissions}`);

  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(
    csp.includes("'sha256-wC58P7jggMEfT6iq8QtVGupCRrBFStGYx+fqV9U/Ivc='"),
    `CSP missing inline script hash: ${csp}`,
  );
  assert.ok(csp.includes('wss://*.supabase.co'), `CSP missing wss://*.supabase.co: ${csp}`);
  assert.ok(csp.includes("worker-src 'self'"), `CSP missing worker-src 'self': ${csp}`);

  const html = await res.text();
  assert.ok(html.includes('<div id="root"') || html.includes('id="root"'), 'Frontend HTML missing #root element');

  const rootCacheControl = (res.headers.get('cache-control') ?? '').toLowerCase();
  assert.ok(
    rootCacheControl.includes('no-cache'),
    `Expected / Cache-Control to include no-cache, got: ${rootCacheControl}`,
  );

  // Verify SPA deep-link fallback (/learnings -> index.html 200)
  const spaRes = await fetchWithTimeout(`${frontendUrl}/learnings`, { redirect: 'follow' });
  assert.equal(spaRes.status, 200, `Expected HTTP 200 from SPA deep-link ${frontendUrl}/learnings, got ${spaRes.status}`);
  const spaHtml = await spaRes.text();
  assert.ok(
    spaHtml.includes('<div id="root"') || spaHtml.includes('id="root"'),
    'SPA deep-link /learnings HTML missing #root element',
  );

  // Verify PWA service worker is served uncached
  const swRes = await fetchWithTimeout(`${frontendUrl}/sw.js`);
  assert.equal(swRes.status, 200, `Expected HTTP 200 from ${frontendUrl}/sw.js, got ${swRes.status}`);
  const swContentType = (swRes.headers.get('content-type') ?? '').toLowerCase();
  assert.ok(swContentType.includes('javascript'), `Expected JavaScript Content-Type for /sw.js, got: ${swContentType}`);
  const swCacheControl = (swRes.headers.get('cache-control') ?? '').toLowerCase();
  assert.ok(swCacheControl.includes('no-cache'), `Expected /sw.js Cache-Control to include no-cache, got: ${swCacheControl}`);

  // Collect JS asset paths from HTML and entry bundles (handles Vite code splitting)
  const assetMatches = new Set();
  for (const match of html.matchAll(/(?:src|href)=["'](\/?assets\/[^"']+\.js)["']/g)) {
    assetMatches.add(match[1].startsWith('/') ? match[1] : `/${match[1]}`);
  }
  assert.ok(assetMatches.size > 0, 'No JS bundle scripts found in frontend index.html');

  const expectedApiHost = new URL(expectedBackendUrl).host;
  const expectedSupabaseHost = new URL(expectedSupabaseUrl).host;
  const scannedAssets = new Set();
  const queue = [...assetMatches];
  let foundApiHost = false;
  let foundSupabaseHost = false;
  let checkedAssetCacheControl = false;

  while (queue.length > 0 && scannedAssets.size < 200) {
    const assetPath = queue.shift();
    if (scannedAssets.has(assetPath)) continue;
    scannedAssets.add(assetPath);

    const jsRes = await fetchWithTimeout(`${frontendUrl}${assetPath}`);
    assert.equal(jsRes.status, 200, `Failed to fetch JS asset ${assetPath}: HTTP ${jsRes.status}`);
    const jsContentType = (jsRes.headers.get('content-type') ?? '').toLowerCase();
    assert.ok(
      jsContentType.includes('javascript'),
      `Expected JavaScript Content-Type for ${assetPath}, got: ${jsContentType}`,
    );

    if (!checkedAssetCacheControl) {
      const assetCacheControl = (jsRes.headers.get('cache-control') ?? '').toLowerCase();
      assert.ok(
        assetCacheControl.includes('max-age=31536000') && assetCacheControl.includes('immutable'),
        `Expected immutable 1-year Cache-Control on ${assetPath}, got: ${assetCacheControl}`,
      );
      checkedAssetCacheControl = true;
    }

    const jsText = await jsRes.text();
    if (jsText.includes(expectedApiHost)) foundApiHost = true;
    if (jsText.includes(expectedSupabaseHost)) foundSupabaseHost = true;
    if (foundApiHost && foundSupabaseHost) break;

    for (const ref of jsText.matchAll(/assets\/[A-Za-z0-9._-]+\.js/g)) {
      const candidate = `/${ref[0]}`;
      if (!scannedAssets.has(candidate)) {
        queue.push(candidate);
      }
    }
  }

  assert.ok(
    foundApiHost,
    `Built frontend bundle does not contain expected VITE_API_URL host (${expectedApiHost})`,
  );
  assert.ok(
    foundSupabaseHost,
    `Built frontend bundle does not contain expected VITE_SUPABASE_URL host (${expectedSupabaseHost})`,
  );

  console.log(
    `   OK: HTTP 200, SPA deep-link, Cache-Control, security headers & CSP verified; scanned ${scannedAssets.size} JS chunk(s) matching ${expectedApiHost} & ${expectedSupabaseHost}`,
  );
}

async function verifyBackendHealth(backendUrl, frontendUrl) {
  logStep(`2. Verify backend /health?deep=true, /ready, and CORS (${backendUrl})`);
  const healthRes = await fetchWithTimeout(`${backendUrl}/health?deep=true`, {
    headers: { Origin: frontendUrl },
  });
  const healthBody = await readJson(healthRes);
  assert.equal(
    healthRes.status,
    200,
    `Expected HTTP 200 from /health?deep=true, got ${healthRes.status}: ${healthBody.text}`,
  );
  assert.equal(healthBody.json?.status, 'OK', `Unexpected /health status: ${healthBody.text}`);
  assert.equal(healthBody.json?.database, 'connected', `Unexpected /health database state: ${healthBody.text}`);
  assert.equal(
    healthRes.headers.get('access-control-allow-origin'),
    frontendUrl,
    `Expected Access-Control-Allow-Origin to equal ${frontendUrl}, got: ${healthRes.headers.get('access-control-allow-origin')}`,
  );

  const readyRes = await fetchWithTimeout(`${backendUrl}/ready`);
  const readyBody = await readJson(readyRes);
  assert.equal(
    readyRes.status,
    200,
    `Expected HTTP 200 from /ready, got ${readyRes.status}: ${readyBody.text}`,
  );
  assert.equal(readyBody.json?.status, 'READY', `Unexpected /ready payload: ${readyBody.text}`);
  console.log('   OK: /health?deep=true, /ready, and CORS Access-Control-Allow-Origin verified');
}

async function verifyUnauthenticatedRejected(backendUrl) {
  logStep('3. Verify unauthenticated /api/learnings returns 401');
  const res = await fetchWithTimeout(`${backendUrl}/api/learnings`);
  assert.equal(res.status, 401, `Expected HTTP 401 for unauthenticated /api/learnings, got ${res.status}`);
  console.log('   OK: Unauthenticated request rejected with 401');
}

async function authenticateSupabase(supabaseUrl, supabaseAnonKey) {
  logStep('4. Authenticate with Supabase Auth');

  const presetToken = process.env.E2E_JWT_TOKEN?.trim();
  if (presetToken) {
    console.log('   OK: Using provided E2E_JWT_TOKEN');
    return { token: presetToken, isEphemeralUser: false };
  }

  const headers = {
    apikey: supabaseAnonKey,
    'Content-Type': 'application/json',
  };

  const email = process.env.E2E_USER_EMAIL?.trim();
  const password = process.env.E2E_USER_PASSWORD?.trim();

  if (email && password) {
    const signInRes = await fetchWithTimeout(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, password }),
    });
    const signInData = await readJson(signInRes);
    if (signInRes.ok && signInData.json?.access_token) {
      console.log(`   OK: Signed in as ${email}`);
      return { token: signInData.json.access_token, isEphemeralUser: false };
    }
    if (process.env.E2E_AUTO_SIGNUP !== 'true') {
      throw new Error(
        `Supabase password sign-in failed (${signInRes.status}): ${signInData.text}`,
      );
    }
  }

  const signupEmail = email || `e2e-verify-${Date.now()}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const signupPassword = password || `E2E!${crypto.randomBytes(12).toString('hex')}9a`;

  const signupRes = await fetchWithTimeout(`${supabaseUrl}/auth/v1/signup`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: signupEmail, password: signupPassword }),
  });
  const signupData = await readJson(signupRes);
  if (!signupRes.ok || !signupData.json?.access_token) {
    throw new Error(
      `Supabase Auth failed: set E2E_USER_EMAIL & E2E_USER_PASSWORD (or E2E_JWT_TOKEN) for a confirmed account. Signup response (${signupRes.status}): ${signupData.text}`,
    );
  }

  console.log(`   OK: Signed up ephemeral verification account (${signupEmail})`);
  return { token: signupData.json.access_token, isEphemeralUser: !email };
}

async function apiRequest(backendUrl, token, method, path, body) {
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  };
  const res = await fetchWithTimeout(`${backendUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = await readJson(res);
  return { status: res.status, ...parsed };
}

async function main() {
  const frontendUrl = trimTrailingSlash(requireEnv(['FRONTEND_URL']));
  const backendUrl = trimTrailingSlash(requireEnv(['BACKEND_URL']));
  const supabaseUrl = trimTrailingSlash(requireEnv(['VITE_SUPABASE_URL', 'SUPABASE_URL']));
  const supabaseAnonKey = requireEnv(['VITE_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY']);

  await verifyFrontend(frontendUrl, backendUrl, supabaseUrl);
  await verifyBackendHealth(backendUrl, frontendUrl);
  await verifyUnauthenticatedRejected(backendUrl);

  const { token, isEphemeralUser } = await authenticateSupabase(supabaseUrl, supabaseAnonKey);

  let childId = process.env.E2E_CHILD_ID?.trim() || null;
  let createdChildId = null;
  let learningId = null;

  try {
    logStep('5. Resolve or create test child');
    if (!childId) {
      const childRes = await apiRequest(backendUrl, token, 'POST', '/api/children', {
        name: `E2E Verify Child ${Date.now()}`,
        birthDate: '2020-05-15',
      });
      assert.equal(
        childRes.status,
        201,
        `Expected 201 from POST /api/children, got ${childRes.status}: ${childRes.text}`,
      );
      childId = childRes.json?.data?.id;
      assert.ok(childId, `Missing child id in response: ${childRes.text}`);
      createdChildId = childId;
      console.log(`   OK: Created temporary child ${childId}`);
    } else {
      console.log(`   OK: Using provided E2E_CHILD_ID=${childId}`);
    }

    logStep('6. Verify Learnings end-to-end CRUD, search, apply, archive, and persistence');
    const marker = `e2e-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    // Create
    const createRes = await apiRequest(backendUrl, token, 'POST', '/api/learnings', {
      childId,
      category: 'sensory',
      outcome: 'effective',
      sourceType: 'manual',
      title: `Noise-cancelling transition (${marker})`,
      summary: 'Offering headphones 5 minutes before noisy transitions reduced overload.',
      context: 'School drop-off transition',
      actionTaken: 'Prepared headphones before entering lobby',
      tags: ['e2e', 'auditory'],
      confidence: 5,
    });
    assert.equal(
      createRes.status,
      201,
      `Expected 201 from POST /api/learnings, got ${createRes.status}: ${createRes.text}`,
    );
    learningId = createRes.json?.data?.id;
    assert.ok(learningId, `Missing learning id: ${createRes.text}`);
    assert.equal(createRes.json?.data?.appliedCount, 0);
    assert.equal(createRes.json?.data?.status, 'active');

    // List + Search
    const listRes = await apiRequest(
      backendUrl,
      token,
      'GET',
      `/api/learnings?childId=${encodeURIComponent(childId)}&search=${encodeURIComponent(marker)}`,
    );
    assert.equal(
      listRes.status,
      200,
      `Expected 200 from GET /api/learnings, got ${listRes.status}: ${listRes.text}`,
    );
    const items = listRes.json?.data ?? [];
    assert.ok(
      Array.isArray(items) && items.some((item) => item.id === learningId),
      `Created learning ${learningId} not found in search results: ${listRes.text}`,
    );
    assert.ok((listRes.json?.total ?? 0) >= 1, `Expected total >= 1, got ${listRes.text}`);

    // Update + Archive
    const updatedTitle = `Updated learning (${marker})`;
    const patchRes = await apiRequest(backendUrl, token, 'PATCH', `/api/learnings/${learningId}`, {
      title: updatedTitle,
      outcome: 'hypothesis',
      status: 'archived',
    });
    assert.equal(
      patchRes.status,
      200,
      `Expected 200 from PATCH /api/learnings/${learningId}, got ${patchRes.status}: ${patchRes.text}`,
    );
    assert.equal(patchRes.json?.data?.title, updatedTitle);
    assert.equal(patchRes.json?.data?.outcome, 'hypothesis');
    assert.equal(patchRes.json?.data?.status, 'archived');

    // Apply (+1)
    const applyRes = await apiRequest(
      backendUrl,
      token,
      'POST',
      `/api/learnings/${learningId}/apply`,
    );
    assert.equal(
      applyRes.status,
      200,
      `Expected 200 from POST /api/learnings/${learningId}/apply, got ${applyRes.status}: ${applyRes.text}`,
    );
    assert.equal(
      applyRes.json?.data?.appliedCount,
      1,
      `Expected appliedCount === 1 after apply: ${applyRes.text}`,
    );
    assert.ok(applyRes.json?.data?.lastAppliedAt, 'Expected lastAppliedAt to be set after apply');

    // Re-read to verify Postgres persistence
    const getRes = await apiRequest(backendUrl, token, 'GET', `/api/learnings/${learningId}`);
    assert.equal(
      getRes.status,
      200,
      `Expected 200 from GET /api/learnings/${learningId}, got ${getRes.status}: ${getRes.text}`,
    );
    assert.equal(getRes.json?.data?.appliedCount, 1);
    assert.equal(getRes.json?.data?.status, 'archived');
    assert.equal(getRes.json?.data?.title, updatedTitle);

    // Delete
    const delRes = await apiRequest(backendUrl, token, 'DELETE', `/api/learnings/${learningId}`);
    assert.ok(
      delRes.status === 204 || delRes.status === 200,
      `Expected 204/200 from DELETE /api/learnings/${learningId}, got ${delRes.status}: ${delRes.text}`,
    );

    const verifyGoneRes = await apiRequest(backendUrl, token, 'GET', `/api/learnings/${learningId}`);
    assert.equal(
      verifyGoneRes.status,
      404,
      `Expected 404 after deleting learning, got ${verifyGoneRes.status}: ${verifyGoneRes.text}`,
    );
    learningId = null;

    console.log('   OK: Create, Search, Update/Archive, Apply (+1), Get persistence, and Delete verified');
  } finally {
    logStep('7. Cleanup test artifacts');
    if (learningId) {
      await apiRequest(backendUrl, token, 'DELETE', `/api/learnings/${learningId}`).catch(() => {});
    }
    if (createdChildId) {
      await apiRequest(backendUrl, token, 'DELETE', `/api/children/${createdChildId}`).catch(() => {});
    }
    if (isEphemeralUser) {
      await apiRequest(backendUrl, token, 'DELETE', '/api/account').catch(() => {});
    }
    console.log('   OK: Cleanup complete');
  }

  console.log('\nALL E2E CHECKS PASSED');
}

main().catch((err) => {
  console.error('\nE2E VERIFICATION FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
