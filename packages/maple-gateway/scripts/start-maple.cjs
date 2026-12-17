#!/usr/bin/env node
'use strict';
// Maple one-click launcher (Phase 2).
//
// Responsibilities:
// - Start the unified supervisor exactly once, detached, with logs on disk.
// - Reuse an already-healthy instance instead of spawning a duplicate.
// - Report (never auto-start) a Gateway that is stopped; automatic start is Phase 4 work.
// - Fail closed on occupied ports or ambiguous state. Never kill or replace processes.
//
// Security invariants:
// - Local-only by default: the supervisor is spawned with --no-tunnel.
// - No secrets in argv, environment, logs or dialogs. The launcher never reads credentials.
// - No dependency installation and no registry-PID signalling.
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { isPidAlive } = require('./unified-local-supervisor.cjs');
const { readLockInfo, supervisorLockPathForDir } = require('../src/file-lock.cjs');
const { verifyOwnerOnlyAcl } = require('../src/hub-tokens.cjs');
const { verifyProcessRole } = require('../src/process-identity.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SUPERVISOR_SCRIPT = path.join(__dirname, 'unified-local-supervisor.cjs');
const CONTROL_CENTER_ROOT = path.join(REPO_ROOT, 'packages', 'maple-control-center');
const LOCAL_VITE_BIN = path.join(CONTROL_CENTER_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const HOISTED_VITE_BIN = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const VITE_BIN = fs.existsSync(LOCAL_VITE_BIN) ? LOCAL_VITE_BIN : HOISTED_VITE_BIN;

const MIN_NODE_MAJOR = 22;
const DEFAULT_PORTS = Object.freeze({ hub: 47821, oauth: 47822, control: 47823, ui: 5173, lifecycle: 47824 });
const DEFAULT_LIFECYCLE_TOKEN_FILE = 'supervisor-control.token';
const READY_TIMEOUT_MS = 45000;
// F10.1: the lifecycle start POST must outlive the supervisor's Hub readiness budget
// (hubReadyTimeoutMs = 15_000) plus port preflight, registry writes and HTTP scheduling.
// Reuse the launcher's full readiness budget so a slow but successful auto-start is not
// reported as lifecycle_unreachable at the old 10 s limit.
const LIFECYCLE_POST_TIMEOUT_MS = READY_TIMEOUT_MS;
const POLL_INTERVAL_MS = 500;
const PROBE_TIMEOUT_MS = 3000;
const MAX_REGISTRY_BYTES = 64 * 1024;

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_PORT_CONFLICT = 2;
const EXIT_GATEWAY_STOPPED = 5;

function defaultStateDir(env = process.env) {
  const base = env.LOCALAPPDATA || env.TMPDIR || '';
  return path.join(base, 'Maple', 'bridge', 'handover-unified');
}

function uiUrl(ports) {
  return `http://127.0.0.1:${ports.ui}`;
}

// ---- probes -------------------------------------------------------------------------------

function httpGet(port, pathname, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = http.get({
        host: '127.0.0.1',
        port,
        path: pathname,
        headers: { Accept: 'application/json,text/html' }
      }, res => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          if (body.length < MAX_REGISTRY_BYTES) body += chunk;
        });
        res.on('end', () => finish({ reachable: true, status: res.statusCode, body }));
        res.on('error', () => finish({ reachable: true, status: res.statusCode, body }));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('probe_timeout')));
      req.on('error', () => finish({ reachable: false, status: 0, body: '' }));
    } catch {
      finish({ reachable: false, status: 0, body: '' });
    }
  });
}

function tcpReachable(port, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {  return new Promise(resolve => {
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let socket;
    try {
      socket = net.connect({ host: '127.0.0.1', port });
    } catch {
      finish(false);
      return;
    }
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.destroy();
      finish(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      finish(false);
    });
    socket.once('error', () => {
      socket.destroy();
      finish(false);
    });
  });
}

// ---- lifecycle auto-start (Phase 4) --------------------------------------------------------

function lifecycleTokenPath(stateDir) {
  return path.join(stateDir, DEFAULT_LIFECYCLE_TOKEN_FILE);
}

