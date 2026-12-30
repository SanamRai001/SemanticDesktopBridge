'use strict';
// Phase 4: launcher auto-start of a stopped Gateway through the supervisor lifecycle endpoint.
// No real supervisor, network or browser is used: the lifecycle POST and process inspection are
// injected so the launcher's decisions are verified directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_PORTS,
  LIFECYCLE_POST_TIMEOUT_MS,
  lifecyclePost,
  lifecycleTokenPath,
  readLifecycleToken,
  startGatewayThroughSupervisor,
  runLauncher
} = require('../scripts/start-maple.cjs');
const { writeAtomicProtectedFile } = require('../src/hub-tokens.cjs');

const TOKEN = 'b2'.repeat(32);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeViteStub() {
  const dir = makeTempDir('maple-launcher-vite-');
  const file = path.join(dir, 'vite.js');
  fs.writeFileSync(file, '// stub\n');
  return file;
}

function writeProtectedToken(stateDir) {
  writeAtomicProtectedFile(lifecycleTokenPath(stateDir), TOKEN + '\n');
}

function writeRegistry(stateDir) {  fs.writeFileSync(path.join(stateDir, 'runtime-current.json'), JSON.stringify({
    schema: 'maple.runtime/1',
    runId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    generation: 1,
    startedAtMs: Date.now(),
    updatedAtMs: Date.now(),
    supervisorPid: process.pid,
    components: [
      {
        role: 'supervisor',
        pid: process.pid,
        ppid: 0,
        spawnedAtMs: Date.now(),
        port: null,
        version: null,
        entry: 'unified-local-supervisor.cjs',
        lifecycle: 'RUNNING'
      }
    ]
  }));
}

