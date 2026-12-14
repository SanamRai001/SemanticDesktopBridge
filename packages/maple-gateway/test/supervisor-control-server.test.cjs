'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

const {
  createLifecycleTokenStore,
  createLifecycleAuditLog,
  createSupervisorControlServer,
  DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS
} = require('../src/supervisor-control-server.cjs');
const { verifyOwnerOnlyAcl } = require('../src/hub-tokens.cjs');
const { shutdownExitCode } = require('../scripts/unified-local-supervisor.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(__dirname, `tmp-${prefix}-`));
}

function request(port, { method = 'GET', path: pathname, headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function fixture({ actions = {}, audit = null, onShutdown = null, tokenOverride = null } = {}) {
  const dir = makeTempDir('lifecycle-server');
  const tokenStore = createLifecycleTokenStore({ stateDir: dir });
  const token = tokenOverride || tokenStore.ensure();
  const origin = 'http://127.0.0.1:5173';
  const server = createSupervisorControlServer({
    port: 0,
    token,
    expectedOrigin: origin,
    actions: {
      getState: () => ({ supervisor: { state: 'RUNNING', pid: process.pid }, gateway: { state: 'STOPPED', pid: null }, nativeChild: { pid: null } }),
      status: () => ({
        supervisor: { state: 'RUNNING', pid: process.pid },
        gateway: { state: 'STOPPED', pid: null },
        nativeChild: { pid: null }
      }),
      ...actions
    },
    audit,
    onShutdown
  });
  const address = await server.start();
  const baseHeaders = {
    Host: `127.0.0.1:${address.port}`,
    Origin: origin,
    Authorization: `Bearer ${token}`
  };
  return {
    dir,
    token,
    tokenStore,
    origin,
    server,
    port: address.port,
    baseHeaders,
    async close() {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    }
  };
}

test('lifecycle token: 256-bit value, owner-only ACL, rotation and removal', () => {
  const dir = makeTempDir('lifecycle-token');
  try {
    const store = createLifecycleTokenStore({ stateDir: dir });
    const first = store.ensure();
    assert.match(first, /^[0-9a-f]{64}$/);
    const read = store.read();
    assert.equal(read.ok, true);
    assert.equal(read.token, first);
    assert.equal(verifyOwnerOnlyAcl(store.path).ok, true);
    assert.equal(fs.statSync(store.path).size <= 256, true);

    const second = store.ensure();
    assert.notEqual(second, first, 'every supervisor run must generate a different token');
    assert.equal(store.read().token, second);
    assert.equal(store.remove().removed, true);
    assert.equal(store.read().ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('lifecycle server fails clearly on port collision and releases the listener on close', async () => {
  const blocker = net.createServer();
  await new Promise(resolve => blocker.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const port = blocker.address().port;
  const token = 'a'.repeat(64);
  const server = createSupervisorControlServer({
    port,
    token,
    expectedOrigin: 'http://127.0.0.1:5173',
    actions: { getState: () => ({}) }
  });
  try {
    await assert.rejects(() => server.start(), /lifecycle_port_in_use:127\.0\.0\.1/);
  } finally {
    await new Promise(resolve => blocker.close(resolve));
  }
});

test('status and mutations require exact Host, Origin and the run token', async () => {
  const f = await fixture();
  try {
    const cases = [
      { path: '/lifecycle/status', headers: { ...f.baseHeaders, Host: 'evil:1' }, status: 403, code: 'invalid_host_header' },
      { path: '/lifecycle/status', headers: { ...f.baseHeaders, Origin: 'http://127.0.0.1:9999' }, status: 403, code: 'invalid_origin_header' },
      { path: '/lifecycle/status', headers: { ...f.baseHeaders, Authorization: 'Bearer ' + 'b'.repeat(64) }, status: 401, code: 'unauthorized' },
      { path: '/lifecycle/status', headers: { ...f.baseHeaders, Authorization: '' }, status: 401, code: 'unauthorized' }
    ];
    for (const item of cases) {
      const res = await request(f.port, { path: item.path, headers: item.headers });
      assert.equal(res.status, item.status, item.code);
      assert.equal(res.json.code, item.code);
    }
    const stale = { ...f.baseHeaders, Authorization: `Bearer ${'c'.repeat(64)}` };
    const post = await request(f.port, { method: 'POST', path: '/lifecycle/start', headers: stale, body: '{}' });
    assert.equal(post.status, 401);
  } finally {
    await f.close();
  }
});

test('unsupported routes and methods are rejected without invoking actions', async () => {
  let invoked = 0;
  const f = await fixture({
    actions: {
      start: async () => { invoked += 1; return { decision: 'started', state: {} }; }
    }
  });
  try {
    let res = await request(f.port, { path: '/supervisor/lifecycle/status', headers: f.baseHeaders });
    assert.equal(res.status, 404);
    res = await request(f.port, { path: '/lifecycle/other', headers: f.baseHeaders });
    assert.equal(res.status, 404);
    res = await request(f.port, { method: 'GET', path: '/lifecycle/start', headers: f.baseHeaders });
    assert.equal(res.status, 405);
    res = await request(f.port, { method: 'POST', path: '/lifecycle/start', headers: f.baseHeaders, body: '{}' });
    assert.equal(res.status, 415, 'POST must be application/json');
    assert.equal(invoked, 0);
  } finally {
    await f.close();
  }
});

test('POST validation: lifecycle header, malformed JSON, unexpected fields and confirmation', async () => {
  let invoked = 0;
  const f = await fixture({
    actions: {
      start: async () => { invoked += 1; return { decision: 'started', state: {} }; },
      stop: async () => { invoked += 1; return { decision: 'stopped', state: {} }; },
      restart: async () => { invoked += 1; return { decision: 'restarted', state: {} }; },
      shutdown: async () => { invoked += 1; return { decision: 'stopped', state: {} }; }
    }
  });
  try {
    const jsonHeaders = { ...f.baseHeaders, 'Content-Type': 'application/json' };
    let res = await request(f.port, { method: 'POST', path: '/lifecycle/start', headers: jsonHeaders, body: '{}' });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'missing_lifecycle_header');

    res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/start',
      headers: { ...jsonHeaders, 'X-Maple-Lifecycle': '1' },
      body: '{not-json'
    });
    assert.equal(res.json.code, 'invalid_json');

    res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/start',
      headers: { ...jsonHeaders, 'X-Maple-Lifecycle': '1' },
      body: JSON.stringify({ confirm: true, extra: 1 })
    });
    assert.equal(res.json.code, 'unexpected_field');

    res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/stop',
      headers: { ...jsonHeaders, 'X-Maple-Lifecycle': '1' },
      body: '{}'
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'confirmation_required');

    res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/stop',
      headers: { ...jsonHeaders, 'X-Maple-Lifecycle': '1' },
      body: JSON.stringify({ confirm: false })
    });
    assert.equal(res.json.code, 'confirmation_required');

    res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/start',
      headers: { ...jsonHeaders, 'X-Maple-Lifecycle': '1' },
      body: JSON.stringify({ confirm: 'yes' })
    });
    assert.equal(res.json.code, 'invalid_confirm');
    assert.equal(invoked, 0);
  } finally {
    await f.close();
  }
});

