'use strict';
// Grant status-projection regression coverage for Phase 2b/2c:
//   - /api/v1/security/grants projects ACTIVE / REVOKED / EXPIRED / lifetime metadata.
//   - Re-grant after revocation keeps the revoked record and adds a new active grant.
//   - Lifetime grants (expiresAt === null) are never projected as EXPIRED.
//   - Expiry projection honors the injected clock (now()) instead of Date.now().
//   - Workspace (process-local Rank 2) grants are listed as active and are gone
//     after a restart (a fresh broker instance starts empty).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { createPolicyStore } = require('../src/policy-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { createRankWideBroker } = require('../src/rank-wide-broker.cjs');

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(bodyBuf ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function extractCookieValue(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) if (typeof raw === 'string' && raw.startsWith(`${name}=`)) return raw.slice(name.length + 1).split(';')[0];
  return null;
}

async function makeGateway(t) {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-gsp-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
  const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
  const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir });
  const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
  const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger });
  const provisioned = tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });

  const workspaceGrantDispatcher = createDevRankDispatcher({
    invoke: async () => ({ status: 'OK' }),
    repoConfig: { repositories: { repo: { path: dir } } },
    approve: async () => ({ status: 'ALLOW_RANK' })
  });
  t.after(() => { try { workspaceGrantDispatcher.shutdown(); } catch {} });

  let clock = Date.now();
  const controlApi = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    workspaceGrantDispatcher,
    approveGrantConsent: async () => ({ status: 'ALLOW_ONCE' }),
    listDiscoveredRepos: () => ({ status: 'OK', repos: [{ id: 'repo', path: dir, status: 'OK' }] }),
    host: '127.0.0.1',
    port: 0,
    sessionTtlMs: 24 * 60 * 60 * 1000,
    now: () => clock
  });
  t.after(async () => { try { await controlApi.close(); } catch {} });
  const addr = await controlApi.listen();

  const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
  assert.equal(login.statusCode, 200, login.body);
  const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
  const headers = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': JSON.parse(login.body).csrfToken };

  // Re-establish an owner session at the current injected clock. Needed when a
  // test advances `clock` past the session TTL before calling the API again.
  const relogin = async () => {
    const again = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    assert.equal(again.statusCode, 200, again.body);
    const sid2 = extractCookieValue(again.headers['set-cookie'], SESSION_COOKIE_NAME);
    headers.Cookie = `${SESSION_COOKIE_NAME}=${sid2}`;
    headers['X-Maple-Csrf'] = JSON.parse(again.body).csrfToken;
  };

  return {
    port: addr.port,
    headers,
    grantStore,
    provisioned,
    relogin,
    clock: { get: () => clock, set: v => { clock = v; } }
  };
}

function grantInput(capability, overrides = {}) {
  return {
    clientId: 'chatgpt-tunnel',
    clientGeneration: 1,
    rank: 2,
    capability,
    target: { kind: 'repository', canonicalPath: process.cwd(), branch: 'feat/grant-status-test' },
    lifetime: 'temporary',
    ttlMs: 60_000,
    createdBy: 'owner_control_api',
    expectedGlobalEpoch: 1,
    expectedClientGeneration: 1,
    dedupe: false,
    ...overrides
  };
}

async function listGrants(gw) {
  const res = await httpReq(gw.port, { method: 'GET', urlPath: '/api/v1/security/grants', headers: gw.headers });
  assert.equal(res.statusCode, 200, res.body);
  return JSON.parse(res.body).grants;
}

