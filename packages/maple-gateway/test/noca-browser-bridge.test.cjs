'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { createNocaBrowserController, validateBrowserUrl } = require('../src/adapters/noca-browser-bridge.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function httpJson(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(bodyBuf ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: json, raw });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function httpsRaw({ port, urlPath, caPem, token = null }) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'GET',
      ca: caPem,
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ statusCode: res.statusCode, body: json, raw });
      });
    });
    req.on('error', reject);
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

function makeBrowserGrantProvider(freefallController) {
  return ({ app, clientId }) => {
    const candidates = [];
    for (const c of [app, 'browser', 'chromium', 'chrome', 'msedge']) {
      if (typeof c === 'string' && c.trim()) {
        const norm = c.trim().toLowerCase();
        if (!candidates.includes(norm)) candidates.push(norm);
      }
    }
    let firstDenied = null;
    for (const candidate of candidates) {
      const chk = freefallController.checkControlGrant({ app: candidate, clientId });
      if (chk && chk.allowed === true) return chk;
      if (!firstDenied && chk) firstDenied = chk;
    }
    return firstDenied || freefallController.checkControlGrant({ app: candidates[0] || 'browser', clientId });
  };
}

async function generateBrowserTlsMaterial(runtimeDir) {
  const probe = createNocaBrowserController({ runtimeDir, defaultPort: 65491 });
  await probe.getStatus();
  return {
    certPem: fs.readFileSync(path.join(runtimeDir, 'cert.pem')),
    keyPem: fs.readFileSync(path.join(runtimeDir, 'key.pem')),
    token: fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim(),
  };
}