test('body limit is enforced before parsing', async () => {
  let invoked = 0;
  const f = await fixture({ actions: { start: async () => { invoked += 1; return { decision: 'started', state: {} }; } } });
  try {
    const headers = {
      ...f.baseHeaders,
      'Content-Type': 'application/json',
      'X-Maple-Lifecycle': '1'
    };
    const res = await request(f.port, {
      method: 'POST',
      path: '/lifecycle/start',
      headers,
      body: '{"confirm":true,"padding":"' + 'x'.repeat(5000) + '"}'
    });
    assert.equal(res.status, 413);
    assert.equal(res.json.code, 'lifecycle_body_too_large');
    assert.equal(invoked, 0);
  } finally {
    await f.close();
  }
});

test('start succeeds without confirmation; stop, restart and shutdown require it', async () => {
  const calls = [];
  const f = await fixture({
    actions: {
      start: async () => { calls.push('start'); return { decision: 'started', state: { gateway: { state: 'RUNNING' } } }; },
      stop: async () => { calls.push('stop'); return { decision: 'stopped', state: { gateway: { state: 'STOPPED' } } }; },
      restart: async () => { calls.push('restart'); return { decision: 'restarted', state: { gateway: { state: 'RUNNING' } } }; },
      shutdown: async () => { calls.push('shutdown'); return { decision: 'stopped', state: { gateway: { state: 'STOPPED' } } }; }
    }
  });
  try {
    const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    let res = await request(f.port, { method: 'POST', path: '/lifecycle/start', headers, body: '{}' });
    assert.equal(res.status, 200);
    assert.equal(res.json.decision, 'started');
    assert.ok(res.json.transitionId);

    for (const action of ['stop', 'restart', 'shutdown']) {
      res = await request(f.port, { method: 'POST', path: `/lifecycle/${action}`, headers, body: JSON.stringify({ confirm: true }) });
      assert.equal(res.status, 200, action);
      assert.equal(res.json.action, action);
    }
    assert.deepEqual(calls, ['start', 'stop', 'restart', 'shutdown']);
  } finally {
    await f.close();
  }
});

