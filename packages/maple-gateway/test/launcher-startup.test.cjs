'use strict';
// Phase 2: Windows launcher and supervisor admission lock.
// These tests never spawn a real supervisor: process control is injected so the launcher's
// decisions (reuse, report, fail closed, detached spawn arguments) are verified directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_PORTS,
  EXIT_GATEWAY_STOPPED,
  EXIT_OK,
  EXIT_PORT_CONFLICT,
  defaultStateDir,
  exitCodeForResult,
  logFilePath,
  parseLauncherArgs,
  runLauncher,
  spawnSupervisorDetached
} = require('../scripts/start-maple.cjs');
const {
  acquireLifetimeLock,
  readLockInfo,
  supervisorLockPathForDir
} = require('../src/file-lock.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PS1 = path.join(__dirname, '..', 'scripts', 'start-maple-local.ps1');
const MAPLE_CMD = path.join(REPO_ROOT, 'Maple.cmd');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeViteStub() {
  const dir = makeTempDir('maple-launcher-vite-');
  const file = path.join(dir, 'vite.js');
  fs.writeFileSync(file, '// stub\n');
  return file;
}

function probeStub(routes) {
  return async (port, pathname) => {
    const key = `${port}${pathname}`;
    const hit = routes[key];
    if (!hit) return { reachable: false, status: 0, body: '' };
    if (typeof hit === 'function') return hit();
    return hit;
  };
}

function baseOptions(overrides = {}) {
  return {
    stateDir: makeTempDir('maple-launcher-state-'),
    ports: { ...DEFAULT_PORTS, hub: 49121, oauth: 0, control: 49123, ui: 49127, lifecycle: 0 },
    nodeVersion: '22.11.0',
    viteBin: makeViteStub(),
    stdout: () => {},
    showError: () => {},
    sleep: async () => {},
    ...overrides
  };
}

test('default state directory is the unified supervisor state directory', () => {
  const dir = defaultStateDir({ LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' });
  assert.equal(dir, path.join('C:\\Users\\test\\AppData\\Local', 'Maple', 'bridge', 'handover-unified'));
});

test('launcher arguments parse ports and state directory', () => {
  const parsed = parseLauncherArgs([
    '--state-dir', 'C:\\tmp\\state',
    '--hub-port', '49101',
    '--control-port', '49102',
    '--ui-port', '49103'
  ]);
  assert.equal(parsed.stateDir, 'C:\\tmp\\state');
  assert.equal(parsed.hubPort, 49101);
  assert.equal(parsed.controlPort, 49102);
  assert.equal(parsed.uiPort, 49103);
});

test('exit codes distinguish success, stopped gateway and port conflicts', () => {
  assert.equal(exitCodeForResult({ status: 'started' }), EXIT_OK);
  assert.equal(exitCodeForResult({ status: 'already_running' }), EXIT_OK);
  assert.equal(exitCodeForResult({ status: 'gateway_stopped' }), EXIT_GATEWAY_STOPPED);
  assert.equal(exitCodeForResult({ status: 'port_conflict' }), EXIT_PORT_CONFLICT);
  assert.equal(exitCodeForResult({ status: 'error' }), 1);
});

test('log path is dated and lives under the state directory', () => {
  const file = logFilePath('C:\\tmp\\state', Date.UTC(2026, 11, 9, 12, 0, 0));
  assert.match(file, /logs[\\/]supervisor-2026-12-09T12-00-00-000Z\.log$/);
});

test('healthy instance is reused: no spawn, browser opens', async () => {
  const opened = [];
  let spawned = false;
  const result = await runLauncher(baseOptions({
    ports: { hub: 49121, oauth: 0, control: 49123, ui: 49127, lifecycle: 0 },
    probe: probeStub({
      '49121/health': { reachable: true, status: 200, body: '{"status":"ok"}' },
      '49127/': { reachable: true, status: 200, body: '<html></html>' }
    }),
    spawnSupervisorImpl: () => { spawned = true; return { pid: 1 }; },
    openUrlImpl: url => opened.push(url)
  }));
  assert.equal(result.status, 'already_running');
  assert.equal(spawned, false);
  assert.deepEqual(opened, ['http://127.0.0.1:49127']);
});

test('alive supervisor with a stopped gateway is reported, not started', async () => {
  const opened = [];
  const errors = [];
  let spawned = false;
  const stateDir = makeTempDir('maple-launcher-supervised-');
  fs.writeFileSync(supervisorLockPathForDir(stateDir), JSON.stringify({
    lockToken: 'test-token',
    pid: process.pid,
    createdAt: Date.now()
  }));

  const result = await runLauncher(baseOptions({
    stateDir,
    probe: probeStub({
      '49127/': { reachable: true, status: 200, body: '<html></html>' }
    }),
    spawnSupervisorImpl: () => { spawned = true; return { pid: 1 }; },
    openUrlImpl: url => opened.push(url),
    showError: (title, message) => errors.push({ title, message })
  }));

  assert.equal(result.status, 'gateway_stopped');
  assert.equal(spawned, false);
  assert.equal(result.existing.supervisorAlive, true);
  assert.deepEqual(opened, ['http://127.0.0.1:49127']);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Gateway is stopped/);
});

test('nothing running spawns one detached supervisor and opens the UI when ready', async () => {
  const calls = [];
  const opened = [];
  const errors = [];
  let ready = false;
  const result = await runLauncher(baseOptions({
    probe: async (port, pathname) => {
      if (!ready) return { reachable: false, status: 0, body: '' };
      if (pathname === '/health') return { reachable: true, status: 200, body: '{"status":"ok"}' };
      return { reachable: true, status: 200, body: '<html></html>' };
    },
    spawnSupervisorImpl: args => {
      calls.push(args);
      ready = true;
      return { pid: 4242, logPath: args.logPath };
    },
    openUrlImpl: url => opened.push(url),
    showError: (...args) => errors.push(args),
    now: (() => { let t = 0; return () => (t += 10); })(),
    readyTimeoutMs: 5000
  }));

  assert.equal(result.status, 'started');
  assert.equal(calls.length, 1);
  assert.deepEqual(opened, ['http://127.0.0.1:49127']);
  assert.equal(errors.length, 0);
});

test('spawned supervisor arguments are local-only, detached and never contain a credential', () => {
  const captured = [];
  const stateDir = makeTempDir('maple-launcher-spawn-');
  const logPath = path.join(stateDir, 'logs', 'supervisor-test.log');
  const result = spawnSupervisorDetached({
    stateDir,
    ports: { hub: 49221, oauth: 0, control: 49223, ui: 49227, lifecycle: 0 },
    logPath,
    spawnImpl: (command, args, options) => {
      captured.push({ command, args, options });
      return { pid: 999, unref: () => {} };
    }
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0].command, process.execPath);
  assert.equal(captured[0].options.detached, true);
  assert.equal(captured[0].options.windowsHide, true);
  assert.equal(captured[0].options.stdio[0], 'ignore');
  const args = captured[0].args;
  assert.ok(args.includes('--no-tunnel'));
  assert.ok(args.includes('--no-browser'));
  assert.equal(args[args.indexOf('--state-dir') + 1], stateDir);
  assert.equal(args[args.indexOf('--hub-port') + 1], '49221');
  assert.equal(args[args.indexOf('--control-port') + 1], '49223');
  assert.equal(args[args.indexOf('--ui-port') + 1], '49227');
  assert.equal(result.pid, 999);
  assert.equal(args.join(' ').includes('CONTROL_PLANE_API_KEY'), false);
});

test('readiness timeout reports the log path and does not open the UI', async () => {
  const opened = [];
  const errors = [];
  const result = await runLauncher(baseOptions({
    probe: async () => ({ reachable: false, status: 0, body: '' }),
    spawnSupervisorImpl: args => ({ pid: 5150, logPath: args.logPath }),
    isPidAliveFn: () => true,
    openUrlImpl: url => opened.push(url),
    showError: (...args) => errors.push(args),
    now: (() => { let t = 0; return () => (t += 20); })(),
    readyTimeoutMs: 200,
    pollIntervalMs: 5
  }));

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'timeout');
  assert.match(result.logPath, /supervisor-.*\.log$/);
  assert.equal(opened.length, 0);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][1]), /Timed out waiting for Maple/);
});

