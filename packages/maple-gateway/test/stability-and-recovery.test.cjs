'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { createAuditLogger } = require('../src/audit-log.cjs');
const { createDurableJobCommand } = require('../src/durable-job-command.cjs');

test('audit logger rotates events.jsonl to events.1.jsonl when maxBytes is exceeded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-audit-rot-'));
  try {
    const logger = createAuditLogger({ dir, maxBytes: 200 });
    for (let i = 1; i <= 4; i++) {
      logger.observeRequest({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'maple_status', arguments: { seq: i } } });
      logger.observeReply({ jsonrpc: '2.0', id: i, result: { isError: false, content: [{ type: 'text', text: '{"status":"AVAILABLE"}' }] } });
    }
    assert.ok(fs.existsSync(path.join(dir, 'events.jsonl')), 'active events.jsonl missing');
    assert.ok(fs.existsSync(path.join(dir, 'events.1.jsonl')), 'rotated events.1.jsonl missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('maple_status exposes gatewayHealth metadata without altering existing fields', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-health-test-'));
  try {
    const res = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'src', 'server.cjs')], {
      cwd: appData,
      env: { ...process.env, LOCALAPPDATA: appData, MAPLE_LONG_TASKS: '1', MAPLE_DURABLE_JOBS: '1', MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }) + '\n',
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, res.stderr);
    const msg = JSON.parse(res.stdout.trim());
    const status = JSON.parse(msg.result.content[0].text);
    const pkgVersion = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).version;
    assert.equal(status.status, 'AVAILABLE');
    assert.equal(status.gatewayHealth.version, pkgVersion);
    assert.equal(status.gatewayHealth.releaseDir, 'src');
    assert.equal(status.gatewayHealth.childAlive, true);
    assert.equal(status.gatewayHealth.auditLogActive, true);
    assert.equal(status.gatewayHealth.terminalEnabled, false);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('durable job worker verifies Windows process-tree stop on cancellation and releases slot', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-job-cancel-'));
  try {
    const mgr = createDurableJobCommand({
      root,
      approve: async () => ({ status: 'APPROVED' })
    });
    const started = await mgr.handle({
      action: 'start',
      program: process.execPath,
      args: ['-e', 'setInterval(()=>{}, 1000)'],
      cwd: root,
      timeoutMs: 15000,
      requestKey: 'a'.repeat(32)
    });
    assert.ok(['STARTING', 'RUNNING'].includes(started.status), `start failed: ${JSON.stringify(started)}`);
    const jobId = started.jobId;

    // Wait briefly for worker to enter RUNNING
    let current = null;
    for (let i = 0; i < 40; i++) {
      current = await mgr.handle({ action: 'status', jobId });
      if (current.status === 'RUNNING') break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(current.status, 'RUNNING', `expected RUNNING, got ${JSON.stringify(current)}`);

    // Request cancellation and verify clean termination + lock release
    const cancelRes = await mgr.handle({ action: 'cancel', jobId });
    assert.ok(['STOPPING', 'CANCEL_REQUESTED', 'CANCELLED'].includes(cancelRes.status), `unexpected cancel result: ${JSON.stringify(cancelRes)}`);

    let finalState = null;
    for (let i = 0; i < 60; i++) {
      finalState = await mgr.handle({ action: 'status', jobId });
      if (['CANCELLED', 'TIMED_OUT', 'FAILED', 'SUCCEEDED', 'UNKNOWN'].includes(finalState.status)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(finalState.status, 'CANCELLED', `expected CANCELLED, got ${JSON.stringify(finalState)}`);
    if (process.platform === 'win32') {
      assert.equal(finalState.cleanup, 'TREE_STOP_VERIFIED', `expected TREE_STOP_VERIFIED, got ${finalState.cleanup}`);
    }

    // Verify slot is NOT wedged: a second quick job must succeed immediately
    const second = await mgr.handle({
      action: 'start',
      program: process.execPath,
      args: ['-e', 'console.log("slot-clear")'],
      cwd: root,
      timeoutMs: 10000,
      requestKey: 'b'.repeat(32)
    });
    assert.ok(['STARTING', 'RUNNING', 'SUCCEEDED'].includes(second.status), `slot was wedged after cancel: ${JSON.stringify(second)}`);
    let secondFinal = null;
    for (let i = 0; i < 50; i++) {
      secondFinal = await mgr.handle({ action: 'status', jobId: second.jobId });
      if (secondFinal.status === 'SUCCEEDED') break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(secondFinal.status, 'SUCCEEDED');
  } finally {
    await new Promise(r => setTimeout(r, 250));
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
});
