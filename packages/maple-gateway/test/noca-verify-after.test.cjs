'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');

const { parseToolReply, createAgentLoop } = require('../src/agent-loop.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { TASK_STATES, createTaskEngine } = require('../src/task-engine.cjs');
const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { createNocaDesktopController } = require('../src/adapters/noca-desktop-bridge.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');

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

async function generateTlsMaterial(runtimeDir) {
  const probe = createNocaDesktopController({ runtimeDir, defaultPort: 65492 });
  await probe.getStatus();
  return {
    certPem: fs.readFileSync(path.join(runtimeDir, 'cert.pem')),
    keyPem: fs.readFileSync(path.join(runtimeDir, 'key.pem')),
    token: fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim(),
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

function findEdgeExe() {
  const candidates = [
    process.env.MAPLE_NOCA_BROWSER_EXE,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function focusWindowViaWin32(processName, preferTitleNeedle) {
  if (process.platform !== 'win32') return false;
  const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class MapleWinFocusVerify {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
}
"@
$procs = Get-Process -Name ${processName} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }
$target = $procs | Where-Object { $_.MainWindowTitle -like "*${preferTitleNeedle}*" } | Select-Object -First 1
if (-not $target) { $target = $procs | Select-Object -First 1 }
if (-not $target) { exit 1 }
$hwnd = $target.MainWindowHandle
$fg = [MapleWinFocusVerify]::GetForegroundWindow()
$fgPid = 0
$fgThread = [MapleWinFocusVerify]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$curThread = [MapleWinFocusVerify]::GetCurrentThreadId()
if ([MapleWinFocusVerify]::IsIconic($hwnd)) {
  [MapleWinFocusVerify]::ShowWindow($hwnd, 9) | Out-Null
}
if ($fgThread -ne 0 -and $fgThread -ne $curThread) {
  [MapleWinFocusVerify]::AttachThreadInput($curThread, $fgThread, $true) | Out-Null
  [MapleWinFocusVerify]::SetForegroundWindow($hwnd) | Out-Null
  [MapleWinFocusVerify]::AttachThreadInput($curThread, $fgThread, $false) | Out-Null
} else {
  [MapleWinFocusVerify]::SetForegroundWindow($hwnd) | Out-Null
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

function focusFirefoxWindowViaWin32(preferTitleNeedle = 'about:blank') {
  return focusWindowViaWin32('firefox', preferTitleNeedle);
}

function makeToolReply(payload, isError = false) {
  return {
    jsonrpc: '2.0',
    id: 'r1',
    result: {
      isError,
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    },
  };
}

test('M3: agent-loop parseToolReply classification and uncertainty/verification receipt handling', async () => {
  // 1. Direct parseToolReply assertions
  const completed = parseToolReply(makeToolReply({ ok: true, status: 'COMPLETED', data: { cleanupUnknown: false } }));
  assert.equal(completed.category, 'SUCCEEDED');
  assert.equal(completed.status, 'COMPLETED');

  const verified = parseToolReply(makeToolReply({ ok: true, status: 'VERIFIED', data: {} }));
  assert.equal(verified.category, 'SUCCEEDED');
  assert.equal(verified.status, 'VERIFIED');

  const partial = parseToolReply(makeToolReply({ ok: false, status: 'PARTIAL', error: 'partial' }, true));
  assert.equal(partial.category, 'UNCERTAIN');
  assert.equal(partial.status, 'UNKNOWN');

  const partialFailure = parseToolReply(makeToolReply({ ok: false, status: 'PARTIAL_FAILURE', error: 'partial' }, true));
  assert.equal(partialFailure.category, 'UNCERTAIN');
  assert.equal(partialFailure.status, 'UNKNOWN');

  const topCleanupUnknown = parseToolReply(makeToolReply({ ok: true, status: 'COMPLETED', cleanupUnknown: true }));
  assert.equal(topCleanupUnknown.category, 'UNCERTAIN');
  assert.equal(topCleanupUnknown.status, 'UNKNOWN');

  const nestedCleanupUnknown = parseToolReply(makeToolReply({
    ok: false,
    status: 'FAILED',
    data: { cleanupUnknown: true },
  }, true));
  assert.equal(nestedCleanupUnknown.category, 'UNCERTAIN');
  assert.equal(nestedCleanupUnknown.status, 'UNKNOWN');

  const stale = parseToolReply(makeToolReply({ ok: false, status: 'STALE_OBSERVATION', error: 'stale_observation' }, true));
  assert.equal(stale.category, 'FAILED');
  assert.equal(stale.status, 'STALE_OBSERVATION');

  const verFailed = parseToolReply(makeToolReply({
    ok: false,
    status: 'VERIFICATION_FAILED',
    error: 'post_action_verification_failed',
  }, true));
  assert.equal(verFailed.category, 'FAILED');
  assert.equal(verFailed.status, 'VERIFICATION_FAILED');

  // 2. agent-loop execution with Rank 3 tool returning cleanupUnknown: true -> UNKNOWN without blind retry
  const dir = makeTempDir('maple-noca-m3-loop-');
  try {
    const taskStore = createTaskStore({ coordinationDir: dir });
    const taskEngine = createTaskEngine({ taskStore });
    const receiptStore = createReceiptStore({ coordinationDir: dir });
    const ownerCtx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

    const { task } = taskEngine.createTask({ goal: 'Invoke desktop button once via NOCA' }, ownerCtx);
    let providerCalls = 0;
    const providerRouter = {
      executeCompletion: async () => {
        providerCalls += 1;
        return {
          ok: true,
          providerId: 'prv_mock',
          providerKind: 'ollama',
          model: 'mock',
          assistantText: JSON.stringify({
            schema: 'maple.agent.plan/1',
            intentSummary: 'Invoke desktop control once',
            needsInput: false,
            completionCriteria: ['Action completes'],
            steps: [
              {
                stepId: 's1',
                title: 'Invoke desktop control',
                tool: 'maple_desktop',
                args: { action: 'invoke', elementRef: 'a'.repeat(32) },
                expectedOutcome: 'Control invoked cleanly',
              },
            ],
          }),
        };
      },
    };

    let toolDispatches = 0;
    const agentLoop = createAgentLoop({
      taskEngine,
      providerRouter,
      receiptStore,
      dispatchAgentTool: async ({ method }) => {
        if (method === 'tools/list') {
          return {
            jsonrpc: '2.0',
            id: 'list',
            result: { tools: [{ name: 'maple_desktop', description: 'Desktop control', inputSchema: { type: 'object' } }] },
          };
        }
        toolDispatches += 1;
        return makeToolReply({
          ok: false,
          status: 'COMPLETED',
          data: {
            cleanupUnknown: true,
            verification: { requested: true, verified: false, summary: 'cleanup_unknown' },
          },
        }, true);
      },
    });

    const settled = await agentLoop.enqueue(task.taskId, ownerCtx);
    assert.equal(settled.status, TASK_STATES.UNKNOWN);
    assert.equal(toolDispatches, 1, 'must NEVER retry uncertain Rank 3 cleanupUnknown step');
    assert.equal(providerCalls, 1);

    const receipts = receiptStore.listReceipts({ taskId: task.taskId });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].outcome, 'UNKNOWN');
    assert.equal(receipts[0].sideEffectCommitted, 'UNKNOWN');
    assert.equal(receipts[0].needsReconciliation, true);
    assert.equal(receipts[0].retryPolicy, 'RECONCILE_FIRST');
    assert.equal(receipts[0].postcondition.verified, false);
    agentLoop.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M3 Controlled: verifyAfter: true passes on real change, fails closed on no-op, and fails closed on pre/post observation error', async () => {
  const dir = makeTempDir('maple-noca-m3-ctrl-');
  const coordDir = path.join(dir, 'coord');
  const nocaRuntimeDir = path.join(dir, 'noca-runtime');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(nocaRuntimeDir, { recursive: true });

  const { certPem, keyPem, token } = await generateTlsMaterial(nocaRuntimeDir);

  let scenario = 'change'; // 'change' | 'noop' | 'pre_fail' | 'post_fail' | 'visual_root_only'
  let shotCounter = 0;
  let actCalls = 0;

  const mockServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: 'unauthorized' } }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { ready: true, cleanup_unknown: false, components: [] } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/accessibility/windows') {
        if (scenario === 'pre_fail' && shotCounter === 0) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'windows_unavailable' } }));
          return;
        }
        const isPost = shotCounter >= 1;
        const title = (scenario === 'change' && isPost) ? 'New Tab — Mozilla Firefox' : 'Mozilla Firefox';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            roots: [
              {
                root_id: 'root_ff_1',
                owner: 'firefox.exe',
                app_name: 'firefox',
                title,
                focused: true,
                active: true,
                capabilities: ['visual_observe', 'visual_action'],
              },
            ],
          },
        }));
        return;
      }
      if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
        shotCounter += 1;
        if (scenario === 'post_fail' && shotCounter >= 2) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'capture_failed' } }));
          return;
        }
        const stateId = shotCounter === 1 ? 'st_pre_shot' : 'st_post_shot';
        const sha = (scenario === 'change' && shotCounter >= 2) ? 'sha_changed_bbb' : 'sha_same_aaa';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            state: {
              header: { state_id: stateId },
              image: { media_type: 'image/png', sha256: sha },
              geometry: { image_width_px: 1280, image_height_px: 720 },
            },
          },
        }));
        return;
      }
      if (req.method === 'POST' && req.url === '/accessibility/snapshot') {
        if (scenario === 'visual_root_only') {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'root_not_found', message: 'Visual root has no semantic tree' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            state: {
              header: { state_id: shotCounter === 1 ? 'st_sem_pre' : 'st_sem_post' },
              outline: [{ ref: '@e1', role: 'button', name: 'New Tab' }],
            },
          },
        }));
        return;
      }
      if (req.method === 'POST' && (req.url === '/keyboard/hotkey' || req.url === '/keyboard/keyPress')) {
        actCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          data: {
            transaction_id: 'tx_verify_1',
            base_state_id: 'st_pre_shot',
            final_successor_state_id: 'st_action_succ',
            results: [
              {
                index: 0,
                action: req.url,
                admitted: true,
                grounded: true,
                dispatched: true,
                execution: { status: 'dispatched' },
                verification: { status: 'not_requested' },
                cleanup: { status: 'not_needed' },
                successor_state_id: 'st_action_succ',
              },
            ],
          },
        }));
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
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['firefox'], ttlMs: 5 * 60 * 1000 });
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

    // 1. Observable change -> ok: true, VERIFIED, successorStateId preserved, afterStateId holds post-check ID
    scenario = 'change';
    shotCounter = 0;
    actCalls = 0;
    const verifiedRes = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'firefox', verifyAfter: true, actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(verifiedRes.ok, true);
    assert.equal(verifiedRes.status, 'VERIFIED');
    assert.equal(verifiedRes.data.successorStateId, 'st_action_succ');
    assert.equal(verifiedRes.data.verification.requested, true);
    assert.equal(verifiedRes.data.verification.verified, true);
    assert.equal(verifiedRes.data.verification.changed, true);
    assert.equal(verifiedRes.data.verification.titleChanged, true);
    assert.equal(verifiedRes.data.verification.screenshotChanged, true);
    assert.equal(verifiedRes.data.verification.afterStateId, 'st_post_shot');
    const verifiedRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === verifiedRes.receiptId);
    assert.equal(verifiedRcp.outcome, 'OBSERVED_EXPECTED');
    assert.equal(verifiedRcp.postcondition.verified, true);

    // 2. No observable change -> ok: false, VERIFICATION_FAILED, OBSERVED_DIFFERENT receipt
    scenario = 'noop';
    shotCounter = 0;
    actCalls = 0;
    const noopRes = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'firefox', verifyAfter: true, actions: [{ type: 'key', key: 'shift' }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(noopRes.ok, false);
    assert.equal(noopRes.status, 'VERIFICATION_FAILED');
    assert.equal(noopRes.error, 'post_action_verification_failed');
    assert.equal(noopRes.data.successorStateId, 'st_action_succ');
    assert.equal(noopRes.data.verification.verified, false);
    assert.equal(noopRes.data.verification.changed, false);
    assert.equal(noopRes.data.verification.afterStateId, 'st_post_shot');
    const noopRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === noopRes.receiptId);
    assert.equal(noopRcp.outcome, 'OBSERVED_DIFFERENT');
    assert.equal(noopRcp.postcondition.verified, false);

    // 3. Pre-action observation failure -> fails closed before dispatching any action
    scenario = 'pre_fail';
    shotCounter = 0;
    actCalls = 0;
    const preFailRes = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyAfter: true,
      actions: [{ type: 'key', key: 'shift' }],
    });
    assert.equal(actCalls, 0, 'pre-observation failure must abort before dispatching action');
    assert.equal(preFailRes.ok, false);
    assert.equal(preFailRes.status, 'VERIFICATION_FAILED');
    assert.equal(preFailRes.errorCode, 'post_action_observation_failed');
    assert.equal(preFailRes.verification.verified, false);

    // 4. Post-action observation failure -> fails closed with VERIFICATION_FAILED
    scenario = 'post_fail';
    shotCounter = 0;
    actCalls = 0;
    const postFailRes = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyAfter: true,
      actions: [{ type: 'key', key: 'shift' }],
    });
    assert.equal(actCalls, 1);
    assert.equal(postFailRes.ok, false);
    assert.equal(postFailRes.status, 'VERIFICATION_FAILED');
    assert.equal(postFailRes.errorCode, 'post_action_observation_failed');
    assert.equal(postFailRes.successorStateId, 'st_action_succ');
    assert.equal(postFailRes.verification.verified, false);

    // 5. Visual-only rootId with verifyAfter: true succeeds even if semantic snapshot rejects visual rootId
    scenario = 'visual_root_only';
    shotCounter = 0;
    actCalls = 0;
    const visualRootRes = await nocaController.act({
      app: 'firefox',
      rootId: 'root_ff_1',
      ownerApproved: true,
      verifyAfter: true,
      actions: [{ type: 'key', key: 'shift' }],
    });
    assert.equal(actCalls, 1);
    assert.equal(visualRootRes.ok, false);
    assert.equal(visualRootRes.status, 'VERIFICATION_FAILED');
    assert.equal(visualRootRes.errorCode, 'post_action_verification_failed');
    assert.equal(visualRootRes.verification.afterStateId, 'st_post_shot');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M3 Live: verifyAfter: true succeeds on real Firefox Ctrl+T and fails explicitly on no-op Shift press', { timeout: 60000 }, async (t) => {
  const firefoxExe = findFirefoxExe();
  const edgeExe = findEdgeExe();
  if (!firefoxExe || !edgeExe || process.platform !== 'win32') {
    t.skip('Firefox/Edge desktop binaries or Windows host unavailable');
    return;
  }

  const dir = makeTempDir('maple-noca-m3-live-');
  const coordDir = path.join(dir, 'coord');
  const nocaRuntimeDir = path.join(dir, 'noca-runtime');
  const edgeProfDir = path.join(dir, 'edge-static-profile');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(nocaRuntimeDir, { recursive: true });

  const freefallController = createFreefallController();
  freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['firefox', 'msedge'], ttlMs: 5 * 60 * 1000 });

  const port = await freePort();
  const nocaController = createNocaDesktopController({
    runtimeDir: nocaRuntimeDir,
    defaultPort: port,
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

  let openedDedicatedFirefox = false;
  let edgePid = null;
  let edgeProc = null;
  try {
    const started = await nocaController.start({ targetPort: port });
    assert.equal(started.ready, true);

    // 1. Static unmodified Edge kiosk window (no rounded-corner/taskbar bleed) + 'shift' press -> VERIFICATION_FAILED
    edgeProc = spawn(edgeExe, [
      `--user-data-dir=${edgeProfDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--kiosk',
      'data:text/html,<title>MapleStaticVerify</title><body style="margin:0;background:#ffffff">Static</body>',
      '--edge-kiosk-type=fullscreen',
    ], { stdio: 'ignore', windowsHide: false });
    edgePid = edgeProc.pid;

    let edgeRoot = null;
    const edgeDeadline = Date.now() + 15000;
    while (Date.now() < edgeDeadline) {
      focusWindowViaWin32('msedge', 'MapleStaticVerify');
      const wins = await nocaController.listWindows({ app: 'msedge' });
      edgeRoot = wins.roots.find((r) => (r.title || '').includes('MapleStaticVerify') && r.focused && r.capabilities.includes('visual_action'))
        || null;
      if (edgeRoot) break;
      await new Promise((r) => setTimeout(r, 350));
    }
    assert.ok(edgeRoot, 'expected a visible focused MapleStaticVerify Edge window');
    if (edgeRoot.pid) edgePid = edgeRoot.pid;

    // Confirm two consecutive screenshots of the static window match before testing no-op verifyAfter
    for (let i = 0; i < 6; i += 1) {
      const s1 = await nocaController.screenshot({ rootId: edgeRoot.root_id });
      await new Promise((r) => setTimeout(r, 250));
      const s2 = await nocaController.screenshot({ rootId: edgeRoot.root_id });
      if (s1.sha256 && s1.sha256 === s2.sha256) break;
    }

    const noopLive = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'msedge',
        rootId: edgeRoot.root_id,
        verifyAfter: true,
        actions: [{ type: 'key', key: 'shift' }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(noopLive.ok, false, `expected Shift no-op to fail verifyAfter: ${JSON.stringify(noopLive)}`);
    assert.equal(noopLive.status, 'VERIFICATION_FAILED');
    assert.equal(noopLive.error, 'post_action_verification_failed');
    assert.equal(noopLive.data.verification.requested, true);
    assert.equal(noopLive.data.verification.verified, false);
    assert.equal(noopLive.data.verification.changed, false);
    const noopLiveRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === noopLive.receiptId);
    assert.ok(noopLiveRcp);
    assert.equal(noopLiveRcp.outcome, 'OBSERVED_DIFFERENT');
    assert.equal(noopLiveRcp.postcondition.verified, false);

    // Close the static Edge test window cleanly before Firefox test
    await nocaController.act({
      app: 'msedge',
      ownerApproved: true,
      actions: [{ type: 'hotkey', keys: ['alt', 'f4'] }],
    }).catch(() => {});
    if (edgePid) {
      spawnSync('taskkill.exe', ['/PID', String(edgePid), '/T', '/F'], { windowsHide: true });
      edgePid = null;
    }

    // 2. Real UI change ('ctrl+t') on dedicated Firefox window with verifyAfter: true -> VERIFIED
    const launcher = spawn(firefoxExe, ['-new-window', 'about:blank'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    launcher.unref();
    openedDedicatedFirefox = true;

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
    assert.ok(firefoxRoot, 'expected a visible focused Firefox window');

    focusFirefoxWindowViaWin32('about:blank');
    const changedLive = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'firefox',
        verifyAfter: true,
        actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(changedLive.ok, true, `expected Ctrl+T verifyAfter to pass: ${JSON.stringify(changedLive)}`);
    assert.equal(changedLive.status, 'VERIFIED');
    assert.equal(changedLive.data.verification.requested, true);
    assert.equal(changedLive.data.verification.verified, true);
    assert.equal(changedLive.data.verification.changed, true);
    assert.ok(typeof changedLive.data.successorStateId === 'string' && changedLive.data.successorStateId.length > 0);
    assert.ok(typeof changedLive.data.verification.afterStateId === 'string' && changedLive.data.verification.afterStateId.length > 0);
    assert.notEqual(changedLive.data.verification.afterStateId, changedLive.data.successorStateId);
    const changedLiveRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === changedLive.receiptId);
    assert.ok(changedLiveRcp);
    assert.equal(changedLiveRcp.outcome, 'OBSERVED_EXPECTED');
    assert.equal(changedLiveRcp.postcondition.verified, true);

    // Clean up opened tab + dedicated about:blank window
    await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      actions: [{ type: 'hotkey', keys: ['ctrl', 'w'] }],
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 250));
    if (openedDedicatedFirefox) {
      await nocaController.act({
        app: 'firefox',
        ownerApproved: true,
        actions: [{ type: 'hotkey', keys: ['ctrl', 'w'] }],
      }).catch(() => {});
      openedDedicatedFirefox = false;
    }
  } finally {
    if (edgePid) {
      spawnSync('taskkill.exe', ['/PID', String(edgePid), '/T', '/F'], { windowsHide: true });
    }
    try { edgeProc?.kill(); } catch {}
    const stopped = await nocaController.stop();
    assert.equal(stopped.stopped, true);
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 150 });
    } catch {}
  }
});