test('M2: Rank 3 gating, blocked URL schemes, read-only tabs (riskRank 1), and Control API /api/v1/noca-browser/* routing', async () => {
  const dir = makeTempDir('maple-noca-m2-gate-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const browserRuntimeDir = path.join(dir, 'noca-browser-rt');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const { certPem, keyPem, token } = await generateBrowserTlsMaterial(browserRuntimeDir);
  const mockServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'unauthorized' }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ready: true, active_sessions: 1 }));
        return;
      }
      if (req.method === 'GET' && req.url === '/session/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessions: [{ session_id: 'bs_mock_1' }], total_sessions: 1, max_sessions: 5 }));
        return;
      }
      if (req.method === 'POST' && req.url === '/session/initiate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: 'bs_mock_1' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/state/get_current_state') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          result: {
            url: 'https://example.com/',
            title: 'Example Domain',
            current_target_id: 'tab_1',
            tab_count: 1,
            tabs: [{ target_id: 'tab_1', url: 'https://example.com/', title: 'Example Domain' }],
          },
        }));
        return;
      }
      if (req.method === 'POST' && req.url === '/navigation/go_to_url') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: { navigated: true } }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'not_found' }));
    });
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  let controlApiUnavailable = null;
  let controlApi = null;
  try {
    const freefallController = createFreefallController();
    const nocaBrowserController = createNocaBrowserController({
      runtimeDir: browserRuntimeDir,
      defaultPort: mockPort,
      controlGrantProvider: makeBrowserGrantProvider(freefallController),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaBrowserController,
      receiptStore,
    });

    // 1. Tool descriptors & risk ranks
    const tabsDesc = hub.getToolDescriptor('maple_noca_browser_tabs');
    const navDesc = hub.getToolDescriptor('maple_noca_browser_navigate');
    const actDesc = hub.getToolDescriptor('maple_noca_browser_act');
    assert.equal(tabsDesc.riskRank, 1);
    assert.equal(tabsDesc.requiresApproval, false);
    assert.equal(navDesc.riskRank, 3);
    assert.equal(navDesc.requiresApproval, true);
    assert.equal(actDesc.riskRank, 3);
    assert.equal(actDesc.requiresApproval, true);

    // 2. Without grant: navigate/act denied, tabs works read-only at riskRank 1
    assert.equal(
      hub.checkHttpUnifiedApproval({
        toolName: 'maple_noca_browser_navigate',
        clientId: 'chatgpt-tunnel',
        args: { url: 'https://example.com' },
      }).allowed,
      false,
    );
    assert.equal(
      hub.checkHttpUnifiedApproval({
        toolName: 'maple_noca_browser_act',
        clientId: 'chatgpt-tunnel',
        args: { action: 'click', index: 1 },
      }).allowed,
      false,
    );

    const readOnlyTabs = await hub.executeTool({
      name: 'maple_noca_browser_tabs',
      args: {},
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: false,
    });
    assert.equal(readOnlyTabs.ok, true);
    assert.equal(readOnlyTabs.data.currentTab.title, 'Example Domain');
    assert.equal(readOnlyTabs.data.tabs.length, 1);

    // 3. Grant msedge, browser, or '*' allows navigate & act
    for (const grantApp of ['msedge', 'browser', '*']) {
      freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: [grantApp], ttlMs: 5 * 60 * 1000 });
      assert.equal(
        hub.checkHttpUnifiedApproval({
          toolName: 'maple_noca_browser_navigate',
          clientId: 'chatgpt-tunnel',
          args: { url: 'https://example.com' },
        }).allowed,
        true,
        `expected ${grantApp} grant to allow maple_noca_browser_navigate`,
      );
      assert.equal(
        hub.checkHttpUnifiedApproval({
          toolName: 'maple_noca_browser_act',
          clientId: 'chatgpt-tunnel',
          args: { action: 'click', index: 0 },
        }).allowed,
        true,
        `expected ${grantApp} grant to allow maple_noca_browser_act`,
      );
    }

    // 4. Blocked browser URL schemes rejected even when ownerApproved: true or '*' grant active
    const blockedUrls = [
      'file:///C:/Windows/System32/drivers/etc/hosts',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'chrome://settings',
      'edge://settings',
      'about:config',
    ];
    for (const badUrl of blockedUrls) {
      assert.deepEqual(validateBrowserUrl(badUrl), { allowed: false, reason: 'blocked_browser_url_scheme' });

      const navDenied = await nocaBrowserController.navigate({ url: badUrl, ownerApproved: true });
      assert.equal(navDenied.ok, false);
      assert.equal(navDenied.status, 'DENIED');
      assert.equal(navDenied.reason, 'blocked_browser_url_scheme');

      const actDenied = await nocaBrowserController.act({ action: 'new_tab', url: badUrl, ownerApproved: true });
      assert.equal(actDenied.ok, false);
      assert.equal(actDenied.status, 'DENIED');
      assert.equal(actDenied.reason, 'blocked_browser_url_scheme');

      const hubDenied = await hub.executeTool({
        name: 'maple_noca_browser_navigate',
        args: { url: badUrl },
        requester: 'mcp-http:chatgpt-tunnel',
        ownerApproved: true,
      });
      assert.equal(hubDenied.ok, false);
      assert.equal(hubDenied.status, 'BLOCKED');
      assert.equal(hubDenied.error, 'blocked_browser_url_scheme');
    }

    // 5. Control API unavailable (503) & active routing/auth checks
    const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
    const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives });

    controlApiUnavailable = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      nocaBrowserController: null,
      host: '127.0.0.1',
      port: 0,
    });
    const unavailAddr = await controlApiUnavailable.listen();
    const unavailLogin = await httpJson(unavailAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      body: { bootstrapToken: controlApiUnavailable.getBootstrapToken() },
    });
    const unavailSid = extractCookieValue(unavailLogin.headers['set-cookie'], SESSION_COOKIE_NAME);
    const unavailAuth = { Cookie: `${SESSION_COOKIE_NAME}=${unavailSid}`, 'X-Maple-Csrf': unavailLogin.body.csrfToken };

    for (const [m, route] of [
      ['GET', '/api/v1/noca-browser/status'],
      ['POST', '/api/v1/noca-browser/start'],
      ['POST', '/api/v1/noca-browser/stop'],
      ['POST', '/api/v1/noca-browser/navigate'],
      ['GET', '/api/v1/noca-browser/tabs'],
      ['POST', '/api/v1/noca-browser/act'],
    ]) {
      const r = await httpJson(unavailAddr.port, {
        method: m,
        urlPath: route,
        headers: unavailAuth,
        body: m === 'POST' ? {} : null,
      });
      assert.equal(r.statusCode, 503, `expected 503 on ${m} ${route}`);
      assert.equal(r.body.error, 'noca_browser_controller_unavailable');
    }

    // Active Control API with wired controller
    const stubController = {
      ...nocaBrowserController,
      start: async () => ({ backend: 'noca-browser', running: true, ready: true, port: mockPort }),
      stop: async () => ({ stopped: true, wasRunning: true }),
    };
    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      freefallController,
      nocaBrowserController: stubController,
      host: '127.0.0.1',
      port: 0,
    });
    const ctlAddr = await controlApi.listen();

    // Unauthenticated rejected
    const unauthStatus = await httpJson(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/noca-browser/status' });
    assert.equal(unauthStatus.statusCode, 401);

    const login = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      body: { bootstrapToken: controlApi.getBootstrapToken() },
    });
    const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': login.body.csrfToken };

    // Missing CSRF on POST rejected
    const noCsrf = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/start',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid}` },
      body: {},
    });
    assert.equal(noCsrf.statusCode, 403);

    const ctlStatus = await httpJson(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/noca-browser/status', headers: authHeaders });
    assert.equal(ctlStatus.statusCode, 200);
    assert.equal(ctlStatus.body.backend, 'noca-browser');

    const ctlStart = await httpJson(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/noca-browser/start', headers: authHeaders, body: {} });
    assert.equal(ctlStart.statusCode, 200);
    assert.equal(ctlStart.body.ready, true);

    const ctlTabs = await httpJson(ctlAddr.port, { method: 'GET', urlPath: '/api/v1/noca-browser/tabs', headers: authHeaders });
    assert.equal(ctlTabs.statusCode, 200);
    assert.equal(ctlTabs.body.currentTab.title, 'Example Domain');

    const ctlBadNav = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/navigate',
      headers: authHeaders,
      body: { url: 'file:///C:/Windows/win.ini' },
    });
    assert.equal(ctlBadNav.statusCode, 400);
    assert.equal(ctlBadNav.body.reason, 'blocked_browser_url_scheme');

    const ctlDeniedNav = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/navigate',
      headers: authHeaders,
      body: { clientId: 'other-client', url: 'https://example.com' },
    });
    assert.equal(ctlDeniedNav.statusCode, 403);
    assert.equal(ctlDeniedNav.body.status, 'DENIED');

    const ctlGoodNav = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/navigate',
      headers: authHeaders,
      body: { url: 'https://example.com' },
    });
    assert.equal(ctlGoodNav.statusCode, 200);
    assert.equal(ctlGoodNav.body.ok, true);
    assert.equal(ctlGoodNav.body.title, 'Example Domain');

    const ctlBadAct = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/act',
      headers: authHeaders,
      body: {},
    });
    assert.equal(ctlBadAct.statusCode, 400);

    const ctlGoodAct = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/act',
      headers: authHeaders,
      body: { action: 'get_state' },
    });
    assert.equal(ctlGoodAct.statusCode, 200);
    assert.equal(ctlGoodAct.body.ok, true);
    assert.equal(ctlGoodAct.body.state.title, 'Example Domain');

    const ctlStop = await httpJson(ctlAddr.port, { method: 'POST', urlPath: '/api/v1/noca-browser/stop', headers: authHeaders, body: {} });
    assert.equal(ctlStop.statusCode, 200);
    assert.equal(ctlStop.body.stopped, true);
  } finally {
    if (controlApi) await controlApi.close();
    if (controlApiUnavailable) await controlApiUnavailable.close();
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
});