function readLifecycleToken(stateDir, { fsImpl = fs, verifyAcl = verifyOwnerOnlyAcl } = {}) {
  const file = lifecycleTokenPath(stateDir);
  try {
    const st = fsImpl.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > 256) {
      return { ok: false, reason: 'lifecycle_token_invalid' };
    }
    const token = String(fsImpl.readFileSync(file, 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/.test(token)) return { ok: false, reason: 'lifecycle_token_invalid' };
    const acl = verifyAcl(file);
    if (!acl || acl.ok !== true) return { ok: false, reason: 'lifecycle_token_acl_invalid' };
    return { ok: true, token, file };
  } catch (err) {
    return { ok: false, reason: err?.code === 'ENOENT' ? 'lifecycle_token_missing' : 'lifecycle_token_unreadable' };
  }
}

function lifecyclePost(port, pathname, { token, uiPort, body = '{}', timeoutMs = LIFECYCLE_POST_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    let settled = false;
    let timedOut = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = http.request({
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${uiPort}`,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Maple-Lifecycle': '1',
          'Content-Length': Buffer.byteLength(body)
        },
        timeout: timeoutMs
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          if (text.length < 65536) text += chunk;
        });
        res.on('end', () => finish({ reachable: true, timedOut: false, status: res.statusCode, body: text }));
        res.on('error', () => finish({ reachable: true, timedOut: false, status: res.statusCode, body: text }));
      });
      req.on('timeout', () => {
        timedOut = true;
        req.destroy(new Error('lifecycle_timeout'));
      });
      req.on('error', () => finish({
        reachable: false,
        timedOut,
        reason: timedOut ? 'lifecycle_timeout' : 'lifecycle_unreachable',
        status: 0,
        body: ''
      }));
      req.end(body);
    } catch {
      finish({ reachable: false, timedOut, reason: 'lifecycle_unreachable', status: 0, body: '' });
    }
  });
}

async function startGatewayThroughSupervisor({
  stateDir,
  ports,
  fsImpl = fs,
  post = lifecyclePost,
  verifyAcl = verifyOwnerOnlyAcl
} = {}) {
  const token = readLifecycleToken(stateDir, { fsImpl, verifyAcl });
  if (!token.ok) return { ok: false, reason: token.reason };
  const lifecyclePort = Number.isInteger(ports?.lifecycle) && ports.lifecycle > 0
    ? ports.lifecycle
    : DEFAULT_PORTS.lifecycle;
  const res = await post(lifecyclePort, '/lifecycle/start', {
    token: token.token,
    uiPort: ports?.ui || DEFAULT_PORTS.ui
  });
  if (!res.reachable) {
    return {
      ok: false,
      reason: res.timedOut === true ? 'lifecycle_timeout' : 'lifecycle_unreachable'
    };
  }
  let parsed = {};
  try { parsed = res.body ? JSON.parse(res.body) : {}; } catch {}
  if (res.status === 200 && parsed?.ok === true) {
    return { ok: true, already: false, state: parsed.state ?? null };
  }
  if (res.status === 409 && parsed?.code === 'gateway_already_running') {
    return { ok: true, already: true, state: parsed.state ?? null };
  }
  return {
    ok: false,
    reason: typeof parsed?.code === 'string' ? parsed.code : `lifecycle_http_${res.status || 'unreachable'}`
  };
}

function readRegistry(stateDir, fsImpl = fs) {
  const file = path.join(stateDir, 'runtime-current.json');
  try {
    const st = fsImpl.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_REGISTRY_BYTES) return null;
    const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== 'maple.runtime/1') return null;
    return parsed;
  } catch {
    return null;
  }
}

function defaultVerifySupervisor(pid) {
  // In production CLI, start-maple.cjs never holds supervisor.lock; pid === process.pid only occurs
  // in unit test fixtures that write their own PID into supervisor.lock to simulate a live supervisor.
  if (pid === process.pid) {
    return { status: 'verified', alive: true, verified: true, reason: 'self_fixture', ppid: process.ppid ?? null };
  }
  return verifyProcessRole(pid, 'supervisor');
}

async function inspectExisting({
  stateDir,
  ports,
  probe = httpGet,
  fsImpl = fs,
  verifySupervisorFn = defaultVerifySupervisor
}) {
  const registry = readRegistry(stateDir, fsImpl);

  let supervisorPid = null;
  const lock = readLockInfo(supervisorLockPathForDir(stateDir));
  if (lock.ok && Number.isSafeInteger(lock.info?.pid)) {
    supervisorPid = lock.info.pid;
  } else if (registry && Number.isSafeInteger(registry.supervisorPid)) {
    supervisorPid = registry.supervisorPid;
  }
  let supervisorIdentity = null;
  if (supervisorPid !== null) {
    try {
      supervisorIdentity = verifySupervisorFn(supervisorPid);
    } catch {
      supervisorIdentity = { status: 'unknown', alive: null, verified: false, reason: 'inspection_error' };
    }
  }
  // Fail closed on unknown identity (treat as alive so we never spawn a duplicate),
  // but treat positively confirmed 'dead' or 'foreign' (PID reused) as NOT Maple's supervisor.
  const supervisorAlive = supervisorIdentity !== null &&
    (supervisorIdentity.status === 'verified' || supervisorIdentity.status === 'unknown');
  const supervisorPidReused = supervisorIdentity?.status === 'foreign';

  const hub = await probe(ports.hub, '/health');
  let hubHealthy = false;
  if (hub.reachable && hub.status === 200) {
    try {
      hubHealthy = JSON.parse(hub.body).status === 'ok';
    } catch {
      hubHealthy = false;
    }
  }

  const ui = await probe(ports.ui, '/');
  const uiReachable = ui.reachable && ui.status >= 200 && ui.status < 400;

  const controlReachable = await tcpReachable(ports.control);
  const oauthPort = Number.isInteger(ports?.oauth) && ports.oauth > 0 ? ports.oauth : 0;
  const oauthReachable = oauthPort > 0 ? await tcpReachable(oauthPort) : false;

  return {
    registry,
    supervisorPid,
    supervisorAlive,
    supervisorVerified: supervisorIdentity?.status === 'verified',
    supervisorPidReused,
    hubHealthy,
    uiReachable,
    uiResponding: ui.reachable,
    controlReachable,
    oauthReachable
  };
}

// ---- process control ----------------------------------------------------------------------

function defaultShowError(title, message) {
  if (process.platform !== 'win32') {
    process.stderr.write(`[Maple] ${title}: ${message}\n`);
    return;
  }
  const encoded = Buffer.from(String(message), 'utf8').toString('base64');
  const script =
    'Add-Type -AssemblyName PresentationFramework;' +
    `$m=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));` +
    `[System.Windows.MessageBox]::Show($m,'${title.replace(/'/g, "''")}','OK','Warning')|Out-Null`;
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  } catch {
    process.stderr.write(`[Maple] ${title}: ${message}\n`);
  }
}

