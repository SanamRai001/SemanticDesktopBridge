'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const {
  createRuntimeRegistry,
  randomRunId,
  assertNoForbiddenFields,
  FORBIDDEN_FIELD_RE
} = require('../src/runtime-registry.cjs');
const { createUnifiedSupervisor } = require('../scripts/unified-local-supervisor.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(intervalMs);
  }
  return predicate();
}

function makeHubReadyMessage(overrides = {}) {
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

// Fake child process mirroring the harness used by unified-local-startup.test.cjs.
function makeFakeProcess({ autoEmitReady = null, onIpc = null } = {}) {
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
    setImmediate(() => {
      if (proc.exitCode === null) proc.emit('message', autoEmitReady);
    });
  }
  return proc;
}

function makeHubFake({ ready = makeHubReadyMessage(), onShutdownAck = true } = {}) {
  return makeFakeProcess({
    autoEmitReady: ready,
    onIpc: (p, msg) => {
      if (msg?.type === 'maple.hub.shutdown' && onShutdownAck) {
        p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
        p.exitCode = 0;
        p.connected = false;
        setImmediate(() => p.emit('exit', 0, null));
      }
    }
  });
}

// Deterministically terminate a fake child the way a real exit would look.
// Sets exitCode before emitting, so leak assertions can observe termination.
function killFake(proc, code = 1) {
  proc.exitCode = code;
  proc.signalCode = null;
  proc.connected = false;
  setImmediate(() => proc.emit('exit', code, null));
}

function hubOnlySupervisor({ dir, registry, spawnHubProcess, recoveryOverrides = {}, startOverrides = {} }) {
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
    runtimeRegistry: registry,
    recoveryMaxAttempts: 3,
    recoveryBackoffBaseMs: 10,
    recoveryBackoffMaxMs: 500,
    recoveryReadyTimeoutMs: 300,
    hubReadyTimeoutMs: 300,
    ...recoveryOverrides,
    spawnHubProcess,
    ...startOverrides
  });
}

// ---------------------------------------------------------------------------
// Runtime Registry unit tests
// ---------------------------------------------------------------------------