test('supervisor exit during startup is reported truthfully', async () => {
  const errors = [];
  const result = await runLauncher(baseOptions({
    probe: async () => ({ reachable: false, status: 0, body: '' }),
    spawnSupervisorImpl: args => ({ pid: 6001, logPath: args.logPath }),
    isPidAliveFn: () => false,
    showError: (...args) => errors.push(args),
    now: (() => { let t = 0; return () => (t += 20); })()
  }));

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'supervisor_exited');
  assert.match(String(errors[0][1]), /supervisor exited/i);
});

test('occupied ports with no healthy Maple fail closed without spawning', async () => {
  let spawned = false;
  const result = await runLauncher(baseOptions({
    probe: probeStub({
      '49121/health': { reachable: true, status: 500, body: 'not maple' },
      '49127/': { reachable: true, status: 200, body: '<html></html>' }
    }),
    spawnSupervisorImpl: () => { spawned = true; return { pid: 1 }; },
    showError: () => {}
  }));

  assert.equal(result.status, 'port_conflict');
  assert.equal(spawned, false);
});

test('missing Control Center dependencies fail before any spawn', async () => {
  let spawned = false;
  const result = await runLauncher(baseOptions({
    viteBin: path.join(makeTempDir('maple-launcher-missing-'), 'absent', 'vite.js'),
    probe: async () => ({ reachable: false, status: 0, body: '' }),
    spawnSupervisorImpl: () => { spawned = true; return { pid: 1 }; },
    showError: () => {}
  }));

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'control_center_dependencies_missing');
  assert.equal(spawned, false);
  assert.match(result.installHint, /npm --prefix/);
});

