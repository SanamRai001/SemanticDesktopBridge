'use strict';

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
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  const base = path.resolve(__dirname, '..');
  return fs.mkdtempSync(path.join(base, `tmp-${prefix}-`));
}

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

function extractCookieValue(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const m = raw.match(new RegExp(`^${name}=([^;]+)`));
    if (m) return m[1];
  }
  return null;
}

test('Phase 2 Control API: loopback-only auth, Host/Origin/CSRF defense, expiry/revocation, full CRUD, relaxation confirmation, concurrency, audit pagination, and remote-oauth isolation', async () => {
  const dir = makeSafeDir('p2-ctl');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const appDir = path.join(dir, 'MyApp');
  const subDir = path.join(appDir, 'src');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });
  fs.mkdirSync(subDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let clock = 1_700_000_000_000;

  let controlApi;
  let remoteGw;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives, now: () => clock });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json'), now: () => clock });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives, now: () => clock });

    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });

    // Loopback-only enforcement
    assert.throws(() => createControlApiServer({
      policyStore, grantStore, tokenStore, authzEngine, auditLogger, host: '0.0.0.0', port: 0
    }), /loopback_only_binding_required/);

    const uiDistDir = path.resolve(__dirname, '..', '..', 'maple-control-center', 'dist');
    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      oauthStore,
      staticDir: fs.existsSync(uiDistDir) ? uiDistDir : null,
      host: '127.0.0.1',
      port: 0,
      sessionTtlMs: 60_000,
      now: () => clock
    });
    const ctlAddr = await controlApi.listen();

    // 1. Unauthenticated access rejected (401)
    const unauth = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/folders' });
    assert.equal(unauth.statusCode, 401);

    // 2. Wrong Host and wrong Origin rejected (403)
    const badHost = await httpReq(ctlAddr.port, {
      method: 'GET', urlPath: '/api/v1/security/folders', headers: { Host: 'evil.example.com' }
    });
    assert.equal(badHost.statusCode, 403);
    assert.equal(JSON.parse(badHost.body).error, 'invalid_host_header');

    const badOrigin = await httpReq(ctlAddr.port, {
      method: 'GET', urlPath: '/api/v1/security/folders', headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(badOrigin.statusCode, 403);
    assert.equal(JSON.parse(badOrigin.body).error, 'invalid_origin_header');

    // 3. Invalid bootstrap token rejected (401); valid bootstrap token returns HttpOnly SameSite=Strict cookie + CSRF token
    const badLogin = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: 'wrong-token' }
    });
    assert.equal(badLogin.statusCode, 401);

    const loginRes = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() }
    });
    assert.equal(loginRes.statusCode, 200);
    const setCookie = String(loginRes.headers['set-cookie'] || '');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    const sid = extractCookieValue(loginRes.headers['set-cookie'], SESSION_COOKIE_NAME);
    const loginBody = JSON.parse(loginRes.body);
    assert.ok(sid && loginBody.csrfToken);
    assert.equal(loginRes.body.includes(sid), false, 'session cookie value must never be echoed in JSON body');
    assert.equal(loginRes.body.includes(controlApi.getBootstrapToken()), false, 'bootstrap token must never appear in response');

    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': loginBody.csrfToken };

    // 4. CSRF defense: state-changing request WITHOUT X-Maple-Csrf -> 403
    const noCsrf = await httpReq(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/blocks',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid}` },
      body: { kind: 'tool', pattern: 'maple_browser' }
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(JSON.parse(noCsrf.body).error, 'invalid_csrf_token');

    // 5. Reject unsupported/unknown fields (400)
    const unknownField = await httpReq(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/blocks',
      headers: authHeaders,
      body: { kind: 'tool', pattern: 'maple_browser', injectedEvilField: true }
    });
    assert.equal(unknownField.statusCode, 400);
    assert.match(JSON.parse(unknownField.body).error, /unknown_field:injectedEvilField/);

    // 6. Folder CRUD + sensitive relaxation confirmation (409 without confirmRelaxation: true)
    const unconfirmedWrite = await httpReq(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/folders',
      headers: authHeaders,
      body: { path: appDir, capabilities: { read: 'allow', write: 'allow', delete: 'ask', execute: 'deny' }, inherit: true }
    });
    assert.equal(unconfirmedWrite.statusCode, 409);
    assert.equal(JSON.parse(unconfirmedWrite.body).error, 'confirmation_required');

    const createdFolder = await httpReq(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/folders',
      headers: authHeaders,
      body: { path: appDir, capabilities: { read: 'allow', write: 'allow', delete: 'ask', execute: 'deny' }, inherit: true, confirmRelaxation: true }
    });
    assert.equal(createdFolder.statusCode, 201);
    const folderId = JSON.parse(createdFolder.body).rule.id;

    // 7. Effective-permission dry-run endpoint matches centralized authzEngine decisions exactly
    const effWrite = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/effective', headers: authHeaders,
      body: { tool: 'maple_dev_replace_text', path: path.join(subDir, 'index.js') }
    });
    assert.equal(effWrite.statusCode, 200);
    assert.equal(JSON.parse(effWrite.body).effective.decision, 'ALLOW');

    const effExec = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/effective', headers: authHeaders,
      body: { tool: 'maple_dev_check', path: subDir }
    });
    assert.equal(JSON.parse(effExec.body).effective.decision, 'DENY');
    assert.equal(JSON.parse(effExec.body).effective.reason, 'folder_capability_denied:execute');

    // 8. Blocked resources CRUD + explicit deny > allow + removal requires confirmation
    const addBlock = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/blocks', headers: authHeaders,
      body: { kind: 'path', pattern: subDir, reason: 'sensitive subfolder' }
    });
    assert.equal(addBlock.statusCode, 201);
    const blockId = JSON.parse(addBlock.body).block.id;

    const effBlocked = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/effective', headers: authHeaders,
      body: { tool: 'maple_dev_replace_text', path: path.join(subDir, 'index.js') }
    });
    assert.equal(JSON.parse(effBlocked.body).effective.decision, 'DENY');
    assert.equal(JSON.parse(effBlocked.body).effective.reason, 'blocked_path');

    const unconfirmedDelBlock = await httpReq(ctlAddr.port, {
      method: 'DELETE', urlPath: `/api/v1/security/blocks/${blockId}`, headers: authHeaders
    });
    assert.equal(unconfirmedDelBlock.statusCode, 409);

    const confirmedDelBlock = await httpReq(ctlAddr.port, {
      method: 'DELETE', urlPath: `/api/v1/security/blocks/${blockId}?confirm=true`, headers: authHeaders
    });
    assert.equal(confirmedDelBlock.statusCode, 200);

    // 9. Features + Autonomy + Concurrent policy updates
    const [featRes, autoRes] = await Promise.all([
      httpReq(ctlAddr.port, { method: 'PATCH', urlPath: '/api/v1/security/features/browser', headers: authHeaders, body: { state: 'disabled' } }),
      httpReq(ctlAddr.port, { method: 'PATCH', urlPath: '/api/v1/security/autonomy', headers: authHeaders, body: { globalDefault: 'strict', strictFolderDefaultDeny: true } })
    ]);
    assert.equal(featRes.statusCode, 200);
    assert.equal(autoRes.statusCode, 200);

    // Disabling strictFolderDefaultDeny without confirmRelaxation -> 409
    const unconfRelax = await httpReq(ctlAddr.port, {
      method: 'PATCH', urlPath: '/api/v1/security/autonomy', headers: authHeaders,
      body: { strictFolderDefaultDeny: false }
    });
    assert.equal(unconfRelax.statusCode, 409);

    // 10. Grants revocation + Clients list & revoke
    const grantsList = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/grants', headers: authHeaders });
    assert.equal(grantsList.statusCode, 200);
    const epochBefore = JSON.parse(grantsList.body).globalEpoch;

    const revokeAll = await httpReq(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/security/grants/revoke-all', headers: authHeaders });
    assert.equal(revokeAll.statusCode, 200);
    const grantsAfter = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/grants', headers: authHeaders });
    assert.equal(JSON.parse(grantsAfter.body).globalEpoch, epochBefore + 1);

    const clientsRes = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/clients', headers: authHeaders });
    assert.equal(clientsRes.statusCode, 200);
    assert.equal(clientsRes.body.includes(gemini.token), false, 'client token must never leak in /api/v1/clients');

    const revClient = await httpReq(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/clients/gemini-web/revoke', headers: authHeaders });
    assert.equal(revClient.statusCode, 200);
    assert.equal(tokenStore.getActiveClient('gemini-web').ok, false);

    // Revoke folder rule
    const delFolder = await httpReq(ctlAddr.port, { method: 'DELETE', urlPath: `/api/v1/security/folders/${folderId}`, headers: authHeaders });
    assert.equal(delFolder.statusCode, 200);

    // 11. Audit activity pagination & filtering + zero secret leakage
    const actPage1 = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/activity?limit=3&offset=0', headers: authHeaders });
    assert.equal(actPage1.statusCode, 200);
    const act1 = JSON.parse(actPage1.body);
    assert.equal(act1.events.length, 3);
    assert.ok(act1.total >= 5);
    assert.equal(actPage1.body.includes(controlApi.getBootstrapToken()), false);

    const actFiltered = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/activity?eventType=revocation', headers: authHeaders });
    assert.equal(actFiltered.statusCode, 200);
    assert.ok(JSON.parse(actFiltered.body).events.length >= 2);

    // 12. Session expiry & logout revocation
    clock += 61_000;
    const expiredRes = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/folders', headers: authHeaders });
    assert.equal(expiredRes.statusCode, 401);
    assert.equal(JSON.parse(expiredRes.body).reason, 'session_expired');

    // Fresh login + logout -> immediately invalid
    const login2 = await httpReq(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    const sid2 = extractCookieValue(login2.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf2 = JSON.parse(login2.body).csrfToken;
    const logoutRes = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/auth/logout',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid2}`, 'X-Maple-Csrf': csrf2 }
    });
    assert.equal(logoutRes.statusCode, 200);
    const afterLogout = await httpReq(ctlAddr.port, {
      method: 'GET', urlPath: '/api/v1/security/folders',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid2}` }
    });
    assert.equal(afterLogout.statusCode, 401);

    // 13. Management API is NEVER accessible through remote-oauth-gateway.cjs (returns 404)
    remoteGw = createRemoteOAuthGateway({
      publicUrl: 'https://maple-p2-test.example.com',
      hubUrl: 'http://127.0.0.1:47821/mcp',
      mapleClientId: 'gemini-web',
      mapleInternalToken: gemini.token,
      oauthStore,
      tokenStore,
      auditLogger,
      host: '127.0.0.1',
      port: 0,
      approveConsent: async () => ({ status: 'DENIED' })
    });
    const gwAddr = await remoteGw.listen();
    const remoteProbe = await httpReq(gwAddr.port, { method: 'GET', urlPath: '/api/v1/security/folders' });
    assert.equal(remoteProbe.statusCode, 404, 'management API must never be reachable through remote-oauth-gateway');
    const remoteUiProbe = await httpReq(gwAddr.port, { method: 'GET', urlPath: '/' });
    assert.equal(remoteUiProbe.statusCode, 404, 'control center UI must never be reachable through remote-oauth-gateway');

    // 14. Phase 3 Security Center static UI served locally on loopback with strict headers & traversal defense
    if (fs.existsSync(uiDistDir)) {
      const uiRoot = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/' });
      assert.equal(uiRoot.statusCode, 200);
      assert.ok(String(uiRoot.headers['content-type'] || '').includes('text/html'));
      assert.equal(uiRoot.headers['x-frame-options'], 'DENY');
      assert.ok(String(uiRoot.headers['content-security-policy'] || '').includes("default-src 'self'"));
      assert.ok(uiRoot.body.includes('Maple — Security Center'));

      const traversal = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/%2e%2e/package.json' });
      assert.equal(traversal.statusCode, 400, 'encoded path traversal must be blocked');
      assert.equal(traversal.body.includes('"name"'), false);
    }
  } finally {
    if (remoteGw) await remoteGw.close();
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
