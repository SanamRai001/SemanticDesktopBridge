'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { createNocaDesktopController } = require('../src/adapters/noca-desktop-bridge.cjs');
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

async function generateTlsMaterial(runtimeDir) {
  // Probe an unreachable ephemeral port once to trigger ensureTlsAndToken() cleanly.
  const probe = createNocaDesktopController({ runtimeDir, defaultPort: 65490 });
  await probe.getStatus();
  return {
    certFile: path.join(runtimeDir, 'cert.pem'),
    keyFile: path.join(runtimeDir, 'key.pem'),
    tokenFile: path.join(runtimeDir, 'token.txt'),
    certPem: fs.readFileSync(path.join(runtimeDir, 'cert.pem')),
    keyPem: fs.readFileSync(path.join(runtimeDir, 'key.pem')),
    token: fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim(),
  };
}

function buildSuccessTx({
  stateId = 'st_base',
  successorStateId = 'st_succ_1',
  action = 'key_press',
  replayed = false,
  cleanupStatus = 'not_needed',
  verificationStatus = 'not_requested',
} = {}) {
  return {
    ok: true,
    request_id: 'req_mock',
    data: {
      transaction_id: 'tx_mock_1',
      base_state_id: stateId,
      lane: 'visual',
      replayed_result: replayed,
      final_successor_state_id: successorStateId,
      results: [
        {
          index: 0,
          action,
          admitted: true,
          grounded: true,
          dispatched: true,
          execution: { status: 'dispatched' },
          verification: { status: verificationStatus },
          cleanup: { status: cleanupStatus },
          successor_state_id: successorStateId,
        },
      ],
    },
  };
}