test('unsupported Node.js version fails before any spawn', async () => {
  let spawned = false;
  const result = await runLauncher(baseOptions({
    nodeVersion: '20.11.0',
    probe: async () => ({ reachable: false, status: 0, body: '' }),
    spawnSupervisorImpl: () => { spawned = true; return { pid: 1 }; },
    showError: () => {}
  }));

  assert.equal(result.status, 'error');
  assert.equal(result.code, 'node_version_unsupported');
  assert.equal(spawned, false);
});

// ---- admission lock -----------------------------------------------------------------------

test('lifetime lock is exclusive, recoverable and releasable', () => {
  const dir = makeTempDir('maple-lock-');
  const lockPath = supervisorLockPathForDir(dir);

  const first = acquireLifetimeLock({ lockPath });
  assert.equal(first.ok, true);
  assert.equal(first.pid, process.pid);

  const second = acquireLifetimeLock({ lockPath });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'already_held_by_this_process');

  assert.equal(first.release().released, true);
  assert.equal(fs.existsSync(lockPath), false);

  const third = acquireLifetimeLock({ lockPath });
  assert.equal(third.ok, true);
  third.release();
});

test('a lock held by a live process blocks a second process', async () => {
  const dir = makeTempDir('maple-lock-live-');
  const lockPath = supervisorLockPathForDir(dir);
  const fileLockPath = path.resolve(__dirname, '..', 'src', 'file-lock.cjs');
  const childCode = `
    const { acquireLifetimeLock } = require(${JSON.stringify(fileLockPath)});
    const res = acquireLifetimeLock({ lockPath: ${JSON.stringify(lockPath)} });
    process.stdout.write(JSON.stringify({ ok: res.ok, pid: res.pid }) + '\\n');
    setTimeout(() => { res.release(); process.exit(0); }, 6000);
  `;
  const child = spawn(process.execPath, ['-e', childCode], { stdio: ['ignore', 'pipe', 'pipe'] });
  const line = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('child_acquire_timeout')), 10000);
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const idx = buffer.indexOf('\n');
      if (idx >= 0) {
        clearTimeout(timer);
        resolve(buffer.slice(0, idx));
      }
    });
    child.once('error', err => { clearTimeout(timer); reject(err); });
  });
  try {
    const parsed = JSON.parse(line);
    assert.equal(parsed.ok, true);
    const blocked = acquireLifetimeLock({ lockPath });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'already_running');
    assert.equal(blocked.pid, child.pid);
  } finally {
    child.kill();
  }
});

test('a lock whose recorded PID is dead is reclaimed', () => {
  const dir = makeTempDir('maple-lock-stale-');
  const lockPath = supervisorLockPathForDir(dir);
  fs.writeFileSync(lockPath, JSON.stringify({ lockToken: 'stale-token-0001', pid: 999999, createdAt: Date.now() }));

  const acquired = acquireLifetimeLock({ lockPath, isPidDeadFn: () => true });
  assert.equal(acquired.ok, true);
  acquired.release();
});

test('malformed lock metadata is never reclaimed', () => {
  const dir = makeTempDir('maple-lock-malformed-');
  const lockPath = supervisorLockPathForDir(dir);
  fs.writeFileSync(lockPath, '{not-json');

  const acquired = acquireLifetimeLock({ lockPath });
  assert.equal(acquired.ok, false);
  assert.match(acquired.reason, /^existing_lock_/);
  const info = readLockInfo(lockPath);
  assert.equal(info.ok, false);
});

// ---- launcher artifacts -------------------------------------------------------------------

test('Maple.cmd exists and delegates to the Node launcher', () => {
  const content = fs.readFileSync(MAPLE_CMD, 'utf8');
  assert.match(content, /start-maple\.cjs/);
  assert.match(content, /where node/);
});

test('start-maple-local.ps1 parses and supports explicit tunnel opt-in', () => {
  const content = fs.readFileSync(PS1, 'utf8');
  assert.match(content, /\[switch\]\$EnableTunnel/);
  assert.match(content, /--tunnel/);
  assert.match(content, /--no-tunnel/);

  const escaped = PS1.replace(/'/g, "''");
  const res = spawnSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$errors=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escaped}',[ref]$null,[ref]$errors); if ($errors.Count -gt 0) { $errors[0].Message; exit 1 } else { exit 0 }`
  ], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(res.status, 0, `PowerShell parse failed: ${res.stdout}${res.stderr}`);
});
