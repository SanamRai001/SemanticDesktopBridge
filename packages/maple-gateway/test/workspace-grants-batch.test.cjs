'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { createControlApiServer } = require('../src/control-api.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createRankWideBroker, MAX_TTL_MS } = require('../src/rank-wide-broker.cjs');
const { CATALOG, RANK } = require('../src/permission-ranks.cjs');

function makeTestControlApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-wg-batch-'));
  const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json') });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
  const auditLogger = {
    readEvents() { return []; },
    recordAuthzDecision() { return { ok: true }; },
    recordRevocationEvent() { return { ok: true }; },
    recordControlEvent() { return { ok: true }; },
    recordAuthorizationEvent() { return { ok: true }; },
    recordEvent() { return { ok: true }; }
  };
  const authzEngine = createAuthzEngine({
    policyStore,
    grantStore,
    tokenStore,
    auditLogger,
    approveDialog: async () => ({ approved: false })
  });
  tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });

  const eligibleActions = Object.keys(CATALOG).filter(k => CATALOG[k].rank !== RANK.CRITICAL).slice(0, 6);
  const broker = createRankWideBroker({
    approve: async () => ({ approved: false }),
    authorizeTarget: () => ({ ok: true }),
    eligibleActions
  });
  const repos = [
    { id: 'repo-a', name: 'RepoA', path: 'E:\\Projects\\RepoA' },
    { id: 'repo-b', name: 'RepoB', path: 'E:\\Projects\\RepoB' },
    { id: 'repo-c', name: 'RepoC', path: 'D:\\Other\\RepoC' }
  ];
  const bootstrapToken = 'a'.repeat(64);
  const api = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    workspaceGrantDispatcher: broker,
    listDiscoveredRepos: () => ({ repos }),
    ownerBootstrapToken: bootstrapToken,
    allowedOrigins: ['http://127.0.0.1:5173'],
    port: 0
  });
  return { api, dir, bootstrapToken, broker };
}

async function login(baseUrl, bootstrapToken) {
  const res = await fetch(`${baseUrl}/api/v1/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:5173' },
    body: JSON.stringify({ bootstrapToken })
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return { cookie, csrf: body.csrfToken };
}

test('batch repoIds, folderPrefix, rank 1-3 TTL clamping, and revokeAll work end-to-end', async () => {
  const { api, dir, bootstrapToken } = makeTestControlApi();
  const addr = await api.listen();
  try {
    const { cookie, csrf } = await login(addr.url, bootstrapToken);
    const hdrs = {
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:5173',
      Cookie: cookie,
      'X-Maple-Csrf': csrf
    };

    // 1. Folder prefix grants only repos under E:\Projects
    const rFolder = await fetch(`${addr.url}/api/v1/security/workspace-grants`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ clientId: 'chatgpt-tunnel', folderPrefix: 'E:\\Projects', rank: 2 })
    });
    assert.equal(rFolder.status, 201);
    const bFolder = await rFolder.json();
    assert.equal(bFolder.ok, true);
    assert.equal(bFolder.granted.length, 2);
    assert.deepEqual(bFolder.granted.map(g => g.repoId).sort(), ['repo-a', 'repo-b']);
    assert.ok(bFolder.expiresInMs <= MAX_TTL_MS[2]);

    // 2. Single-repo backward compatibility + Rank 3 TTL clamp
    const rSingle = await fetch(`${addr.url}/api/v1/security/workspace-grants`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ clientId: 'chatgpt-tunnel', repoId: 'repo-c', rank: 3 })
    });
    assert.equal(rSingle.status, 201);
    const bSingle = await rSingle.json();
    assert.equal(bSingle.ok, true);
    assert.equal(bSingle.rank, 3);
    assert.ok(bSingle.expiresInMs <= MAX_TTL_MS[3]);

    // 3. Unknown repo fails cleanly
    const rUnknown = await fetch(`${addr.url}/api/v1/security/workspace-grants`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ clientId: 'chatgpt-tunnel', repoId: 'does-not-exist' })
    });
    assert.equal(rUnknown.status, 404);

    // 4. revokeAll removes all 3 active grants for the client
    const rDel = await fetch(`${addr.url}/api/v1/security/workspace-grants`, {
      method: 'DELETE',
      headers: hdrs,
      body: JSON.stringify({ clientId: 'chatgpt-tunnel', revokeAll: true })
    });
    assert.equal(rDel.status, 200);
    const bDel = await rDel.json();
    assert.equal(bDel.ok, true);
    assert.equal(bDel.removedCount, 3);

    // 5. Freefall Control API: unauth rejected, start -> status -> ax-query(409) -> stop
    const rUnauth = await fetch(`${addr.url}/api/v1/freefall/status`);
    assert.equal(rUnauth.status, 401);

    const rStart = await fetch(`${addr.url}/api/v1/freefall/start`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ port: 0 })
    });
    assert.equal(rStart.status, 200);
    const bStart = await rStart.json();
    assert.equal(bStart.listening, true);
    assert.match(bStart.url, /^ws:\/\/127\.0\.0\.1:\d+\/v1\/session$/);

    const rAx = await fetch(`${addr.url}/api/v1/freefall/ax-query`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ windowsOnly: true })
    });
    assert.equal(rAx.status, 200);
    const bAx = await rAx.json();
    assert.equal(bAx.ok, true);
    assert.equal(bAx.result.source, 'windows_process_list');
    assert.ok(Array.isArray(bAx.result.windows));

    const rStop = await fetch(`${addr.url}/api/v1/freefall/stop`, {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({})
    });
    assert.equal(rStop.status, 200);
    const bStop = await rStop.json();
    assert.equal(bStop.listening, false);
  } finally {
    await api.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