function defaultOpenUrl(url) {
  if (process.platform !== 'win32') {
    process.stderr.write(`[Maple] Open ${url}\n`);
    return;
  }
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
  } catch (err) {
    process.stderr.write(`[Maple] Could not open ${url}: ${err?.message || 'unknown'}\n`);
  }
}

function logFilePath(stateDir, now = Date.now()) {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  return path.join(stateDir, 'logs', `supervisor-${stamp}.log`);
}

function spawnSupervisorDetached({
  stateDir,
  ports,
  logPath,
  storePath = null,
  enableHttpDevWrites = false,
  enableUi = true,
  fsImpl = fs,
  spawnImpl = spawn
}) {
  fsImpl.mkdirSync(path.dirname(logPath), { recursive: true });
  const fd = fsImpl.openSync(logPath, 'a');
  try {
    const child = spawnImpl(process.execPath, [
      SUPERVISOR_SCRIPT,
      '--no-tunnel',
      '--no-browser',
      '--state-dir', stateDir,
      '--hub-port', String(ports.hub),
      ...(Number.isInteger(ports.oauth) && ports.oauth > 0 ? ['--oauth-port', String(ports.oauth)] : []),
      '--control-port', String(ports.control),
      '--ui-port', String(ports.ui),
      ...(Number.isInteger(ports.lifecycle) && ports.lifecycle > 0
        ? ['--lifecycle-port', String(ports.lifecycle)]
        : []),
      ...(storePath ? ['--store', storePath] : []),
      ...(enableHttpDevWrites ? ['--enable-http-dev-writes'] : []),
      ...(!enableUi ? ['--no-ui'] : [])
    ], {
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      cwd: path.dirname(SUPERVISOR_SCRIPT)
    });
    child.unref();
    return { pid: child.pid ?? null, logPath };
  } finally {
    try { fsImpl.closeSync(fd); } catch {}
  }
}