test('M2 Live: NOCA Browser Controller on dynamic loopback port over CA-verified HTTPS + bearer auth opens https://example.com and stops cleanly', { timeout: 90000 }, async (t) => {
  const pkgDir = path.resolve(__dirname, '..', '..', 'maple-noca-browser');
  const pythonExe = path.join(pkgDir, '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(pythonExe) || !fs.existsSync(path.join(pkgDir, 'run_server.py'))) {
    t.skip('maple-noca-browser Python venv not installed');
    return;
  }

  const dir = makeTempDir('maple-noca-m2-live-');
  const browserRuntimeDir = path.join(dir, 'noca-browser-live');
  const port = await freePort();
  const controller = createNocaBrowserController({
    runtimeDir: browserRuntimeDir,
    defaultPort: port,
  });

  let spawnedPid = null;
  try {
    const started = await controller.start({ targetPort: port, headless: true });
    spawnedPid = started.pid;
    assert.equal(started.host, '127.0.0.1');
    assert.equal(started.port, port);
    assert.equal(started.running, true);
    assert.equal(started.ready, true);
    assert.ok(spawnedPid > 0);

    // CA-verified HTTPS + bearer auth check
    const caPem = fs.readFileSync(path.join(browserRuntimeDir, 'cert.pem'));
    const token = fs.readFileSync(path.join(browserRuntimeDir, 'token.txt'), 'utf8').trim();
    const unauth = await httpsRaw({ port, urlPath: '/health/ready', caPem });
    assert.equal(unauth.statusCode, 401);
    const authed = await httpsRaw({ port, urlPath: '/health/ready', caPem, token });
    assert.equal(authed.statusCode, 200);
    assert.equal(authed.body?.ready, true);

    // Navigate to https://example.com and verify title + URL
    const nav = await controller.navigate({
      url: 'https://example.com',
      ownerApproved: true,
      includeState: true,
    });
    assert.equal(nav.ok, true, `navigate failed: ${JSON.stringify(nav)}`);
    assert.equal(nav.title, 'Example Domain');
    assert.ok(typeof nav.url === 'string' && nav.url.startsWith('https://example.com'));
    assert.ok(nav.sessionId);

    // List tabs
    const tabs = await controller.listTabs({ sessionId: nav.sessionId });
    assert.equal(tabs.ok, true);
    assert.equal(tabs.currentTab.title, 'Example Domain');
    assert.ok(tabs.currentTab.url.startsWith('https://example.com'));
    assert.ok(Array.isArray(tabs.tabs) && tabs.tabs.length >= 1);

    // Cleanup session explicitly before stop
    const cleanup = await controller.tabs({ action: 'cleanup', sessionId: nav.sessionId });
    assert.equal(cleanup.ok, true);
  } finally {
    const stopped = await controller.stop();
    assert.equal(stopped.stopped, true);
    const postStatus = await controller.getStatus();
    assert.equal(postStatus.running, false);
    assert.equal(postStatus.ready, false);

    if (spawnedPid) {
      // Confirm spawned Python controller process is gone
      let alive = true;
      for (let i = 0; i < 15; i += 1) {
        try {
          process.kill(spawnedPid, 0);
          await new Promise((r) => setTimeout(r, 100));
        } catch (err) {
          if (err && err.code === 'ESRCH') {
            alive = false;
            break;
          }
        }
      }
      assert.equal(alive, false, `expected Python PID ${spawnedPid} to exit cleanly`);
    }

    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
    } catch {
      // Best-effort temp cleanup if Chromium profile file handles release slightly asynchronously
    }
  }
});

