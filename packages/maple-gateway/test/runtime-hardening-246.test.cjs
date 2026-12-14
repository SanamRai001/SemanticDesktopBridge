'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const common = require('../src/durable-job-common.cjs');
const { createJobDiscovery } = require('../src/durable-job-discovery.cjs');
const { createClientOverlayManager } = require('../src/project-selection.cjs');
const {
  DEFAULT_IDLE_TTL_MS,
  DEFAULT_MAX_SESSIONS,
  createOAuthSessionManager
} = require('../src/oauth-session-manager.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createTestCredentialResolver } = require('./remote-oauth-credential-fixture.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeRepo(parentDir, name) {
  const repoDir = path.join(parentDir, name);
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  return fs.realpathSync.native(repoDir);
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(bodyBuf ? { 'Content-Length': bodyBuf.length } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ============================================================================
// P0: Asynchronous, bounded host-job enumeration (300+ jobs, event-loop health)
// ============================================================================
test('P0: durable-job-discovery async enumeration handles 300+ jobs without event-loop stalls, preserves pagination/ordering, and handles malformed or vanished entries', async () => {
  const root = makeTempDir('maple-246-jobs-');
  try {
    const totalValid = 300;
    const baseTime = Date.now() - 10_000_000;
    const ids = [];

    for (let i = 0; i < totalValid; i++) {
      const id = crypto.createHash('sha256').update(`job-246-${i}`).digest('hex');
      ids.push(id);
      const dir = path.join(root, id);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
        schema: common.SCHEMA,
        jobId: id,
        specHash: id,
        status: i === 299 ? 'RUNNING' : 'SUCCEEDED',
        created: baseTime + i * 1000,
        endedAt: i === 299 ? 0 : baseTime + i * 1000 + 250,
        timeoutMs: 60000,
        exitCode: i === 299 ? null : 0,
        stdoutBytes: 128,
        stderrBytes: 0,
        stdoutStored: 128,
        stderrStored: 0,
        logLimitBytes: 65536,
        cleanup: 'NOT_ATTESTED'
      }));
    }

    // Add malformed JSON job dir and partial/missing state.json dir
    const badJsonId = crypto.createHash('sha256').update('bad-json').digest('hex');
    fs.mkdirSync(path.join(root, badJsonId));
    fs.writeFileSync(path.join(root, badJsonId, 'state.json'), '{not-valid-json');

    const missingStateId = crypto.createHash('sha256').update('missing-state').digest('hex');
    fs.mkdirSync(path.join(root, missingStateId));

    const disc = createJobDiscovery({
      root,
      common,
      approve: async () => ({ status: 'DENIED' }),
      pidExists: () => false
    });

    // Event-loop responsiveness monitor during cold 300-job scan
    let maxLagMs = 0;
    let ticks = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 10;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
      ticks += 1;
    }, 10);

    await new Promise(r => setTimeout(r, 20));
    lastTick = performance.now();

    // Run lightweight concurrent promise alongside cold list
    let lightweightElapsed = 0;
    const t0 = performance.now();
    const [page1] = await Promise.all([
      disc.handle({ action: 'list', offset: 0, limit: 20 }),
      (async () => {
        const lt0 = performance.now();
        await new Promise(r => setTimeout(r, 15));
        lightweightElapsed = performance.now() - lt0;
      })()
    ]);
    const coldMs = performance.now() - t0;

    await new Promise(r => setTimeout(r, 20));
    clearInterval(timer);

    assert.equal(page1.status, 'OK');
    assert.equal(page1.total, totalValid);
    assert.equal(page1.jobs.length, 20);
    assert.equal(page1.nextOffset, 20);
    assert.equal(page1.complete, false);
    assert.ok(ticks >= 2, `expected event loop timer ticks during scan, got ${ticks}`);
    assert.ok(maxLagMs < 250, `event loop should not stall synchronously (maxLagMs=${maxLagMs.toFixed(2)})`);
    assert.ok(lightweightElapsed < 250, `concurrent lightweight timer should stay responsive (${lightweightElapsed.toFixed(2)}ms)`);

    // Verify descending created order and multi-page non-duplication
    const seenRefs = new Set(page1.jobs.map(j => j.jobRef));
    for (let i = 1; i < page1.jobs.length; i++) {
      assert.ok(page1.jobs[i - 1].created >= page1.jobs[i].created, 'jobs must be sorted descending by created');
    }

    const tWarm0 = performance.now();
    const page2 = await disc.handle({ action: 'list', offset: 20, limit: 20 });
    const warmMs = performance.now() - tWarm0;
    assert.equal(page2.status, 'OK');
    assert.equal(page2.jobs.length, 20);
    for (const j of page2.jobs) {
      assert.equal(seenRefs.has(j.jobRef), false, 'pagination must not duplicate jobRefs');
      seenRefs.add(j.jobRef);
    }

    const lastPage = await disc.handle({ action: 'list', offset: 280, limit: 50 });
    assert.equal(lastPage.status, 'OK');
    assert.equal(lastPage.jobs.length, 20);
    assert.equal(lastPage.complete, true);
    assert.equal(lastPage.nextOffset, 300);

    // Delete one job directory and verify cache invalidation reflects disappearance
    fs.rmSync(path.join(root, ids[0]), { recursive: true, force: true });
    const afterDelete = await disc.handle({ action: 'list', offset: 0, limit: 5 });
    assert.equal(afterDelete.status, 'OK');
    assert.equal(afterDelete.total, totalValid - 1);

    // Mutate one cached terminal record on disk and verify mtime/size revalidation picks up change
    const mutatedId = ids[1];
    const mutatedPath = path.join(root, mutatedId, 'state.json');
    const rec = JSON.parse(fs.readFileSync(mutatedPath, 'utf8'));
    rec.stdoutBytes = 99999;
    rec.status = 'FAILED';
    fs.writeFileSync(mutatedPath, JSON.stringify(rec));
    const afterMutate = await disc.handle({ action: 'list', offset: 290, limit: 20 });
    const foundMutated = afterMutate.jobs.find(j => j.stdoutBytes === 99999);
    assert.ok(foundMutated, 'mutated cached terminal record must be revalidated from disk');
    assert.equal(foundMutated.status, 'FAILED');

    assert.ok(warmMs < coldMs * 2, `warm scan (${warmMs.toFixed(1)}ms) should remain fast vs cold (${coldMs.toFixed(1)}ms)`);
    disc.shutdown();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ============================================================================
// P1: Concurrent repository resolution coalescing (project-selection.cjs)
// ============================================================================
test('P1: createClientOverlayManager coalesces concurrent identical resolutions without cross-client leakage or authorization bypass', async () => {
  const baseParent = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(baseParent, '.tmp-246-proj-'));
  try {
    const repoA = makeFakeRepo(dir, 'RepoAlpha');
    const repoB = makeFakeRepo(dir, 'RepoBeta');
    const HEAD_A = 'a'.repeat(40);
    const HEAD_B = 'b'.repeat(40);

    const inspectStarts = [];
    let failNext = false;
    let delayMs = 60;

    const gitRead = async (root, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        inspectStarts.push(root);
        await new Promise(r => setTimeout(r, delayMs));
        if (failNext) throw new Error('transient_git_failure');
        return root;
      }
      if (args[0] === 'branch') return 'main';
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return root.toLowerCase().includes('repoalpha') ? HEAD_A : HEAD_B;
      }
      if (args[0] === 'remote') return '';
      if (args[0] === 'status') return '';
      return '';
    };

    const manager = createClientOverlayManager({
      repoConfig: { repositories: {}, discovery: { enabled: true } },
      discovery: {
        identifier: p => `proj-${path.basename(p).toLowerCase()}`
      },
      gitRead
    });

    // 1. Five concurrent requests for the SAME client and SAME path (with mixed casing/trailing slash on win32)
    inspectStarts.length = 0;
    const altPathA = process.platform === 'win32' ? repoA.toLowerCase() + '\\' : repoA;
    const rSame = await Promise.all([
      manager.resolveForClient('gemini-web', repoA),
      manager.resolveForClient('gemini-web', altPathA),
      manager.resolveForClient('gemini-web', repoA),
      manager.resolveForClient('gemini-web', repoA),
      manager.resolveForClient('gemini-web', repoA)
    ]);
    assert.equal(inspectStarts.length, 1, '5 concurrent identical resolutions must trigger exactly 1 underlying inspection');
    for (const r of rSame) {
      assert.equal(r.status, 'OK');
      assert.equal(r.project.id, 'proj-repoalpha');
    }

    // 2. Different clients resolving the SAME path concurrently -> ZERO cross-client sharing
    inspectStarts.length = 0;
    const [rClient1, rClient2] = await Promise.all([
      manager.resolveForClient('client-one', repoA),
      manager.resolveForClient('client-two', repoA)
    ]);
    assert.equal(inspectStarts.length, 2, 'different clients must never share an in-flight resolution promise');
    assert.equal(rClient1.status, 'OK');
    assert.equal(rClient2.status, 'OK');
    assert.ok(manager.lookup('client-one', 'proj-repoalpha'));
    assert.ok(manager.lookup('client-two', 'proj-repoalpha'));

    // 3. Same client resolving DIFFERENT paths concurrently -> both run concurrently without blocking
    inspectStarts.length = 0;
    const [rPathA, rPathB] = await Promise.all([
      manager.resolveForClient('client-multi', repoA),
      manager.resolveForClient('client-multi', repoB)
    ]);
    assert.equal(inspectStarts.length, 2);
    assert.equal(rPathA.status, 'OK');
    assert.equal(rPathB.status, 'OK');
    assert.equal(rPathA.project.id, 'proj-repoalpha');
    assert.equal(rPathB.project.id, 'proj-repobeta');

    // 4 & 5. Failed shared resolution propagates consistently, cleans up, and allows subsequent retry
    inspectStarts.length = 0;
    failNext = true;
    const [rFail1, rFail2] = await Promise.all([
      manager.resolveForClient('client-retry', repoA),
      manager.resolveForClient('client-retry', repoA)
    ]);
    assert.equal(inspectStarts.length, 1);
    assert.equal(rFail1.status, 'BLOCKED');
    assert.equal(rFail2.status, 'BLOCKED');
    assert.equal(rFail1.reason, 'transient_git_failure');
    assert.equal(rFail2.reason, 'transient_git_failure');

    failNext = false;
    const rRetry = await manager.resolveForClient('client-retry', repoA);
    assert.equal(rRetry.status, 'OK', 'subsequent retry after failure must succeed');
    assert.equal(inspectStarts.length, 2);

    // 6. Concurrent requests with different authorization contexts (admitCommit)
    inspectStarts.length = 0;
    const [rAuthAllow, rAuthDeny] = await Promise.all([
      manager.resolveForClient('client-auth', repoA, {
        admitCommit: fn => ({ admitted: true, value: fn() })
      }),
      manager.resolveForClient('client-auth', repoA, {
        admitCommit: () => ({ admitted: false, reason: 'client_not_active' })
      })
    ]);
    assert.equal(inspectStarts.length, 1);
    assert.equal(rAuthAllow.status, 'OK');
    assert.equal(rAuthDeny.status, 'BLOCKED');
    assert.equal(rAuthDeny.reason, 'client_not_active');

    // 7. Cancellation / timeout of an individual waiter does NOT cancel shared work for other waiters
    inspectStarts.length = 0;
    delayMs = 80;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    const [rCancelled, rTimedOut, rSurvivor] = await Promise.all([
      manager.resolveForClient('client-cancel', repoA, { signal: ac.signal }),
      manager.resolveForClient('client-cancel', repoA, { timeoutMs: 20 }),
      manager.resolveForClient('client-cancel', repoA)
    ]);
    assert.equal(inspectStarts.length, 1);
    assert.equal(rCancelled.status, 'BLOCKED');
    assert.equal(rCancelled.reason, 'project_resolution_cancelled');
    assert.equal(rTimedOut.status, 'BLOCKED');
    assert.equal(rTimedOut.reason, 'project_resolution_timed_out');
    assert.equal(rSurvivor.status, 'OK', 'surviving waiter must succeed even if sibling waiters abort/timeout');

    // 8. Mid-flight clearClient (revocation) prevents committing stale overlay
    delayMs = 60;
    const inflightRevoked = manager.resolveForClient('client-revoked', repoA);
    setTimeout(() => manager.clearClient('client-revoked'), 15);
    const rRevoked = await inflightRevoked;
    assert.equal(rRevoked.status, 'BLOCKED');
    assert.equal(rRevoked.reason, 'project_resolution_unavailable');
    assert.equal(manager.lookup('client-revoked', 'proj-repoalpha'), null);

    manager.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// P1: Remote MCP session lifecycle (TTL, LRU, SSE/in-flight protection, stale 404)
// ============================================================================
test('P1: oauth-session-manager enforces 20m default TTL, LRU eviction, live SSE & in-flight protection, and immediate revocation', () => {
  assert.equal(DEFAULT_IDLE_TTL_MS, 20 * 60 * 1000);
  assert.equal(DEFAULT_MAX_SESSIONS, 32);

  let clock = 1_700_000_000_000;
  const evicted = [];
  const upstreamDeletes = [];
  const mgr = createOAuthSessionManager({
    maxSessions: 3,
    idleTtlMs: DEFAULT_IDLE_TTL_MS,
    now: () => clock,
    onEvicted: info => evicted.push(info),
    onDeleteUpstream: sid => { upstreamDeletes.push(sid); return Promise.resolve(); }
  });

  // 1. Register 3 sessions; verify survival beyond old 120s TTL (e.g. 10 minutes idle)
  assert.equal(mgr.registerSession({ sessionId: 's1', mapleClientId: 'gemini-web', oauthClientId: 'c1', familyId: 'f1' }), true);
  clock += 1000;
  assert.equal(mgr.registerSession({ sessionId: 's2', mapleClientId: 'gemini-web', oauthClientId: 'c1', familyId: 'f1' }), true);
  clock += 1000;
  assert.equal(mgr.registerSession({ sessionId: 's3', mapleClientId: 'gemini-web', oauthClientId: 'c1', familyId: 'f1' }), true);

  clock += 10 * 60 * 1000; // +10 minutes (far past old 120s TTL)
  assert.equal(mgr.evictIdleSessions(), 0, 'sessions must survive 10 minutes under 20m idle TTL');
  assert.equal(mgr.getSessionCount(), 3);

  // Touch s1 so s2 becomes the LRU candidate
  mgr.beginRequest('s1');
  mgr.endRequest('s1');

  // 2. LRU eviction at capacity -> s2 evicted, upstream DELETE sent
  assert.equal(mgr.registerSession({ sessionId: 's4', mapleClientId: 'gemini-web', oauthClientId: 'c1', familyId: 'f1' }), true);
  assert.equal(mgr.getSession('s2'), null, 'LRU idle session s2 must be evicted at capacity');
  assert.equal(mgr.wasEvicted('s2'), true);
  assert.ok(upstreamDeletes.includes('s2'));
  assert.equal(evicted.at(-1).reason, 'capacity_lru_eviction');

  // 3. Protect live SSE and in-flight sessions from BOTH idle TTL and capacity eviction
  let sseEnded = false;
  const fakeSse = { end: () => { sseEnded = true; } };
  mgr.attachSse('s1', fakeSse);
  mgr.beginRequest('s3');
  mgr.beginRequest('s4');

  // Advance past 20m TTL -> NONE of s1 (SSE), s3 (in-flight), s4 (in-flight) may be evicted!
  clock += 25 * 60 * 1000;
  assert.equal(mgr.evictIdleSessions(), 0, 'live SSE and in-flight sessions must NEVER be idle-evicted');
  assert.equal(sseEnded, false);
  assert.equal(mgr.ensureCapacity(), false, 'must NOT evict live SSE or in-flight sessions under capacity pressure');
  assert.equal(mgr.getSessionCount(), 3);

  // Finish in-flight on s4 -> now s4 can expire after idle TTL
  mgr.endRequest('s4');
  clock += 21 * 60 * 1000;
  assert.equal(mgr.evictIdleSessions(), 1, 'idle session s4 must expire after TTL while s1 (SSE) and s3 (in-flight) survive');
  assert.equal(mgr.getSession('s4'), null);
  assert.equal(mgr.wasEvicted('s4'), true);
  assert.ok(mgr.getSession('s1'));
  assert.ok(mgr.getSession('s3'));

  // 4. Revocation immediately terminates active SSE stream and destroys all client sessions
  const revCount = mgr.revokeByMapleClient('gemini-web', 'maple_client_revoked');
  assert.equal(revCount, 2);
  assert.equal(sseEnded, true, 'revocation must terminate live SSE streams immediately');
  assert.equal(mgr.getSessionCount(), 0);
  assert.ok(upstreamDeletes.includes('s1'));
  assert.ok(upstreamDeletes.includes('s3'));
});

test('P1: remote-oauth-gateway returns protocol 404 with reinitializeRequired for stale/evicted Mcp-Session-Id without inventing session state', async () => {
  const dir = makeTempDir('maple-246-stale-');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(coordDir, { recursive: true });
  let hub;
  let gateway;
  let runtime;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json') });
    const client = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const resolveMapleCredential = createTestCredentialResolver({ tokenStore, clientId: 'gemini-web', token: client.token });

    runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: false });
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0, maxSessions: 8 });
    const hubAddr = await hub.listen();

    const publicUrl = 'https://stale-test.example.com';
    const expectedResource = `${publicUrl}/mcp`;
    gateway = createRemoteOAuthGateway({
      publicUrl,
      hubUrl: hubAddr.url,
      mapleClientId: 'gemini-web',
      resolveMapleCredential,
      oauthStore,
      tokenStore,
      host: '127.0.0.1',
      port: 0,
      allowLoopbackHost: true,
      maxSessions: 1,
      idleSessionTtlMs: 60_000,
      sweepIntervalMs: 5000,
      approveConsent: async () => ({ status: 'APPROVED' })
    });
    const gwAddr = await gateway.listen();

    // Register OAuth client and mint a valid access token directly via oauthStore
    const dcr = oauthStore.registerClient({
      client_name: 'Google',
      redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/stale-test'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    }, 'gemini-web');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    assert.equal(oauthStore.bindClient({ oauthClientId: dcr.client_id, mapleClientId: 'gemini-web', mapleClientGeneration: 1 }).ok, true);
    const code = oauthStore.issueAuthorizationCode({
      oauthClientId: dcr.client_id,
      mapleClientId: 'gemini-web',
      mapleClientGeneration: 1,
      redirectUri: dcr.redirect_uris[0],
      codeChallenge: challenge,
      resource: expectedResource,
      scope: 'maple:mcp'
    });
    const ex = oauthStore.exchangeAuthorizationCode({
      rawCode: code,
      oauthClientId: dcr.client_id,
      redirectUri: dcr.redirect_uris[0],
      codeVerifier: verifier,
      expectedResource
    });
    assert.equal(ex.ok, true);

    const authHeader = { Authorization: `Bearer ${ex.accessToken}` };

    // Initialize session 1
    const init1 = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: { ...authHeader, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    });
    assert.equal(init1.statusCode, 200);
    const sid1 = init1.headers['mcp-session-id'];
    assert.ok(sid1);

    // Initialize session 2 (maxSessions=1 -> evicts sid1 via LRU)
    const init2 = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: { ...authHeader, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
    });
    assert.equal(init2.statusCode, 200);
    const sid2 = init2.headers['mcp-session-id'];
    assert.ok(sid2 && sid2 !== sid1);

    // Reuse evicted sid1 on POST /mcp -> 404 session_not_found / session_evicted / reinitializeRequired
    const stalePost = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: { ...authHeader, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid1 },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })
    });
    assert.equal(stalePost.statusCode, 404);
    const staleBody = JSON.parse(stalePost.body);
    assert.equal(staleBody.error, 'session_not_found');
    assert.equal(staleBody.reason, 'session_evicted');
    assert.equal(staleBody.reinitializeRequired, true);

    // Reuse evicted sid1 on GET /mcp SSE -> 404 session_not_found / session_evicted
    const staleSse = await httpReq(gwAddr.port, {
      method: 'GET',
      urlPath: '/mcp',
      headers: { ...authHeader, Accept: 'text/event-stream', 'Mcp-Session-Id': sid1 }
    });
    assert.equal(staleSse.statusCode, 404);
    assert.equal(JSON.parse(staleSse.body).reason, 'session_evicted');

    // Active sid2 returns only HTTP-supported tool definitions, not the stdio catalog.
    const listRes = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: { ...authHeader, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid2 },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} })
    });
    assert.equal(listRes.statusCode, 200);
    const tools = JSON.parse(listRes.body).result?.tools || [];
    const names = new Set(tools.map(tool => tool.name));
    for (const supported of ['maple_status', 'maple_dev_repos', 'maple_dev_git', 'maple_dev_check', 'maple_repo_status', 'maple_windows_diagnostic', 'maple_media_status', 'maple_playwright_preflight']) {
      assert.ok(names.has(supported), `missing HTTP-supported tool ${supported}`);
    }
    for (const deferred of ['maple_dev_git_commit', 'maple_terminal', 'maple_foreground_app_status']) {
      assert.ok(!names.has(deferred), `deferred tool unexpectedly advertised: ${deferred}`);
    }
    assert.deepEqual(tools.find(tool => tool.name === 'maple_dev_check').inputSchema.properties.operation.enum, ['git_diff_check', 'node_syntax']);
  } finally {
    if (gateway) await gateway.close();
    if (hub) await hub.close();
    if (runtime) runtime.shutdown?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
