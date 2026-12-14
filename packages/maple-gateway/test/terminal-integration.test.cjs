'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const srcRoot = path.resolve(__dirname, '..', 'src');
const { createParallelJobScheduler } = require('../src/parallel-job-scheduler.cjs');

function runGateway(requests, extraEnv = {}) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-term-test-'));
  try {
    const res = spawnSync(process.execPath, [path.join(srcRoot, 'server.cjs')], {
      cwd: appData,
      env: {
        ...process.env,
        LOCALAPPDATA: appData,
        MAPLE_LONG_TASKS: '1',
        MAPLE_DURABLE_JOBS: '1',
        MAPLE_OWNER_TRANSPORT_GRANT: '0',
        MAPLE_FEEDBACK_ENABLED: '1',
        MAPLE_FEEDBACK_READ_ENABLED: '1',
        ...extraEnv
      },
      input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });
    return res;
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
}

test('opt-in MAPLE_TERMINAL_ENABLED=1 exposes 51st tool maple_terminal and fails closed without dependencies', () => {
  const res = runGateway([
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_terminal', arguments: { action: 'status' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_command_permissions', arguments: { action: 'status' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'maple_terminal', arguments: { action: 'open', requestKey: 'a'.repeat(32), cols: 100, rows: 30 } } }
  ], { MAPLE_TERMINAL_ENABLED: '1' });

  assert.equal(res.status, 0, `gateway failed: ${res.stderr}`);
  const lines = res.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l));
  const byId = new Map(lines.map(m => [m.id, m]));

  const tools = byId.get(1).result.tools;
  assert.equal(tools.length, 51, `expected 51 tools with terminal enabled, got ${tools.length}`);
  assert.ok(tools.some(t => t.name === 'maple_terminal'));

  const termStatus = JSON.parse(byId.get(2).result.content[0].text);
  assert.equal(termStatus.status, 'BLOCKED');

  // A valid terminal open must pass canonical resource-consent admission, then
  // fail closed at the disabled terminal boundary without a generic approval UI.
  const termOpen = JSON.parse(byId.get(5).result.content[0].text);
  assert.equal(termOpen.status, 'BLOCKED');
  assert.equal(termOpen.reason, 'terminal_disabled');

  const permStatus = JSON.parse(byId.get(3).result.content[0].text);
  assert.ok(permStatus.terminalScope, 'expected terminalScope in maple_command_permissions status');
  assert.equal(permStatus.terminalScope.enabled, false);
});

test('parallel-job-scheduler coordinates terminal reservation, exclusivity, and clean release', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-term-sched-'));
  try {
    const scheduler = createParallelJobScheduler({
      root,
      approve: async () => ({ status: 'DENIED' }),
      approveRepeat: async () => ({ status: 'DENIED' }),
      createManager: require('../src/durable-job-command.cjs').createDurableJobCommand,
      createDiscovery: require('../src/durable-job-discovery.cjs').createJobDiscovery,
      validStart: require('../src/long-task-command.cjs').validStart,
      limits: require('../src/durable-job-limits.cjs').readLocalLimits(),
      common: require('../src/durable-job-common.cjs'),
      maxActive: 4
    });

    assert.equal(scheduler.terminalOccupied(), false);

    const sid1 = 'a'.repeat(64);
    const spec1 = 'b'.repeat(64);
    const lease1 = scheduler.reserveTerminal({ sessionId: sid1, specHash: spec1 });
    assert.equal(lease1.status, 'RESERVED');
    assert.ok(lease1.launchPermit);
    assert.equal(scheduler.terminalOccupied(), true);

    // Second reservation must be refused while first terminal lease is held
    const lease2 = scheduler.reserveTerminal({ sessionId: 'c'.repeat(64), specHash: 'd'.repeat(64) });
    assert.equal(lease2.status, 'BLOCKED');

    // Release frees the slot for a fresh reservation
    assert.equal(lease1.release(), true);
    assert.equal(scheduler.terminalOccupied(), false);

    const lease3 = scheduler.reserveTerminal({ sessionId: 'e'.repeat(64), specHash: 'f'.repeat(64) });
    assert.equal(lease3.status, 'RESERVED');
    assert.equal(lease3.release(), true);
    assert.equal(scheduler.terminalOccupied(), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