test('R1/R3/R4 Bridge, Tool Hub & Control API: dialog handling, read_input_value read-only receipt, and truthful stateSettled with single-pass settleMs', async () => {
  const dir = makeTempDir('maple-noca-fixes-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const browserRuntimeDir = path.join(dir, 'noca-browser-rt');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const { certPem, keyPem, token } = await generateBrowserTlsMaterial(browserRuntimeDir);
  const requests = [];
  let stateResponse = {
    result: {
      url: 'https://example.com/form',
      title: 'Form Page',
      current_target_id: 'tab_1',
      tab_count: 1,
      tabs: [{ target_id: 'tab_1', url: 'https://example.com/form', title: 'Form Page' }],
      state_settled: true,
      ready_state: 'complete',
      pending_request_count: 0,
      settle_elapsed_ms: 0,
    },
  };
  let failPostState = false;
  let elementValueResponse = {
    result: {
      index: 2,
      tagName: 'input',
      inputType: 'text',
      value: 'sk-live-secret1234567890abcdef ' + 'X'.repeat(1200),
      valueLength: 1231,
      truncated: false,
      redacted: false,
      disabled: false,
      checked: null,
      readOnly: false,
    },
  };
  let clickDialogs = [
    {
      type: 'confirm',
      message: 'Confirm token sk-live-secret1234567890abcdef ' + 'M'.repeat(600),
      actionTaken: 'accepted',
      timestamp: '2026-12-31T02:00:00Z',
    },
  ];

  const mockServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'unauthorized' }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      requests.push({ method: req.method, url: req.url, body });

      if (req.method === 'GET' && req.url === '/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ready: true, active_sessions: 1 }));
        return;
      }
      if (req.method === 'GET' && req.url === '/session/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sessions: [{ session_id: 'bs_fix_1' }], total_sessions: 1, max_sessions: 5 }));
        return;
      }
      if (req.method === 'POST' && req.url === '/session/initiate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ session_id: 'bs_fix_1' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/state/get_current_state') {
        if (failPostState) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'state_error' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(stateResponse));
        return;
      }
      if (req.method === 'POST' && req.url === '/interaction/click_element') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'Clicked element with index 1', dialogs: clickDialogs }));
        return;
      }
      if (req.method === 'POST' && req.url === '/interaction/input_text') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'Inputted text', dialogs: [] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/interaction/send_keys') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'Pressed key Enter', dialogs: [] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/interaction/get_element_value') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(elementValueResponse));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'not_found' }));
    });
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  let controlApi = null;
  try {
    const freefallController = createFreefallController();
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['browser'], ttlMs: 5 * 60 * 1000 });
    const nocaBrowserController = createNocaBrowserController({
      runtimeDir: browserRuntimeDir,
      defaultPort: mockPort,
      controlGrantProvider: makeBrowserGrantProvider(freefallController),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaBrowserController,
      receiptStore,
    });

    // 1. Schema preserves riskRank: 3 & exposes new action/properties
    const actDesc = hub.getToolDescriptor('maple_noca_browser_act');
    assert.equal(actDesc.riskRank, 3);
    assert.equal(actDesc.requiresApproval, true);
    assert.ok(actDesc.inputSchema.properties.action.enum.includes('read_input_value'));
    for (const prop of ['dialogAction', 'dialogPromptText', 'settleMs']) {
      assert.ok(Object.hasOwn(actDesc.inputSchema.properties, prop), `missing schema prop ${prop}`);
    }

    // 2. Validation of dialogAction / dialogPromptText / settleMs BEFORE ensureSession()
    requests.length = 0;
    await assert.rejects(
      () => nocaBrowserController.act({ action: 'click', index: 1, dialogAction: 'bogus', ownerApproved: true }),
      /invalid_noca_browser_dialog_action/,
    );
    await assert.rejects(
      () => nocaBrowserController.act({ action: 'click', index: 1, dialogPromptText: 'x'.repeat(513), ownerApproved: true }),
      /invalid_noca_browser_dialog_prompt_text/,
    );
    await assert.rejects(
      () => nocaBrowserController.act({ action: 'click', index: 1, settleMs: -1, ownerApproved: true }),
      /invalid_noca_browser_settle_ms/,
    );
    await assert.rejects(
      () => nocaBrowserController.act({ action: 'click', index: 1, settleMs: Number.NaN, ownerApproved: true }),
      /invalid_noca_browser_settle_ms/,
    );
    assert.equal(requests.filter((r) => r.url === '/session/initiate').length, 0, 'validation must happen before session start');

    // 3. Click forwards dialogAction/dialogPromptText, scrubs & bounds dialog message, uses single-pass settleMs=400 ONLY on get_current_state
    requests.length = 0;
    const clickRes = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      dialogAction: 'accept',
      dialogPromptText: 'yes',
      ownerApproved: true,
    });
    assert.equal(clickRes.ok, true);
    assert.equal(clickRes.actionCompleted, true);
    assert.equal(clickRes.stateSettled, true);
    assert.equal(clickRes.settleMs, 400);
    assert.equal(clickRes.dialogHandled, true);
    assert.equal(clickRes.dialogs.length, 1);
    assert.equal(clickRes.dialogs[0].actionTaken, 'accepted');
    assert.ok(!clickRes.dialogs[0].message.includes('sk-live-secret1234567890abcdef'));
    assert.ok(clickRes.dialogs[0].message.length <= 500);

    const clickReq = requests.find((r) => r.url === '/interaction/click_element');
    assert.equal(clickReq.body.dialog_action, 'accept');
    assert.equal(clickReq.body.dialog_prompt_text, 'yes');
    assert.equal(clickReq.body.settle_ms, undefined, 'settle_ms must NOT be sent to click_element');

    const postStateReq = requests.find((r) => r.url === '/state/get_current_state');
    assert.equal(postStateReq.body.settle_ms, 400, 'default click settleMs=400 must be sent to get_current_state');

    // 4. Non-click action defaults settleMs=0 (payload stays { session_id } without settle_ms) and reports truthful stateSettled=false when pending
    requests.length = 0;
    clickDialogs = [];
    stateResponse = {
      result: {
        url: 'https://example.com/form',
        title: 'Form Page',
        current_target_id: 'tab_1',
        tab_count: 1,
        state_settled: false,
        ready_state: 'interactive',
        pending_request_count: 2,
      },
    };
    const typeRes = await nocaBrowserController.act({
      action: 'type',
      index: 2,
      text: 'hello',
      ownerApproved: true,
    });
    assert.equal(typeRes.ok, true);
    assert.equal(typeRes.actionCompleted, true);
    assert.equal(typeRes.stateSettled, false);
    assert.equal(typeRes.settleMs, 0);
    assert.equal(typeRes.dialogHandled, false);
    assert.deepEqual(typeRes.dialogs, []);
    const typeStateReq = requests.find((r) => r.url === '/state/get_current_state');
    assert.deepEqual(typeStateReq.body, { session_id: 'bs_fix_1' });

    // 5. Failed post-state fetch -> actionCompleted: true, stateSettled: false
    failPostState = true;
    const failedStateClick = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      settleMs: 150,
      ownerApproved: true,
    });
    assert.equal(failedStateClick.ok, true);
    assert.equal(failedStateClick.actionCompleted, true);
    assert.equal(failedStateClick.stateSettled, false);
    assert.equal(failedStateClick.state, null);
    failPostState = false;

    // 6. read_input_value via Tool Hub: read-only receipt (sideEffectCommitted='NO', retrySafe=true, riskRank=3), secret scrubbing + 1024-char cap, skips get_current_state
    requests.length = 0;
    const readHubRes = await hub.executeTool({
      name: 'maple_noca_browser_act',
      args: { action: 'read_input_value', index: 2 },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(readHubRes.ok, true);
    assert.equal(readHubRes.status, 'VERIFIED');
    assert.equal(readHubRes.data.action, 'read_input_value');
    assert.ok(!String(readHubRes.data.result.value).includes('sk-live-secret1234567890abcdef'));
    assert.ok(readHubRes.data.result.value.length <= 1024);
    assert.equal(requests.some((r) => r.url === '/state/get_current_state'), false, 'read_input_value must skip post-action get_current_state');

    const readRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === readHubRes.receiptId);
    assert.equal(readRcp.outcome, 'OBSERVED_EXPECTED');
    assert.equal(readRcp.sideEffectCommitted, 'NO');
    assert.equal(readRcp.retryPolicy, 'SAFE_TO_RETRY');
    assert.equal(readRcp.postcondition.verified, true);

    // Password redaction preserved
    elementValueResponse = {
      result: {
        index: 3,
        tagName: 'input',
        inputType: 'password',
        value: null,
        valueLength: 12,
        truncated: false,
        redacted: true,
        redactionReason: 'sensitive_input',
        disabled: false,
        checked: null,
        readOnly: false,
      },
    };
    const pwRes = await nocaBrowserController.act({ action: 'read_input_value', index: 3, ownerApproved: true });
    assert.equal(pwRes.ok, true);
    assert.equal(pwRes.result.value, null);
    assert.equal(pwRes.result.redacted, true);

    // 7. Control API /api/v1/noca-browser/act forwards dialogAction, dialogPromptText, settleMs, key, pressEnter
    const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
    const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives });

    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      freefallController,
      nocaBrowserController,
      host: '127.0.0.1',
      port: 0,
    });
    const ctlAddr = await controlApi.listen();
    const login = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      body: { bootstrapToken: controlApi.getBootstrapToken() },
    });
    const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': login.body.csrfToken };

    requests.length = 0;
    stateResponse = {
      result: {
        url: 'https://example.com/form',
        title: 'Form Page',
        current_target_id: 'tab_1',
        tab_count: 1,
        state_settled: true,
        ready_state: 'complete',
        pending_request_count: 0,
      },
    };
    const ctlClick = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/act',
      headers: authHeaders,
      body: { action: 'click', index: 1, dialogAction: 'accept', dialogPromptText: 'ok', settleMs: 250 },
    });
    assert.equal(ctlClick.statusCode, 200);
    assert.equal(ctlClick.body.stateSettled, true);
    assert.equal(ctlClick.body.settleMs, 250);
    const ctlClickReq = requests.find((r) => r.url === '/interaction/click_element');
    assert.equal(ctlClickReq.body.dialog_action, 'accept');
    assert.equal(ctlClickReq.body.dialog_prompt_text, 'ok');
    const ctlStateReq = requests.find((r) => r.url === '/state/get_current_state');
    assert.equal(ctlStateReq.body.settle_ms, 250);

    const ctlTypeEnter = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/act',
      headers: authHeaders,
      body: { action: 'type', index: 2, text: 'submit', pressEnter: true },
    });
    assert.equal(ctlTypeEnter.statusCode, 200);
    assert.ok(requests.some((r) => r.url === '/interaction/send_keys' && r.body.key === 'Enter'));

    const ctlBadDialog = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca-browser/act',
      headers: authHeaders,
      body: { action: 'click', index: 1, dialogAction: 'invalid' },
    });
    assert.equal(ctlBadDialog.statusCode, 400);
  } finally {
    if (controlApi) await controlApi.close();
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
  }
});

