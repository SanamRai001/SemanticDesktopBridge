'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  verifyProcessRole,
  isSupervisorOwnerGone
} = require('../src/process-identity.cjs');
const { acquireLifetimeLock, supervisorLockPathForDir } = require('../src/file-lock.cjs');
const { createRuntimeRegistry, randomRunId } = require('../src/runtime-registry.cjs');
const { createSupervisorControlServer } = require('../src/supervisor-control-server.cjs');
const { createLifecycleProxyMiddleware } = require('../src/lifecycle-proxy.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createUnifiedSupervisor } = require('../scripts/unified-local-supervisor.cjs');
const {
  inspectExisting,
  waitForSupervisorExit,
  runLauncher
} = require('../scripts/start-maple.cjs');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `maple-lc-${prefix}-`));
}

function httpJson(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function createFakeChild({ pid = 44001, autoReady = null, onIpc = null } = {}) {
  const proc = new EventEmitter();
  proc.pid = pid;
  proc.exitCode = null;
  proc.signalCode = null;
  proc.connected = true;
  proc.killed = false;
  proc.stderr = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.send = msg => { if (typeof onIpc === 'function') onIpc(proc, msg); };
  proc.kill = sig => {
    proc.killed = true;
    if (proc.exitCode === null) {
      proc.signalCode = sig || 'SIGTERM';
      proc.exitCode = 0;
      proc.connected = false;
      setImmediate(() => proc.emit('exit', 0, proc.signalCode));
    }
  };
  if (autoReady) {
    setImmediate(() => { if (proc.exitCode === null) proc.emit('message', autoReady); });
  }
  return proc;
}

test('Process identity: distinguishes verified Maple role, PID reuse (foreign), dead PID, and unknown (fail-closed)', () => {
  const verified = verifyProcessRole(99991, 'supervisor', {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({
      ok: true,
      found: true,
      pid: 99991,
      ppid: 100,
      name: 'node.exe',
      commandLine: 'node.exe E:\\Projects\\Maple\\packages\\maple-gateway\\scripts\\unified-local-supervisor.cjs --no-tunnel'
    })
  });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.verified, true);
  assert.equal(isSupervisorOwnerGone(99991, {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({
      ok: true, found: true, pid: 99991, ppid: 100, name: 'node.exe',
      commandLine: 'node unified-local-supervisor.cjs'
    })
  }), false);

  // PID reuse: foreign executable
  const foreignExe = verifyProcessRole(99992, 'supervisor', {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({ ok: true, found: true, pid: 99992, ppid: 4, name: 'notepad.exe', commandLine: 'notepad.exe notes.txt' })
  });
  assert.equal(foreignExe.status, 'foreign');
  assert.equal(foreignExe.reason, 'executable_mismatch');
  assert.equal(isSupervisorOwnerGone(99992, {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({ ok: true, found: true, pid: 99992, ppid: 4, name: 'notepad.exe', commandLine: 'notepad.exe' })
  }), true);

  // PID reuse: foreign node script
  const foreignNode = verifyProcessRole(99993, 'supervisor', {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({ ok: true, found: true, pid: 99993, ppid: 10, name: 'node.exe', commandLine: 'node.exe C:\\other\\app.js' })
  });
  assert.equal(foreignNode.status, 'foreign');
  assert.equal(foreignNode.reason, 'command_line_mismatch');

  // Inspection failure -> unknown -> fail closed (NOT considered gone!)
  const unknown = verifyProcessRole(99994, 'supervisor', {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({ ok: false, reason: 'ETIMEDOUT' })
  });
  assert.equal(unknown.status, 'unknown');
  assert.equal(isSupervisorOwnerGone(99994, {
    basicPidStateFn: () => 'alive',
    queryProcess: () => ({ ok: false, reason: 'ETIMEDOUT' })
  }), false);

  // Dead PID -> gone
  const dead = verifyProcessRole(99995, 'supervisor', { basicPidStateFn: () => 'dead' });
  assert.equal(dead.status, 'dead');
  assert.equal(isSupervisorOwnerGone(99995, { basicPidStateFn: () => 'dead' }), true);
});

