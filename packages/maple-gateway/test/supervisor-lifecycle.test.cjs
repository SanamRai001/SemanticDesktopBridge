'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const { createRuntimeRegistry } = require('../src/runtime-registry.cjs');
const { writeAtomicProtectedFile } = require('../src/hub-tokens.cjs');
const { createUnifiedSupervisor, shutdownExitCode } = require('../scripts/unified-local-supervisor.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(intervalMs);
  }
  return predicate();
}

function readyMessage(overrides = {}) {
  return {
    type: 'maple.hub.ready',
    hubUrl: 'http://127.0.0.1:47991',
    hubPort: 47991,
    controlUrl: 'http://127.0.0.1:47993',
    controlPort: 47993,
    controlBootstrapFile: path.join(path.resolve(__dirname, '..'), 'tmp-bootstrap.token'),
    childPid: 0,
    gatewayVersion: 'test-version',
    ...overrides
  };
}

function makeFakeProcess({ autoEmitReady = null, readyDelayMs = 0, onIpc = null } = {}) {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.connected = true;
  proc.killed = false;
  proc.stderr = new EventEmitter();
  proc.send = msg => {
    if (typeof onIpc === 'function') onIpc(proc, msg);
  };
  proc.kill = sig => {
    proc.killed = true;
    if (proc.exitCode === null) {
      proc.signalCode = sig || 'SIGTERM';
      proc.exitCode = 1;
      proc.connected = false;
      setImmediate(() => proc.emit('exit', 1, proc.signalCode));
    }
  };
  if (autoEmitReady) {
    const emit = () => {
      if (proc.exitCode === null) proc.emit('message', autoEmitReady);
    };
    if (readyDelayMs > 0) setTimeout(emit, readyDelayMs);
    else setImmediate(emit);
  }
  return proc;
}

function makeHubFake({ ready = readyMessage(), readyDelayMs = 0 } = {}) {
  return makeFakeProcess({
    autoEmitReady: ready,
    readyDelayMs,
    onIpc: (p, msg) => {
      if (msg?.type === 'maple.hub.shutdown') {
        p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
        p.exitCode = 0;
        p.connected = false;
        setImmediate(() => p.emit('exit', 0, null));
      }
    }
  });
}

function killFake(proc, code = 1) {
  proc.exitCode = code;
  proc.signalCode = null;
  proc.connected = false;
  setImmediate(() => proc.emit('exit', code, null));
}

function makeSupervisor({ dir, spawnHubProcess, overrides = {} }) {
  return createUnifiedSupervisor({
    repoRoot: REPO_ROOT,
    storePath: path.join(dir, 'hub-clients.json'),
    stateDir: dir,
    hubPort: 0,
    oauthPort: 0,
    controlPort: 0,
    lifecycleControlPort: 0,
    enableUi: false,
    enableTunnel: false,
    openBrowser: false,
    onLog: () => {},
    hubReadyTimeoutMs: 300,
    recoveryBackoffBaseMs: 10,
    recoveryBackoffMaxMs: 200,
    recoveryReadyTimeoutMs: 100,
    recoveryMaxAttempts: 3,
    spawnHubProcess,
    ...overrides
  });
}