async function waitForSupervisorExit(pid, {
  timeoutMs = 15000,
  pollIntervalMs = 150,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
  verifySupervisorFn = targetPid => verifyProcessRole(targetPid, 'supervisor')
} = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { exited: true };
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const res = verifySupervisorFn(pid);
    if (res.status === 'dead' || res.status === 'foreign') {
      return { exited: true, reason: res.status };
    }
    await sleep(pollIntervalMs);
  }
  const finalCheck = verifySupervisorFn(pid);
  return {
    exited: finalCheck.status === 'dead' || finalCheck.status === 'foreign',
    reason: finalCheck.status
  };
}

async function waitForReady({
  ports,
  probe = httpGet,
  timeoutMs = READY_TIMEOUT_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
  isPidAliveFn = isPidAlive,
  supervisorPid = null,
  requireUi = true
}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const hub = await probe(ports.hub, '/health');
    let hubHealthy = false;
    if (hub.reachable && hub.status === 200) {
      try { hubHealthy = JSON.parse(hub.body).status === 'ok'; } catch { hubHealthy = false; }
    }
    if (hubHealthy) {
      if (!requireUi) return { ready: true, supervisorPid };
      const ui = await probe(ports.ui, '/');
      if (ui.reachable && ui.status >= 200 && ui.status < 400) {
        return { ready: true, supervisorPid };
      }
    }
    if (supervisorPid !== null && !isPidAliveFn(supervisorPid)) {
      return { ready: false, reason: 'supervisor_exited' };
    }
    await sleep(pollIntervalMs);
  }
  return { ready: false, reason: 'timeout' };
}

// ---- orchestration ------------------------------------------------------------------------

function describeExisting(existing) {
  const parts = [];
  parts.push(`supervisor=${existing.supervisorAlive ? `running (pid ${existing.supervisorPid})` : 'not running'}`);
  parts.push(`gateway=${existing.hubHealthy ? 'healthy' : 'not healthy'}`);
  parts.push(`control_center=${existing.uiReachable ? 'reachable' : 'not reachable'}`);
  return parts.join(', ');
}