test('duplicate and overlapping transitions map to 409 with stable codes', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let active = false;
  const f = await fixture({
    actions: {
      start: async () => {
        if (active) {
          const err = new Error('busy');
          err.code = 'lifecycle_transition_in_progress';
          throw err;
        }
        active = true;
        try {
          await gate;
          return { decision: 'started', state: {} };
        } finally {
          active = false;
        }
      }
    }
  });
  try {
    const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    const first = request(f.port, { method: 'POST', path: '/lifecycle/start', headers, body: '{}' });
    await new Promise(resolve => setTimeout(resolve, 25));
    const second = await request(f.port, { method: 'POST', path: '/lifecycle/start', headers, body: '{}' });
    assert.equal(second.status, 409);
    assert.equal(second.json.code, 'lifecycle_transition_in_progress');
    release();
    const firstRes = await first;
    assert.equal(firstRes.status, 200);
  } finally {
    await f.close();
  }

  const conflict = await fixture({
    actions: {
      start: async () => {
        const err = new Error('already');
        err.code = 'gateway_already_running';
        throw err;
      }
    }
  });
  try {
    const headers = { ...conflict.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    const res = await request(conflict.port, { method: 'POST', path: '/lifecycle/start', headers, body: '{}' });
    assert.equal(res.status, 409);
    assert.equal(res.json.code, 'gateway_already_running');
  } finally {
    await conflict.close();
  }
});