test('grant status projection: active persistent grant is ACTIVE with lifetime metadata and is never EXPIRED', async t => {
  const gw = await makeGateway(t);
  const added = gw.grantStore.addGrant(grantInput('source.edit', { lifetime: 'persistent', ttlMs: null }));
  assert.equal(added.grant.expiresAt, null);

  let grants = await listGrants(gw);
  assert.equal(grants.length, 1);
  assert.equal(grants[0].status, 'ACTIVE');
  assert.equal(grants[0].lifetime, 'persistent');
  assert.equal(grants[0].expiresAt, null);

  // A lifetime grant must stay ACTIVE even far beyond any plausible expiry.
  gw.clock.set(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  await gw.relogin();
  grants = await listGrants(gw);
  assert.equal(grants[0].status, 'ACTIVE');
});

test('grant status projection: revoked grant is REVOKED and keeps its record', async t => {
  const gw = await makeGateway(t);
  const added = gw.grantStore.addGrant(grantInput('source.edit'));
  const rev = gw.grantStore.revokeGrant({ grantId: added.grant.grantId, ownerAuthorized: true, reason: 'test_revoke' });
  assert.equal(rev.status, 'REVOKED');

  const grants = await listGrants(gw);
  assert.equal(grants[0].status, 'REVOKED');
  assert.equal(typeof grants[0].revokedAt, 'string');
});

test('grant status projection: re-grant after revocation appends a new ACTIVE grant while the revoked record remains', async t => {
  const gw = await makeGateway(t);
  const first = gw.grantStore.addGrant(grantInput('source.edit'));
  gw.grantStore.revokeGrant({ grantId: first.grant.grantId, ownerAuthorized: true, reason: 'test_revoke' });
  const second = gw.grantStore.addGrant(grantInput('source.edit'));
  assert.notEqual(second.grant.grantId, first.grant.grantId);

  const grants = await listGrants(gw);
  assert.equal(grants.length, 2);
  const revoked = grants.find(g => g.grantId === first.grant.grantId);
  const active = grants.find(g => g.grantId === second.grant.grantId);
  assert.equal(revoked.status, 'REVOKED');
  assert.equal(active.status, 'ACTIVE');
});

test('grant status projection: expired temporary grant projects EXPIRED using the injected clock', async t => {
  const gw = await makeGateway(t);
  const base = Date.now();
  const added = gw.grantStore.addGrant(grantInput('source.edit', { ttlMs: 60_000 }));
  const expiresAt = Date.parse(added.grant.expiresAt);
  assert.ok(expiresAt > base);

  let grants = await listGrants(gw);
  assert.equal(grants[0].status, 'ACTIVE');

  // Advance the injected clock past expiry. If the projection used Date.now()
  // instead of now(), this would still report ACTIVE and the test would fail.
  gw.clock.set(expiresAt + 1000);
  await gw.relogin();
  grants = await listGrants(gw);
  assert.equal(grants[0].status, 'EXPIRED');
});

test('grant status projection: mixed types project correctly in one response', async t => {
  const gw = await makeGateway(t);
  const persistent = gw.grantStore.addGrant(grantInput('source.edit', { lifetime: 'persistent', ttlMs: null }));
  const activeTemp = gw.grantStore.addGrant(grantInput('tests.run'));
  const willRevoke = gw.grantStore.addGrant(grantInput('git.stage'));
  gw.grantStore.revokeGrant({ grantId: willRevoke.grant.grantId, ownerAuthorized: true, reason: 'test_revoke' });
  const willExpire = gw.grantStore.addGrant(grantInput('maple_dev_check', { ttlMs: 5_000 }));
  gw.clock.set(Date.parse(willExpire.grant.expiresAt) + 1000);

  const grants = await listGrants(gw);
  assert.equal(grants.length, 4);
  const byCap = Object.fromEntries(grants.map(g => [g.capability, g.status]));
  assert.equal(byCap['source.edit'], 'ACTIVE');
  assert.equal(byCap['tests.run'], 'ACTIVE');
  assert.equal(byCap['git.stage'], 'REVOKED');
  assert.equal(byCap['maple_dev_check'], 'EXPIRED');
});

test('workspace grants: mint/list reflect broker state, and restart clears process-local grants', async t => {
  const gw = await makeGateway(t);

  const anon = await httpReq(gw.port, { method: 'GET', urlPath: '/api/v1/security/workspace-grants' });
  assert.equal(anon.statusCode, 401);

  let res = await httpReq(gw.port, { method: 'GET', urlPath: '/api/v1/security/workspace-grants', headers: gw.headers });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(JSON.parse(res.body).grants, []);

  res = await httpReq(gw.port, {
    method: 'POST', urlPath: '/api/v1/security/workspace-grants', headers: gw.headers,
    body: { clientId: 'chatgpt-tunnel', repoId: 'repo' }
  });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(JSON.parse(res.body).status, 'ALLOW');

  res = await httpReq(gw.port, { method: 'GET', urlPath: '/api/v1/security/workspace-grants', headers: gw.headers });
  assert.equal(res.statusCode, 200);
  const grants = JSON.parse(res.body).grants;
  assert.equal(grants.length, 1);
  assert.equal(grants[0].status, 'ACTIVE');
  assert.ok(grants[0].expiresInMs > 0);

  // A fresh broker instance (the process-restart equivalent) starts empty.
  const makeBroker = () => createRankWideBroker({
    approve: async () => ({ status: 'ALLOW_RANK' }),
    authorizeTarget: () => true,
    eligibleActions: ['source.edit', 'tests.run'],
    scopeForRequest: req => JSON.stringify(req.resource)
  });
  const b1 = makeBroker();
  assert.equal(b1.mintWorkspaceGrant({ principal: 'p'.repeat(64), repoId: 'repo' }).status, 'ALLOW');
  assert.equal(b1.listGrants().length, 1);
  const b2 = makeBroker();
  assert.deepEqual(b2.listGrants(), []);
  b1.shutdown();
  b2.shutdown();
});