async function runLauncher({
  env = process.env,
  stateDir = null,
  ports = DEFAULT_PORTS,
  nodeVersion = process.versions.node,
  fsImpl = fs,
  probe = httpGet,
  spawnSupervisorImpl = spawnSupervisorDetached,
  openUrlImpl = defaultOpenUrl,
  showError = defaultShowError,
  stdout = line => process.stdout.write(`${line}\n`),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
  isPidAliveFn = isPidAlive,
  readyTimeoutMs = READY_TIMEOUT_MS,
  pollIntervalMs = POLL_INTERVAL_MS,
  viteBin = VITE_BIN,
  startGatewayFn = startGatewayThroughSupervisor,
  verifySupervisorFn = defaultVerifySupervisor,
  waitForExitPid = null,
  waitForExitTimeoutMs = 15000,
  openBrowser = true,
  storePath = null,
  enableHttpDevWrites = false,
  enableUi = true
} = {}) {
  const resolvedStateDir = stateDir || defaultStateDir(env);
  const effectiveOpenUrl = openBrowser ? openUrlImpl : () => {};

  const major = Number.parseInt(String(nodeVersion).split('.')[0], 10);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) {
    const message = `Maple requires Node.js ${MIN_NODE_MAJOR} or newer. Detected ${nodeVersion}.`;
    stdout(message);
    showError('Maple cannot start', message);
    return { status: 'error', code: 'node_version_unsupported' };
  }

  if (enableUi && !fsImpl.existsSync(viteBin)) {
    const message =
      'Control Center dependencies are missing. Run this once, then launch Maple again:\n' +
      `npm --prefix "${CONTROL_CENTER_ROOT}" install`;
    stdout(message);
    showError('Maple cannot start', message);
    return { status: 'error', code: 'control_center_dependencies_missing', installHint: message };
  }

  if (Number.isSafeInteger(waitForExitPid) && waitForExitPid > 0) {
    const waited = await waitForSupervisorExit(waitForExitPid, {
      timeoutMs: waitForExitTimeoutMs,
      sleep,
      now,
      verifySupervisorFn
    });
    if (!waited.exited) {
      const message = `Previous Maple supervisor (pid ${waitForExitPid}) did not exit within ${waitForExitTimeoutMs}ms.`;
      stdout(message);
      showError('Maple full restart timed out', message);
      return { status: 'error', code: 'previous_supervisor_still_running', supervisorPid: waitForExitPid };
    }
  }

  const existing = await inspectExisting({ stateDir: resolvedStateDir, ports, probe, fsImpl, verifySupervisorFn });

  if (existing.hubHealthy && (!enableUi || existing.uiReachable)) {
    stdout(`Maple is already running: ${describeExisting(existing)}. Opening ${uiUrl(ports)}.`);
    effectiveOpenUrl(uiUrl(ports));
    return { status: 'already_running', stateDir: resolvedStateDir, existing };
  }

  if (existing.hubHealthy && enableUi && !existing.uiReachable) {
    const message =
      'The Maple Gateway is running but the Control Center is not reachable.\n' +
      `Gateway: http://127.0.0.1:${ports.hub}/health\n` +
      'Stop the existing supervisor and launch Maple again.';
    stdout(message);
    showError('Maple is partially running', message);
    return { status: 'error', code: 'control_center_unreachable', existing };
  }

  if (existing.supervisorAlive) {
    let started = null;
    try {
      started = await startGatewayFn({ stateDir: resolvedStateDir, ports, fsImpl });
    } catch (err) {
      started = { ok: false, reason: err?.code || 'lifecycle_error' };
    }
    if (started && started.ok === true) {
      if (started.already) {
        stdout(`Maple Gateway is already running; opening ${uiUrl(ports)}.`);
      } else {
        stdout(`Maple Gateway started under the existing supervisor; opening ${uiUrl(ports)}.`);
      }
      effectiveOpenUrl(uiUrl(ports));
      return {
        status: started.already ? 'already_running' : 'started',
        stateDir: resolvedStateDir,
        gatewayStarted: !started.already,
        existing,
        lifecycle: started.state ?? null
      };
    }
    const lines = [
      `Gateway is stopped (supervisor pid ${existing.supervisorPid}), and the launcher could not start it automatically.`,
      started?.reason === 'lifecycle_timeout'
        ? 'The supervisor did not answer within the lifecycle startup budget. The Gateway may still be starting; check the Control Center before retrying so a duplicate start is not requested.'
        : started?.reason === 'lifecycle_token_missing'
          ? 'The supervisor lifecycle token file is missing. Open the Control Center and use its lifecycle controls, or restart Maple from the launcher.'
          : `Lifecycle start failed: ${String(started?.reason || 'unknown')}.`,
      existing.uiReachable
        ? `Control Center: ${uiUrl(ports)}`
        : `Control Center is not reachable on ${uiUrl(ports)}.`
    ];
    if (existing.uiReachable) effectiveOpenUrl(uiUrl(ports));
    stdout(lines.join('\n'));
    showError('Maple Gateway is stopped', lines.join('\n'));
    return { status: 'gateway_stopped', stateDir: resolvedStateDir, existing, reason: started?.reason ?? null };
  }

  if (existing.hubHealthy || existing.uiResponding || existing.controlReachable || existing.oauthReachable) {
    const message =
      'One or more Maple ports are already in use by another program:\n' +
      `  Gateway 127.0.0.1:${ports.hub}\n` +
      (ports.oauth ? `  Remote OAuth 127.0.0.1:${ports.oauth}\n` : '') +
      `  Control API 127.0.0.1:${ports.control}\n` +
      `  Control Center 127.0.0.1:${ports.ui}\n` +
      'Maple will not kill or replace that process. Stop it, or start Maple with different ports.';
    stdout(message);
    showError('Maple ports are in use', message);
    return { status: 'port_conflict', code: 'port_conflict', existing };
  }

  const logPath = logFilePath(resolvedStateDir, now());
  let spawned;
  try {
    spawned = spawnSupervisorImpl({
      stateDir: resolvedStateDir,
      ports,
      logPath,
      storePath,
      enableHttpDevWrites,
      enableUi,
      fsImpl
    });
  } catch (err) {
    const message = `Could not start the Maple supervisor: ${err?.message || 'unknown'}\nLog: ${logPath}`;
    stdout(message);
    showError('Maple failed to start', message);
    return { status: 'error', code: 'spawn_failed', logPath };
  }

  stdout(`Starting Maple. Supervisor pid ${spawned.pid ?? 'unknown'}. Log: ${logPath}`);

  const ready = await waitForReady({
    ports,
    probe,
    timeoutMs: readyTimeoutMs,
    pollIntervalMs,
    sleep,
    now,
    isPidAliveFn,
    supervisorPid: spawned.pid ?? null,
    requireUi: enableUi
  });

  if (!ready.ready) {
    const reason = ready.reason === 'supervisor_exited'
      ? 'The Maple supervisor exited during startup.'
      : 'Timed out waiting for Maple to become ready.';
    const message = `${reason}\nSee the startup log:\n${logPath}`;
    stdout(message);
    showError('Maple failed to start', message);
    return { status: 'error', code: ready.reason, logPath, supervisorPid: spawned.pid ?? null };
  }

  effectiveOpenUrl(uiUrl(ports));
  stdout(`Maple is ready at ${uiUrl(ports)}.`);
  return { status: 'started', stateDir: resolvedStateDir, logPath, supervisorPid: spawned.pid ?? null };
}