test('Stop keeps the supervisor and Control Center available; Start revives the Gateway', async () => {
  const dir = makeTempDir('lifecycle-stop-start');
  try {
    const spawnCalls = [];
    let current;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCalls.push(1);
        current = makeHubFake();
        return current;
      }
    });
    await sup.start();
    assert.equal(spawnCalls.length, 1);
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');
    const first = current;

    const stopped = await sup.stopGateway();
    assert.equal(stopped.decision, 'stopped');
    assert.notEqual(first.exitCode, null, 'manual stop must shut down the owned Hub child');
    const afterStop = sup.getLifecycleState();
    assert.equal(afterStop.gateway.state, 'STOPPED');
    assert.equal(afterStop.supervisor.state, 'RUNNING');
    assert.equal(sup.getState().lifecycle, 'RUNNING', 'supervisor must survive a Gateway stop');
    assert.equal(afterStop.nativeChild.pid, null);

    const started = await sup.startGateway();
    assert.equal(started.decision, 'started');
    assert.ok(started.transitionId);
    assert.equal(started.reauthenticationRequired, true);
    assert.equal(spawnCalls.length, 2);
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');
    assert.equal(sup.getState().lifecycle, 'RUNNING');

    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('duplicate Start returns gateway_already_running; overlapping transitions return lifecycle_transition_in_progress', async () => {
  const dir = makeTempDir('lifecycle-conflict');
  try {
    let current;
    let spawnCount = 0;
    let delayNextReady = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        current = makeHubFake({ readyDelayMs: delayNextReady });
        return current;
      }
    });
    await sup.start();

    await assert.rejects(
      () => sup.startGateway(),
      err => err.code === 'gateway_already_running'
    );

    await sup.stopGateway();
    delayNextReady = 150;
    const first = sup.startGateway();
    await assert.rejects(
      () => sup.startGateway(),
      err => err.code === 'lifecycle_transition_in_progress'
    );
    await assert.rejects(
      () => sup.stopGateway(),
      err => err.code === 'lifecycle_transition_in_progress'
    );
    const result = await first;
    assert.equal(result.decision, 'started');
    assert.equal(spawnCount, 2);
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('an expected manual stop suppresses recovery for that exit', async () => {
  const dir = makeTempDir('lifecycle-manual-stop');
  try {
    let spawnCount = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        return makeHubFake();
      }
    });
    await sup.start();
    await sup.stopGateway();
    await sleep(250);
    assert.equal(spawnCount, 1, 'manual stop must not seed crash recovery');
    assert.equal(sup.getLifecycleState().gateway.state, 'STOPPED');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('an unexpected Hub exit reuses recovery and returns the Gateway to RUNNING', async () => {
  const dir = makeTempDir('lifecycle-recovery');
  try {
    let current;
    let spawnCount = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        current = makeHubFake();
        return current;
      }
    });
    await sup.start();
    const first = current;
    killFake(first);

    assert.equal(
      await waitFor(() => spawnCount === 2 && sup.getLifecycleState().gateway.state === 'RUNNING'),
      true,
      'unexpected exit must recover to RUNNING'
    );
    assert.equal(sup.getLifecycleState().gateway.recoveryAttempts, 1);
    assert.equal(current.killed, false, 'recovery must not kill the replacement child');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery exhaustion reports Gateway FAILED while the supervisor stays available', async () => {
  const dir = makeTempDir('lifecycle-exhausted');
  try {
    let spawnCount = 0;
    let first;
    const sup = makeSupervisor({
      dir,
      overrides: { recoveryMaxAttempts: 2, recoveryReadyTimeoutMs: 60 },
      spawnHubProcess: () => {
        spawnCount += 1;
        if (spawnCount === 1) {
          first = makeHubFake();
          return first;
        }
        return makeFakeProcess({ onIpc: () => {} });
      }
    });
    await sup.start();
    killFake(first);

    assert.equal(
      await waitFor(() => sup.getLifecycleState().gateway.state === 'FAILED'),
      true,
      'exhaustion must surface FAILED'
    );
    const state = sup.getLifecycleState();
    assert.equal(state.gateway.reason, 'recovery_exhausted');
    assert.equal(state.supervisor.state, 'RUNNING');
    assert.equal(spawnCount, 3);
    await sleep(150);
    assert.equal(spawnCount, 3, 'no further respawns after exhaustion');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('a failed Start leaves the supervisor available and reports FAILED with a reason', async () => {
  const dir = makeTempDir('lifecycle-start-failure');
  try {
    let spawnCount = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        if (spawnCount === 1) return makeHubFake();
        throw new Error('spawn_denied');
      }
    });
    await sup.start();
    await sup.stopGateway();
    await assert.rejects(() => sup.startGateway(), /spawn_denied/);
    const state = sup.getLifecycleState();
    assert.equal(state.gateway.state, 'FAILED');
    assert.match(state.gateway.reason, /^start_failed:/);
    assert.equal(state.supervisor.state, 'RUNNING');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Restart performs a serialized stop and start and requires re-authentication', async () => {
  const dir = makeTempDir('lifecycle-restart');
  try {
    let spawnCount = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        return makeHubFake();
      }
    });
    await sup.start();
    const result = await sup.restartGateway();
    assert.equal(result.action, 'restart');
    assert.equal(result.decision, 'restarted');
    assert.equal(result.reauthenticationRequired, true);
    assert.equal(spawnCount, 2);
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Shutdown stops Maple completely and rejects later lifecycle transitions', async () => {
  const dir = makeTempDir('lifecycle-shutdown');
  try {
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => makeHubFake()
    });
    await sup.start();
    const result = await sup.shutdownAll();
    assert.equal(result.action, 'shutdown');
    assert.equal(result.decision, 'stopped');
    assert.equal(sup.getState().lifecycle, 'STOPPED');
    assert.equal(sup.getLifecycleState().supervisor.state, 'STOPPED');
    await assert.rejects(
      () => sup.startGateway(),
      err => err.code === 'supervisor_unavailable'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('registry PIDs are informational and are never signalled by Stop or Shutdown', async () => {
  const dir = makeTempDir('lifecycle-ownership');
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  });
  try {
    assert.equal(Number.isInteger(sentinel.pid), true);
    const registry = createRuntimeRegistry({ stateDir: dir });
    const written = registry.write({
      runId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' },
        { role: 'hub', pid: sentinel.pid, ppid: process.pid, spawnedAtMs: Date.now(), port: 47991, version: 'test-version', entry: 'hub-server.cjs', lifecycle: 'RUNNING' }
      ]
    });
    assert.equal(written.ok, true);

    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry },
      spawnHubProcess: () => makeHubFake()
    });
    await sup.start();
    await sup.stopGateway();
    await sleep(150);
    assert.equal(sentinel.exitCode, null, 'registry PID must never be signalled by Stop');
    await sup.shutdown();
    await sleep(150);
    assert.equal(sentinel.exitCode, null, 'registry PID must never be signalled by Shutdown');
  } finally {
    try { sentinel.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('a Gateway started after a manual Stop is still monitored for recovery', async () => {
  const dir = makeTempDir('lifecycle-restart-monitor');
  try {
    let current;
    let spawnCount = 0;
    const sup = makeSupervisor({
      dir,
      spawnHubProcess: () => {
        spawnCount += 1;
        current = makeHubFake();
        return current;
      }
    });
    await sup.start();
    await sup.stopGateway();
    const started = await sup.startGateway();
    assert.equal(started.decision, 'started');
    assert.equal(spawnCount, 2);

    // A UI-less supervisor must still arm recovery for the Gateway it just started.
    killFake(current);
    assert.equal(
      await waitFor(() => spawnCount === 3 && sup.getLifecycleState().gateway.state === 'RUNNING'),
      true,
      'the manually started Gateway must recover from an unexpected exit'
    );
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

/* ---------------------------------------------------------------------------------------------
 * F1: manual Stop/Restart must be coordinated with automatic recovery.
 * ------------------------------------------------------------------------------------------- */

test('Stop during recovery cancels the pending automatic respawn', async () => {
  const dir = makeTempDir('f1-stop-during-recovery');
  try {
    let spawnCount = 0;
    let first;
    const sup = makeSupervisor({
      dir,
      overrides: { recoveryBackoffBaseMs: 400, recoveryBackoffMaxMs: 400, recoveryMaxAttempts: 5 },
      spawnHubProcess: () => {
        spawnCount += 1;
        first = first || makeHubFake();
        return first;
      }
    });
    await sup.start();
    killFake(first);
    assert.equal(
      await waitFor(() => sup.getLifecycleState().gateway.state === 'RECOVERING'),
      true,
      'the unexpected exit must enter recovery'
    );

    const before = Date.now();
    const stopped = await sup.stopGateway();
    assert.equal(stopped.decision, 'already_stopped');
    assert.equal(Date.now() - before < 2000, true, 'Stop must interrupt the recovery backoff');

    await sleep(600);
    assert.equal(spawnCount, 1, 'Stop during recovery must prevent a later automatic respawn');
    assert.equal(sup.getLifecycleState().gateway.state, 'STOPPED');
    assert.equal(sup.getState().lifecycle, 'RUNNING', 'the supervisor must stay available');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Restart during recovery supersedes the old attempt without a duplicate child', async () => {
  const dir = makeTempDir('f1-restart-during-recovery');
  try {
    let spawnCount = 0;
    let current;
    const sup = makeSupervisor({
      dir,
      overrides: { recoveryBackoffBaseMs: 400, recoveryBackoffMaxMs: 400, recoveryMaxAttempts: 5 },
      spawnHubProcess: () => {
        spawnCount += 1;
        current = makeHubFake({ readyDelayMs: spawnCount === 1 ? 0 : 20 });
        return current;
      }
    });
    await sup.start();
    killFake(current);
    assert.equal(await waitFor(() => sup.getLifecycleState().gateway.state === 'RECOVERING'), true);

    const result = await sup.restartGateway();
    assert.equal(result.action, 'restart');
    assert.equal(result.decision, 'restarted');
    assert.equal(spawnCount, 2);
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');

    await sleep(600);
    assert.equal(spawnCount, 2, 'the superseded recovery must not spawn a duplicate Hub');
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');
    assert.equal(current.exitCode, null, 'the restarted Hub must stay owned and alive');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Stop while a recovery respawn is in flight terminates the uncommitted child', async () => {
  const dir = makeTempDir('f1-stop-in-flight');
  try {
    const children = [];
    const sup = makeSupervisor({
      dir,
      overrides: { recoveryBackoffBaseMs: 10, recoveryBackoffMaxMs: 20, recoveryReadyTimeoutMs: 800 },
      spawnHubProcess: () => {
        const proc = children.length === 0 ? makeHubFake() : makeHubFake({ readyDelayMs: 400 });
        children.push(proc);
        return proc;
      }
    });
    await sup.start();
    killFake(children[0]);
    assert.equal(await waitFor(() => children.length === 2), true, 'recovery must spawn a replacement');

    const stopped = await sup.stopGateway();
    assert.equal(stopped.decision, 'already_stopped');
    await sleep(50);
    assert.notEqual(children[1].exitCode, null, 'the in-flight recovery child must be terminated');
    assert.equal(sup.getLifecycleState().gateway.state, 'STOPPED');

    await sleep(600);
    assert.equal(children.length, 2, 'no duplicate spawn after the superseded attempt');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('a stale recovery attempt cannot overwrite the state of a newer Restart', async () => {
  const dir = makeTempDir('f1-stale-recovery');
  try {
    const children = [];
    let current;
    const sup = makeSupervisor({
      dir,
      overrides: { recoveryBackoffBaseMs: 10, recoveryBackoffMaxMs: 20, recoveryReadyTimeoutMs: 800 },
      spawnHubProcess: () => {
        const proc = children.length === 0
          ? makeHubFake()
          : makeHubFake({ readyDelayMs: children.length === 1 ? 300 : 10 });
        children.push(proc);
        current = proc;
        return proc;
      }
    });
    await sup.start();
    killFake(children[0]);
    assert.equal(await waitFor(() => children.length === 2), true, 'stale recovery must be in flight');

    const restarted = await sup.restartGateway();
    assert.equal(restarted.decision, 'restarted');
    assert.equal(children.length, 3, 'Restart must create exactly one new Hub');
    const restartedHub = current;

    await sleep(500); // longer than the stale child's delayed readiness
    assert.equal(current, restartedHub, 'stale recovery must not replace the newer Hub');
    assert.equal(sup.getLifecycleState().gateway.state, 'RUNNING');
    assert.equal(children.length, 3, 'stale recovery must not leave a duplicate child');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

/* ---------------------------------------------------------------------------------------------
 * F3: Shutdown outcomes must be truthful.
 * ------------------------------------------------------------------------------------------- */

test('Shutdown is confirmed only when the Hub and native child are both gone', async () => {
  const dir = makeTempDir('f3-confirmed');
  try {
    const sup = makeSupervisor({ dir, spawnHubProcess: () => makeHubFake() });
    await sup.start();
    const result = await sup.shutdownAll();
    assert.equal(result.action, 'shutdown');
    assert.equal(result.decision, 'stopped');
    assert.equal(result.outcome.hubGraceful, true);
    assert.equal(result.outcome.hubAcked, true);
    assert.equal(result.outcome.childOrphaned, false);
    assert.equal(result.outcome.graceful, true);
    assert.equal(shutdownExitCode(result.outcome), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Shutdown reports stop_unconfirmed when the Hub never acknowledges', async () => {
  const dir = makeTempDir('f3-hub-unconfirmed');
  try {
    const sup = makeSupervisor({
      dir,
      overrides: { shutdownTimeoutMs: 80 },
      // Ignores the shutdown IPC, so the supervisor must force termination.
      spawnHubProcess: () => makeFakeProcess({ autoEmitReady: readyMessage(), onIpc: () => {} })
    });
    await sup.start();
    const result = await sup.shutdownAll();
    assert.equal(result.decision, 'stop_unconfirmed');
    assert.equal(result.outcome.hubGraceful, false);
    assert.equal(result.outcome.graceful, false);
    assert.equal(shutdownExitCode(result.outcome), 2);
    assert.equal(sup.getLifecycleState().gateway.state, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Shutdown reports stop_unconfirmed when the native child is orphaned', async () => {
  const dir = makeTempDir('f3-child-orphaned');
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  });
  try {
    assert.equal(Number.isInteger(sentinel.pid), true);
    const sup = makeSupervisor({
      dir,
      overrides: { childExitWaitMs: 50 },
      spawnHubProcess: () => makeHubFake({ ready: readyMessage({ childPid: sentinel.pid }) })
    });
    await sup.start();
    const result = await sup.shutdownAll();
    assert.equal(result.outcome.childPid, sentinel.pid);
    assert.equal(result.outcome.childOrphaned, true);
    assert.equal(result.outcome.hubGraceful, true);
    assert.equal(result.decision, 'stop_unconfirmed');
    assert.equal(result.outcome.graceful, false);
    assert.equal(shutdownExitCode(result.outcome), 2);
    assert.equal(sentinel.exitCode, null, 'the orphan sentinel must never be signalled by Shutdown');
  } finally {
    try { sentinel.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

function registryComponent(registry, role) {
  const record = registry.read();
  return record ? record.components.find(c => c.role === role) : null;
}

test('Remediation A: confirmed full shutdown records terminal states without changing runId or PIDs', async () => {
  const dir = makeTempDir('remediation-a-confirmed');
  const srv = net.createServer();
  try {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const uiPort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));

    const registry = createRuntimeRegistry({ stateDir: dir });
    const spawnCalls = [];
    const spawnUiProcess = () => {
      // Bind after spawn so the supervisor's free-port preflight passes and readiness succeeds.
      setImmediate(() => {
        if (!srv.listening) srv.listen({ host: '127.0.0.1', port: uiPort }, () => {});
      });
      return makeFakeProcess();
    };
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry, enableUi: true, uiPort, uiReadyTimeoutMs: 500, spawnUiProcess },
      spawnHubProcess: () => { spawnCalls.push(1); return makeHubFake(); }
    });
    await sup.start();

    const before = registry.read();
    assert.equal(before.generation, 1);
    const beforePids = Object.fromEntries(before.components.map(c => [c.role, c.pid]));
    for (const role of ['supervisor', 'hub', 'ui']) {
      assert.equal(registryComponent(registry, role).lifecycle, 'RUNNING');
    }

    const result = await sup.shutdownAll();
    assert.equal(result.decision, 'stopped');
    assert.equal(result.outcome.graceful, true);
    assert.equal(shutdownExitCode(result.outcome), 0);

    const after = registry.read();
    assert.equal(after.runId, before.runId, 'runId must be preserved');
    assert.equal(after.generation, before.generation + 1, 'exactly one guarded terminal write');
    for (const comp of after.components) {
      assert.equal(comp.lifecycle, 'STOPPED', `${comp.role} must be STOPPED`);
      assert.equal(comp.pid, beforePids[comp.role], `${comp.role} pid must be preserved`);
    }
    assert.equal(spawnCalls.length, 1, 'no recovery respawn after intentional shutdown');
  } finally {
    if (srv.listening) await new Promise(resolve => srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: an unconfirmed Hub stays RUNNING in the registry while the supervisor is STOPPED', async () => {
  const dir = makeTempDir('remediation-a-hub-unconfirmed');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry, shutdownTimeoutMs: 80 },
      // Ignores the shutdown IPC, so the supervisor must force termination on timeout.
      spawnHubProcess: () => makeFakeProcess({ autoEmitReady: readyMessage(), onIpc: () => {} })
    });
    await sup.start();
    const before = registry.read();

    const result = await sup.shutdownAll();
    assert.equal(result.decision, 'stop_unconfirmed');
    assert.equal(result.outcome.graceful, false);
    assert.equal(shutdownExitCode(result.outcome), 2);

    const after = registry.read();
    assert.equal(after.generation, before.generation + 1);
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'STOPPED');
    assert.equal(registryComponent(registry, 'hub').lifecycle, 'RUNNING',
      'a timed-out force kill must not be recorded as a confirmed stop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: an orphaned native child keeps an unconfirmed outcome and confirms only exited children', async () => {
  const dir = makeTempDir('remediation-a-child-orphaned');
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true
  });
  try {
    assert.equal(Number.isInteger(sentinel.pid), true);
    const registry = createRuntimeRegistry({ stateDir: dir });
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry, childExitWaitMs: 50 },
      spawnHubProcess: () => makeHubFake({ ready: readyMessage({ childPid: sentinel.pid }) })
    });
    await sup.start();
    const before = registry.read();

    const result = await sup.shutdownAll();
    assert.equal(result.outcome.childOrphaned, true);
    assert.equal(result.outcome.hubGraceful, true);
    assert.equal(result.outcome.graceful, false);
    assert.equal(result.decision, 'stop_unconfirmed');

    const after = registry.read();
    assert.equal(after.generation, before.generation + 1);
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'STOPPED');
    assert.equal(registryComponent(registry, 'hub').lifecycle, 'STOPPED');
    assert.equal(sentinel.exitCode, null, 'the orphan sentinel must never be signalled by Shutdown');
  } finally {
    try { sentinel.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: a terminal registry write failure leaves the record intact and the outcome truthful', async () => {
  const dir = makeTempDir('remediation-a-write-failure');
  try {
    let writes = 0;
    const registry = createRuntimeRegistry({
      stateDir: dir,
      writeAtomic: (file, serialized) => {
        writes += 1;
        if (writes === 1) return writeAtomicProtectedFile(file, serialized);
        throw new Error('simulated_registry_write_failure');
      }
    });
    const logs = [];
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry, onLog: msg => logs.push(msg) },
      spawnHubProcess: () => makeHubFake()
    });
    await sup.start();
    const before = registry.read();
    assert.equal(before.generation, 1);

    const result = await sup.shutdownAll();
    assert.equal(result.decision, 'stopped');
    assert.equal(result.outcome.graceful, true, 'termination outcome is independent of registry bookkeeping');

    const after = registry.read();
    assert.equal(after.generation, before.generation, 'a failed write must not advance the generation');
    assert.equal(after.runId, before.runId);
    for (const comp of after.components) {
      assert.equal(comp.lifecycle, 'RUNNING', 'the original record must remain intact');
    }
    assert.match(logs.join('\n'), /terminal update skipped: write_failed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: a stale shutdown cannot overwrite a newer run record', async () => {
  const dir = makeTempDir('remediation-a-newer-run');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir, isPidDeadFn: () => true });
    const logs = [];
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry, onLog: msg => logs.push(msg) },
      spawnHubProcess: () => makeHubFake()
    });
    await sup.start();
    const before = registry.read();
    const newerRunId = 'cccccccccccccccccccccccc';
    const takeover = registry.write({
      ...before,
      runId: newerRunId,
      supervisorPid: 424242,
      components: before.components.map(c => ({ ...c, lifecycle: 'RUNNING' }))
    });
    assert.equal(takeover.ok, true);
    assert.equal(registry.read().generation, before.generation + 1);

    const result = await sup.shutdownAll();
    assert.equal(result.outcome.graceful, true);

    const after = registry.read();
    assert.equal(after.runId, newerRunId, 'the newer run must survive');
    assert.equal(after.generation, before.generation + 1, 'the stale shutdown must not write');
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'RUNNING');
    assert.match(logs.join('\n'), /terminal update skipped: stale_generation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: a Hub already exited at shutdown entry is confirmed stopped', async () => {
  const dir = makeTempDir('remediation-a-already-exited');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    let current = null;
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry },
      spawnHubProcess: () => { current = makeHubFake(); return current; }
    });
    await sup.start();
    const before = registry.read();

    // Positively establish the exit before shutdown begins (exitCode is set on a real exit).
    killFake(current, 1);
    assert.equal(current.exitCode, 1);

    const result = await sup.shutdownAll();
    assert.equal(result.outcome.hubGraceful, false);
    assert.equal(result.outcome.graceful, false);

    const after = registry.read();
    assert.equal(after.generation, before.generation + 1);
    assert.equal(registryComponent(registry, 'hub').lifecycle, 'STOPPED');
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Remediation A: a Hub-only Stop leaves supervisor running; full shutdown then records terminal state', async () => {
  const dir = makeTempDir('remediation-a-partial-stop');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const sup = makeSupervisor({
      dir,
      overrides: { runtimeRegistry: registry },
      spawnHubProcess: () => makeHubFake()
    });
    await sup.start();
    const started = registry.read();
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'RUNNING');

    await sup.stopGateway();
    const afterStop = registry.read();
    assert.equal(registryComponent(registry, 'hub').lifecycle, 'STOPPED');
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'RUNNING',
      'a Hub-only stop must not stop the supervisor');
    assert.equal(sup.getState().lifecycle, 'RUNNING');

    const result = await sup.shutdownAll();
    assert.equal(result.decision, 'stopped');

    const afterShutdown = registry.read();
    assert.equal(afterShutdown.generation, afterStop.generation + 1);
    assert.equal(registryComponent(registry, 'supervisor').lifecycle, 'STOPPED');
    assert.equal(registryComponent(registry, 'hub').lifecycle, 'STOPPED');
    assert.equal(afterShutdown.runId, started.runId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