function findFirefoxExe() {
  const candidates = [
    process.env.MAPLE_TEST_FIREFOX_EXE,
    'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function focusFirefoxWindowViaWin32(preferTitleNeedle = 'about:blank') {
  if (process.platform !== 'win32') return false;
  const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class MapleWinFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
}
"@
$procs = Get-Process -Name firefox -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
$target = $procs | Where-Object { $_.MainWindowTitle -like "*${preferTitleNeedle}*" } | Select-Object -First 1
if (-not $target) { $target = $procs | Select-Object -First 1 }
if (-not $target) { exit 1 }
$hwnd = $target.MainWindowHandle
$fg = [MapleWinFocus]::GetForegroundWindow()
$fgPid = 0
$fgThread = [MapleWinFocus]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$curThread = [MapleWinFocus]::GetCurrentThreadId()
[MapleWinFocus]::ShowWindow($hwnd, 9) | Out-Null
if ($fgThread -ne 0 -and $fgThread -ne $curThread) {
  [MapleWinFocus]::AttachThreadInput($curThread, $fgThread, $true) | Out-Null
  [MapleWinFocus]::SetForegroundWindow($hwnd) | Out-Null
  [MapleWinFocus]::AttachThreadInput($curThread, $fgThread, $false) | Out-Null
} else {
  [MapleWinFocus]::SetForegroundWindow($hwnd) | Out-Null
}
exit 0
`;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
  });
  return res.status === 0;
}

test('M1: Rank 3 gating, blocked app denylist, and Control API /api/v1/noca/* enforcement', async () => {
  const dir = makeTempDir('maple-noca-m1-gate-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const nocaRuntimeDir = path.join(dir, 'noca-runtime');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });
  fs.mkdirSync(nocaRuntimeDir, { recursive: true });

  let controlApi = null;
  try {
    const freefallController = createFreefallController();
    const nocaController = createNocaDesktopController({
      runtimeDir: nocaRuntimeDir,
      defaultPort: 0,
      controlGrantProvider: ({ app, clientId }) => freefallController.checkControlGrant({ app, clientId }),
      controlGrantReader: () => freefallController.getControlGrant(),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaController,
      receiptStore,
    });

    // 1. Denied without Rank 3 grant
    assert.deepEqual(
      hub.checkHttpUnifiedApproval({
        toolName: 'maple_noca_act',
        clientId: 'chatgpt-tunnel',
        args: { app: 'firefox', actions: [{ type: 'key', key: 'enter' }] },
      }),
      { allowed: false, reason: 'freefall_rank3_grant_required' },
    );

    const directDenied = await nocaController.act({
      app: 'firefox',
      clientId: 'chatgpt-tunnel',
      stateId: 'st_1',
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(directDenied.ok, false);
    assert.equal(directDenied.status, 'DENIED');
    assert.equal(directDenied.completed, 0);

    const hubDenied = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'firefox', stateId: 'st_1', actions: [{ type: 'key', key: 'enter' }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: false,
    });
    assert.equal(hubDenied.ok, false);
    assert.equal(hubDenied.status, 'DENIED');
    const deniedRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === hubDenied.receiptId);
    assert.ok(deniedRcp);
    assert.equal(deniedRcp.outcome, 'DENIED');
    assert.equal(deniedRcp.sideEffectCommitted, 'NO');
    assert.equal(deniedRcp.retryPolicy, 'DO_NOT_RETRY');

    // 2. Grant '*' -> powershell and 1Password remain permanently blocked
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['*'], ttlMs: 5 * 60 * 1000 });

    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_act', clientId: 'chatgpt-tunnel', args: { app: 'firefox' } }).allowed,
      true,
    );
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_act', clientId: 'chatgpt-tunnel', args: { app: 'powershell' } }).reason,
      'blocked_interactive_app',
    );
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_noca_act', clientId: 'chatgpt-tunnel', args: { app: '1Password' } }).reason,
      'blocked_interactive_app',
    );

    for (const blockedApp of ['powershell', '1Password']) {
      const directBlocked = await nocaController.act({
        app: blockedApp,
        ownerApproved: true,
        stateId: 'st_1',
        actions: [{ type: 'key', key: 'enter' }],
      });
      assert.equal(directBlocked.ok, false);
      assert.equal(directBlocked.status, 'DENIED');
      assert.equal(directBlocked.reason, 'blocked_interactive_app');

      const hubBlocked = await hub.executeTool({
        name: 'maple_noca_act',
        args: { app: blockedApp, stateId: 'st_1', actions: [{ type: 'key', key: 'enter' }] },
        requester: 'mcp-http:chatgpt-tunnel',
        ownerApproved: true,
      });
      assert.equal(hubBlocked.ok, false);
      assert.equal(hubBlocked.status, 'DENIED');
      const blockedRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === hubBlocked.receiptId);
      assert.ok(blockedRcp);
      assert.equal(blockedRcp.outcome, 'BLOCKED');
      assert.equal(blockedRcp.sideEffectCommitted, 'NO');
    }

    // 3. Control API /api/v1/noca/act enforces clientId grant, blocked apps, and request validation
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
      nocaController,
      host: '127.0.0.1',
      port: 0,
    });
    const ctlAddr = await controlApi.listen();

    const login = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      body: { bootstrapToken: controlApi.getBootstrapToken() },
    });
    assert.equal(login.statusCode, 200);
    const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': login.body.csrfToken };

    const wrongClient = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca/act',
      headers: authHeaders,
      body: {
        clientId: 'other-client',
        app: 'firefox',
        stateId: 'st_1',
        actions: [{ type: 'key', key: 'enter' }],
      },
    });
    assert.equal(wrongClient.statusCode, 403);
    assert.equal(wrongClient.body.status, 'DENIED');

    const ctlBlockedApp = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca/act',
      headers: authHeaders,
      body: {
        app: 'powershell',
        stateId: 'st_1',
        actions: [{ type: 'key', key: 'enter' }],
      },
    });
    assert.equal(ctlBlockedApp.statusCode, 403);
    assert.equal(ctlBlockedApp.body.status, 'DENIED');
    assert.equal(ctlBlockedApp.body.reason, 'blocked_interactive_app');

    const badMixedExpect = await httpJson(ctlAddr.port, {
      method: 'POST',
      urlPath: '/api/v1/noca/act',
      headers: authHeaders,
      body: {
        app: 'firefox',
        stateId: 'st_1',
        expect: { all: [] },
        actions: [{ type: 'key', key: 'enter', expect: { all: [] } }],
      },
    });
    assert.equal(badMixedExpect.statusCode, 400);
    assert.equal(badMixedExpect.body.error, 'mixed_expectation_placement');
  } finally {
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M1: Idempotency replay/conflict, multi-step batch #idx/deadline, stale stateId (0 vs >0 completed), cleanupUnknown 503/timeout, and no typed-text leak', async () => {
  const dir = makeTempDir('maple-noca-m1-mock-');
  const coordDir = path.join(dir, 'coord');
  const nocaRuntimeDir = path.join(dir, 'noca-runtime');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(nocaRuntimeDir, { recursive: true });

  const { certPem, keyPem, token } = await generateTlsMaterial(nocaRuntimeDir);
  const idemStore = new Map();
  let healthDegraded = false;
  let routeHandler = null;
  const recordedRequests = [];

  const mockServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'unauthorized' } }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      if (req.method === 'GET' && req.url === '/health/ready') {
        if (healthDegraded) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              ready: false,
              cleanup_unknown: true,
              service_instance_id: 'svc_mock_1',
              components: [{ name: 'physical_input', status: 'degraded', code: 'cleanup_unknown' }],
            },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: { ready: true, cleanup_unknown: false, service_instance_id: 'svc_mock_1', components: [] },
        }));
        return;
      }
      if (req.method === 'GET' && req.url === '/accessibility/windows') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            roots: [
              {
                root_id: 'root_np_1',
                owner: 'notepad.exe',
                app_name: 'notepad',
                title: 'Untitled - Notepad',
                focused: true,
                active: true,
                capabilities: ['visual_observe', 'visual_action'],
              },
            ],
          },
        }));
        return;
      }
      recordedRequests.push({ method: req.method, url: req.url, body });
      if (typeof routeHandler === 'function') {
        routeHandler({ method: req.method, url: req.url, body, res, idemStore });
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found' } }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  try {
    const freefallController = createFreefallController();
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['notepad'], ttlMs: 5 * 60 * 1000 });

    const nocaController = createNocaDesktopController({
      runtimeDir: nocaRuntimeDir,
      defaultPort: mockPort,
      controlGrantProvider: ({ app, clientId }) => freefallController.checkControlGrant({ app, clientId }),
      controlGrantReader: () => freefallController.getControlGrant(),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaController,
      receiptStore,
    });

    // A. Duplicate idempotency_key replay safety & conflict
    let dispatchCount = 0;
    routeHandler = ({ url, body, res }) => {
      const storeKey = `${body.state_id}::${body.idempotency_key}`;
      const fingerprint = JSON.stringify({ url, text: body.text, key: body.key, keys: body.keys });
      if (body.idempotency_key && idemStore.has(storeKey)) {
        const existing = idemStore.get(storeKey);
        if (existing.fingerprint !== fingerprint) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: false,
            error: { code: 'idempotency_conflict', message: 'Conflicting payload for idempotency_key', retryable: false },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ...existing.response,
          data: { ...existing.response.data, replayed_result: true },
        }));
        return;
      }
      dispatchCount += 1;
      const succId = `st_succ_${dispatchCount}`;
      const response = buildSuccessTx({ stateId: body.state_id, successorStateId: succId, action: url });
      if (body.idempotency_key) {
        idemStore.set(storeKey, { fingerprint, response });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(response));
    };

    const secretTypedText = 'my-ultra-secret-typed-password-42';
    const firstAct = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'notepad',
        stateId: 'st_idem_base',
        idempotency_key: 'idem-key-1',
        deadline_ms: 8000,
        actions: [{ type: 'type', text: secretTypedText }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(firstAct.ok, true);
    assert.equal(firstAct.data.replayedResult, false);
    assert.equal(firstAct.data.successorStateId, 'st_succ_1');
    assert.equal(dispatchCount, 1);

    // Ensure typed action.text is NEVER leaked into receipts
    const firstRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === firstAct.receiptId);
    assert.ok(firstRcp);
    assert.equal(JSON.stringify(firstRcp).includes(secretTypedText), false);

    // Same stateId + same idempotency_key + same payload -> replayedResult: true, dispatchCount unchanged
    const replayAct = await nocaController.act({
      app: 'notepad',
      clientId: 'chatgpt-tunnel',
      stateId: 'st_idem_base',
      idempotency_key: 'idem-key-1',
      actions: [{ type: 'type', text: secretTypedText }],
    });
    assert.equal(replayAct.ok, true);
    assert.equal(replayAct.replayedResult, true);
    assert.equal(replayAct.successorStateId, 'st_succ_1');
    assert.equal(dispatchCount, 1);

    // Same stateId + same idempotency_key + conflicting payload -> idempotency_conflict
    const conflictAct = await nocaController.act({
      app: 'notepad',
      clientId: 'chatgpt-tunnel',
      stateId: 'st_idem_base',
      idempotency_key: 'idem-key-1',
      actions: [{ type: 'type', text: 'different-text' }],
    });
    assert.equal(conflictAct.ok, false);
    assert.equal(conflictAct.status, 'FAILED');
    assert.equal(conflictAct.errorCode, 'idempotency_conflict');

    // B. Multi-step batch derives #idx keys and decrements remaining deadline_ms
    recordedRequests.length = 0;
    const batchRes = await nocaController.act({
      app: 'notepad',
      clientId: 'chatgpt-tunnel',
      stateId: 'st_batch_0',
      idempotency_key: 'batch-k',
      deadline_ms: 10000,
      actions: [
        { type: 'key', key: 'tab' },
        { type: 'key', key: 'enter' },
      ],
    });
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.completed, 2);
    assert.equal(recordedRequests.length, 2);
    assert.equal(recordedRequests[0].body.idempotency_key, 'batch-k#0');
    assert.equal(recordedRequests[1].body.idempotency_key, 'batch-k#1');
    assert.equal(recordedRequests[1].body.state_id, recordedRequests[0].body.state_id === 'st_batch_0' ? 'st_succ_2' : null);
    assert.ok(recordedRequests[0].body.deadline_ms <= 10000 && recordedRequests[0].body.deadline_ms >= 100);
    assert.ok(recordedRequests[1].body.deadline_ms <= recordedRequests[0].body.deadline_ms && recordedRequests[1].body.deadline_ms >= 100);

    // C. Stale stateId rejection: completed === 0 (zero blind retry, FAILED + retrySafe: true)
    recordedRequests.length = 0;
    routeHandler = ({ res }) => {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: false,
        error: { code: 'state_stale', message: 'State is stale', retryable: true },
        cleanup: { status: 'not_needed' },
      }));
    };
    const staleZeroHub = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'notepad', stateId: 'st_old', actions: [{ type: 'key', key: 'enter' }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(recordedRequests.length, 1, 'must NEVER blind-retry stale_observation');
    assert.equal(staleZeroHub.ok, false);
    assert.equal(staleZeroHub.status, 'STALE_OBSERVATION');
    assert.equal(staleZeroHub.error, 'stale_observation');
    assert.equal(staleZeroHub.data.staleObservation, true);
    assert.equal(staleZeroHub.data.nocaErrorCode, 'state_stale');
    assert.equal(staleZeroHub.data.retryable, false);
    const staleZeroRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === staleZeroHub.receiptId);
    assert.ok(staleZeroRcp);
    assert.equal(staleZeroRcp.outcome, 'FAILED');
    assert.equal(staleZeroRcp.sideEffectCommitted, 'NO');
    assert.equal(staleZeroRcp.retryPolicy, 'SAFE_TO_RETRY');

    // D. Stale stateId on step 1 after step 0 succeeded (completed > 0 -> PARTIAL_FAILURE / PARTIAL, retrySafe: false)
    recordedRequests.length = 0;
    let stepCall = 0;
    routeHandler = ({ body, res }) => {
      stepCall += 1;
      if (stepCall === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(buildSuccessTx({ stateId: body.state_id, successorStateId: 'st_mid_1' })));
        return;
      }
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: false,
        error: { code: 'visual_target_stale', message: 'UI shifted after step 0', retryable: false },
        cleanup: { status: 'not_needed' },
      }));
    };
    const stalePartialHub = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'notepad',
        stateId: 'st_start',
        actions: [{ type: 'key', key: 'tab' }, { type: 'click', x: 10, y: 10 }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(recordedRequests.length, 2, 'must NEVER blind-retry step 1 after stale_observation');
    assert.equal(stalePartialHub.ok, false);
    assert.equal(stalePartialHub.status, 'PARTIAL');
    assert.equal(stalePartialHub.data.status, 'PARTIAL_FAILURE');
    assert.equal(stalePartialHub.data.completed, 1);
    assert.equal(stalePartialHub.data.staleObservation, true);
    const stalePartialRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === stalePartialHub.receiptId);
    assert.ok(stalePartialRcp);
    assert.equal(stalePartialRcp.outcome, 'PARTIAL');
    assert.equal(stalePartialRcp.sideEffectCommitted, 'UNKNOWN');
    assert.equal(stalePartialRcp.retryPolicy, 'RECONCILE_FIRST');
    assert.equal(stalePartialRcp.needsReconciliation, true);

    // E. HTTP 503 /health/ready surfaces cleanupUnknown: true
    healthDegraded = true;
    const degradedStatus = await nocaController.getStatus();
    assert.equal(degradedStatus.ready, false);
    assert.equal(degradedStatus.cleanupUnknown, true);
    assert.equal(degradedStatus.components[0].status, 'degraded');
    healthDegraded = false;

    // F. cleanupUnknown: true on act response -> UNKNOWN + RECONCILE_FIRST receipt
    routeHandler = ({ body, res }) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(buildSuccessTx({
        stateId: body.state_id,
        successorStateId: 'st_cleanup_unk',
        cleanupStatus: 'unknown',
      })));
    };
    const cleanupUnkHub = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'notepad', stateId: 'st_cu', actions: [{ type: 'key', key: 'enter' }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(cleanupUnkHub.ok, false);
    assert.equal(cleanupUnkHub.status, 'UNKNOWN');
    assert.equal(cleanupUnkHub.data.cleanupUnknown, true);
    const cuRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === cleanupUnkHub.receiptId);
    assert.ok(cuRcp);
    assert.equal(cuRcp.outcome, 'UNKNOWN');
    assert.equal(cuRcp.sideEffectCommitted, 'UNKNOWN');
    assert.equal(cuRcp.needsReconciliation, true);
    assert.equal(cuRcp.retryPolicy, 'RECONCILE_FIRST');

    // G. Transport timeout during act -> UNKNOWN + RECONCILE_FIRST receipt (no unhandled rejection)
    routeHandler = () => {
      // Intentionally never respond so requestJson times out cleanly
    };
    const timeoutDirect = await nocaController.act({
      app: 'notepad',
      clientId: 'chatgpt-tunnel',
      stateId: 'st_to',
      timeoutMs: 250,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(timeoutDirect.ok, false);
    assert.equal(timeoutDirect.status, 'UNKNOWN');
    assert.equal(timeoutDirect.cleanupUnknown, true);
    assert.match(timeoutDirect.errorCode, /noca_request_timeout/);
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M1 Live: Firefox Ctrl+T / Ctrl+W round-trip on dynamic loopback port over CA-verified HTTPS + bearer auth', { timeout: 60000 }, async (t) => {
  const firefoxExe = findFirefoxExe();
  if (!firefoxExe || process.platform !== 'win32') {
    t.skip('Firefox desktop binary or Windows host unavailable');
    return;
  }

  const dir = makeTempDir('maple-noca-m1-live-');
  const nocaRuntimeDir = path.join(dir, 'noca-runtime');
  fs.mkdirSync(nocaRuntimeDir, { recursive: true });
  const port = await freePort();
  const nocaController = createNocaDesktopController({
    runtimeDir: nocaRuntimeDir,
    defaultPort: port,
  });

  let openedDedicatedWindow = false;
  try {
    const started = await nocaController.start({ targetPort: port });
    assert.equal(started.host, '127.0.0.1');
    assert.equal(started.port, port);
    assert.equal(started.running, true);
    assert.equal(started.ready, true);

    const caPem = fs.readFileSync(path.join(nocaRuntimeDir, 'cert.pem'));
    const token = fs.readFileSync(path.join(nocaRuntimeDir, 'token.txt'), 'utf8').trim();
    const unauth = await httpsRaw({ port, urlPath: '/health/ready', caPem });
    assert.equal(unauth.statusCode, 401);
    const authed = await httpsRaw({ port, urlPath: '/health/ready', caPem, token });
    assert.equal(authed.statusCode, 200);
    assert.equal(authed.body?.data?.ready, true);

    // Open a clean dedicated Firefox window so user's existing tabs remain untouched
    const launcher = spawn(firefoxExe, ['-new-window', 'about:blank'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    launcher.unref();
    openedDedicatedWindow = true;

    let firefoxRoot = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      focusFirefoxWindowViaWin32('about:blank');
      const wins = await nocaController.listWindows({ app: 'firefox' });
      firefoxRoot = wins.roots.find((r) => r.focused && r.capabilities.includes('visual_action'))
        || wins.roots.find((r) => r.active && r.capabilities.includes('visual_action'))
        || wins.roots.find((r) => r.capabilities.includes('visual_action'))
        || null;
      if (firefoxRoot && firefoxRoot.focused) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.ok(firefoxRoot, 'expected a visible Firefox window root');

    const shot = await nocaController.screenshot({ rootId: firefoxRoot.root_id });
    assert.ok(shot.stateId, 'expected valid screenshot stateId');

    const openTab = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      stateId: shot.stateId,
      idempotency_key: `live-ff-ctrlt-${Date.now()}`,
      actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
    });
    assert.equal(openTab.ok, true, `Ctrl+T failed: ${JSON.stringify(openTab)}`);
    assert.equal(openTab.status, 'COMPLETED');
    assert.equal(openTab.completed, 1);
    assert.equal(openTab.cleanupUnknown, false);
    assert.ok(typeof openTab.successorStateId === 'string' && openTab.successorStateId.length > 0);

    await new Promise((r) => setTimeout(r, 350));

    const closeTab = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      stateId: openTab.successorStateId,
      idempotency_key: `live-ff-ctrlw-${Date.now()}`,
      actions: [{ type: 'hotkey', keys: ['ctrl', 'w'] }],
    });
    assert.equal(closeTab.ok, true, `Ctrl+W failed: ${JSON.stringify(closeTab)}`);
    assert.equal(closeTab.status, 'COMPLETED');
    assert.equal(closeTab.completed, 1);
    assert.ok(typeof closeTab.successorStateId === 'string' && closeTab.successorStateId.length > 0);

    // Close the dedicated about:blank window cleanly so no extra window remains
    if (openedDedicatedWindow) {
      await nocaController.act({
        app: 'firefox',
        ownerApproved: true,
        stateId: closeTab.successorStateId,
        actions: [{ type: 'hotkey', keys: ['ctrl', 'w'] }],
      }).catch(() => {});
      openedDedicatedWindow = false;
    }
  } finally {
    const stopped = await nocaController.stop();
    assert.equal(stopped.stopped, true);
    const finalStatus = await nocaController.getStatus();
    assert.equal(finalStatus.running, false);
    assert.equal(finalStatus.ready, false);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
