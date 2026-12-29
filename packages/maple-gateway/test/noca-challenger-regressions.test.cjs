'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');

const { createNocaDesktopController } = require('../src/adapters/noca-desktop-bridge.cjs');
const { createNocaBrowserController } = require('../src/adapters/noca-browser-bridge.cjs');
const { createAgentLoop } = require('../src/agent-loop.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { TASK_STATES, createTaskEngine } = require('../src/task-engine.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function generateTlsMaterial(runtimeDir, kind = 'desktop') {
  const probe = kind === 'browser'
    ? createNocaBrowserController({ runtimeDir, defaultPort: 65495 })
    : createNocaDesktopController({ runtimeDir, defaultPort: 65496 });
  await probe.getStatus();
  return {
    certPem: fs.readFileSync(path.join(runtimeDir, 'cert.pem')),
    keyPem: fs.readFileSync(path.join(runtimeDir, 'key.pem')),
    token: fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim(),
  };
}

test('Regression: noca-browser navigate() must reject empty/whitespace URL before ensureSession/backend dispatch', async () => {
  const dir = makeTempDir('maple-reg-url-');
  const { certPem, keyPem, token } = await generateTlsMaterial(dir, 'browser');
  let backendDispatchCount = 0;

  const mockServer = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'unauthorized' }));
      return;
    }
    req.on('data', () => {});
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ready: true, active_sessions: 0 }));
        return;
      }
      backendDispatchCount += 1;
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'should_not_have_reached_backend' }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  try {
    const browser = createNocaBrowserController({ runtimeDir: dir, defaultPort: mockPort });
    for (const badUrl of ['', '   ', undefined]) {
      const res = await browser.navigate({ url: badUrl, ownerApproved: true });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'DENIED');
      assert.equal(res.reason, 'blocked_browser_url_scheme');
      assert.equal(backendDispatchCount, 0, `backend was called for empty/missing url=${JSON.stringify(badUrl)}`);
    }
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Regression: noca-desktop & noca-browser start() must settle promptly when stop() is called mid-startup', async () => {
  const dir = makeTempDir('maple-reg-stop-');
  const dtRt = path.join(dir, 'dt-rt');
  const brRt = path.join(dir, 'br-rt');
  const fakePkg = path.join(dir, 'fake-pkg');
  fs.mkdirSync(dtRt, { recursive: true });
  fs.mkdirSync(brRt, { recursive: true });
  fs.mkdirSync(path.join(fakePkg, 'computer_controller'), { recursive: true });
  fs.writeFileSync(path.join(fakePkg, 'computer_controller', 'run_server.py'), 'import time\ntime.sleep(30)\n');
  fs.writeFileSync(path.join(fakePkg, 'run_server.py'), 'import time\ntime.sleep(30)\n');

  const pyExe = path.resolve(__dirname, '..', '..', 'maple-noca-browser', '.venv', 'Scripts', 'python.exe');
  const fallbackPy = fs.existsSync(pyExe) ? pyExe : (process.platform === 'win32' ? 'python' : 'python3');

  const oldDtPy = process.env.MAPLE_NOCA_PYTHON;
  const oldBrPy = process.env.MAPLE_NOCA_BROWSER_PYTHON;
  process.env.MAPLE_NOCA_PYTHON = fallbackPy;
  process.env.MAPLE_NOCA_BROWSER_PYTHON = fallbackPy;

  const dt = createNocaDesktopController({ packageDir: fakePkg, runtimeDir: dtRt, defaultPort: 59126 });
  const br = createNocaBrowserController({ packageDir: fakePkg, runtimeDir: brRt, defaultPort: 59127 });

  try {
    const dtStart = dt.start({ targetPort: 59126 });
    dtStart.catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    await dt.stop();
    const dtSettled = await Promise.race([
      dtStart.then(() => true, () => true),
      new Promise((r) => setTimeout(() => r(false), 1500)),
    ]);
    assert.equal(dtSettled, true, 'desktop start() hung instead of aborting promptly after stop()');

    const brStart = br.start({ targetPort: 59127 });
    brStart.catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    await br.stop();
    const brSettled = await Promise.race([
      brStart.then(() => true, () => true),
      new Promise((r) => setTimeout(() => r(false), 1500)),
    ]);
    assert.equal(brSettled, true, 'browser start() hung instead of aborting promptly after stop()');
  } finally {
    if (oldDtPy === undefined) delete process.env.MAPLE_NOCA_PYTHON; else process.env.MAPLE_NOCA_PYTHON = oldDtPy;
    if (oldBrPy === undefined) delete process.env.MAPLE_NOCA_BROWSER_PYTHON; else process.env.MAPLE_NOCA_BROWSER_PYTHON = oldBrPy;
    await dt.stop().catch(() => {});
    await br.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Regression: noca-desktop multi-step batch must not collide step idempotency keys for distinct 128-char keys sharing 118-char prefix', async () => {
  const dir = makeTempDir('maple-reg-idem-');
  const { certPem, keyPem, token } = await generateTlsMaterial(dir, 'desktop');
  const seenKeys = [];
  let seq = 0;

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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { ready: true, cleanup_unknown: false, components: [] } }));
        return;
      }
      seenKeys.push(body?.idempotency_key || null);
      seq += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        data: {
          transaction_id: `tx_${seq}`,
          final_successor_state_id: `st_${seq}`,
          results: [{
            index: 0,
            admitted: true,
            grounded: true,
            dispatched: true,
            execution: { status: 'dispatched' },
            verification: { status: 'not_requested' },
            cleanup: { status: 'not_needed' },
            successor_state_id: `st_${seq}`,
          }],
        },
      }));
    });
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  try {
    const noca = createNocaDesktopController({ runtimeDir: dir, defaultPort: mockPort });
    const prefix = 'p'.repeat(118);
    const keyA = prefix + '_ALPHA_123'; // 128 chars
    const keyB = prefix + '_BRAVO_999'; // 128 chars

    await noca.act({
      ownerApproved: true,
      stateId: 'st_base',
      idempotency_key: keyA,
      actions: [{ type: 'key', key: 'a' }, { type: 'key', key: 'b' }],
    });
    await noca.act({
      ownerApproved: true,
      stateId: 'st_base',
      idempotency_key: keyB,
      actions: [{ type: 'key', key: 'a' }, { type: 'key', key: 'b' }],
    });

    assert.equal(seenKeys.length, 4);
    assert.notEqual(seenKeys[0], seenKeys[2], 'distinct 128-char batch idempotency keys collided on step 0');
    assert.notEqual(seenKeys[1], seenKeys[3], 'distinct 128-char batch idempotency keys collided on step 1');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Regression: agent-loop receipt for VERIFICATION_FAILED after dispatched NOCA action must record sideEffectCommitted=YES', async () => {
  const dir = makeTempDir('maple-reg-vf-');
  try {
    const taskStore = createTaskStore({ coordinationDir: dir });
    const taskEngine = createTaskEngine({ taskStore });
    const receiptStore = createReceiptStore({ coordinationDir: dir });
    const ownerCtx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

    const plan = [
      {
        stepId: 's1',
        title: 'Press key with verifyAfter',
        tool: 'maple_noca_act',
        canonicalTool: 'maple_noca_act',
        riskRank: 3,
        capability: 'desktop.act',
        args: { app: 'firefox', verifyAfter: true, actions: [{ type: 'key', key: 'shift' }] },
        expectedOutcome: 'UI changes',
      },
    ];
    const { task } = taskEngine.createTask({ goal: 'Verify failed side effect tracking', plan }, ownerCtx);
    taskEngine.transitionTask(task.taskId, { toStatus: TASK_STATES.RUNNING, plan, reason: 'preplanned' }, ownerCtx);

    const agentLoop = createAgentLoop({
      taskEngine,
      providerRouter: {
        executeCompletion: async () => ({
          ok: true,
          assistantText: JSON.stringify({
            schema: 'maple.agent.decision/1',
            action: 'fail',
            reason: 'post_action_verification_failed',
          }),
        }),
      },
      receiptStore,
      dispatchAgentTool: async ({ method }) => {
        if (method === 'tools/list') {
          return { jsonrpc: '2.0', id: 'list', result: { tools: [] } };
        }
        return {
          jsonrpc: '2.0',
          id: 'c',
          result: {
            isError: true,
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: false,
                status: 'VERIFICATION_FAILED',
                tool: 'maple_noca_act',
                error: 'post_action_verification_failed',
                data: {
                  ok: false,
                  status: 'VERIFICATION_FAILED',
                  completed: 1,
                  total: 1,
                  successorStateId: 'st_after',
                  verification: {
                    requested: true,
                    verified: false,
                    changed: false,
                    summary: 'no_observable_change_detected',
                  },
                },
              }),
            }],
          },
        };
      },
    });

    await agentLoop.enqueue(task.taskId, ownerCtx);
    agentLoop.shutdown();

    const receipts = receiptStore.listReceipts({ taskId: task.taskId });
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].outcome, 'OBSERVED_DIFFERENT');
    assert.equal(receipts[0].sideEffectCommitted, 'YES');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
