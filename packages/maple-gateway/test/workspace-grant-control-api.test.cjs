'use strict';
// Control API workspace-grant surface:
//   - GET lists broker-confirmed reusable Rank 2 grants (never the capability store).
//   - POST mints a broker grant on owner consent (identity derived from the
//     authenticated Maple client + credential generation).
//   - DELETE revokes a broker grant immediately.
//   - Missing/invalid identity or unknown repo fail closed.
// The server is wired through the REAL production dispatcher (createDevRankDispatcher),
// matching hub-server.cjs passing runtime.rankDispatcher — not the raw broker.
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

async function makeGateway(t, { withDispatcher = true, listThrows = false } = {}) {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-wsapi-'));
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
  tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });

  let workspaceGrantDispatcher = null;
  if (withDispatcher) {
    // Exercise the REAL production wiring: the Control API receives the broker
    // operations through the dispatcher (as hub-server.cjs passes runtime.rankDispatcher),
    // NOT the raw broker. This guards against the wrapper regression where the
    // endpoint 503'd because listGrants/mintWorkspaceGrant/revokeRepository were
    // missing from the dispatcher's exposed surface.
    const dispatcher = createDevRankDispatcher({
      invoke: async () => ({ status: 'OK' }),
      repoConfig: { repositories: { repo: { path: dir } } },
      approve: async () => ({ status: 'ALLOW_RANK' })
    });
    workspaceGrantDispatcher = listThrows
      ? { ...dispatcher, listGrants() { throw new Error('simulated_broker_failure'); } }
      : dispatcher;
    t.after(() => { try { dispatcher.shutdown(); } catch {} });
  }

  const controlApi = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    ...(withDispatcher && workspaceGrantDispatcher ? { workspaceGrantDispatcher } : {}),
    approveGrantConsent: async () => ({ status: 'ALLOW_ONCE' }),
    listDiscoveredRepos: () => ({ status: 'OK', repos: [{ id: 'repo', path: dir, status: 'OK' }] }),
    host: '127.0.0.1',
    port: 0,
    sessionTtlMs: 60_000
  });
  t.after(async () => { try { await controlApi.close(); } catch {} });
  const addr = await controlApi.listen();

  const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
  assert.equal(login.statusCode, 200, login.body);
  const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
  const headers = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': JSON.parse(login.body).csrfToken };
  const post = (u, b) => httpReq(addr.port, { method: 'POST', urlPath: u, headers, body: b });
  const del = (u, b) => httpReq(addr.port, { method: 'DELETE', urlPath: u, headers, body: b });
  const get = u => httpReq(addr.port, { method: 'GET', urlPath: u, headers });
  return { post, del, get, port: addr.port };
}

test('workspace-grants: mint on owner consent, list broker-confirmed, revoke immediately, fail closed', async t => {
  const gw = await makeGateway(t);

  // Unauthenticated access is rejected before any dispatcher call (never a 503).
  const anon = await httpReq(gw.port, { method: 'GET', urlPath: '/api/v1/security/workspace-grants' });
  assert.equal(anon.statusCode, 401);

  const mintPayload = { clientId: 'chatgpt-tunnel', repoId: 'repo' };

  // Empty initially.
  let r = await gw.get('/api/v1/security/workspace-grants');
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(JSON.parse(r.body).grants, []);

  // Mint (owner already consented in the Control Center dialog).
  r = await gw.post('/api/v1/security/workspace-grants', mintPayload);
  assert.equal(r.statusCode, 201, r.body);
  const minted = JSON.parse(r.body);
  assert.equal(minted.ok, true);
  assert.equal(minted.status, 'ALLOW');
  assert.match(minted.disclosure, /not an OS sandbox/);

  // Broker confirms it is active.
  r = await gw.get('/api/v1/security/workspace-grants');
  assert.equal(r.statusCode, 200);
  let grants = JSON.parse(r.body).grants;
  assert.equal(grants.length, 1);
  assert.equal(grants[0].repository, 'repo');
  assert.equal(grants[0].status, 'ACTIVE');
  assert.equal(grants[0].rank, 2);
  assert.equal(typeof grants[0].createdAt, 'string');
  assert.ok(Number.isFinite(Date.parse(grants[0].createdAt)));
  const state = JSON.parse(r.body).state;
  assert.equal(state.active, true);
  assert.equal(state.grantCount, 1);
  assert.equal(state.rank, 2);
  assert.equal(state.persistence, 'PROCESS_ONLY');
  assert.ok(state.expiresInMs > 0);
  assert.ok(grants[0].actions.includes('tests.run'));
  assert.ok(grants[0].actions.includes('source.edit'));

  // Duplicate mint overwrites in place (same key), still one active grant.
  r = await gw.post('/api/v1/security/workspace-grants', mintPayload);
  assert.equal(r.statusCode, 201, r.body);
  r = await gw.get('/api/v1/security/workspace-grants');
  grants = JSON.parse(r.body).grants;
  assert.equal(grants.length, 1);

  // Revoke immediately invalidates the broker grant.
  r = await gw.del('/api/v1/security/workspace-grants', mintPayload);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(JSON.parse(r.body).ok, true);
  r = await gw.get('/api/v1/security/workspace-grants');
  assert.deepEqual(JSON.parse(r.body).grants, []);

  // Fail closed: unknown repository.
  r = await gw.post('/api/v1/security/workspace-grants', { clientId: 'chatgpt-tunnel', repoId: 'nope' });
  assert.equal(r.statusCode, 404);
  // Fail closed: unknown/unprovisioned client -> no identity.
  r = await gw.post('/api/v1/security/workspace-grants', { clientId: 'ghost-client', repoId: 'repo' });
  assert.equal(r.statusCode, 400);
  // Fail closed: missing clientId.
  r = await gw.post('/api/v1/security/workspace-grants', { repoId: 'repo' });
  assert.equal(r.statusCode, 400);
});

test('workspace-grants: 503 when the dispatcher wiring is absent', async t => {
  const gw = await makeGateway(t, { withDispatcher: false });
  const r = await gw.get('/api/v1/security/workspace-grants');
  assert.equal(r.statusCode, 503, r.body);
  const body = JSON.parse(r.body);
  assert.equal(body.error, 'workspace_grant_dispatcher_unavailable');
});

test('workspace-grants: 500 when broker listing fails instead of reporting an empty list', async t => {
  const gw = await makeGateway(t, { listThrows: true });
  const r = await gw.get('/api/v1/security/workspace-grants');
  assert.equal(r.statusCode, 500, r.body);
  assert.equal(JSON.parse(r.body).error, 'workspace_grant_list_failed');
});