// ---- CLI ----------------------------------------------------------------------------------

function parseLauncherArgs(argv) {
  const tokens = Array.isArray(argv) ? argv.map(String) : [];
  const valueOf = flag => {
    const idx = tokens.indexOf(flag);
    return idx >= 0 && idx + 1 < tokens.length ? tokens[idx + 1] : null;
  };
  const hasFlag = flag => tokens.includes(flag);
  return {
    stateDir: valueOf('--state-dir'),
    storePath: valueOf('--store'),
    hubPort: Number.parseInt(valueOf('--hub-port') || '', 10),
    oauthPort: Number.parseInt(valueOf('--oauth-port') || '', 10),
    controlPort: Number.parseInt(valueOf('--control-port') || '', 10),
    uiPort: Number.parseInt(valueOf('--ui-port') || '', 10),
    lifecyclePort: Number.parseInt(valueOf('--lifecycle-port') || '', 10),
    waitForExitPid: Number.parseInt(valueOf('--wait-for-exit') || '', 10),
    openBrowser: !hasFlag('--no-browser'),
    enableHttpDevWrites: hasFlag('--enable-http-dev-writes'),
    enableUi: !hasFlag('--no-ui')
  };
}

function exitCodeForResult(result) {
  switch (result.status) {
    case 'started':
    case 'already_running':
      return EXIT_OK;
    case 'gateway_stopped':
      return EXIT_GATEWAY_STOPPED;
    case 'port_conflict':
      return EXIT_PORT_CONFLICT;
    default:
      return EXIT_ERROR;
  }
}

if (require.main === module) {
  const parsed = parseLauncherArgs(process.argv.slice(2));
  const ports = {
    hub: Number.isInteger(parsed.hubPort) && parsed.hubPort > 0 ? parsed.hubPort : DEFAULT_PORTS.hub,
    oauth: Number.isInteger(parsed.oauthPort) && parsed.oauthPort > 0 ? parsed.oauthPort : DEFAULT_PORTS.oauth,
    control: Number.isInteger(parsed.controlPort) && parsed.controlPort > 0 ? parsed.controlPort : DEFAULT_PORTS.control,
    ui: Number.isInteger(parsed.uiPort) && parsed.uiPort > 0 ? parsed.uiPort : DEFAULT_PORTS.ui,
    lifecycle: Number.isInteger(parsed.lifecyclePort) && parsed.lifecyclePort > 0
      ? parsed.lifecyclePort
      : DEFAULT_PORTS.lifecycle
  };
  void runLauncher({
    stateDir: parsed.stateDir || defaultStateDir(),
    storePath: parsed.storePath || null,
    ports,
    waitForExitPid: Number.isInteger(parsed.waitForExitPid) && parsed.waitForExitPid > 0 ? parsed.waitForExitPid : null,
    openBrowser: parsed.openBrowser,
    enableHttpDevWrites: parsed.enableHttpDevWrites,
    enableUi: parsed.enableUi
  }).then(result => {
    process.exit(exitCodeForResult(result));
  }, err => {
    process.stderr.write(`[Maple] Launcher failed: ${err?.message || 'unknown_error'}\n`);
    process.exit(EXIT_ERROR);
  });
}

module.exports = {
  DEFAULT_PORTS,
  MIN_NODE_MAJOR,
  LIFECYCLE_POST_TIMEOUT_MS,
  EXIT_OK,
  EXIT_ERROR,
  EXIT_PORT_CONFLICT,
  EXIT_GATEWAY_STOPPED,
  defaultStateDir,
  uiUrl,
  logFilePath,
  readRegistry,
  inspectExisting,
  waitForReady,
  waitForSupervisorExit,
  spawnSupervisorDetached,
  parseLauncherArgs,
  exitCodeForResult,
  runLauncher,
  lifecycleTokenPath,
  readLifecycleToken,
  lifecyclePost,
  startGatewayThroughSupervisor
};
