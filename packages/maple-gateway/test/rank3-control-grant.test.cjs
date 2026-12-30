'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const {
  createRank3ControlGrant,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
  normalizeAppStem,
} = require('../src/rank3-control-grant.cjs');
const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { createNocaDesktopController } = require('../src/adapters/noca-desktop-bridge.cjs');
const { createNocaBrowserController } = require('../src/adapters/noca-browser-bridge.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const { createDesktopAgent } = require('../src/modules/agents/desktop-agent.cjs');
const { createBrowserAgent } = require('../src/modules/agents/browser-agent.cjs');
const { createDesktopSession } = require('../src/desktop-session.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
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
    if (payload) req.write(payload);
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

test('createRank3ControlGrant validates inputs, enforces denylist, clamps TTL, and checks desktop/media/browser grants', () => {
  const grant = createRank3ControlGrant();
  assert.equal(grant.getControlGrant(), null);
  assert.deepEqual(
    grant.checkControlGrant({ clientId: 'chatgpt-tunnel', app: 'notepad' }),
    { allowed: false, reason: 'rank3_rank3_grant_required' },
  );
  assert.deepEqual(
    grant.checkMediaControlGrant({ clientId: 'chatgpt-tunnel' }),
    { allowed: false, reason: 'rank3_rank3_grant_required' },
  );
  assert.deepEqual(
    grant.checkBrowserControlGrant({ clientId: 'chatgpt-tunnel' }),
    { allowed: false, reason: 'rank3_rank3_grant_required' },
  );

  assert.throws(() => grant.grantControl({ clientId: 'bad client id!', apps: ['notepad'] }), /invalid_grant_client_id/);
  assert.throws(() => grant.grantControl({ clientId: 'chatgpt-tunnel', apps: [] }), /invalid_grant_apps/);
  assert.throws(() => grant.grantControl({ clientId: 'chatgpt-tunnel', apps: ['powershell'] }), /blocked_interactive_app/);
  assert.throws(() => grant.grantControl({ clientId: 'chatgpt-tunnel', apps: ['1Password.exe'] }), /blocked_interactive_app/);
  assert.throws(() => grant.grantControl({ clientId: 'chatgpt-tunnel', apps: ['notepad'], ttlMs: Number.NaN }), /invalid_grant_ttl/);

  const issued = grant.grantControl({
    clientId: 'chatgpt-tunnel',
    apps: ['Notepad.exe', 'msedge'],
    ttlMs: 1000,
    allowMediaControl: false,
  });
  assert.ok(issued.grantId.startsWith('r3g_'));
  assert.deepEqual(issued.apps, ['notepad', 'msedge']);
  assert.ok(issued.remainingMs >= 55_000 && issued.remainingMs <= 60_000);

  assert.equal(grant.checkControlGrant({ clientId: 'other', app: 'notepad' }).reason, 'rank3_grant_client_mismatch');
  assert.equal(grant.checkControlGrant({ clientId: 'chatgpt-tunnel', app: '' }).reason, 'rank3_target_app_required');
  assert.equal(grant.checkControlGrant({ clientId: 'chatgpt-tunnel', app: 'cmd.exe' }).reason, 'blocked_interactive_app');
  assert.equal(grant.checkControlGrant({ clientId: 'chatgpt-tunnel', app: 'firefox' }).reason, 'rank3_grant_app_not_allowed');
  assert.equal(grant.checkControlGrant({ clientId: 'chatgpt-tunnel', app: 'notepad' }).allowed, true);
  assert.equal(grant.checkMediaControlGrant({ clientId: 'chatgpt-tunnel' }).reason, 'media_control_not_enabled_in_grant');
  assert.equal(grant.checkBrowserControlGrant({ clientId: 'chatgpt-tunnel' }).allowed, true);
  assert.equal(grant.checkBrowserControlGrant({ clientId: 'chatgpt-tunnel', app: 'powershell' }).reason, 'blocked_interactive_app');

  // Regression: denylisted executablePath must fail closed even when app is null and chrome is granted
  grant.grantControl({ clientId: 'c1', apps: ['chrome'], ttlMs: 5 * 60 * 1000 });
  assert.deepEqual(
    grant.checkBrowserControlGrant({
      clientId: 'c1',
      app: null,
      executablePath: 'C:\\Windows\\System32\\powershell.exe',
    }),
    { allowed: false, reason: 'blocked_interactive_app' },
  );
  assert.deepEqual(
    grant.checkBrowserControlGrant({
      clientId: 'c1',
      app: null,
      executablePath: 'C:\\Program Files\\1Password\\1Password.exe',
    }),
    { allowed: false, reason: 'blocked_interactive_app' },
  );

  grant.grantControl({ clientId: 'chatgpt-tunnel', apps: ['*'], ttlMs: 999 * 60 * 1000, allowMediaControl: true });
  assert.ok(grant.getControlGrant().remainingMs <= 30 * 60 * 1000);
  assert.equal(grant.checkMediaControlGrant({ clientId: 'chatgpt-tunnel' }).allowed, true);
  assert.equal(normalizeAppStem('C:\\Windows\\System32\\notepad.exe'), 'notepad');
  assert.equal(isBlockedPasswordApp('Bitwarden.exe'), true);
  assert.equal(isBlockedInteractiveApp('pwsh'), true);

  grant.revokeControl();
  assert.equal(grant.getControlGrant(), null);
});

test('Shared rank3ControlGrant survives Freefall stop/close and authorizes NOCA Desktop, NOCA Browser, and Media Control', async () => {
  const dir = mkTmpDir('maple-shared-grant-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const nocaDir = path.join(dir, 'noca-rt');
  const browserDir = path.join(dir, 'browser-rt');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });
  fs.mkdirSync(nocaDir, { recursive: true });
  fs.mkdirSync(browserDir, { recursive: true });

  let controlApi = null;
  try {
    const sharedGrant = createRank3ControlGrant();
    const freefallController = createFreefallController({ controlGrant: sharedGrant });
    const nocaController = createNocaDesktopController({ runtimeDir: nocaDir, defaultPort: 0, controlGrant: sharedGrant });
    const nocaBrowserController = createNocaBrowserController({ runtimeDir: browserDir, defaultPort: 0, controlGrant: sharedGrant });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      rank3ControlGrant: sharedGrant,
      freefallController,
      nocaController,
      nocaBrowserController,
      receiptStore,
    });

    // Standalone hub media check works with rank3ControlGrant alone (no freefallController)
    const mediaOnlyHub = createUnifiedToolHub({ workspaceRoot: dir, rank3ControlGrant: sharedGrant, receiptStore });
    assert.deepEqual(
      mediaOnlyHub.checkHttpUnifiedApproval({ toolName: 'maple_media_control', clientId: 'chatgpt-tunnel', args: { action: 'play_pause' } }),
      { allowed: false, reason: 'rank3_rank3_grant_required' },
    );

    // Issue shared grant via Control API /api/v1/freefall/control-grant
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
      rank3ControlGrant: sharedGrant,
      freefallController,
      nocaController,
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

    const grantRes = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/freefall/control-grant',
      headers: authHeaders,
      body: { clientId: 'chatgpt-tunnel', apps: ['firefox', 'browser'], ttlMinutes: 10, allowMediaControl: true },
    });
    assert.equal(grantRes.statusCode, 200);
    assert.ok(grantRes.body.controlGrant.grantId.startsWith('r3g_'));

    // Stopping/closing Freefall MUST NOT revoke the shared rank3ControlGrant
    await freefallController.stopClient();
    await freefallController.stop();
    await freefallController.close();

    assert.ok(sharedGrant.getControlGrant());
    assert.ok(nocaController.getControlGrant());
    assert.equal(nocaController.checkControlGrant({ clientId: 'chatgpt-tunnel', app: 'firefox' }).allowed, true);
    assert.equal(nocaBrowserController.checkControlGrant({ clientId: 'chatgpt-tunnel' }).allowed, true);
    assert.equal(mediaOnlyHub.checkHttpUnifiedApproval({ toolName: 'maple_media_control', clientId: 'chatgpt-tunnel', args: { action: 'play_pause' } }).allowed, true);
    assert.equal(hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_act', clientId: 'chatgpt-tunnel', args: {} }).allowed, false);
    assert.equal(hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_act', clientId: 'chatgpt-tunnel', args: { app: 'firefox' } }).allowed, true);
    assert.equal(hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_browser_navigate', clientId: 'chatgpt-tunnel', args: { url: 'https://example.com' } }).allowed, true);

    // Revoking via Control API revokes the shared grant across all controllers
    const delRes = await httpJson(ctlAddr.port, {
      method: 'DELETE',
      urlPath: '/api/v1/freefall/control-grant',
      headers: authHeaders,
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(sharedGrant.getControlGrant(), null);
    assert.equal(nocaController.getControlGrant(), null);
    assert.equal(mediaOnlyHub.checkHttpUnifiedApproval({ toolName: 'maple_media_control', clientId: 'chatgpt-tunnel', args: { action: 'play_pause' } }).allowed, false);
  } finally {
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DesktopAgent routes cleanly to NOCA or strict maple_desktop schema without maple_desktop_observe', async () => {
  // 1. NOCA-backed DesktopAgent
  const nocaCalls = [];
  const mockNoca = {
    listWindows: async ({ app }) => {
      nocaCalls.push({ op: 'listWindows', app });
      return {
        backend: 'noca',
        count: 1,
        roots: [{ root_id: 'root_np_1', app: 'notepad', title: 'Notes - Notepad' }],
      };
    },
    snapshot: async (opts) => {
      nocaCalls.push({ op: 'snapshot', ...opts });
      return { backend: 'noca', stateId: 'st_1', nodes: [{ ref: '@e1', role: 'button', name: 'Save' }] };
    },
  };
  const nocaAgent = createDesktopAgent({ nocaController: mockNoca, platform: 'win32' });
  assert.equal(nocaAgent.getStatus().nocaAttached, true);

  const listRes = await nocaAgent.executeAction('list_windows', { app: 'notepad' });
  assert.equal(listRes.status, 'COMPLETED');
  assert.equal(listRes.backend, 'noca');
  assert.equal(nocaCalls[0].app, 'notepad');

  const selApp = await nocaAgent.executeAction('select_window', { app: 'notepad', windowTitle: 'Notes' });
  assert.equal(selApp.status, 'COMPLETED');
  assert.equal(selApp.activeWindowRef.app, 'notepad');

  const obsRes = await nocaAgent.executeAction('observe_window', {});
  assert.equal(obsRes.status, 'COMPLETED');
  assert.equal(obsRes.backend, 'noca');
  assert.equal(nocaCalls[2].rootId, 'root_np_1');
  assert.equal(nocaCalls[2].detail, 'controls_only');

  // Empty select_window rejected; guarded_action stays fail-closed
  assert.equal((await nocaAgent.executeAction('select_window', {})).status, 'FAILED');
  assert.equal((await nocaAgent.executeAction('guarded_action', {})).status, 'BLOCKED');

  // 2. maple_desktop fallback against real createDesktopSession exact() schema
  const dispatchedTools = [];
  const winRef = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
  const session = createDesktopSession({
    id: () => winRef,
    approve: async () => ({ status: 'APPROVED' }),
    backend: {
      list: async () => [{
        pid: 4242,
        hwnd: '12345',
        startTicks: '133500000000000000',
        app: 'notepad',
        title: 'Untitled - Notepad',
        foreground: true,
      }],
      inspect: async () => ({
        complete: true,
        elements: [{ type: 'Button', selector: 'btnSave', automationId: 'btnSave', name: 'Save', isEnabled: true, isOffscreen: false }],
      }),
      resolve: async () => ({ hasMore: false, matchCount: 0, matches: [] }),
      toggle: async () => {},
    },
  });
  const desktopAgent = createDesktopAgent({
    platform: 'win32',
    gatewayRuntime: {
      dispatchAgentTool: async (toolName, toolArgs) => {
        dispatchedTools.push({ toolName, toolArgs });
        const receipt = await session.handle(toolArgs);
        return { result: { content: [{ type: 'text', text: JSON.stringify(receipt) }] } };
      },
    },
  });

  const mdList = await desktopAgent.executeAction('list_windows', { windowTitle: 'Notepad' });
  assert.equal(mdList.status, 'COMPLETED');
  assert.equal(mdList.backend, 'maple_desktop');
  assert.deepEqual(dispatchedTools[0], { toolName: 'maple_desktop', toolArgs: { action: 'list' } });

  const mdSelect = await desktopAgent.executeAction('select_window', { windowRef: winRef });
  assert.equal(mdSelect.status, 'COMPLETED');
  const mdObserve = await desktopAgent.executeAction('observe_window', {});
  assert.equal(mdObserve.status, 'COMPLETED');
  assert.equal(mdObserve.backend, 'maple_desktop');
  assert.deepEqual(dispatchedTools[1], { toolName: 'maple_desktop', toolArgs: { action: 'select', windowRef: winRef } });
  assert.deepEqual(dispatchedTools[2], { toolName: 'maple_desktop', toolArgs: { action: 'inspect' } });
  assert.equal(dispatchedTools.some(c => c.toolName === 'maple_desktop_observe'), false);
  session.shutdown();
});

test('BrowserAgent routes cleanly to NOCA Browser, maple_browser schema, and contract-tracked mode', async () => {
  // 1. NOCA Browser path forwards clientId + ownerApproved and verifies expectedText
  const nocaCalls = [];
  const mockNocaBrowser = {
    getStatus: async () => ({ backend: 'noca-browser', ready: true }),
    navigate: async (opts) => {
      nocaCalls.push({ fn: 'navigate', ...opts });
      if (opts.ownerApproved !== true && !opts.clientId) {
        return { ok: false, status: 'DENIED', reason: 'browser_control_grant_required' };
      }
      return { ok: true, sessionId: opts.sessionId || 'nb_1', url: opts.url, title: 'Example Domain' };
    },
    act: async (opts) => {
      nocaCalls.push({ fn: 'act', ...opts });
      return { ok: true, action: opts.action, sessionId: opts.sessionId || 'nb_1', result: 'Example Domain body text' };
    },
    tabs: async (opts) => {
      nocaCalls.push({ fn: 'tabs', ...opts });
      return { ok: true, action: opts.action };
    },
  };
  const nocaBrwAgent = createBrowserAgent({ nocaBrowserController: mockNocaBrowser });
  assert.equal(nocaBrwAgent.getStatus().nocaBrowserAttached, true);

  const deniedNav = await nocaBrwAgent.executeAction('navigate', { url: 'https://example.com' });
  assert.equal(deniedNav.status, 'BLOCKED');
  assert.equal(deniedNav.reason, 'browser_control_grant_required');

  const okNav = await nocaBrwAgent.executeAction('navigate', {
    url: 'https://example.com',
    clientId: 'chatgpt-tunnel',
    ownerApproved: true,
  });
  assert.equal(okNav.status, 'COMPLETED');
  assert.equal(okNav.session.mode, 'noca-browser');

  const okVerify = await nocaBrwAgent.executeAction('verify_dom', {
    url: 'https://example.com/docs',
    sessionId: 'nb_1',
    clientId: 'chatgpt-tunnel',
    ownerApproved: true,
    expectedText: 'Example Domain',
  });
  assert.equal(okVerify.status, 'COMPLETED');
  const navBeforeRead = nocaCalls.find(c => c.fn === 'navigate' && c.url === 'https://example.com/docs');
  assert.equal(navBeforeRead.clientId, 'chatgpt-tunnel');
  assert.equal(navBeforeRead.ownerApproved, true);

  const missingVerify = await nocaBrwAgent.executeAction('verify_dom', {
    sessionId: 'nb_1',
    expectedText: 'Nonexistent Text',
  });
  assert.equal(missingVerify.status, 'FAILED');
  assert.equal(missingVerify.reason, 'expected_text_not_found');

  await nocaBrwAgent.executeAction('close_session', { sessionId: 'nb_1' });
  assert.ok(nocaCalls.some(c => c.fn === 'tabs' && c.action === 'cleanup' && c.sessionId === 'nb_1'));

  // 2. maple_browser managed-playwright path
  const mbCalls = [];
  let openCount = 0;
  const mbAgent = createBrowserAgent({
    gatewayRuntime: {
      dispatchAgentTool: async (toolName, toolArgs) => {
        mbCalls.push({ toolName, toolArgs });
        if (toolArgs.action === 'open') {
          openCount += 1;
          return { result: { content: [{ type: 'text', text: JSON.stringify({ status: 'READY', sessionId: `mb_sess_${openCount}`, pageId: `pg_${openCount}`, nextRequestId: 2 }) }] } };
        }
        return { result: { content: [{ type: 'text', text: JSON.stringify({ status: 'PASS', nextRequestId: toolArgs.requestId + 1 }) }] } };
      },
    },
  });

  const localOpen = await mbAgent.executeAction('open_session', { url: 'http://localhost:3000/app?tab=1' });
  assert.equal(localOpen.status, 'COMPLETED');
  assert.deepEqual(mbCalls[0], {
    toolName: 'maple_browser',
    toolArgs: { action: 'open', origin: 'http://127.0.0.1:3000', path: '/app?tab=1', writePaths: [] },
  });

  const localNav = await mbAgent.executeAction('navigate', { sessionId: 'mb_sess_1', url: 'http://localhost:3000/next' });
  assert.equal(localNav.status, 'COMPLETED');
  assert.deepEqual(mbCalls[1], {
    toolName: 'maple_browser',
    toolArgs: { action: 'step', sessionId: 'mb_sess_1', pageId: 'pg_1', requestId: 2, step: { op: 'navigate', path: '/next' } },
  });

  const stRes = await mbAgent.executeAction('status', { sessionId: 'mb_sess_1' });
  assert.equal(stRes.status, 'COMPLETED');
  assert.deepEqual(mbCalls[2], {
    toolName: 'maple_browser',
    toolArgs: { action: 'status', sessionId: 'mb_sess_1', pageId: 'pg_1', requestId: 3 },
  });

  const badText = await mbAgent.executeAction('verify_dom', { sessionId: 'mb_sess_1', expectedText: 'bad\nnewline' });
  assert.equal(badText.status, 'FAILED');
  assert.equal(badText.reason, 'invalid_expected_text');

  const goodText = await mbAgent.executeAction('verify_dom', { sessionId: 'mb_sess_1', expectedText: 'Ready' });
  assert.equal(goodText.status, 'COMPLETED');
  assert.deepEqual(mbCalls[3], {
    toolName: 'maple_browser',
    toolArgs: { action: 'step', sessionId: 'mb_sess_1', pageId: 'pg_1', requestId: 4, step: { op: 'expect_text', role: 'main', name: '', text: 'Ready' } },
  });

  const pubOpen = await mbAgent.executeAction('open_session', { url: 'https://example.com/guide' });
  assert.equal(pubOpen.status, 'COMPLETED');
  assert.deepEqual(mbCalls[4], {
    toolName: 'maple_browser',
    toolArgs: {
      action: 'open',
      origin: 'https://example.com',
      path: '/guide',
      writePaths: [],
      publicWeb: { additionalOrigins: [], assetOrigins: [] },
    },
  });

  await mbAgent.executeAction('close_session', { sessionId: 'mb_sess_1' });
  assert.deepEqual(mbCalls[5], {
    toolName: 'maple_browser',
    toolArgs: { action: 'close', sessionId: 'mb_sess_1', pageId: 'pg_1', requestId: 5 },
  });
});