test('Live Integration (R1/R3/R4): real alert/confirm/prompt click completes without 15s hang and read_input_value inspects live DOM', { timeout: 90000 }, async (t) => {
  const pkgDir = path.resolve(__dirname, '..', '..', 'maple-noca-browser');
  const pythonExe = path.join(pkgDir, '.venv', 'Scripts', 'python.exe');
  if (!fs.existsSync(pythonExe) || !fs.existsSync(path.join(pkgDir, 'run_server.py'))) {
    t.skip('maple-noca-browser Python venv not installed');
    return;
  }

  const html = `<!doctype html>
<html>
<head><title>NOCA Dialog &amp; Input Live Test</title></head>
<body>
  <button id="btn-alert" onclick="alert('Live alert!'); document.getElementById('status').textContent='after-alert';">Trigger Alert</button>
  <button id="btn-confirm" onclick="document.getElementById('status').textContent = confirm('Accept confirm?') ? 'confirm-yes' : 'confirm-no';">Trigger Confirm</button>
  <button id="btn-prompt" onclick="document.getElementById('status').textContent = prompt('Enter secret?') || 'prompt-empty';">Trigger Prompt</button>
  <button id="btn-slow-fetch" onclick="fetch('/slow').then(function(r){return r.text();}).then(function(t){document.getElementById('status').textContent=t;});">Trigger Slow Fetch</button>
  <button id="btn-noop" onclick="document.getElementById('status').textContent='noop-ok';">Noop Button</button>
  <input id="live-txt" type="text" value="initial-text" />
  <input id="live-pw" type="password" value="my-secret-pw" />
  <input id="live-chk" type="checkbox" checked />
  <input id="live-dis" type="text" value="disabled-text" disabled />
  <div id="status">idle</div>
</body>
</html>`;

  const slowWaiters = [];
  const releaseSlow = () => {
    while (slowWaiters.length) {
      const fn = slowWaiters.shift();
      fn();
    }
  };
  const fixtureServer = http.createServer((req, res) => {
    if (req.url === '/slow') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      const finish = () => {
        if (!res.writableEnded) res.end('slow-done');
      };
      const timer = setTimeout(finish, 10000);
      timer.unref();
      slowWaiters.push(() => {
        clearTimeout(timer);
        finish();
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => fixtureServer.listen(0, '127.0.0.1', resolve));
  const fixtureUrl = `http://127.0.0.1:${fixtureServer.address().port}/`;

  const dir = makeTempDir('maple-noca-live-fixes-');
  const browserRuntimeDir = path.join(dir, 'noca-browser-live');
  const port = await freePort();
  const controller = createNocaBrowserController({
    runtimeDir: browserRuntimeDir,
    defaultPort: port,
  });

  function findIndex(interactiveElements, needle) {
    const lines = String(interactiveElements || '').split(/\r?\n/);
    for (const line of lines) {
      if (line.includes(needle)) {
        const m = line.match(/\[(\d+)\]/);
        if (m) return Number(m[1]);
      }
    }
    return null;
  }

  try {
    const started = await controller.start({ targetPort: port, headless: true });
    assert.equal(started.ready, true);

    const nav = await controller.navigate({ url: fixtureUrl, ownerApproved: true, includeState: true });
    assert.equal(nav.ok, true, `navigate failed: ${JSON.stringify(nav)}`);
    const sid = nav.sessionId;

    const stateRes = await controller.act({ action: 'get_state', sessionId: sid, ownerApproved: true });
    const domStr = stateRes.state.interactiveElements;
    const alertIdx = findIndex(domStr, 'btn-alert') ?? findIndex(domStr, 'Trigger Alert');
    const confirmIdx = findIndex(domStr, 'btn-confirm') ?? findIndex(domStr, 'Trigger Confirm');
    const promptIdx = findIndex(domStr, 'btn-prompt') ?? findIndex(domStr, 'Trigger Prompt');
    const slowFetchIdx = findIndex(domStr, 'btn-slow-fetch') ?? findIndex(domStr, 'Trigger Slow Fetch');
    const noopIdx = findIndex(domStr, 'btn-noop') ?? findIndex(domStr, 'Noop Button');
    const txtIdx = findIndex(domStr, 'live-txt');
    const pwIdx = findIndex(domStr, 'live-pw');
    const chkIdx = findIndex(domStr, 'live-chk');
    const disIdx = findIndex(domStr, 'live-dis');

    assert.ok(Number.isInteger(alertIdx), `missing alert button in: ${domStr}`);
    assert.ok(Number.isInteger(confirmIdx), `missing confirm button in: ${domStr}`);
    assert.ok(Number.isInteger(promptIdx), `missing prompt button in: ${domStr}`);
    assert.ok(Number.isInteger(slowFetchIdx), `missing slow-fetch button in: ${domStr}`);
    assert.ok(Number.isInteger(noopIdx), `missing noop button in: ${domStr}`);
    assert.ok(Number.isInteger(txtIdx), `missing live-txt in: ${domStr}`);
    assert.ok(Number.isInteger(pwIdx), `missing live-pw in: ${domStr}`);
    assert.ok(Number.isInteger(chkIdx), `missing live-chk in: ${domStr}`);

    // 1. Alert click must return well under 15s (e.g. < 8s) and auto-dismiss
    const t0 = Date.now();
    const alertRes = await controller.act({ action: 'click', sessionId: sid, index: alertIdx, ownerApproved: true });
    const alertElapsed = Date.now() - t0;
    assert.equal(alertRes.ok, true);
    assert.ok(alertElapsed < 8000, `alert click took too long (${alertElapsed}ms)`);
    assert.equal(alertRes.dialogHandled, true);
    assert.equal(alertRes.dialogs[0].type, 'alert');
    assert.equal(alertRes.dialogs[0].actionTaken, 'dismissed');

    // 2. Confirm click with dialogAction='accept'
    const confirmRes = await controller.act({
      action: 'click',
      sessionId: sid,
      index: confirmIdx,
      dialogAction: 'accept',
      ownerApproved: true,
    });
    assert.equal(confirmRes.ok, true);
    assert.equal(confirmRes.dialogHandled, true);
    assert.equal(confirmRes.dialogs[0].type, 'confirm');
    assert.equal(confirmRes.dialogs[0].actionTaken, 'accepted');

    // 3. Prompt click with dialogAction='accept' & dialogPromptText
    const promptRes = await controller.act({
      action: 'click',
      sessionId: sid,
      index: promptIdx,
      dialogAction: 'accept',
      dialogPromptText: 'maple-ok',
      ownerApproved: true,
    });
    assert.equal(promptRes.ok, true);
    assert.equal(promptRes.dialogHandled, true);
    assert.equal(promptRes.dialogs[0].type, 'prompt');
    assert.equal(promptRes.dialogs[0].actionTaken, 'accepted');

    // 4. Type into live-txt and verify live DOM .value via read_input_value
    const typeLive = await controller.act({
      action: 'type',
      sessionId: sid,
      index: txtIdx,
      text: 'updated-live-value',
      ownerApproved: true,
    });
    assert.equal(typeLive.ok, true);

    const readTxt = await controller.act({ action: 'read_input_value', sessionId: sid, index: txtIdx, ownerApproved: true });
    assert.equal(readTxt.ok, true);
    assert.equal(readTxt.result.value, 'updated-live-value');
    assert.equal(readTxt.result.disabled, false);

    const readPw = await controller.act({ action: 'read_input_value', sessionId: sid, index: pwIdx, ownerApproved: true });
    assert.equal(readPw.ok, true);
    assert.equal(readPw.result.value, null);
    assert.equal(readPw.result.redacted, true);

    const readChk = await controller.act({ action: 'read_input_value', sessionId: sid, index: chkIdx, ownerApproved: true });
    assert.equal(readChk.ok, true);
    assert.equal(readChk.result.checked, true);

    if (Number.isInteger(disIdx)) {
      const readDis = await controller.act({ action: 'read_input_value', sessionId: sid, index: disIdx, ownerApproved: true });
      assert.equal(readDis.ok, true);
      assert.equal(readDis.result.value, 'disabled-text');
      assert.equal(readDis.result.disabled, true);
    }

    // 5. In-flight SPA fetch('/slow') on readyState === 'complete' page -> stateSettled: false while open, true after resolving
    const slowClick = await controller.act({
      action: 'click',
      sessionId: sid,
      index: slowFetchIdx,
      settleMs: 150,
      ownerApproved: true,
    });
    assert.equal(slowClick.ok, true);
    assert.equal(slowClick.actionCompleted, true);
    assert.equal(slowClick.stateSettled, false, 'stateSettled must be false while fetch(/slow) is in-flight');

    releaseSlow();
    const settledAfterSlow = await controller.act({
      action: 'get_state',
      sessionId: sid,
      settleMs: 1500,
      ownerApproved: true,
    });
    assert.equal(settledAfterSlow.ok, true);
    assert.equal(settledAfterSlow.result.state_settled, true);
    assert.equal(settledAfterSlow.result.pending_request_count, 0);

    const afterSlowClick = await controller.act({
      action: 'click',
      sessionId: sid,
      index: noopIdx,
      settleMs: 200,
      ownerApproved: true,
    });
    assert.equal(afterSlowClick.ok, true);
    assert.equal(afterSlowClick.actionCompleted, true);
    assert.equal(afterSlowClick.stateSettled, true);

    await controller.tabs({ action: 'cleanup', sessionId: sid });
  } finally {
    releaseSlow();
    await controller.stop();
    await new Promise((resolve) => fixtureServer.close(resolve));
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
    } catch {}
  }
});