test('audit log is owner-only JSONL with decisions and no token', async () => {
  const dir = makeTempDir('lifecycle-audit');
  try {
    const auditPath = path.join(dir, 'logs', 'lifecycle-audit.jsonl');
    const audit = createLifecycleAuditLog({ filePath: auditPath });
    const f = await fixture({
      audit,
      actions: { start: async () => ({ decision: 'started', state: { gateway: { state: 'RUNNING', pid: 111 }, nativeChild: { pid: 222 } } }) }
    });
    try {
      const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
      await request(f.port, { path: '/lifecycle/status', headers: f.baseHeaders });
      await request(f.port, { method: 'POST', path: '/lifecycle/start', headers, body: '{}' });
      await new Promise(resolve => setTimeout(resolve, 50));
      const lines = fs.readFileSync(auditPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      assert.equal(lines.length >= 2, true);
      assert.equal(lines.some(line => line.action === 'status' && line.decision === 'reported'), true);
      assert.equal(lines.some(line => line.action === 'start' && line.decision === 'started'), true);
      const text = fs.readFileSync(auditPath, 'utf8');
      assert.equal(text.includes(f.token), false, 'audit must never contain the token');
      assert.equal(verifyOwnerOnlyAcl(auditPath).ok, true);
    } finally {
      await f.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('shutdown hook runs only after the response is sent', async () => {
  let hooks = 0;
  let hookResult = null;
  const outcome = { graceful: true, hubGraceful: true, hubAcked: true, hubExitCode: 0, childPid: null, childOrphaned: false };
  const f = await fixture({
    onShutdown: result => { hooks += 1; hookResult = result; },
    actions: { shutdown: async () => ({ decision: 'stopped', outcome, state: {} }) }
  });
  try {
    const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    const res = await request(f.port, { method: 'POST', path: '/lifecycle/shutdown', headers, body: '{"confirm":true}' });
    assert.equal(res.status, 200);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(hooks, 1);
    assert.equal(hookResult.decision, 'stopped');
    assert.deepEqual(hookResult.outcome, outcome);
    assert.equal(shutdownExitCode(hookResult.outcome), 0);
  } finally {
    await f.close();
  }
});

test('shutdown payload, audit and exit status reflect an unconfirmed outcome', async () => {
  const dir = makeTempDir('lifecycle-shutdown-unconfirmed');
  try {
    const auditPath = path.join(dir, 'logs', 'lifecycle-audit.jsonl');
    const audit = createLifecycleAuditLog({ filePath: auditPath });
    const outcome = {
      graceful: false,
      hubGraceful: false,
      hubAcked: false,
      hubExitCode: 1,
      childPid: null,
      childOrphaned: false,
      tunnelStopped: true,
      uiStopped: true
    };
    let hookResult = null;
    const f = await fixture({
      audit,
      onShutdown: result => { hookResult = result; },
      actions: { shutdown: async () => ({ decision: 'stop_unconfirmed', outcome, state: {} }) }
    });
    try {
      const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
      const res = await request(f.port, { method: 'POST', path: '/lifecycle/shutdown', headers, body: '{"confirm":true}' });
      assert.equal(res.status, 200);
      assert.equal(res.json.decision, 'stop_unconfirmed');
      assert.deepEqual(res.json.outcome, outcome);

      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(hookResult.decision, 'stop_unconfirmed');
      assert.equal(shutdownExitCode(hookResult.outcome), 2);

      const lines = fs.readFileSync(auditPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      const shutdownLine = lines.find(line => line.action === 'shutdown');
      assert.ok(shutdownLine, 'shutdown decision must be audited');
      assert.equal(shutdownLine.decision, 'stop_unconfirmed');
      assert.equal(shutdownLine.detail, 'outcome_unconfirmed');
    } finally {
      await f.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('a confirmed shutdown is audited as outcome_confirmed', async () => {
  const dir = makeTempDir('lifecycle-shutdown-confirmed');
  try {
    const auditPath = path.join(dir, 'logs', 'lifecycle-audit.jsonl');
    const audit = createLifecycleAuditLog({ filePath: auditPath });
    const outcome = { graceful: true, hubGraceful: true, hubAcked: true, hubExitCode: 0, childPid: null, childOrphaned: false };
    const f = await fixture({
      audit,
      actions: { shutdown: async () => ({ decision: 'stopped', outcome, state: {} }) }
    });
    try {
      const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
      const res = await request(f.port, { method: 'POST', path: '/lifecycle/shutdown', headers, body: '{"confirm":true}' });
      assert.equal(res.status, 200);
      assert.equal(res.json.decision, 'stopped');
      assert.deepEqual(res.json.outcome, outcome);

      await new Promise(resolve => setTimeout(resolve, 50));
      const lines = fs.readFileSync(auditPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      const shutdownLine = lines.find(line => line.action === 'shutdown');
      assert.ok(shutdownLine, 'shutdown decision must be audited');
      assert.equal(shutdownLine.decision, 'stopped');
      assert.equal(shutdownLine.detail, 'outcome_confirmed');
    } finally {
      await f.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

// Remediation A.1 (F1): finalization must not depend on the client completing the response.
test('an aborted shutdown response still runs finalization exactly once', async () => {
  let releaseShutdown;
  const gate = new Promise(resolve => { releaseShutdown = resolve; });
  let hooks = 0;
  let hookResult = null;
  const outcome = { graceful: true, hubGraceful: true, hubAcked: true, hubExitCode: 0, childPid: null, childOrphaned: false };
  const f = await fixture({
    onShutdown: result => { hooks += 1; hookResult = result; },
    actions: {
      shutdown: async () => {
        await gate;
        return { decision: 'stopped', outcome, state: {} };
      }
    }
  });
  try {
    const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    const clientOutcome = await new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1',
        port: f.port,
        method: 'POST',
        path: '/lifecycle/shutdown',
        headers,
        agent: false
      });
      req.on('error', () => resolve('aborted'));
      req.on('response', res => {
        res.resume();
        res.on('end', () => resolve('responded'));
      });
      req.write('{"confirm":true}');
      req.end();
      // Abort while the shutdown action is still gated, so no response can have finished.
      setTimeout(() => { req.destroy(); resolve('aborted'); }, 40);
    });
    assert.equal(clientOutcome, 'aborted');
    assert.equal(hooks, 0, 'finalization must not run before the shutdown action completes');

    releaseShutdown();
    const deadline = Date.now() + 1000;
    while (hooks === 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(hooks, 1, 'an aborted response must still finalize exactly once');
    assert.equal(hookResult.decision, 'stopped');
    assert.deepEqual(hookResult.outcome, outcome);

    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(hooks, 1, 'finalization must never run twice');
  } finally {
    releaseShutdown();
    await f.close();
  }
});

test('a failed shutdown action never arms finalization', async () => {
  let hooks = 0;
  const f = await fixture({
    onShutdown: () => { hooks += 1; },
    actions: {
      shutdown: async () => {
        const err = new Error('shutdown_failed');
        err.code = 'lifecycle_failed';
        throw err;
      }
    }
  });
  try {
    const headers = { ...f.baseHeaders, 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1' };
    const res = await request(f.port, { method: 'POST', path: '/lifecycle/shutdown', headers, body: '{"confirm":true}' });
    assert.equal(res.status, 500);
    assert.equal(res.json.decision, 'failed');
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(hooks, 0, 'only a completed shutdown action may arm finalization');
  } finally {
    await f.close();
  }
});

// Remediation A.1 (F2): close is bounded so a lingering connection cannot block supervisor exit.
test('close settles normally and is idempotent', async () => {
  const token = 'd'.repeat(64);
  const server = createSupervisorControlServer({
    port: 0,
    token,
    expectedOrigin: 'http://127.0.0.1:5173',
    actions: { getState: () => ({}) }
  });
  await server.start();
  const first = await server.close();
  assert.deepEqual(first, { closed: true });
  const second = await server.close();
  assert.deepEqual(second, { closed: true, alreadyClosed: true });
});

test('close is bounded and force-closes connections when the graceful close never settles', async () => {
  let forced = 0;
  let closeCalls = 0;
  const fakeServer = {
    listening: true,
    closeCallback: null,
    close(cb) {
      closeCalls += 1;
      fakeServer.closeCallback = cb;
    },
    closeAllConnections() { forced += 1; },
    closeIdleConnections() {}
  };
  const server = createSupervisorControlServer({
    port: 0,
    token: 'e'.repeat(64),
    expectedOrigin: 'http://127.0.0.1:5173',
    actions: { getState: () => ({}) },
    createServer: () => fakeServer
  });
  const started = Date.now();
  const result = await server.close({ timeoutMs: 60 });
  const elapsed = Date.now() - started;
  assert.equal(result.closed, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.forced, true, 'closeAllConnections must be the fallback');
  assert.equal(forced, 1);
  assert.equal(closeCalls, 1);
  assert.ok(elapsed >= 40, `the deadline must be observed (elapsed ${elapsed}ms)`);
  assert.ok(elapsed < DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS, 'the custom timeout must be honoured');
  // A late close callback must not settle the promise a second time.
  fakeServer.closeCallback?.();
});

test('close still settles when closeAllConnections is unavailable', async () => {
  const fakeServer = {
    listening: true,
    close() {},
    closeIdleConnections() {}
  };
  const server = createSupervisorControlServer({
    port: 0,
    token: 'f'.repeat(64),
    expectedOrigin: 'http://127.0.0.1:5173',
    actions: { getState: () => ({}) },
    createServer: () => fakeServer
  });
  const result = await server.close({ timeoutMs: 40 });
  assert.equal(result.closed, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.forced, false, 'an unavailable API must not crash or hang');
});
