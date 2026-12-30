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
const { createTestCredentialResolver } = require('./remote-oauth-credential-fixture.cjs');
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
    let runtimeRecord = {
      schema: 'maple.runtime/1',
      runId: '0123456789abcdef01234567',
      startedAtMs: Date.now() + 60_000,
      updatedAtMs: Date.now(),
      generation: 7,
      supervisorPid: process.pid,
      components: [
        {
          role: 'hub', pid: process.pid, ppid: process.ppid, spawnedAtMs: Date.now(),
          port: null, version: null, entry: 'hub-server.cjs', lifecycle: 'RUNNING'
        },
        {
          role: 'ui', pid: 987654321, ppid: 0, spawnedAtMs: Date.now(),
          port: 5174, version: null, entry: 'vite', lifecycle: 'RUNNING'
        }
      ]
    };
    const runtimeRegistry = { read: () => runtimeRecord };

    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const resolveMapleCredential = createTestCredentialResolver({ tokenStore, clientId: 'gemini-web', token: gemini.token });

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
      runtimeRegistry,
      isPidDeadFn: pid => pid === 987654321,
      browseDiscoveredRepoFolders: requestedPath => ({
        status: 'OK',
        currentPath: requestedPath || null,
        parentPath: null,
        roots: [appDir],
        entries: [{ name: 'MyApp', path: appDir, isGitRepository: true, isRoot: true }],
        truncated: false,
        executionAuthorized: false
      }),
      pickRepositoryFolder: async () => ({ status: 'SELECTED', path: appDir }),
      selectDiscoveredRepo: async selectedPath => ({
        status: 'OK',
        project: { id: 'repo-picker-test', name: 'MyApp', path: selectedPath, branch: 'main' },
        persistence: 'GATEWAY_PROCESS_ONLY'
      }),
      staticDir: fs.existsSync(uiDistDir) ? uiDistDir : null,
      host: '127.0.0.1',
      port: 0,
      sessionTtlMs: 60_000,
      now: () => clock
    });
    const ctlAddr = await controlApi.listen();

    // 1. Unauthenticated access rejected (401), including repository folder browsing.
    const unauth = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/folders' });
    assert.equal(unauth.statusCode, 401);
    const unauthBrowse = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/repo-folders' });
    assert.equal(unauthBrowse.statusCode, 401);
    const unauthPicker = await httpReq(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/security/repo-folder-picker', body: {} });
    assert.equal(unauthPicker.statusCode, 401);
    const unauthRuntime = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/runtime' });
    assert.equal(unauthRuntime.statusCode, 401);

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

    const runtimeRes = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/runtime', headers: authHeaders });
    assert.equal(runtimeRes.statusCode, 200);
    const runtimePayload = JSON.parse(runtimeRes.body);
    assert.equal(runtimePayload.registry.status, 'degraded');
    assert.equal(runtimePayload.supervisor.alive, true);
    assert.equal(runtimePayload.hub.matchesRegistry, true);
    assert.equal(runtimePayload.components.find(c => c.role === 'ui').alive, false);
    assert.equal(runtimePayload.agentDispatcherAvailable, false);
    assert.equal(runtimePayload.codeFreshness.status, 'current');
    assert.deepEqual(runtimePayload.registry.reasonCodes, ['component_process_not_alive']);

    const readRuntimeStatus = async () => {
      const response = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/runtime', headers: authHeaders });
      assert.equal(response.statusCode, 200);
      return JSON.parse(response.body);
    };

    // Source freshness is reported separately from supervisor/Hub liveness and registry health.
    runtimeRecord = { ...runtimeRecord, startedAtMs: 0 };
    let diagnostic = await readRuntimeStatus();
    assert.equal(diagnostic.registry.status, 'degraded');
    assert.equal(diagnostic.codeFreshness.status, 'stale');
    assert.ok(diagnostic.registry.reasonCodes.includes('source_runtime_drift'));
    assert.ok(diagnostic.registry.reasonCodes.includes('component_process_not_alive'));

    // A dead supervisor has its own reason code.
    runtimeRecord = { ...runtimeRecord, startedAtMs: Date.now() + 60_000, supervisorPid: 987654321 };
    diagnostic = await readRuntimeStatus();
    assert.ok(diagnostic.registry.reasonCodes.includes('supervisor_not_alive'));

    // A Hub PID mismatch is distinct from a dead supervisor.
    runtimeRecord = {
      ...runtimeRecord,
      supervisorPid: process.pid,
      components: runtimeRecord.components.map(component =>
        component.role === 'hub' ? { ...component, pid: 987654321 } : component)
    };
    diagnostic = await readRuntimeStatus();
    assert.ok(diagnostic.registry.reasonCodes.includes('hub_pid_mismatch'));

    // Unknown liveness is not misreported as a confirmed process failure.
    runtimeRecord = {
      ...runtimeRecord,
      components: runtimeRecord.components.map(component =>
        component.role === 'hub' ? { ...component, pid: process.pid } : component),
      supervisorPid: null
    };
    diagnostic = await readRuntimeStatus();
    assert.equal(diagnostic.registry.status, 'unknown');
    assert.ok(diagnostic.registry.reasonCodes.includes('process_liveness_unknown'));

    // Multiple simultaneous causes must all remain visible.
    runtimeRecord = { ...runtimeRecord, supervisorPid: 987654321, startedAtMs: 0 };
    diagnostic = await readRuntimeStatus();
    assert.ok(diagnostic.registry.reasonCodes.includes('supervisor_not_alive'));
    assert.ok(diagnostic.registry.reasonCodes.includes('source_runtime_drift'));

    assert.equal(runtimeRes.body.includes(controlApi.getBootstrapToken()), false);
    assert.equal(runtimeRes.body.includes(coordDir), false);

    const browseFolders = await httpReq(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/security/repo-folders', headers: authHeaders });
    assert.equal(browseFolders.statusCode, 200);
    const browsePayload = JSON.parse(browseFolders.body);
    assert.equal(browsePayload.executionAuthorized, false);
    assert.equal(browsePayload.entries[0].path, appDir);

    const pickerRes = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/repo-folder-picker', headers: authHeaders, body: {}
    });
    assert.equal(pickerRes.statusCode, 200);
    const pickerPayload = JSON.parse(pickerRes.body);
    assert.equal(pickerPayload.repo.path, appDir);
    assert.equal(pickerPayload.executionAuthorized, false);
    assert.equal(pickerPayload.cancelled, false);

    const pickerNoCsrf = await httpReq(ctlAddr.port, {
      method: 'POST', urlPath: '/api/v1/security/repo-folder-picker',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid}` }, body: {}
    });
    assert.equal(pickerNoCsrf.statusCode, 403);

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
      resolveMapleCredential,
      oauthStore,
      tokenStore,
      auditLogger,
      host: '127.0.0.1',
      port: 0,
      allowLoopbackHost: true,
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
      assert.ok(uiRoot.body.includes('Maple') && (uiRoot.body.includes('Control Center') || uiRoot.body.includes('Security Center')), 'Control Center page title should identify Maple Control Center');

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