test('readLifecycleToken accepts a valid owner-only token and rejects missing or malformed files', () => {
  const dir = makeTempDir('maple-launcher-token-');
  try {
    assert.equal(lifecycleTokenPath(dir), path.join(dir, 'supervisor-control.token'));

    const missing = readLifecycleToken(dir);
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'lifecycle_token_missing');

    writeProtectedToken(dir);
    const valid = readLifecycleToken(dir);
    assert.equal(valid.ok, true);
    assert.equal(valid.token, TOKEN);

    fs.writeFileSync(lifecycleTokenPath(dir), 'short\n');
    const malformed = readLifecycleToken(dir);
    assert.equal(malformed.ok, false);
    assert.equal(malformed.reason, 'lifecycle_token_invalid');

    writeProtectedToken(dir);
    const aclFailure = readLifecycleToken(dir, { verifyAcl: () => ({ ok: false, reason: 'world_writable' }) });
    assert.equal(aclFailure.ok, false);
    assert.equal(aclFailure.reason, 'lifecycle_token_acl_invalid');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('startGatewayThroughSupervisor interprets lifecycle responses without leaking the token', async () => {
  const dir = makeTempDir('maple-launcher-start-');
  try {
    writeProtectedToken(dir);
    const ports = { ...DEFAULT_PORTS, hub: 49121, oauth: 0, control: 49123, ui: 49127, lifecycle: 49128 };
    const posts = [];
    const post = async (port, pathname, options) => {
      posts.push({ port, pathname, options });
      return { reachable: true, status: 200, body: JSON.stringify({ ok: true, state: { gateway: { state: 'RUNNING' } } }) };
    };

    const started = await startGatewayThroughSupervisor({ stateDir: dir, ports, post });
    assert.equal(started.ok, true);
    assert.equal(started.already, false);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].port, 49128);
    assert.equal(posts[0].pathname, '/lifecycle/start');
    assert.equal(posts[0].options.token, TOKEN);
    assert.equal(posts[0].options.uiPort, 49127);

    const already = await startGatewayThroughSupervisor({
      stateDir: dir,
      ports,
      post: async () => ({
        reachable: true,
        status: 409,
        body: JSON.stringify({ ok: false, code: 'gateway_already_running' })
      })
    });
    assert.equal(already.ok, true);
    assert.equal(already.already, true);

    const conflict = await startGatewayThroughSupervisor({
      stateDir: dir,
      ports,
      post: async () => ({ reachable: true, status: 409, body: JSON.stringify({ ok: false, code: 'lifecycle_transition_in_progress' }) })
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.reason, 'lifecycle_transition_in_progress');

    const unreachable = await startGatewayThroughSupervisor({
      stateDir: dir,
      ports,
      post: async () => ({ reachable: false, status: 0, body: '' })
    });
    assert.equal(unreachable.ok, false);
    assert.equal(unreachable.reason, 'lifecycle_unreachable');

    const noTokenDir = makeTempDir('maple-launcher-notoken-');
    try {
      const noToken = await startGatewayThroughSupervisor({
        stateDir: noTokenDir,
        ports,
        post: async () => { throw new Error('must not be called'); }
      });
      assert.equal(noToken.ok, false);
      assert.equal(noToken.reason, 'lifecycle_token_missing');
    } finally {
      fs.rmSync(noTokenDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

function stoppedGatewayOptions(overrides = {}) {
  const stateDir = makeTempDir('maple-launcher-stopped-');
  writeRegistry(stateDir);
  return {
    stateDir,
    ports: { ...DEFAULT_PORTS, hub: 49791, oauth: 0, control: 49792, ui: 49793, lifecycle: 49794 },
    nodeVersion: '22.11.0',
    viteBin: makeViteStub(),
    probe: async () => ({ reachable: false, status: 0, body: '' }),
    stdout: () => {},
    showError: () => {},
    openUrlImpl: () => {},
    ...overrides
  };
}

test('launcher starts a stopped Gateway through the supervisor and opens the Control Center', async () => {
  const options = stoppedGatewayOptions();
  const opened = [];
  const calls = [];
  try {
    const result = await runLauncher({
      ...options,
      openUrlImpl: url => opened.push(url),
      startGatewayFn: async args => {
        calls.push(args);
        return { ok: true, already: false, state: { gateway: { state: 'RUNNING' } } };
      }
    });
    assert.equal(result.status, 'started');
    assert.equal(result.gatewayStarted, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].stateDir, options.stateDir);
    assert.equal(opened.length, 1);
    assert.equal(opened[0], 'http://127.0.0.1:49793');
  } finally {
    fs.rmSync(options.stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('launcher reports gateway_stopped with a reason when auto-start fails', async () => {
  const options = stoppedGatewayOptions();
  const errors = [];
  const opened = [];
  try {
    const result = await runLauncher({
      ...options,
      openUrlImpl: url => opened.push(url),
      showError: (title, message) => errors.push({ title, message }),
      startGatewayFn: async () => ({ ok: false, reason: 'gateway_already_running' })
    });
    assert.equal(result.status, 'gateway_stopped');
    assert.equal(result.reason, 'gateway_already_running');
    assert.equal(opened.length, 0, 'a failed auto-start must not open the UI as if it succeeded');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /gateway_already_running/);
  } finally {
    fs.rmSync(options.stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('launcher reports gateway_stopped when the lifecycle call throws', async () => {
  const options = stoppedGatewayOptions();
  try {
    const result = await runLauncher({
      ...options,
      startGatewayFn: async () => { throw Object.assign(new Error('boom'), { code: 'lifecycle_unreachable' }); }
    });
    assert.equal(result.status, 'gateway_stopped');
    assert.equal(result.reason, 'lifecycle_unreachable');
  } finally {
    fs.rmSync(options.stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('F10.1: a successful lifecycle response after the old 10 s limit is still accepted', { timeout: 20000 }, async () => {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, state: { gateway: { state: 'RUNNING' } } }));
      }, 10200);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const { port } = server.address();
    assert.ok(LIFECYCLE_POST_TIMEOUT_MS > 10000, 'the default timeout must exceed the old 10 s limit');
    const result = await lifecyclePost(port, '/lifecycle/start', {
      token: 'a1'.repeat(32),
      uiPort: 5173
    });
    assert.equal(result.reachable, true);
    assert.equal(result.status, 200);
    assert.equal(result.timedOut, false);
    assert.equal(JSON.parse(result.body).ok, true);
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }
});

test('F10.1: a lifecycle timeout is distinct from an unreachable supervisor', async () => {
  const dir = makeTempDir('maple-launcher-timeout-');
  try {
    writeProtectedToken(dir);
    const ports = { ...DEFAULT_PORTS, hub: 49321, oauth: 0, control: 49323, ui: 49327, lifecycle: 49328 };
    const timedOut = await startGatewayThroughSupervisor({
      stateDir: dir,
      ports,
      post: async () => ({ reachable: false, timedOut: true, status: 0, body: '' })
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.reason, 'lifecycle_timeout');

    const unreachable = await startGatewayThroughSupervisor({
      stateDir: dir,
      ports,
      post: async () => ({ reachable: false, timedOut: false, status: 0, body: '' })
    });
    assert.equal(unreachable.ok, false);
    assert.equal(unreachable.reason, 'lifecycle_unreachable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('F10.1: launcher reports a lifecycle timeout without retrying or opening the UI', async () => {
  const options = stoppedGatewayOptions();
  const errors = [];
  const opened = [];
  let calls = 0;
  try {
    const result = await runLauncher({
      ...options,
      openUrlImpl: url => opened.push(url),
      showError: (title, message) => errors.push({ title, message }),
      startGatewayFn: async () => {
        calls += 1;
        return { ok: false, reason: 'lifecycle_timeout' };
      }
    });
    assert.equal(result.status, 'gateway_stopped');
    assert.equal(result.reason, 'lifecycle_timeout');
    assert.equal(calls, 1, 'the launcher must not retry a timed-out start');
    assert.equal(opened.length, 0, 'a timed-out start must not open the UI as if it succeeded');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /may still be starting/i);
    assert.match(errors[0].message, /before retrying/i);
  } finally {
    fs.rmSync(options.stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