test('runtime registry: creates a valid record with schema, run id, generation and component fields', () => {
  const dir = makeSafeDir('rr-base');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const record = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' },
        { role: 'hub', pid: 4242, ppid: process.pid, spawnedAtMs: Date.now(), port: 47821, version: 'test-version', entry: 'hub-server.cjs', lifecycle: 'RUNNING' }
      ]
    };
    const res = registry.write(record);
    assert.equal(res.ok, true);
    assert.equal(res.generation, 1);
    const readBack = registry.read();
    assert.ok(readBack);
    assert.equal(readBack.schema, 'maple.runtime/1');
    assert.match(readBack.runId, /^[0-9a-f]{16,64}$/);
    assert.equal(readBack.generation, 1);
    assert.equal(readBack.supervisorPid, process.pid);
    const hub = readBack.components.find(c => c.role === 'hub');
    assert.ok(hub);
    assert.equal(hub.pid, 4242);
    assert.equal(hub.ppid, process.pid);
    assert.equal(hub.port, 47821);
    assert.equal(hub.version, 'test-version');
    assert.equal(hub.lifecycle, 'RUNNING');
    // The serialized file must not contain secret-ish field names anywhere.
    const raw = fs.readFileSync(registry.file, 'utf8');
    assertNoForbiddenFields(JSON.parse(raw));
    assert.doesNotThrow(() => assertNoForbiddenFields(readBack));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: refuses takeover while the previous supervisor is alive', () => {
  const dir = makeSafeDir('rr-live-owner');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir, isPidDeadFn: () => false });
    const previous = registry.createRecord({
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [{
        role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(),
        port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING'
      }]
    });
    assert.equal(registry.write(previous).ok, true);
    const contender = { ...previous, runId: randomRunId(), startedAtMs: Date.now() };
    const result = registry.write(contender);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'run_id_conflict');
    assert.equal(registry.read().runId, previous.runId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: permits takeover after the previous supervisor is confirmed dead', () => {
  const dir = makeSafeDir('rr-dead-owner');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir, isPidDeadFn: () => true });
    const previous = registry.createRecord({
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: 987654321,
      components: [{
        role: 'supervisor', pid: 987654321, ppid: 0, spawnedAtMs: Date.now(),
        port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'STOPPED'
      }]
    });
    assert.equal(registry.write(previous).ok, true);
    const next = registry.createRecord({
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [{
        role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(),
        port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING'
      }]
    });
    const result = registry.write(next);
    assert.equal(result.ok, true);
    assert.equal(result.generation, 2);
    assert.equal(registry.read().runId, next.runId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
test('runtime registry: atomic writes go through a temp file then rename; leftovers are invisible', () => {
  const dir = makeSafeDir('rr-atomic');
  try {
    const file = path.join(dir, 'runtime-current.json');
    const ops = [];
    const writeAtomic = (target, content) => {
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      ops.push({ kind: 'write', target: tmp });
      fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
      ops.push({ kind: 'rename', from: tmp, to: target });
      fs.renameSync(tmp, target);
    };
    const registry = createRuntimeRegistry({ stateDir: dir, file, writeAtomic });
    const record = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' }
      ]
    };
    assert.equal(registry.write(record).ok, true);
    assert.ok(ops.length >= 2);
    const lastWrite = [...ops].reverse().find(o => o.kind === 'write');
    const lastRename = [...ops].reverse().find(o => o.kind === 'rename');
    assert.notEqual(lastWrite.target, file);
    assert.equal(lastRename.to, file);
    // Leftover temp file must not corrupt reads (reader only reads the final path).
    fs.writeFileSync(`${file}.999.tmp`, 'garbage-not-json', { flag: 'wx' });
    assert.ok(registry.read());
    assert.equal(registry.read().generation, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: malformed, missing, wrong-schema, oversized and forbidden-field files read as null', () => {
  const dir = makeSafeDir('rr-malformed');
  try {
    const file = path.join(dir, 'runtime-current.json');
    const registry = createRuntimeRegistry({ stateDir: dir, file });
    assert.equal(registry.read(), null, 'missing registry -> null');

    fs.writeFileSync(file, '{ not json', 'utf8');
    assert.equal(registry.read(), null, 'garbage -> null');

    fs.writeFileSync(file, JSON.stringify({ schema: 'other' }), 'utf8');
    assert.equal(registry.read(), null, 'wrong schema -> null');

    fs.writeFileSync(file, 'x'.repeat(70000), 'utf8');
    assert.equal(registry.read(), null, 'oversized -> null');

    fs.rmSync(file);
    const record = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'hub', pid: 4242, ppid: process.pid, spawnedAtMs: Date.now(), port: 47821, version: null, entry: 'hub-server.cjs', lifecycle: 'RUNNING', token: 'should-never-exist' }
      ]
    };
    const res = registry.write(record);
    assert.equal(res.ok, false);
    assert.match(res.reason, /forbidden_field/);
    assert.equal(registry.read(), null, 'forbidden field file -> null');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: stale writers are rejected and never overwrite newer state', () => {
  const dir = makeSafeDir('rr-stale');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const base = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid
    };
    const comps = [
      { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' }
    ];
    const first = registry.write({ ...base, components: comps });
    assert.equal(first.ok, true);
    assert.equal(first.generation, 1);

    const second = registry.update(cur => ({
      ...cur,
      components: cur.components.map(c => c.role === 'supervisor' ? { ...c, lifecycle: 'STOPPED' } : c)
    }), 1);
    assert.equal(second.ok, true);
    assert.equal(second.generation, 2);

    // A stale writer with the old expected generation must be rejected.
    const stale = registry.update(cur => ({
      ...cur,
      components: cur.components.map(c => c.role === 'supervisor' ? { ...c, lifecycle: 'DEGRADED' } : c)
    }), 1);
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, 'stale_generation');
    assert.equal(registry.read().generation, 2, 'newer state preserved');
    assert.equal(registry.read().components[0].lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: forbidden field matcher covers token/secret/args/env classes', () => {
  for (const key of ['token', 'secrets', 'password', 'apiKey', 'credential', 'commandLine', 'argv', 'env', 'authorization', 'sessionId', 'privateKey']) {
    assert.equal(FORBIDDEN_FIELD_RE.test(key), true, `expected ${key} to be forbidden`);
    const record = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'hub', pid: 1, ppid: 1, spawnedAtMs: Date.now(), port: null, version: null, entry: 'hub-server.cjs', lifecycle: 'RUNNING', [key]: 'x' }
      ]
    };
    assert.throws(() => assertNoForbiddenFields(record), /forbidden_field/);
  }
});