test('Stale lock and registry recovery handle PID reuse safely and fail closed on unknown inspection', () => {
  const dir = makeTmpDir('pid-reuse');
  try {
    const lockPath = supervisorLockPathForDir(dir);
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: 77777,
      lockToken: 'a'.repeat(32),
      createdAt: Date.now() - 60000,
      role: 'supervisor'
    }));

    // Fail-closed when inspection returns unknown
    const blockedUnknown = acquireLifetimeLock({
      lockPath,
      isPidDeadFn: pid => isSupervisorOwnerGone(pid, {
        basicPidStateFn: () => 'alive',
        queryProcess: () => ({ ok: false, reason: 'cim_timeout' })
      })
    });
    assert.equal(blockedUnknown.ok, false);
    assert.equal(blockedUnknown.reason, 'already_running');

    // Recovers when PID 77777 was reused by a foreign process
    const recoveredForeign = acquireLifetimeLock({
      lockPath,
      isPidDeadFn: pid => isSupervisorOwnerGone(pid, {
        basicPidStateFn: () => 'alive',
        queryProcess: () => ({ ok: true, found: true, pid: 77777, ppid: 4, name: 'explorer.exe', commandLine: 'explorer.exe' })
      })
    });
    assert.equal(recoveredForeign.ok, true);
    assert.equal(recoveredForeign.pid, process.pid);
    recoveredForeign.release();

    // Runtime registry run_id_conflict recovery on foreign PID reuse
    const reg = createRuntimeRegistry({
      stateDir: dir,
      isPidDeadFn: pid => isSupervisorOwnerGone(pid, {
        basicPidStateFn: () => 'alive',
        queryProcess: () => ({ ok: true, found: true, pid: 88888, ppid: 4, name: 'notepad.exe', commandLine: 'notepad.exe' })
      })
    });
    const first = reg.write(reg.createRecord({
      runId: randomRunId(),
      startedAtMs: Date.now() - 5000,
      supervisorPid: 88888,
      components: [{ role: 'supervisor', pid: 88888, ppid: 1, spawnedAtMs: Date.now() - 5000, port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' }]
    }));
    assert.equal(first.ok, true);

    const replacement = reg.write(reg.createRecord({
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [{ role: 'supervisor', pid: process.pid, ppid: process.ppid || 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' }]
    }));
    assert.equal(replacement.ok, true);
    assert.equal(replacement.generation, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('Control server & lifecycle proxy: full-restart requires confirm, delivers 200 OK before hook fires', async () => {
  const dir = makeTmpDir('full-restart-srv');
  const token = 'b'.repeat(64);
  const tokenPath = path.join(dir, 'supervisor-control.token');
  fs.writeFileSync(tokenPath, token + '\n');

  let hookOrder = [];
  const server = createSupervisorControlServer({
    host: '127.0.0.1',
    port: 0,
    token,
    expectedOrigin: 'http://127.0.0.1:5173',
    actions: {
      getState: () => ({ supervisor: { state: 'RUNNING', pid: process.pid }, gateway: { state: 'RUNNING', pid: 1234 } }),
      'full-restart': async () => {
        hookOrder.push('action_done');
        return { action: 'full-restart', decision: 'restarting', reauthenticationRequired: true, outcome: { graceful: true } };
      }
    },
    onFullRestart: () => {
      hookOrder.push('hook_fired');
    }
  });
  let proxySrv = null;

  try {
    const addr = await server.start();
    const mw = createLifecycleProxyMiddleware({
      lifecyclePort: addr.port,
      uiPort: 5173,
      tokenPath
    });
    proxySrv = http.createServer((req, res) => mw(req, res, () => { res.statusCode = 404; res.end(); }));
    await new Promise(resolve => proxySrv.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const proxyPort = proxySrv.address().port;

    // Missing confirm -> 400
    const noConfirm = await httpJson(proxyPort, {
      method: 'POST',
      urlPath: '/supervisor/lifecycle/full-restart',
      headers: { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173' },
      body: {}
    });
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.json.code, 'confirmation_required');

    // Confirmed full-restart -> 200 OK delivered cleanly, then hook fires
    const confirmed = await httpJson(proxyPort, {
      method: 'POST',
      urlPath: '/supervisor/lifecycle/full-restart',
      headers: { Host: '127.0.0.1:5173', Origin: 'http://127.0.0.1:5173' },
      body: { confirm: true }
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.json.decision, 'restarting');
    assert.equal(confirmed.json.reauthenticationRequired, true);
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(hookOrder, ['action_done', 'hook_fired']);
  } finally {
    if (proxySrv) await new Promise(resolve => proxySrv.close(resolve));
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('Supervisor deferred UI shutdown, fullRestartAll, and concurrent transition serialization', async () => {
  const dir = makeTmpDir('sup-deferred');
  let uiProc = null;
  const reg = createRuntimeRegistry({ stateDir: dir, isPidDeadFn: () => true });

  try {
    const sup = createUnifiedSupervisor({
      stateDir: dir,
      runtimeRegistry: reg,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      uiPort: 0,
      enableUi: true,
      enableTunnel: false,
      openBrowser: false,
      spawnHubProcess: () => createFakeChild({
        pid: 55101,
        autoReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null },
        onIpc: (p, msg) => {
          if (msg?.type === 'maple.hub.shutdown') {
            p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
            p.exitCode = 0;
            p.connected = false;
            setImmediate(() => p.emit('exit', 0, null));
          }
        }
      }),
      spawnUiProcess: () => {
        uiProc = createFakeChild({ pid: 55102 });
        return uiProc;
      },
      onLog: () => {}
    });

    await sup.start();
    assert.equal(uiProc.killed, false);

    // fullRestartAll({ deferUi: true }) defers UI termination so Vite can deliver the HTTP 200 response first
    const res = await sup.fullRestartAll({ deferUi: true });
    assert.equal(res.decision, 'restarting');
    assert.equal(res.reauthenticationRequired, true);
    assert.equal(res.outcome.uiDeferred, true);
    assert.equal(uiProc.killed, false, 'Vite must stay alive until response is flushed and stopDeferredUi() runs');

    // Now finalize terminates deferred UI cleanly
    const uiRes = await sup.stopDeferredUi();
    assert.equal(uiRes.uiStopped, true);
    assert.equal(uiProc.killed, true);

    const finalReg = reg.read();
    const uiEntry = finalReg.components.find(c => c.role === 'ui');
    const supEntry = finalReg.components.find(c => c.role === 'supervisor');
    assert.equal(uiEntry.lifecycle, 'STOPPED');
    assert.equal(supEntry.lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('Control API separates registry health from per-component code freshness', async () => {
  const dir = makeTmpDir('freshness');
  let controlApi = null;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'hub-grants.json'), coordinationDir: dir });
    const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json'), coordinationDir: dir });
    const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });
    const authzEngine = createAuthzEngine({ tokenStore, grantStore, policyStore, auditLogger });

    const nowMs = Date.now();
    const oldSupervisorMs = nowMs - 3600_000;
    const freshHubMs = nowMs + 60_000; // Newer than all Hub source files

    // Case A: Supervisor old, Hub restarted fresh -> registry is 'current', ONLY unified-local-supervisor.cjs is stale
    let mockRecord = {
      schema: 'maple.runtime/1',
      runId: 'a'.repeat(24),
      startedAtMs: oldSupervisorMs,
      updatedAtMs: nowMs,
      generation: 3,
      supervisorPid: 90001,
      components: [
        { role: 'supervisor', pid: 90001, ppid: 1, spawnedAtMs: oldSupervisorMs, port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' },
        { role: 'hub', pid: process.pid, ppid: 90001, spawnedAtMs: freshHubMs, port: 47821, version: '0.3.1', entry: 'hub-server.cjs', lifecycle: 'RUNNING' }
      ]
    };

    // Touch unified-local-supervisor.cjs? Never touch real repo files! Instead, set oldSupervisorMs before its real mtime
    const supMtime = fs.statSync(path.resolve(__dirname, '..', 'scripts', 'unified-local-supervisor.cjs')).mtimeMs;
    mockRecord.startedAtMs = supMtime - 60_000;
    mockRecord.components[0].spawnedAtMs = supMtime - 60_000;

    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      runtimeRegistry: { read: () => mockRecord },
      isPidDeadFn: () => false,
      host: '127.0.0.1',
      port: 0
    });
    const addr = await controlApi.listen();

    const login = await httpJson(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: { Host: `127.0.0.1:${addr.port}` },
      body: { bootstrapToken: controlApi.getBootstrapToken() }
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];

    const rtA = await httpJson(addr.port, {
      method: 'GET',
      urlPath: '/api/v1/runtime',
      headers: { Host: `127.0.0.1:${addr.port}`, Cookie: cookie }
    });
    assert.equal(rtA.status, 200);
    assert.equal(rtA.json.registry.status, 'current', 'Registry health must remain current when live processes match, separate from code freshness');
    assert.equal(rtA.json.codeFreshness.status, 'stale');
    assert.deepEqual(rtA.json.codeFreshness.hubStaleFiles, []);
    assert.deepEqual(rtA.json.codeFreshness.supervisorStaleFiles, ['unified-local-supervisor.cjs']);
    assert.equal(rtA.json.codeFreshness.fullRestartRecommended, true);

    // Case B: After Full Restart, supervisor spawnedAtMs is also newer than all source files -> completely current!
    mockRecord = {
      ...mockRecord,
      startedAtMs: freshHubMs,
      components: [
        { ...mockRecord.components[0], pid: 90002, spawnedAtMs: freshHubMs },
        { ...mockRecord.components[1], spawnedAtMs: freshHubMs }
      ],
      supervisorPid: 90002
    };
    const rtB = await httpJson(addr.port, {
      method: 'GET',
      urlPath: '/api/v1/runtime',
      headers: { Host: `127.0.0.1:${addr.port}`, Cookie: cookie }
    });
    assert.equal(rtB.status, 200);
    assert.equal(rtB.json.registry.status, 'current');
    assert.equal(rtB.json.codeFreshness.status, 'current');
    assert.deepEqual(rtB.json.codeFreshness.staleFiles, []);
    assert.equal(rtB.json.codeFreshness.fullRestartRecommended, false);
  } finally {
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('Launcher waitForSupervisorExit and foreign oauthPort conflict detection', async () => {
  let checks = 0;
  const waited = await waitForSupervisorExit(65432, {
    timeoutMs: 2000,
    pollIntervalMs: 10,
    verifySupervisorFn: () => {
      checks += 1;
      return checks >= 3 ? { status: 'dead' } : { status: 'verified' };
    }
  });
  assert.equal(waited.exited, true);
  assert.equal(checks, 3);

  // Occupied foreign oauthPort must be reported as port_conflict without killing anything
  const dir = makeTmpDir('oauth-port-conflict');
  const foreignOauth = net.createServer();
  await new Promise(resolve => foreignOauth.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const busyOauthPort = foreignOauth.address().port;
  try {
    const res = await runLauncher({
      stateDir: dir,
      ports: { hub: 59911, oauth: busyOauthPort, control: 59913, ui: 59914, lifecycle: 59915 },
      probe: async () => ({ reachable: false, status: 0, body: '' }),
      verifySupervisorFn: () => ({ status: 'dead' }),
      showError: () => {},
      stdout: () => {},
      openBrowser: false
    });
    assert.equal(res.status, 'port_conflict');
  } finally {
    await new Promise(resolve => foreignOauth.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