// ---------------------------------------------------------------------------
// Supervisor-owned recovery tests (process fakes only)
// ---------------------------------------------------------------------------

test('recovery: hub unexpected exit triggers exactly one restart with identical startup arguments and registry transition', async () => {
  const dir = makeSafeDir('rr-hub-restart');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const spawnCalls = [];
    let currentProc;
    const spawnHubProcess = ({ hubArgs }) => {
      spawnCalls.push(hubArgs.slice());
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({ dir, registry, spawnHubProcess });
    await sup.start();
    assert.equal(spawnCalls.length, 1);
    assert.equal(sup.getState().recovery.hub.lifecycle, 'RUNNING');
    assert.equal(sup.getState().registry.components.find(c => c.role === 'hub').lifecycle, 'RUNNING');
    assert.equal(sup.getState().registry.components.find(c => c.role === 'hub').version, 'test-version');

    currentProc = killFake(currentProc);

    assert.equal(
      await waitFor(() => spawnCalls.length === 2 && sup.getState().recovery.hub.lifecycle === 'RUNNING'),
      true,
      'hub must be respawned once and reach RUNNING'
    );
    assert.deepEqual(spawnCalls[1], spawnCalls[0], 'restart must reuse identical startup arguments');
    assert.equal(sup.getState().hubRunning, true);
    assert.equal(currentProc.killed, false, 'recovery must not kill the new child handle');
    assert.equal(sup.getState().recovery.hub.attempts, 1, 'crash history retained after success (stability window)');
    assert.equal(sup.getState().recovery.hub.lifecycle, 'RUNNING');
    assert.equal(sup.getState().registry.components.find(c => c.role === 'hub').lifecycle, 'RUNNING');

    const res = await sup.shutdown();
    assert.equal(res.hubGraceful, true);
    assert.equal(res.hubAcked, true);
    assert.equal(sup.getState().lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: UI unexpected exit triggers exactly one restart', async () => {
  const dir = makeSafeDir('rr-ui-restart');
  const srv = net.createServer();
  try {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const uiPort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const registry = createRuntimeRegistry({ stateDir: dir });
    const uiCalls = [];
    let uiProc;
    const spawnHubProcess = () => makeHubFake();
    const spawnUiProcess = args => {
      uiCalls.push({ uiPort: args.uiPort, controlPort: args.controlPort });
      // Bind the UI port right after spawn (not before) so the supervisor's
      // preflight free-port check passes, while the readiness probe sees it open.
      setImmediate(() => {
        if (!srv.listening) {
          srv.listen({ host: '127.0.0.1', port: args.uiPort }, () => {});
        }
      });
      uiProc = makeFakeProcess();
      return uiProc;
    };
    const sup = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath: path.join(dir, 'hub-clients.json'),
      stateDir: dir,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      lifecycleControlPort: 0,
      uiPort,
      enableUi: true,
      enableTunnel: false,
      openBrowser: false,
      onLog: () => {},
      runtimeRegistry: registry,
      recoveryMaxAttempts: 3,
      recoveryBackoffBaseMs: 10,
      recoveryReadyTimeoutMs: 500,
      hubReadyTimeoutMs: 300,
      uiReadyTimeoutMs: 500,
      spawnHubProcess,
      spawnUiProcess
    });
    await sup.start();
    assert.equal(uiCalls.length, 1);
    assert.equal(sup.getState().recovery.ui.lifecycle, 'RUNNING');

    uiProc = killFake(uiProc);

    assert.equal(
      await waitFor(() => uiCalls.length === 2 && sup.getState().recovery.ui.lifecycle === 'RUNNING'),
      true,
      'UI must be respawned once and reach RUNNING'
    );
    assert.equal(uiCalls[1].uiPort, uiCalls[0].uiPort, 'restart reuses the same UI port');
    assert.equal(uiCalls[1].controlPort, uiCalls[0].controlPort);
    assert.equal(sup.getState().uiRunning, true);
    assert.equal(sup.getState().recovery.ui.lifecycle, 'RUNNING');

    await sup.shutdown();
  } finally {
    if (srv.listening) await new Promise(resolve => srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: intentional shutdown never triggers a restart', async () => {
  const dir = makeSafeDir('rr-intentional');
  try {
    const spawnCalls = [];
    let currentProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({ dir, registry: null, spawnHubProcess });
    await sup.start();
    assert.equal(spawnCalls.length, 1);
    await sup.shutdown();
    await sleep(150);
    assert.equal(spawnCalls.length, 1, 'no restart after intentional shutdown');
    assert.equal(sup.getState().lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: concurrent exit events trigger only one recovery', async () => {
  const dir = makeSafeDir('rr-concurrent');
  try {
    const spawnCalls = [];
    let currentProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({ dir, registry: null, spawnHubProcess });
    await sup.start();
    killFake(currentProc);
    killFake(currentProc); // duplicate burst in the same tick
    assert.equal(await waitFor(() => spawnCalls.length === 2), true, 'exactly one respawn');
    await sleep(150);
    assert.equal(spawnCalls.length, 2, 'still exactly one respawn, no duplicates');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: failed readiness after restart retries with backoff then reaches DEGRADED and stops', async () => {
  const dir = makeSafeDir('rr-degraded');
  try {
    const registry = createRuntimeRegistry({ stateDir: dir });
    const spawnCalls = [];
    let firstProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      if (spawnCalls.length === 1) {
        firstProc = makeHubFake();
        return firstProc;
      }
      // Subsequent respawns never become ready (fail readiness validation).
      return makeFakeProcess({ onIpc: () => {} });
    };
    const sup = hubOnlySupervisor({
      dir,
      registry,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 2, recoveryReadyTimeoutMs: 80 }
    });
    await sup.start();
    assert.equal(spawnCalls.length, 1);
    killFake(firstProc);

    assert.equal(
      await waitFor(() => sup.getState().recovery.hub.lifecycle === 'DEGRADED', { timeoutMs: 6000 }),
      true,
      'loop breaker must transition hub to DEGRADED'
    );
    assert.equal(sup.getState().recovery.hub.attempts, 2);
    assert.equal(spawnCalls.length, 3, 'initial spawn + exactly 2 retry respawns');
    const hubComp = sup.getState().registry.components.find(c => c.role === 'hub');
    assert.equal(hubComp.lifecycle, 'DEGRADED');

    await sleep(300);
    assert.equal(spawnCalls.length, 3, 'no further respawns after DEGRADED');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: exit from a stale non-owned handle never triggers recovery', async () => {
  const dir = makeSafeDir('rr-stale-handle');
  try {
    const spawnCalls = [];
    const procs = [];
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      const proc = makeHubFake();
      procs.push(proc);
      return proc;
    };
    const sup = hubOnlySupervisor({ dir, registry: null, spawnHubProcess });
    await sup.start();
    killFake(procs[0]);
    assert.equal(await waitFor(() => spawnCalls.length === 2), true);
    // Now the *old* handle exits again; it is no longer the owned child.
    killFake(procs[0]);
    await sleep(200);
    assert.equal(spawnCalls.length, 2, 'stale handle exit must not trigger another restart');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('runtime registry: write errors are returned as structured failures, not thrown (F4)', () => {
  const dir = makeSafeDir('rr-f4-unit');
  try {
    const file = path.join(dir, 'runtime-current.json');
    const registry = createRuntimeRegistry({
      stateDir: dir,
      file,
      writeAtomic: () => {
        throw new Error('disk_full');
      }
    });
    const record = {
      runId: randomRunId(),
      startedAtMs: Date.now(),
      supervisorPid: process.pid,
      components: [
        { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: Date.now(), port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' }
      ]
    };
    const res = registry.write(record);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'write_failed');
    assert.equal(registry.read(), null, 'no partial file written on failure');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: repeated crash-after-ready cycles accumulate toward the breaker (F1 stability window)', async () => {
  const dir = makeSafeDir('rr-f1a');
  try {
    const spawnCalls = [];
    let currentProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 2, recoveryStabilityMs: 60000 }
    });
    await sup.start();
    assert.equal(spawnCalls.length, 1);

    // Cycle 1: crash → respawn → ready. History must be retained, not reset.
    killFake(currentProc);
    assert.equal(
      await waitFor(() => spawnCalls.length === 2 && sup.getState().recovery.hub.lifecycle === 'RUNNING'),
      true
    );
    assert.equal(sup.getState().recovery.hub.attempts, 1, 'crash history retained after first readiness');

    // Cycle 2: another crash within the stability window → attempt 2, respawn → ready.
    killFake(currentProc);
    assert.equal(
      await waitFor(() => spawnCalls.length === 3 && sup.getState().recovery.hub.lifecycle === 'RUNNING'),
      true
    );
    assert.equal(sup.getState().recovery.hub.attempts, 2);

    // Cycle 3: attempts (2) >= max (2) → DEGRADED, no further respawn.
    killFake(currentProc);
    assert.equal(
      await waitFor(() => sup.getState().recovery.hub.lifecycle === 'DEGRADED', { timeoutMs: 6000 }),
      true
    );
    assert.equal(spawnCalls.length, 3, 'no 4th respawn after breaker engages');
    await sleep(120);
    assert.equal(spawnCalls.length, 3);

    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: a child stable beyond the window recovers normally from a later unrelated failure (F1)', async () => {
  const dir = makeSafeDir('rr-f1b');
  try {
    const spawnCalls = [];
    let currentProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 2, recoveryStabilityMs: 60 }
    });
    await sup.start();

    killFake(currentProc); // cycle 1 (within window)
    assert.equal(
      await waitFor(() => spawnCalls.length === 2 && sup.getState().recovery.hub.lifecycle === 'RUNNING'),
      true
    );
    assert.equal(sup.getState().recovery.hub.attempts, 1);

    await sleep(100); // exceed the stability window

    killFake(currentProc); // unrelated later failure
    assert.equal(
      await waitFor(() => spawnCalls.length === 3 && sup.getState().recovery.hub.lifecycle === 'RUNNING'),
      true
    );
    assert.equal(sup.getState().recovery.hub.attempts, 1, 'stale crash history reset; full budget available again');
    assert.notEqual(sup.getState().recovery.hub.lifecycle, 'DEGRADED');

    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: failed hub respawns leave no owned child processes behind (F2)', async () => {
  const dir = makeSafeDir('rr-f2a');
  try {
    const spawnedProcs = [];
    let firstProc;
    const spawnHubProcess = () => {
      const p = spawnedProcs.length === 0 ? makeHubFake() : makeFakeProcess({ onIpc: () => {} });
      spawnedProcs.push(p);
      if (spawnedProcs.length === 1) firstProc = p;
      return p;
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 2, recoveryReadyTimeoutMs: 80 }
    });
    await sup.start();
    assert.equal(spawnedProcs.length, 1);
    killFake(firstProc);

    assert.equal(
      await waitFor(() => sup.getState().recovery.hub.lifecycle === 'DEGRADED', { timeoutMs: 6000 }),
      true
    );
    assert.equal(spawnedProcs.length, 3, 'initial + 2 failed respawn attempts');
    for (const p of spawnedProcs) {
      assert.ok(p.exitCode !== null, 'every spawned hub child must have exited (no leak)');
    }
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: failed UI respawns leave no owned child processes behind (F2)', async () => {
  const dir = makeSafeDir('rr-f2b');
  const srv = net.createServer();
  try {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const uiPort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));

    const uiProcs = [];
    let uiProc;
    const spawnHubProcess = () => makeHubFake();
    const spawnUiProcess = args => {
      // Only the initial spawn binds the port; later respawns see it closed.
      if (uiProcs.length === 0) {
        setImmediate(() => {
          if (!srv.listening) srv.listen({ host: '127.0.0.1', port: args.uiPort }, () => {});
        });
      }
      uiProc = makeFakeProcess();
      uiProcs.push(uiProc);
      return uiProc;
    };
    const sup = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath: path.join(dir, 'hub-clients.json'),
      stateDir: dir,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      lifecycleControlPort: 0,
      uiPort,
      enableUi: true,
      enableTunnel: false,
      openBrowser: false,
      onLog: () => {},
      runtimeRegistry: null,
      recoveryMaxAttempts: 2,
      recoveryBackoffBaseMs: 10,
      recoveryReadyTimeoutMs: 80,
      hubReadyTimeoutMs: 300,
      uiReadyTimeoutMs: 300,
      spawnHubProcess,
      spawnUiProcess
    });
    await sup.start();
    assert.equal(uiProcs.length, 1);
    await new Promise(resolve => srv.close(resolve)); // port now closed for respawn probes
    killFake(uiProc);

    assert.equal(
      await waitFor(() => sup.getState().recovery.ui.lifecycle === 'DEGRADED', { timeoutMs: 6000 }),
      true
    );
    assert.equal(uiProcs.length, 3, 'initial + 2 failed UI respawn attempts');
    for (const p of uiProcs) {
      assert.ok(p.exitCode !== null, 'every spawned UI child must have exited (no leak)');
    }
    await sup.shutdown();
  } finally {
    if (srv.listening) await new Promise(resolve => srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: shutdown during pending hub readiness cleans up the spawned child (F3)', async () => {
  const dir = makeSafeDir('rr-f3');
  try {
    const spawnedProcs = [];
    let firstProc;
    const spawnHubProcess = () => {
      const p = spawnedProcs.length === 0 ? makeHubFake() : makeFakeProcess({ onIpc: () => {} });
      spawnedProcs.push(p);
      if (spawnedProcs.length === 1) firstProc = p;
      return p;
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 3, recoveryReadyTimeoutMs: 5000, recoveryBackoffBaseMs: 5 }
    });
    await sup.start();
    killFake(firstProc);

    // Wait until the recovery respawn (#2) exists and is inside its readiness wait.
    assert.equal(await waitFor(() => spawnedProcs.length === 2), true);
    await sleep(30);

    await sup.shutdown();

    assert.equal(sup.getState().lifecycle, 'STOPPED');
    assert.equal(spawnedProcs.length, 2, 'no respawn after STOPPING begins');
    assert.equal(
      await waitFor(() => spawnedProcs[1].exitCode !== null, { timeoutMs: 3000 }),
      true,
      'child spawned during recovery must be cleaned up'
    );
    assert.ok(spawnedProcs[0].exitCode !== null, 'original child was terminated by the test trigger');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: registry write failure during recovery is non-fatal and recovery completes (F4)', async () => {
  const dir = makeSafeDir('rr-f4b');
  try {
    let writes = 0;
    const writeAtomic = (file, content) => {
      writes += 1;
      if (writes > 1) throw new Error('disk_full');
      fs.writeFileSync(file, content);
    };
    const registry = createRuntimeRegistry({ stateDir: dir, writeAtomic });
    let currentProc;
    const spawnHubProcess = () => {
      currentProc = makeHubFake();
      return currentProc;
    };
    const sup = hubOnlySupervisor({ dir, registry, spawnHubProcess });
    await sup.start();
    assert.equal(writes, 1, 'initial registry write succeeded');
    assert.equal(sup.getState().registry.components.find(c => c.role === 'hub').lifecycle, 'RUNNING');

    killFake(currentProc);
    assert.equal(
      await waitFor(() => sup.getState().recovery.hub.lifecycle === 'RUNNING' && sup.getState().hubRunning),
      true
    );
    assert.ok(writes >= 3, 'later registry updates were attempted and failed without throwing');
    assert.equal(sup.getState().recovery.hub.lifecycle, 'RUNNING', 'recovery reached RUNNING despite persistence failure');
    assert.equal(sup.getState().recovery.hub.attempts, 1);

    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: spawn function throwing is handled and reaches DEGRADED without unhandled rejection', async () => {
  const dir = makeSafeDir('rr-spawn-throw');
  try {
    let calls = 0;
    let firstProc;
    const spawnHubProcess = () => {
      calls += 1;
      if (calls === 1) {
        firstProc = makeHubFake();
        return firstProc;
      }
      throw new Error('spawn_failure');
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryMaxAttempts: 2, recoveryBackoffBaseMs: 5 }
    });
    await sup.start();
    killFake(firstProc);

    assert.equal(
      await waitFor(() => sup.getState().recovery.hub.lifecycle === 'DEGRADED', { timeoutMs: 6000 }),
      true
    );
    assert.equal(calls, 3, 'initial spawn + 2 failed respawn attempts');
    await sup.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('recovery: shutdown during backoff cancels recovery without respawn (F3)', async () => {
  const dir = makeSafeDir('rr-backoff-shutdown');
  try {
    const spawnCalls = [];
    let firstProc;
    const spawnHubProcess = () => {
      spawnCalls.push(1);
      if (spawnCalls.length === 1) {
        firstProc = makeHubFake();
        return firstProc;
      }
      return makeHubFake();
    };
    const sup = hubOnlySupervisor({
      dir,
      registry: null,
      spawnHubProcess,
      recoveryOverrides: { recoveryBackoffBaseMs: 800 }
    });
    await sup.start();
    killFake(firstProc); // recovery enters backoff (800ms)
    await sleep(50);
    await sup.shutdown();
    assert.equal(sup.getState().lifecycle, 'STOPPED');
    assert.equal(spawnCalls.length, 1, 'no respawn after shutdown began');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
