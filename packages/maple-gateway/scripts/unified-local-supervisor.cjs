#!/usr/bin/env node
'use strict';
// Unified Local Startup Supervisor for Maple (Phase U1 — Hardened).
//
// Starts ONE Maple Gateway runtime (hub-server.cjs on 127.0.0.1:47821, Remote OAuth on :47822, Control API on :47823),
// the Control Center Vite dev server (127.0.0.1:5173), and optionally the ChatGPT tunnel running
// stdio-http-proxy.cjs against the same Hub.
//
// Security & lifecycle invariants:
// - Unified lifecycle state machine (IDLE -> STARTING -> RUNNING -> STOPPING -> STOPPED).
// - Cancellation checked after every awaited stage; no process may start after shutdown begins.
// - Loopback-only bindings (127.0.0.1). CONTROL_PLANE_API_KEY stripped from Hub and Vite envs.
// - Fail-closed tunnel process inspection and owner-only ACL verification on reused token files.
// - Never kills unrelated processes on occupied ports or replaces an already-running old tunnel.
// - Provisions dedicated ChatGPT Hub client ONLY if it does not exist; NEVER auto-rotates/reactivates.
// - Checks Vite dependencies without auto-installing.
// - Truthful graceful IPC shutdown (requires IPC ack + exit 0) and bounded native-child exit check.
const { fork, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const {
  createHubTokenStore,
  verifyOwnerOnlyAcl,
  writeNoOverwriteProtectedTokenFile
} = require('../src/hub-tokens.cjs');

const { createRuntimeRegistry } = require('../src/runtime-registry.cjs');
const { acquireLifetimeLock, supervisorLockPathForDir } = require('../src/file-lock.cjs');
const { isSupervisorOwnerGone } = require('../src/process-identity.cjs');
const { createTunnelCredentialStore } = require('../src/tunnel-credential-store.cjs');
const {
  DEFAULT_LIFECYCLE_PORT,
  createLifecycleTokenStore,
  createLifecycleAuditLog,
  createSupervisorControlServer
} = require('../src/supervisor-control-server.cjs');

const DEFAULT_HUB_PORT = 47821;
const DEFAULT_OAUTH_PORT = 47822;
const DEFAULT_OAUTH_PUBLIC_URL = 'https://maple-mcp.sanam-rai.com.np';
const DEFAULT_CONTROL_PORT = 47823;
const DEFAULT_UI_PORT = 5173;
const DEFAULT_LIFECYCLE_TOKEN_FILE = 'supervisor-control.token';
const DEFAULT_CHATGPT_CLIENT_ID = 'chatgpt-tunnel';
const DEFAULT_MCP_PROXY_CLIENT_ID = 'mcp-superassistant';
const DEFAULT_TUNNEL_BIN = process.env.MAPLE_TUNNEL_BIN || 'C:\\Maple\\tools\\tunnel-client.exe';
const DEFAULT_PROFILE_NAME = 'maple-power-managed';

function isPidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

// F3: the process exit status must match the truthfulness of the shutdown decision.
// A Hub that never confirmed, or a native child that survived, is not a clean stop.
function shutdownExitCode(outcome) {
  if (!outcome || typeof outcome !== 'object') return 0;
  if (outcome.graceful === false) return 2;
  if (outcome.hubGraceful === false || outcome.childOrphaned === true) return 2;
  return 0;
}

function scrubSecretText(text, secret) {
  const raw = String(text ?? '');
  if (typeof secret === 'string' && secret.trim().length > 0) {
    return raw.split(secret.trim()).join('<redacted>');
  }
  return raw;
}

function buildNonTunnelEnv(baseEnv, overrides = {}) {
  const env = { ...baseEnv, ...overrides };
  delete env.CONTROL_PLANE_API_KEY;
  return env;
}

// Resolves the optional tunnel credential. The environment wins (explicit, ephemeral);
// otherwise the owner-only DPAPI store is consulted. Local-only mode never calls this.
function resolveTunnelCredential({ envKey = process.env.CONTROL_PLANE_API_KEY, store = null } = {}) {
  const trimmed = String(envKey || '').trim();
  if (trimmed) return { ok: true, secret: trimmed, source: 'env' };
  if (!store || typeof store.read !== 'function') {
    return { ok: false, reason: 'tunnel_api_key_missing' };
  }
  let stored;
  try {
    stored = store.read();
  } catch (err) {
    return { ok: false, reason: `tunnel_credential_unreadable:read_failed:${err?.message || 'unknown'}` };
  }
  if (stored && stored.ok === true && typeof stored.secret === 'string' && stored.secret.trim()) {
    return { ok: true, secret: stored.secret, source: 'store' };
  }
  if (stored && stored.reason === 'not_configured') {
    return { ok: false, reason: 'tunnel_api_key_missing' };
  }
  return { ok: false, reason: `tunnel_credential_unreadable:${stored?.reason || 'unknown'}` };
}

function checkPortAvailable(port, host = '127.0.0.1') {
  if (port === 0) return Promise.resolve({ available: true });
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', err => {
      resolve({ available: false, code: err?.code || 'EADDRINUSE' });
    });
    srv.listen({ host, port, exclusive: true }, () => {
      srv.close(() => resolve({ available: true }));
    });
  });
}

function waitForTcpReady(port, { host = '127.0.0.1', timeoutMs = 15000, intervalMs = 150, isAborted = () => false } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (isAborted()) {
        reject(new Error('startup_cancelled'));
        return;
      }
      const sock = net.connect({ host, port });
      sock.once('connect', () => {
        sock.destroy();
        if (isAborted()) {
          reject(new Error('startup_cancelled'));
        } else {
          resolve();
        }
      });
      sock.once('error', () => {
        sock.destroy();
        if (isAborted()) {
          reject(new Error('startup_cancelled'));
        } else if (Date.now() >= deadline) {
          reject(new Error(`port_ready_timeout:${host}:${port}`));
        } else {
          const t = setTimeout(attempt, intervalMs);
          t.unref?.();
        }
      });
    };
    attempt();
  });
}

function defaultListRunningTunnels() {
  if (process.platform !== 'win32') return { ok: true, pids: [] };
  try {
    const res = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='tunnel-client.exe'\" -ErrorAction Stop | Select-Object -ExpandProperty ProcessId"],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    );
    if (res.error) {
      return { ok: false, pids: [], reason: res.error.code || res.error.message || 'process_query_error' };
    }
    if (res.status !== 0) {
      return { ok: false, pids: [], reason: `process_query_exit_${res.status}` };
    }
    const pids = String(res.stdout || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => Number.parseInt(s, 10))
      .filter(n => Number.isSafeInteger(n) && n > 0);
    return { ok: true, pids };
  } catch (err) {
    return { ok: false, pids: [], reason: err?.code || err?.message || 'process_query_exception' };
  }
}

function defaultOpenBrowser(url) {
  if (process.platform !== 'win32') return false;
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function ensureChatGptClientToken({
  storePath,
  clientId = DEFAULT_CHATGPT_CLIENT_ID,
  name = 'ChatGPT Tunnel (Unified)',
  tokenFile,
  verifyAcl = verifyOwnerOnlyAcl
}) {
  const tokenStore = createHubTokenStore(storePath ? { storePath } : {});
  const coordinationDir = path.dirname(tokenStore.storePath);
  const resolvedTokenFile = tokenFile || path.join(coordinationDir, `${clientId}.token`);

  const existing = tokenStore.listClients().find(c => c.clientId === clientId) || null;
  if (!existing) {
    if (fs.existsSync(resolvedTokenFile)) {
      throw new Error(`token_file_already_exists_for_unprovisioned_client:${resolvedTokenFile}`);
    }
    const provisioned = tokenStore.provisionClient({
      clientId,
      name
    });
    writeNoOverwriteProtectedTokenFile(resolvedTokenFile, provisioned.token);
    return {
      provisioned: true,
      clientId,
      generation: provisioned.generation,
      tokenFile: resolvedTokenFile,
      storePath: tokenStore.storePath
    };
  }

  if (existing.revokedAt) {
    throw new Error(
      `existing_client_revoked:${clientId}. Refusing to auto-reactivate. ` +
      `Run: node packages/maple-gateway/src/hub-server.cjs --reactivate ${clientId} --token-out "${resolvedTokenFile}"`
    );
  }

  let st = null;
  try {
    st = fs.lstatSync(resolvedTokenFile);
  } catch {
    st = null;
  }
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size === 0 || st.size > 4096) {
    throw new Error(
      `existing_client_token_file_missing_or_invalid:${clientId}:${resolvedTokenFile}. ` +
      `Refusing to auto-rotate or reactivate existing client. ` +
      `Restore the token file or explicitly run: node packages/maple-gateway/src/hub-server.cjs --reactivate ${clientId} --token-out "${resolvedTokenFile}"`
    );
  }

  // Fail closed if owner-only NTFS ACL cannot be verified on an existing token file.
  let aclCheck = null;
  try {
    aclCheck = verifyAcl(resolvedTokenFile);
  } catch (err) {
    aclCheck = { ok: false, reason: err?.message || 'acl_verification_failed' };
  }
  if (!aclCheck || aclCheck.ok !== true) {
    throw new Error(
      `unsafe_token_file_acl:${resolvedTokenFile}:${aclCheck?.reason || 'owner_only_acl_unverified'}`
    );
  }

  return {
    provisioned: false,
    clientId,
    generation: existing.generation,
    tokenFile: resolvedTokenFile,
    storePath: tokenStore.storePath
  };
}

function createUnifiedSupervisor({
  repoRoot = path.resolve(__dirname, '..', '..', '..'),
  storePath = null,
  hubPort = DEFAULT_HUB_PORT,
  oauthPort = DEFAULT_OAUTH_PORT,
  oauthPublicUrl = DEFAULT_OAUTH_PUBLIC_URL,
  controlPort = DEFAULT_CONTROL_PORT,
  uiPort = DEFAULT_UI_PORT,
  enableUi = true,
  enableMcpProxy = false,
  mcpProxyPort = 3006,
  enableTunnel = true,
  enableHttpDevWrites = false,
  enableFeedback = false,
  enableFeedbackRead = false,
  openBrowser = true,
  chatgptClientId = DEFAULT_CHATGPT_CLIENT_ID,
  chatgptTokenFile = null,
  tunnelBin = DEFAULT_TUNNEL_BIN,
  profileName = DEFAULT_PROFILE_NAME,
  profileDir = path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'managed-profiles'),
  stateDir = null,
  lifecycleControlPort = DEFAULT_LIFECYCLE_PORT,
  lifecycleTokenPath = null,
  listRunningTunnels = defaultListRunningTunnels,
  verifyAcl = verifyOwnerOnlyAcl,
  tunnelCredentialStore = null,  openUrl = defaultOpenBrowser,
  spawnHubProcess = null,
  spawnUiProcess = null,
  spawnTunnelProcess = null,
  hubReadyTimeoutMs = 15000,
  uiReadyTimeoutMs = 15000,
  shutdownTimeoutMs = 8000,
  childExitWaitMs = 2000,
  recoveryMaxAttempts = 3,
  recoveryBackoffBaseMs = 250,
  recoveryBackoffMaxMs = 8000,
  recoveryReadyTimeoutMs = 15000,
  recoveryStabilityMs = 10000,
  runtimeRegistry = null,
  onStage = null,
  onLog = msg => process.stderr.write(`${msg}\n`)
} = {}) {
  // Only an explicitly supplied state directory is forwarded to the Hub. An unconfigured caller
  // (especially a test) must never inherit, or hand over, the live user state directory.
  const explicitStateDir = typeof stateDir === 'string' && stateDir.trim().length > 0;
  const resolvedStateDir = explicitStateDir
    ? stateDir
    : path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'handover-unified');
  const gatewayRoot = path.join(repoRoot, 'packages', 'maple-gateway');
  const controlCenterRoot = path.join(repoRoot, 'packages', 'maple-control-center');
  const hubScript = path.join(gatewayRoot, 'src', 'hub-server.cjs');
  const proxyScript = path.join(gatewayRoot, 'src', 'stdio-http-proxy.cjs');
  const localViteBin = path.join(controlCenterRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  const hoistedViteBin = path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteBin = fs.existsSync(localViteBin) ? localViteBin : hoistedViteBin;
  const defaultRuntimeStateDir = path.resolve(path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'handover-unified'));
  const resolvedLifecycleTokenPath = lifecycleTokenPath || path.join(resolvedStateDir, DEFAULT_LIFECYCLE_TOKEN_FILE);
  const supervisorStartedAtMs = Date.now();

  let lifecycle = 'IDLE'; // IDLE | STARTING | RUNNING | STOPPING | STOPPED
  let cancelRequested = false;
  let hubProc = null;
  let uiProc = null;
  let tunnelProc = null;
  let mcpProxyProc = null;
  let hubInfo = null;
  let hubStoppedAck = false;
  let hubStoppedError = false;
  let hubChildExitedAck = false;
  let stoppingPromise = null;
  let cancelHubWait = null;
  const runId = crypto.randomBytes(12).toString('hex');
  let registry = runtimeRegistry || null;
  let registryGen = null;
  let hubSpawnConfig = null;
  let uiSpawnConfig = null;
  const componentLifecycle = { hub: 'STARTING', ui: enableUi ? 'STARTING' : null };
  const recoveryCounters = { hub: { attempts: 0, active: false, lastReadyAt: null }, ui: { attempts: 0, active: false, lastReadyAt: null } };
  let syntheticPidCounter = 100000;
  const childPidOf = proc =>
    proc && Number.isSafeInteger(proc.pid) && proc.pid > 0 ? proc.pid : ++syntheticPidCounter;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // F1: supersede any in-flight Hub recovery. Only one Hub recovery is active at a time, so a
  // single wake handle is enough; UI recovery uses its own path and is cancelled by shutdown.
  function invalidateHubRecovery() {
    recoveryEpoch += 1;
    const wake = recoveryWake;
    recoveryWake = null;
    if (typeof wake === 'function') {
      try { wake(); } catch {}
    }
  }

  // Interruptible backoff so a manual Stop does not wait out the full recovery delay.
  function recoverySleep(ms) {
    return new Promise(resolve => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        recoveryWake = null;
        resolve();
      }, ms);
      timer.unref?.();
      recoveryWake = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
    });
  }

  function waitForHubRecoveryIdle(timeoutMs) {
    if (!recoveryCounters.hub.active) return Promise.resolve(true);
    return new Promise(resolve => {
      const deadline = Date.now() + timeoutMs;
      const poll = () => {
        if (!recoveryCounters.hub.active) { resolve(true); return; }
        if (Date.now() >= deadline) { resolve(false); return; }
        setTimeout(poll, 20);
      };
      poll();
    });
  }

  // ---- Phase 4 lifecycle state -------------------------------------------------------------
  // The supervisor outlives the Gateway. These fields describe the Gateway independently from the
  // supervisor, UI and tunnel, so a stopped Gateway is never confused with a stopped supervisor.
  let gatewayState = 'STOPPED'; // STOPPED | STARTING | RUNNING | RECOVERING | DEGRADED | STOPPING | FAILED
  let gatewayReason = 'not_started';
  let gatewayStartedAtMs = null;
  let gatewayReadyAtMs = null;
  let gatewayStopRequested = false;
  let suppressedHubExitProc = null;
  let transition = null; // { id, action, startedAtMs }
  let shutdownAllPromise = null;
  // F1: a manual Stop/Restart owns the Hub handle. Bumping the epoch supersedes any in-flight
  // recovery attempt; the wake callback releases a recovery backoff sleep so it observes the
  // abort promptly instead of spawning a replacement the owner already asked to stop.
  const RECOVERY_ABORT_WAIT_MS = 4000;
  let recoveryEpoch = 0;
  let recoveryWake = null;

  function lifecycleError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
  }

  function setGatewayState(state, reason = null) {
    gatewayState = state;
    gatewayReason = reason;
  }

  // A real Hub always reports a positive native-child PID. Synthetic test doubles may report 0;
  // those are treated as ready so unit tests can exercise the lifecycle contract without spawning
  // a real native child. Real positive PIDs must be alive before the Gateway is reported RUNNING.
  function isNativeChildLive(childPid) {
    if (!Number.isSafeInteger(childPid) || childPid <= 0) return true;
    return isPidAlive(childPid);
  }

  function gatewayPid() {
    return hubProc && hubProc.exitCode === null ? childPidOf(hubProc) : null;
  }

  function getLifecycleState() {
    const childPid = hubInfo?.childPid ?? null;
    return {
      generatedAtMs: Date.now(),
      supervisor: {
        state: lifecycle === 'STOPPED' ? 'STOPPED' : lifecycle === 'STOPPING' ? 'STOPPING' : 'RUNNING',
        pid: process.pid,
        startedAtMs: supervisorStartedAtMs,
        alive: lifecycle !== 'STOPPED'
      },
      gateway: {
        state: gatewayState,
        reason: gatewayReason,
        pid: gatewayPid(),
        port: Number.isInteger(hubInfo?.hubPort) ? hubInfo.hubPort : hubPort,
        startedAtMs: gatewayStartedAtMs,
        readyAtMs: gatewayReadyAtMs,
        recoveryAttempts: recoveryCounters.hub.attempts
      },
      nativeChild: {
        pid: childPid,
        state: childPid === null
          ? 'UNKNOWN'
          : (Number.isSafeInteger(childPid) && childPid > 0
            ? (isPidAlive(childPid) ? 'RUNNING' : 'STOPPED')
            : 'UNKNOWN')
      },
      controlCenter: {
        enabled: Boolean(enableUi),
        state: !enableUi ? 'DISABLED' : (uiProc && uiProc.exitCode === null ? 'RUNNING' : 'STOPPED'),
        pid: uiProc && uiProc.exitCode === null ? childPidOf(uiProc) : null,
        port: enableUi ? uiPort : null
      },
      tunnel: {
        enabled: Boolean(enableTunnel || (tunnelProc && tunnelProc.exitCode === null)),
        state: (tunnelProc && tunnelProc.exitCode === null) ? 'RUNNING' : (enableTunnel ? 'STOPPED' : 'DISABLED'),
        pid: tunnelProc && tunnelProc.exitCode === null ? childPidOf(tunnelProc) : null
      },
      transition: transition ? { ...transition } : null
    };
  }

  function beginTransition(action) {
    if (transition) {
      throw lifecycleError('lifecycle_transition_in_progress', `action=${transition.action}`);
    }
    transition = { id: crypto.randomUUID(), action, startedAtMs: Date.now() };
    return transition;
  }

  function finishTransition(id) {
    if (transition && transition.id === id) transition = null;
  }

  async function runTransition(action, fn) {
    if (lifecycle === 'STOPPED' || lifecycle === 'STOPPING') {
      throw lifecycleError('supervisor_unavailable', `supervisor_${lifecycle.toLowerCase()}`);
    }
    const current = beginTransition(action);
    try {
      const result = await fn(current);
      return { ...result, transitionId: current.id };
    } finally {
      finishTransition(current.id);
    }
  }

  async function checkGatewayPorts() {
    const portsToCheck = [
      { name: 'Hub', port: hubPort },
      { name: 'Remote OAuth', port: oauthPort },
      { name: 'Control API', port: controlPort }
    ];
    for (const entry of portsToCheck) {
      const check = await checkPortAvailable(entry.port, '127.0.0.1');
      if (!check.available) {
        throw lifecycleError(
          'port_in_use',
          `port_in_use:${entry.name}:127.0.0.1:${entry.port} (${check.code})`
        );
      }
    }
  }

  let resolvedTunnelSecret = null;
  const tunnelSecret = () => resolvedTunnelSecret || process.env.CONTROL_PLANE_API_KEY || '';
  const safeLog = msg => onLog(scrubSecretText(msg, tunnelSecret()));

  function ensureRegistry() {
    if (registry) return;
    // Never let an unconfigured caller (especially a test) fall back to the live user state directory.
    if (!explicitStateDir) return;
    const requestedStateDir = path.resolve(resolvedStateDir);
    const usesDefaultLiveStateDir = process.platform === 'win32'
      ? requestedStateDir.toLowerCase() === defaultRuntimeStateDir.toLowerCase()
      : requestedStateDir === defaultRuntimeStateDir;
    if (usesDefaultLiveStateDir) return;
    try { registry = createRuntimeRegistry({ stateDir: resolvedStateDir }); } catch { registry = null; }
  }

  function updateRegistryComponent(role, patch) {
    if (!registry || registryGen === null) return;
    const res = registry.update(
      cur => {
        const exists = cur.components.some(c => c.role === role);
        const components = exists
          ? cur.components.map(c => (c.role === role ? { ...c, ...patch, role } : c))
          : (Number.isSafeInteger(patch?.pid) && patch.pid > 0
            ? [...cur.components, {
                role,
                pid: patch.pid,
                ppid: Number.isSafeInteger(patch.ppid) ? patch.ppid : process.pid,
                spawnedAtMs: Number.isFinite(patch.spawnedAtMs) ? patch.spawnedAtMs : Date.now(),
                port: patch.port ?? null,
                version: patch.version ?? null,
                entry: patch.entry || (role === 'native-child' ? 'server.cjs' : role),
                lifecycle: patch.lifecycle || 'RUNNING'
              }]
            : cur.components);
        return { ...cur, components };
      },
      registryGen
    );
    if (res.ok) {
      registryGen = res.generation;
    } else if (res.reason) {
      safeLog(`[Maple Unified] runtime registry update skipped (${role}): ${res.reason}`);
    }
  }

  // Remediation A: one guarded terminal write for components whose exit was positively observed.
  // Callers pass only confirmed roles; unconfirmed components are left untouched. A failed write is
  // logged with its reason but never changes the shutdown outcome.
  function setComponentsLifecycle(states) {
    if (!registry || registryGen === null) return;
    const res = registry.update(
      cur => ({
        ...cur,
        components: cur.components.map(c => Object.prototype.hasOwnProperty.call(states, c.role)
          ? { ...c, lifecycle: states[c.role], role: c.role }
          : c)
      }),
      registryGen
    );
    if (res.ok) {
      registryGen = res.generation;
    } else if (res.reason) {
      safeLog(`[Maple Unified] runtime registry terminal update skipped: ${res.reason}`);
    }
  }

  function setComponentLifecycle(role, lifecycle) {
    componentLifecycle[role] = lifecycle;
    updateRegistryComponent(role, { lifecycle });
  }

  function registerRuntime() {
    ensureRegistry();
    if (!registry) return;
    const components = [
      {
        role: 'supervisor',
        pid: process.pid,
        ppid: process.ppid ?? 0,
        spawnedAtMs: Date.now(),
        port: null,
        version: null,
        entry: 'unified-local-supervisor.cjs',
        lifecycle: 'RUNNING'
      },
      {
        role: 'hub',
        pid: childPidOf(hubProc),
        ppid: process.pid,
        spawnedAtMs: hubSpawnConfig?.startedAtMs ?? Date.now(),
        port: Number.isInteger(hubInfo?.hubPort) ? hubInfo.hubPort : hubPort,
        version: hubInfo?.gatewayVersion ?? null,
        entry: 'hub-server.cjs',
        lifecycle: 'RUNNING'
      }
    ];
    if (Number.isSafeInteger(hubInfo?.childPid) && hubInfo.childPid > 0) {
      components.push({
        role: 'native-child',
        pid: hubInfo.childPid,
        ppid: childPidOf(hubProc),
        spawnedAtMs: hubSpawnConfig?.startedAtMs ?? Date.now(),
        port: null,
        version: null,
        entry: 'server.cjs',
        lifecycle: isNativeChildLive(hubInfo.childPid) ? 'RUNNING' : 'STOPPED'
      });
    }
    if (uiProc) {
      components.push({
        role: 'ui',
        pid: childPidOf(uiProc),
        ppid: process.pid,
        spawnedAtMs: uiSpawnConfig?.startedAtMs ?? Date.now(),
        port: uiPort,
        version: null,
        entry: 'vite',
        lifecycle: 'RUNNING'
      });
    }
    if (tunnelProc) {
      components.push({
        role: 'tunnel',
        pid: childPidOf(tunnelProc),
        ppid: process.pid,
        spawnedAtMs: Date.now(),
        port: null,
        version: null,
        entry: 'tunnel-client',
        lifecycle: 'RUNNING'
      });
    }
    const record = registry.createRecord({ runId, startedAtMs: Date.now(), supervisorPid: process.pid, components });
    const res = registry.write(record, { expectGeneration: null });
    if (res.ok) {
      registryGen = res.generation;
    } else {
      safeLog(`[Maple Unified] runtime registry initial write skipped: ${res.reason}`);
    }
  }

  function isCancelled() {
    return cancelRequested || lifecycle === 'STOPPING' || lifecycle === 'STOPPED';
  }

  function assertNotCancelled() {
    if (isCancelled()) {
      throw new Error('startup_cancelled');
    }
  }

  function terminateChild(proc, timeoutMs = 4000) {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
      return Promise.resolve({ stopped: true, exitCode: proc?.exitCode ?? null });
    }
    return new Promise(resolve => {
      let done = false;
      const finish = (stopped, exitCode) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ stopped, exitCode });
      };
      proc.once('exit', code => finish(true, code));
      try { proc.kill('SIGTERM'); } catch {}
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        finish(false, proc.exitCode);
      }, timeoutMs);
      timer.unref?.();
    });
  }

  function shutdownHubGracefully(timeoutMs = shutdownTimeoutMs) {
    if (!hubProc) {
      return Promise.resolve({ graceful: true, acked: false, exitCode: null });
    }
    if (hubProc.exitCode !== null || hubProc.signalCode !== null) {
      const graceful = Boolean(hubStoppedAck && !hubStoppedError && hubProc.exitCode === 0);
      return Promise.resolve({ graceful, acked: hubStoppedAck, exitCode: hubProc.exitCode });
    }
    return new Promise(resolve => {
      let done = false;
      const finish = (timedOut, exitCode) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        // Truthful graceful shutdown requires BOTH IPC acknowledgement AND clean exit code 0!
        const graceful = Boolean(!timedOut && hubStoppedAck && !hubStoppedError && exitCode === 0);
        resolve({ graceful, acked: hubStoppedAck, exitCode });
      };
      hubProc.once('exit', code => finish(false, code));
      if (hubProc.connected) {
        try {
          hubProc.send({ type: 'maple.hub.shutdown' });
        } catch {
          try { hubProc.kill('SIGTERM'); } catch {}
        }
      } else {
        try { hubProc.kill('SIGTERM'); } catch {}
      }
      const timer = setTimeout(() => {
        safeLog('[Maple Unified] Hub graceful IPC shutdown timed out; forcing termination.');
        try { hubProc.kill('SIGKILL'); } catch {}
        finish(true, hubProc.exitCode);
      }, timeoutMs);
      timer.unref?.();
    });
  }

  async function stopDeferredUi({ drainMs = 500 } = {}) {
    if (!uiProc) {
      setComponentsLifecycle({ supervisor: 'STOPPED' });
      return { uiStopped: true };
    }
    if (drainMs > 0) {
      await new Promise(r => setTimeout(r, drainMs));
    }
    const uRes = await terminateChild(uiProc, 3000);
    uiProc = null;
    const terminalStates = { supervisor: 'STOPPED' };
    if (uRes.stopped === true) terminalStates.ui = 'STOPPED';
    setComponentsLifecycle(terminalStates);
    return { uiStopped: uRes.stopped };
  }

  async function shutdown({ deferUi = false } = {}) {
    cancelRequested = true;
    if (lifecycle !== 'STOPPED') {
      lifecycle = 'STOPPING';
    }
    if (gatewayState !== 'STOPPED') {
      setGatewayState('STOPPING', 'supervisor_shutdown');
    }
    if (typeof cancelHubWait === 'function') {
      try { cancelHubWait(); } catch {}
      cancelHubWait = null;
    }
    if (stoppingPromise) return stoppingPromise;
    stoppingPromise = (async () => {
      const results = {
        tunnelStopped: true,
        uiStopped: true,
        uiDeferred: Boolean(deferUi && uiProc),
        hubGraceful: true,
        hubAcked: false,
        hubExitCode: null,
        childPid: hubInfo?.childPid ?? null,
        childOrphaned: false
      };

      // Remediation A: terminal registry facts are written only for children whose exit is
      // positively observed. A kill request or an elapsed timeout is not proof of termination.
      const tunnelWasRunning = Boolean(tunnelProc);
      const uiWasRunning = Boolean(uiProc);
      const hubWasRunning = Boolean(hubProc);

      if (mcpProxyProc) {
        await terminateChild(mcpProxyProc, Math.min(shutdownTimeoutMs, 3000)).catch(() => false);
        mcpProxyProc = null;
      }
      if (tunnelProc) {
        const tRes = await terminateChild(tunnelProc, 3000);
        results.tunnelStopped = tRes.stopped;
        tunnelProc = null;
      }
      resolvedTunnelSecret = null;
      if (uiProc && !deferUi) {
        const uRes = await terminateChild(uiProc, 3000);
        results.uiStopped = uRes.stopped;
        uiProc = null;
      }
      let hubExitObserved = false;
      if (hubProc) {
        // Only an observed 'exit' may claim confirmed termination. The timeout path force-kills
        // without waiting for the exit event, so it must stay unconfirmed.
        hubExitObserved = hubProc.exitCode !== null || hubProc.signalCode !== null;
        const onHubExit = () => { hubExitObserved = true; };
        hubProc.once('exit', onHubExit);
        const hRes = await shutdownHubGracefully(shutdownTimeoutMs);
        hubProc.removeListener('exit', onHubExit);
        results.hubGraceful = hRes.graceful;
        results.hubAcked = hRes.acked;
        results.hubExitCode = hRes.exitCode;
        hubProc = null;
      }

      if (results.childPid) {
        const deadline = Date.now() + Math.max(200, childExitWaitMs);
        while (Date.now() < deadline) {
          if (!isPidAlive(results.childPid)) break;
          await new Promise(r => setTimeout(r, 50));
        }
        results.childOrphaned = isPidAlive(results.childPid);
      }

      lifecycle = 'STOPPED';
      hubInfo = null;
      // F3: the outcome is only graceful when the Hub acknowledged and exited 0, no native child
      // survived, and the supervisor-owned tunnel/UI children actually terminated.
      results.graceful = results.hubGraceful === true &&
        results.childOrphaned !== true &&
        results.tunnelStopped !== false &&
        (deferUi || results.uiStopped !== false);
      setGatewayState('STOPPED', results.graceful ? 'supervisor_shutdown' : 'stop_unconfirmed');

      const effectiveDeferUi = Boolean(deferUi && uiProc);
      const terminalStates = { supervisor: effectiveDeferUi ? 'STOPPING' : 'STOPPED' };
      if (tunnelWasRunning && results.tunnelStopped === true) terminalStates.tunnel = 'STOPPED';
      if (!effectiveDeferUi && uiWasRunning && results.uiStopped === true) terminalStates.ui = 'STOPPED';
      if (hubWasRunning && hubExitObserved) terminalStates.hub = 'STOPPED';
      if (results.childPid && !results.childOrphaned) terminalStates['native-child'] = 'STOPPED';
      setComponentsLifecycle(terminalStates);

      return results;
    })();
    return stoppingPromise;
  }

  function armHubMonitor(proc) {
    proc.on('exit', code => {
      // An exit we requested (manual Stop or full shutdown) must never seed recovery.
      if (proc === suppressedHubExitProc) return;
      if (lifecycle === 'RUNNING' && proc === hubProc) {
        setGatewayState('RECOVERING', 'hub_exited_unexpectedly');
      }
      void runRecovery('hub', proc, code);
    });
  }

  function armUiMonitor(proc) {
    proc.on('exit', code => {
      void runRecovery('ui', proc, code);
    });
  }

  function respawnHub(abortSignal = () => false) {
    const cfg = hubSpawnConfig;
    if (!cfg) return Promise.resolve(false);
    return new Promise(resolve => {
      let settled = false;
      let proc;
      try {
        proc = cfg.spawnFn
          ? cfg.spawnFn({ hubScript: cfg.script, hubArgs: cfg.args, cwd: cfg.cwd, env: cfg.env })
          : fork(cfg.script, cfg.args, {
              cwd: cfg.cwd,
              env: cfg.env,
              stdio: cfg.stdio,
              windowsHide: cfg.windowsHide
            });
      } catch {
        resolve(false);
        return;
      }
      if (!proc || typeof proc.on !== 'function') {
        resolve(false);
        return;
      }
      const finish = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poll);
        if (ok) {
          resolve(true);
        } else {
          // F2: never leave a failed respawn child running. Only the exact child
          // created by this attempt is touched (never registry-derived PIDs).
          void terminateChild(proc, 2000).then(() => resolve(false));
        }
      };
      const timer = setTimeout(() => finish(false), recoveryReadyTimeoutMs);
      timer.unref?.();
      // F3: mirror the UI path's cancellation protection for hub readiness.
      const poll = setInterval(() => {
        if (abortSignal()) finish(false);
      }, 50);
      poll.unref?.();

      proc.stderr?.on('data', chunk => {
        safeLog(scrubSecretText(chunk.toString('utf8'), tunnelSecret()).trimEnd());
      });

      const onMsg = msg => {
        if (msg && msg.type === 'maple.hub.stopped') {
          hubStoppedAck = true;
          hubStoppedError = msg.error === true;
          hubChildExitedAck = msg.childExited === true;
          return;
        }
        if (msg && msg.type === 'maple.hub.ready' && !settled) {
          // F1: a manual Stop/Restart may supersede this attempt while readiness is in flight.
          // Never commit (or arm monitoring for) a child the owner already asked to stop.
          if (abortSignal()) {
            finish(false);
            return;
          }
          settled = true;
          clearTimeout(timer);
          clearInterval(poll);
          hubProc = proc;
          hubInfo = msg;
          hubStoppedAck = false;
          hubStoppedError = false;
          hubChildExitedAck = false;
          armHubMonitor(proc);
          updateRegistryComponent('hub', {
            pid: childPidOf(proc),
            ppid: process.pid,
            spawnedAtMs: Date.now(),
            version: msg.gatewayVersion ?? null,
            port: Number.isInteger(msg.hubPort) ? msg.hubPort : cfg.port,
            lifecycle: 'RESTARTING'
          });
          resolve(true);
        }
      };
      proc.on('message', onMsg);
      proc.once('exit', () => finish(false));
      proc.once('error', () => finish(false));
    });
  }

  function respawnUi() {
    const cfg = uiSpawnConfig;
    if (!cfg) return Promise.resolve(false);
    return new Promise(resolve => {
      let proc;
      try {
        proc = cfg.spawnFn
          ? cfg.spawnFn({
              uiPort: cfg.spawnArgs.uiPort,
              controlPort: cfg.spawnArgs.controlPort,
              controlCenterRoot: cfg.spawnArgs.controlCenterRoot,
              env: cfg.spawnArgs.env
            })
          : spawn(cfg.fallback.cmd, cfg.fallback.args, {
              cwd: cfg.fallback.cwd,
              env: cfg.fallback.env,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true
            });
      } catch {
        resolve(false);
        return;
      }
      if (!proc || typeof proc.on !== 'function') {
        resolve(false);
        return;
      }
      proc.stderr?.on('data', chunk => safeLog(`[Vite] ${chunk.toString('utf8').trimEnd()}`));
      let done = false;
      const finish = ok => {
        if (done) return;
        done = true;
        if (ok) {
          uiProc = proc;
          armUiMonitor(proc);
          updateRegistryComponent('ui', {
            pid: childPidOf(proc),
            ppid: process.pid,
            spawnedAtMs: Date.now(),
            lifecycle: 'RESTARTING'
          });
          resolve(true);
        } else {
          if (uiProc === proc) uiProc = null;
          // F2: never leave a failed respawn child running.
          void terminateChild(proc, 2000).then(() => resolve(false));
        }
      };
      proc.once('exit', () => finish(false));
      proc.once('error', () => finish(false));
      if (cfg.spawnArgs.uiPort > 0) {
        waitForTcpReady(cfg.spawnArgs.uiPort, {
          host: '127.0.0.1',
          timeoutMs: recoveryReadyTimeoutMs,
          isAborted: () => done || isCancelled()
        }).then(() => finish(true), () => finish(false));
      } else {
        finish(true);
      }
    });
  }

  async function runRecovery(role, proc, code) {
    if (isCancelled() || lifecycle !== 'RUNNING') return;
    if (role === 'hub' ? proc !== hubProc : proc !== uiProc) return;
    const counters = recoveryCounters[role];
    if (counters.active) return;
    // F1: capture the epoch. A manual Stop/Restart increments it; this attempt must then abandon
    // without committing state or leaving its own replacement child running.
    const epoch = recoveryEpoch;
    const superseded = () => role === 'hub' && epoch !== recoveryEpoch;
    counters.active = true;
    try {
      for (;;) {
        if (isCancelled() || lifecycle !== 'RUNNING' || superseded()) return;
        // F1: A successful readiness is only "stable" once the recovered child has
        // survived the configured stability window. Until then, repeated early
        // crashes accumulate toward recoveryMaxAttempts instead of resetting.
        if (counters.lastReadyAt !== null && Date.now() - counters.lastReadyAt >= recoveryStabilityMs) {
          counters.attempts = 0;
        }
        if (counters.attempts >= recoveryMaxAttempts) {
          setComponentLifecycle(role, 'DEGRADED');
          if (role === 'hub') setGatewayState('FAILED', 'recovery_exhausted');
          safeLog(
            `[Maple Unified] ${role} recovery DEGRADED after ${recoveryMaxAttempts} failed attempt(s); giving up.`
          );
          return;
        }
        counters.attempts += 1;
        const attempt = counters.attempts;
        const waitMs = Math.min(
          recoveryBackoffBaseMs * Math.pow(2, attempt - 1),
          recoveryBackoffMaxMs
        );
        setComponentLifecycle(role, 'RESTARTING');
        if (role === 'hub') setGatewayState('RECOVERING', `recovery_attempt_${attempt}`);
        safeLog(
          `[Maple Unified] ${role} exited unexpectedly (code=${code}); recovery attempt ${attempt}/${recoveryMaxAttempts} in ${waitMs}ms`
        );
        if (role === 'hub') await recoverySleep(waitMs);
        else await sleep(waitMs);
        if (isCancelled() || lifecycle !== 'RUNNING' || superseded() || (role === 'hub' && gatewayStopRequested)) return;

        const priorHubProc = hubProc;
        const priorUiProc = uiProc;
        const ok = role === 'hub'
          ? await respawnHub(() => isCancelled() || gatewayStopRequested || superseded())
          : await respawnUi();

        // F3/F1: never commit a new child after shutdown or a manual Stop has begun; clean up the
        // exact child this attempt spawned and leave no stale handle for a newer transition.
        if (isCancelled() || lifecycle !== 'RUNNING' || superseded() || (role === 'hub' && gatewayStopRequested)) {
          if (role === 'hub' && hubProc !== priorHubProc) {
            const stale = hubProc;
            hubProc = null;
            hubInfo = null;
            void terminateChild(stale, 2000);
          }
          if (role === 'ui' && uiProc !== priorUiProc) void terminateChild(uiProc, 2000);
          return;
        }
        if (!ok) {
          safeLog(`[Maple Unified] ${role} recovery attempt ${attempt} failed readiness validation.`);
          continue;
        }
        counters.lastReadyAt = Date.now();
        setComponentLifecycle(role, 'RUNNING');
        if (role === 'hub') {
          setGatewayState('RUNNING', null);
          gatewayStartedAtMs = gatewayStartedAtMs ?? Date.now();
          gatewayReadyAtMs = Date.now();
        }
        safeLog(`[Maple Unified] ${role} recovered (attempt ${attempt}).`);
        return;
      }
    } catch (err) {
      safeLog(`[Maple Unified] ${role} recovery aborted by exception: ${err?.message || 'unknown'}`);
    } finally {
      counters.active = false;
    }
  }

  function buildHubSpawnConfig() {
    const hubArgs = [
      ...(storePath ? ['--store', storePath] : []),
      // Forward the supervisor's authoritative runtime state directory so the Hub and supervisor
      // read and write the same runtime registry. Omitted for unconfigured callers.
      ...(explicitStateDir ? ['--runtime-state-dir', resolvedStateDir] : []),
      '--port', String(hubPort),
      '--enable-control-api',
      '--control-port', String(controlPort),
      '--enable-remote-oauth',
      '--oauth-port', String(oauthPort),
      '--public-url', oauthPublicUrl,
      ...(enableUi && Number.isInteger(uiPort) && uiPort > 0
        ? ['--control-allowed-origin', `http://127.0.0.1:${uiPort}`]
        : []),
      ...(enableHttpDevWrites ? ['--enable-http-dev-writes'] : [])
    ];
    const hubEnv = buildNonTunnelEnv(process.env, {
      MAPLE_LONG_TASKS: process.env.MAPLE_LONG_TASKS ?? '1',
      MAPLE_DURABLE_JOBS: process.env.MAPLE_DURABLE_JOBS ?? '1',
      MAPLE_OWNER_TRANSPORT_GRANT: '0',
      MAPLE_COOPERATIVE_DEV_SCHEDULING: process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING ?? '1',
      MAPLE_JOB_MAX_MS: process.env.MAPLE_JOB_MAX_MS ?? '86400000',
      MAPLE_JOB_LOG_BYTES: process.env.MAPLE_JOB_LOG_BYTES ?? '33554432',
      MAPLE_FEEDBACK_ENABLED: enableFeedback ? '1' : '0',
      MAPLE_FEEDBACK_READ_ENABLED: (enableFeedback && enableFeedbackRead) ? '1' : '0'
    });

    hubSpawnConfig = {
      script: hubScript,
      args: hubArgs,
      cwd: gatewayRoot,
      env: hubEnv,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
      port: hubPort,
      spawnFn: typeof spawnHubProcess === 'function' ? spawnHubProcess : null,
      startedAtMs: Date.now()
    };
    return hubSpawnConfig;
  }

  function launchHubProcess() {
    const cfg = hubSpawnConfig;
    if (!cfg) return Promise.reject(new Error('hub_spawn_config_missing'));
    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = typeof spawnHubProcess === 'function'
          ? spawnHubProcess({ hubScript, hubArgs: cfg.args, cwd: gatewayRoot, env: cfg.env })
          : fork(hubScript, cfg.args, {
            cwd: gatewayRoot,
            env: cfg.env,
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            windowsHide: true
          });
      } catch (err) {
        reject(err);
        return;
      }
      hubProc = proc;
      let settled = false;
      let stderrTail = '';

      const rejectOnce = err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cancelHubWait = null;
        reject(err);
      };

      cancelHubWait = () => rejectOnce(new Error('startup_cancelled'));

      proc.stderr?.on('data', chunk => {
        const text = scrubSecretText(chunk.toString('utf8'), tunnelSecret());
        stderrTail = (stderrTail + text).slice(-2000);
        safeLog(text.trimEnd());
      });

      const timer = setTimeout(() => {
        rejectOnce(new Error(`hub_startup_timeout:${hubReadyTimeoutMs}ms`));
      }, hubReadyTimeoutMs);
      timer.unref?.();

      proc.on('message', msg => {
        if (msg && msg.type === 'maple.hub.stopped') {
          hubStoppedAck = true;
          hubStoppedError = msg.error === true;
          hubChildExitedAck = msg.childExited === true;
          return;
        }
        if (settled) return;
        if (msg && msg.type === 'maple.hub.ready') {
          settled = true;
          clearTimeout(timer);
          cancelHubWait = null;
          resolve(msg);
        }
      });
      proc.once('exit', code => {
        rejectOnce(new Error(`hub_exited_early:code=${code}:${stderrTail.trim()}`));
      });
      proc.once('error', err => rejectOnce(err));
    });
  }

  async function launchUiProcess() {
    const viteEnv = buildNonTunnelEnv(process.env, {
      MAPLE_CONTROL_PORT: String(hubInfo.controlPort),
      MAPLE_UI_PORT: String(uiPort),
      // Server-side proxy configuration only. The token itself stays in the owner-only file.
      MAPLE_LIFECYCLE_PORT: String(lifecycleControlPort),
      MAPLE_LIFECYCLE_TOKEN_FILE: resolvedLifecycleTokenPath
    });
    let uiExited = false;
    let uiExitCode = null;
    if (typeof spawnUiProcess === 'function') {
      uiProc = await spawnUiProcess({ uiPort, controlPort: hubInfo.controlPort, controlCenterRoot, env: viteEnv });
    } else {
      uiProc = spawn(
        process.execPath,
        [viteBin, '--host', '127.0.0.1', '--port', String(uiPort), '--strictPort'],
        {
          cwd: controlCenterRoot,
          env: viteEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        }
      );
      uiProc.stderr?.on('data', chunk => safeLog(`[Vite] ${chunk.toString('utf8').trimEnd()}`));
    }
    uiSpawnConfig = {
      spawnFn: typeof spawnUiProcess === 'function' ? spawnUiProcess : null,
      spawnArgs: { uiPort, controlPort: hubInfo.controlPort, controlCenterRoot, env: viteEnv },
      fallback: {
        cmd: process.execPath,
        args: [viteBin, '--host', '127.0.0.1', '--port', String(uiPort), '--strictPort'],
        cwd: controlCenterRoot,
        env: viteEnv
      },
      startedAtMs: Date.now()
    };
    assertNotCancelled();
    uiProc?.once('exit', code => {
      uiExited = true;
      uiExitCode = code;
    });

    if (uiPort > 0) {
      await waitForTcpReady(uiPort, {
        host: '127.0.0.1',
        timeoutMs: uiReadyTimeoutMs,
        isAborted: () => uiExited || isCancelled()
      }).catch(err => {
        if (isCancelled()) throw new Error('startup_cancelled');
        throw new Error(uiExited ? `vite_exited_early:code=${uiExitCode}` : err.message);
      });
    }
    return `http://127.0.0.1:${uiPort}`;
  }

  async function launchMcpProxyProcess() {
    if (!enableMcpProxy) return null;
    const mcpProxyConfigPath = path.join(gatewayRoot, 'scripts', 'mcp-superassistant.config.json');
    if (!fs.existsSync(mcpProxyConfigPath)) return null;
    const check = await checkPortAvailable(mcpProxyPort, '127.0.0.1');
    if (!check.available) {
      safeLog(`[Maple Unified] MCP-SuperAssistant proxy skipped: port ${mcpProxyPort} already in use.`);
      return `http://127.0.0.1:${mcpProxyPort}/mcp`;
    }
    let mcpProxyAuth = null;
    try {
      mcpProxyAuth = ensureChatGptClientToken({
        storePath,
        clientId: DEFAULT_MCP_PROXY_CLIENT_ID,
        name: 'MCP SuperAssistant (Local Proxy)',
        verifyAcl
      });
    } catch (err) {
      safeLog(`[Maple Unified] MCP-SuperAssistant proxy skipped: ${err?.message || 'client_token_unavailable'}`);
      return null;
    }
    const mcpProxyEnv = {
      ...buildNonTunnelEnv(process.env),
      MAPLE_HUB_URL: hubInfo.hubUrl,
      MAPLE_HUB_TOKEN_FILE: mcpProxyAuth.tokenFile
    };
    const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    mcpProxyProc = spawn(
      npxBin,
      ['-y', '@srbhptl39/mcp-superassistant-proxy@latest', '--config', mcpProxyConfigPath, '--outputTransport', 'streamableHttp', '--host', '127.0.0.1', '--port', String(mcpProxyPort), '--healthEndpoint', '/healthz'],
      {
        cwd: gatewayRoot,
        env: mcpProxyEnv,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32'
      }
    );
    mcpProxyProc.on('error', err => {
      safeLog(`[MCP-Proxy] Failed to spawn proxy: ${err?.message || 'unknown'}`);
      mcpProxyProc = null;
    });
    mcpProxyProc.stderr?.on('data', chunk => {
      const text = chunk.toString('utf8').trimEnd();
      if (text) safeLog(`[MCP-Proxy] ${text}`);
    });
    mcpProxyProc.once('exit', () => {
      mcpProxyProc = null;
    });
    return `http://127.0.0.1:${mcpProxyPort}/mcp`;
  }

  async function launchTunnelProcess(clientAuth, { force = false } = {}) {
    if (!enableTunnel && !force) return;
    const tunnelEnv = {
      ...process.env,
      MAPLE_HUB_URL: hubInfo.hubUrl,
      MAPLE_HUB_TOKEN_FILE: clientAuth.tokenFile
    };
    // The credential may come from the DPAPI store instead of the supervisor's environment.
    // Set it explicitly so the tunnel child receives it and no stale env value survives.
    delete tunnelEnv.CONTROL_PLANE_API_KEY;
    const effectiveTunnelSecret = resolvedTunnelSecret || String(process.env.CONTROL_PLANE_API_KEY || '').trim();
    if (effectiveTunnelSecret) tunnelEnv.CONTROL_PLANE_API_KEY = effectiveTunnelSecret;
    const proxyCmd = `node ${proxyScript.replaceAll('\\', '/')}`;
    if (typeof spawnTunnelProcess === 'function') {
      tunnelProc = await spawnTunnelProcess({
        tunnelBin,
        proxyCommand: proxyCmd,
        env: tunnelEnv,
        hubUrl: hubInfo.hubUrl,
        tokenFile: clientAuth.tokenFile
      });
    } else {
      fs.mkdirSync(resolvedStateDir, { recursive: true });
      const tunnelRunId = crypto.randomBytes(12).toString('hex');
      const healthUrlFile = path.join(resolvedStateDir, `${tunnelRunId}.txt`);
      const pidFile = path.join(resolvedStateDir, `${tunnelRunId}.pid`);
      const tunnelArgs = [
        'run',
        '--profile', profileName,
        '--profile-dir', profileDir,
        '--mcp.command', proxyCmd,
        '--mcp.stdio-failure-policy', 'exit',
        '--health.listen-addr', '127.0.0.1:0',
        '--health.url-file', healthUrlFile,
        '--pid.file', pidFile,
        '--log.level', 'warn'
      ];
      tunnelProc = spawn(tunnelBin, tunnelArgs, {
        cwd: gatewayRoot,
        env: tunnelEnv,
        stdio: ['ignore', 'inherit', 'inherit'],
        windowsHide: true
      });
      const cleanupRunFiles = () => {
        try { if (fs.existsSync(healthUrlFile)) fs.unlinkSync(healthUrlFile); } catch {}
        try { if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile); } catch {}
      };
      tunnelProc.once('exit', () => {
        cleanupRunFiles();
        tunnelProc = null;
      });
      tunnelProc.once('error', err => {
        safeLog(`[Maple Unified] Tunnel process error: ${err?.message || 'unknown'}`);
        cleanupRunFiles();
        tunnelProc = null;
      });
    }
  }

  async function startGatewayInternal({ reason = 'manual_start' } = {}) {
    if (lifecycle !== 'RUNNING') {
      throw lifecycleError('supervisor_unavailable', `supervisor_${lifecycle.toLowerCase()}`);
    }
    if (gatewayState === 'RECOVERING') {
      throw lifecycleError('lifecycle_transition_in_progress', 'gateway_recovery_in_progress');
    }
    if (gatewayState === 'RUNNING' && hubProc && hubProc.exitCode === null) {
      throw lifecycleError('gateway_already_running', 'gateway_already_running');
    }
    if (hubProc && hubProc.exitCode !== null) {
      hubProc = null;
      hubInfo = null;
    }

    setGatewayState('STARTING', reason);
    try {
      await checkGatewayPorts();
      suppressedHubExitProc = null;
      gatewayStopRequested = false;
      hubStoppedAck = false;
      hubStoppedError = false;
      hubChildExitedAck = false;
      buildHubSpawnConfig();

      let info;
      try {
        info = await launchHubProcess();
      } catch (err) {
        const failed = hubProc;
        hubProc = null;
        if (failed) await terminateChild(failed, 2000);
        throw err;
      }
      hubInfo = info;
      await new Promise(resolve => setImmediate(resolve));
      if (isNativeChildLive(info.childPid)) {
        setGatewayState('RUNNING', null);
        gatewayStartedAtMs = gatewayStartedAtMs ?? Date.now();
        gatewayReadyAtMs = Date.now();
      } else {
        setGatewayState('DEGRADED', 'native_child_not_running');
      }
      componentLifecycle.hub = gatewayState;
      // Arm recovery for every Hub this transition starts, including UI-less supervisors.
      armHubMonitor(hubProc);
      if (registry && registryGen === null) {
        registerRuntime();
      } else {
        updateRegistryComponent('hub', {
          pid: childPidOf(hubProc),
          ppid: process.pid,
          spawnedAtMs: hubSpawnConfig?.startedAtMs ?? Date.now(),
          version: info.gatewayVersion ?? null,
          port: Number.isInteger(info.hubPort) ? info.hubPort : hubPort,
          lifecycle: gatewayState
        });
        if (Number.isSafeInteger(info.childPid) && info.childPid > 0) {
          updateRegistryComponent('native-child', {
            pid: info.childPid,
            ppid: childPidOf(hubProc),
            spawnedAtMs: hubSpawnConfig?.startedAtMs ?? Date.now(),
            port: null,
            version: null,
            entry: 'server.cjs',
            lifecycle: isNativeChildLive(info.childPid) ? 'RUNNING' : 'STOPPED'
          });
        }
      }
      return { action: 'start', decision: gatewayState === 'RUNNING' ? 'started' : 'degraded', state: getLifecycleState() };
    } catch (err) {
      setGatewayState('FAILED', `start_failed:${err?.code || 'unknown'}`);
      throw err;
    }
  }

  async function stopGatewayInternal({ reason = 'manual_stop' } = {}) {
    // F1: a manual Stop owns the current Hub handle from this point on.
    // - Suppress recovery for that child's exit, even if the exit event has not fired yet.
    // - Supersede any in-flight recovery attempt so it cannot commit a replacement child.
    // - Wait (bounded) for that attempt to release whatever it had already spawned.
    const owned = hubProc;
    if (owned) suppressedHubExitProc = owned;
    gatewayStopRequested = true;
    invalidateHubRecovery();

    if (recoveryCounters.hub.active) {
      setGatewayState('STOPPING', reason);
      setComponentLifecycle('hub', 'STOPPING');
      await waitForHubRecoveryIdle(RECOVERY_ABORT_WAIT_MS);
    }

    try {
      if (!hubProc) {
        hubInfo = null;
        setGatewayState('STOPPED', reason);
        setComponentLifecycle('hub', 'STOPPED');
        return { action: 'stop', decision: 'already_stopped', state: getLifecycleState() };
      }
      if (hubProc.exitCode !== null || hubProc.signalCode !== null) {
        hubProc = null;
        hubInfo = null;
        setGatewayState('STOPPED', reason);
        setComponentLifecycle('hub', 'STOPPED');
        return { action: 'stop', decision: 'already_stopped', state: getLifecycleState() };
      }

      setGatewayState('STOPPING', reason);
      setComponentLifecycle('hub', 'STOPPING');
      const childPid = hubInfo?.childPid ?? null;
      const hubExitObservedRef = { observed: hubProc.exitCode !== null || hubProc.signalCode !== null };
      const onHubExit = () => { hubExitObservedRef.observed = true; };
      hubProc.once('exit', onHubExit);
      const outcome = await shutdownHubGracefully(shutdownTimeoutMs);
      hubProc.removeListener('exit', onHubExit);
      let childOrphaned = false;
      if (Number.isSafeInteger(childPid) && childPid > 0) {
        const deadline = Date.now() + Math.max(200, childExitWaitMs);
        while (Date.now() < deadline) {
          if (!isPidAlive(childPid)) break;
          await new Promise(r => setTimeout(r, 50));
        }
        childOrphaned = isPidAlive(childPid);
      }
      const verifiedOutcome = {
        ...outcome,
        childPid,
        childOrphaned,
        graceful: outcome.graceful === true && !childOrphaned
      };
      hubProc = null;
      hubInfo = null;
      const stopStates = {};
      if (hubExitObservedRef.observed) stopStates.hub = 'STOPPED';
      if (Number.isSafeInteger(childPid) && childPid > 0 && !childOrphaned) stopStates['native-child'] = 'STOPPED';
      if (Object.keys(stopStates).length > 0) setComponentsLifecycle(stopStates);
      setGatewayState('STOPPED', verifiedOutcome.graceful ? reason : 'stop_unconfirmed');
      return {
        action: 'stop',
        decision: verifiedOutcome.graceful ? 'stopped' : 'stop_unconfirmed',
        outcome: verifiedOutcome,
        state: getLifecycleState()
      };
    } catch (err) {
      setGatewayState('DEGRADED', 'stop_failed');
      throw lifecycleError('stop_failed', err?.message || 'stop_failed');
    } finally {
      gatewayStopRequested = false;
      if (owned) {
        const t = setTimeout(() => {
          if (suppressedHubExitProc === owned) suppressedHubExitProc = null;
        }, 1000);
        t.unref?.();
      }
    }
  }

  function startGateway() {
    return runTransition('start', async () => {
      const result = await startGatewayInternal();
      return { ...result, reauthenticationRequired: true };
    });
  }

  function stopGateway() {
    return runTransition('stop', async () => stopGatewayInternal());
  }

  function restartGateway() {
    return runTransition('restart', async () => {
      await stopGatewayInternal({ reason: 'manual_restart' });
      const result = await startGatewayInternal({ reason: 'manual_restart' });
      return { ...result, action: 'restart', decision: 'restarted', reauthenticationRequired: true };
    });
  }

  function shutdownAll({ deferUi = false } = {}) {
    return runTransition('shutdown', async current => {
      if (shutdownAllPromise) return shutdownAllPromise;
      shutdownAllPromise = (async () => {
        const outcome = await shutdown({ deferUi });
        // F3: never claim a clean stop when the outcome is unconfirmed.
        return {
          action: 'shutdown',
          decision: outcome.graceful ? 'stopped' : 'stop_unconfirmed',
          outcome,
          transitionId: current.id,
          state: getLifecycleState()
        };
      })();
      return shutdownAllPromise;
    });
  }

  function fullRestartAll({ deferUi = false } = {}) {
    return runTransition('full-restart', async current => {
      if (shutdownAllPromise) return shutdownAllPromise;
      shutdownAllPromise = (async () => {
        const outcome = await shutdown({ deferUi });
        return {
          action: 'full-restart',
          decision: outcome.graceful ? 'restarting' : 'stop_unconfirmed',
          outcome,
          transitionId: current.id,
          state: getLifecycleState(),
          reauthenticationRequired: true
        };
      })();
      return shutdownAllPromise;
    });
  }

  async function start() {
    if (lifecycle !== 'IDLE') {
      throw new Error(`supervisor_invalid_lifecycle_state:${lifecycle}`);
    }
    if (enableFeedbackRead && !enableFeedback) {
      throw new Error('enable_feedback_read_requires_enable_feedback');
    }

    lifecycle = 'STARTING';
    setGatewayState('STARTING', 'initial_startup');

    try {
      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('before_preflight');
      assertNotCancelled();

      // 1. Fail-closed check for existing running tunnel (never kill/replace; never treat query failure as empty).
      if (enableTunnel) {
        let tunnelRes;
        try {
          tunnelRes = listRunningTunnels();
        } catch (err) {
          throw new Error(`tunnel_inspection_failed:${err?.message || 'query_threw'}`);
        }
        let pids;
        if (Array.isArray(tunnelRes)) {
          pids = tunnelRes;
        } else if (tunnelRes && typeof tunnelRes === 'object' && tunnelRes.ok === true && Array.isArray(tunnelRes.pids)) {
          pids = tunnelRes.pids;
        } else {
          throw new Error(`tunnel_inspection_failed:${tunnelRes?.reason || 'unverified_tunnel_state'}`);
        }
        if (pids.length > 0) {
          throw new Error(
            `existing_tunnel_running (PIDs: ${pids.join(', ')}). ` +
            `Stop the old Maple terminal with Ctrl+C first before starting unified Maple, ` +
            `or use packages/maple-gateway/scripts/switch-gateway.ps1 to manage/rollback the legacy tunnel.`
          );
        }
      }

      // 2. Verify required loopback ports are free (never kill unrelated processes).
      const portsToCheck = [
        { name: 'Hub', port: hubPort },
        { name: 'Remote OAuth', port: oauthPort },
        { name: 'Control API', port: controlPort },
        ...(enableUi ? [{ name: 'Control Center UI', port: uiPort }] : [])
      ];
      for (const entry of portsToCheck) {
        assertNotCancelled();
        const check = await checkPortAvailable(entry.port, '127.0.0.1');
        if (!check.available) {
          throw new Error(
            `port_in_use:${entry.name}:127.0.0.1:${entry.port} (${check.code}). ` +
            `Stop the process using port ${entry.port} or specify an alternate port.`
          );
        }
      }

      assertNotCancelled();

      // 3. Verify Vite dependencies exist without auto-installing.
      if (enableUi && !spawnUiProcess && !fs.existsSync(viteBin)) {
        throw new Error(
          `vite_dependencies_missing:${viteBin}. ` +
          `Install manually first: npm --prefix "${controlCenterRoot}" install`
        );
      }

      // 4. Verify tunnel binary & resolve/provision the tunnel credential.
      // Resolution order when the tunnel is explicitly enabled:
      //   1) CONTROL_PLANE_API_KEY in the environment (explicit, ephemeral, backward compatible)
      //   2) the owner-only DPAPI store written by scripts/tunnel-credential-cli.cjs
      // The resolved value is injected ONLY into the tunnel child environment.
      let clientAuth = null;
      if (enableTunnel) {
        if (!spawnTunnelProcess && !fs.existsSync(tunnelBin)) {
          throw new Error(`tunnel_binary_missing:${tunnelBin}`);
        }
        if (!spawnTunnelProcess) {
          const resolved = resolveTunnelCredential({ store: tunnelCredentialStore });
          if (resolved.ok) {
            resolvedTunnelSecret = resolved.secret;
          } else if (resolved.reason === 'tunnel_api_key_missing') {
            throw new Error(
              'tunnel_api_key_missing:Set CONTROL_PLANE_API_KEY, store the credential with ' +
              'node scripts/tunnel-credential-cli.cjs set, or pass --no-tunnel ' +
              '(PowerShell: -NoTunnel). The tunnel is optional and off unless --tunnel is given.'
            );
          } else {
            throw new Error(
              `${resolved.reason}. Clear the stored credential ` +
              '(node scripts/tunnel-credential-cli.cjs clear), set CONTROL_PLANE_API_KEY, ' +
              'or pass --no-tunnel.'
            );
          }
        }
        clientAuth = ensureChatGptClientToken({
          storePath,
          clientId: chatgptClientId,
          tokenFile: chatgptTokenFile,
          verifyAcl
        });
      }

      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('before_hub');
      assertNotCancelled();

      // 5. Start ONE Maple Hub runtime (loopback-only, sanitized env WITHOUT CONTROL_PLANE_API_KEY).
      buildHubSpawnConfig();
      hubInfo = await launchHubProcess();

      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('after_hub');
      assertNotCancelled();

      // 6. Start Control Center Vite dev server (sanitized env WITHOUT CONTROL_PLANE_API_KEY, WITH MAPLE_CONTROL_PORT).
      let uiUrl = null;
      if (enableUi) {
        uiUrl = await launchUiProcess();
      }

      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('before_tunnel');
      assertNotCancelled();

      // 7. Start ChatGPT tunnel running stdio-http-proxy.cjs (ONLY process receiving CONTROL_PLANE_API_KEY).
      await launchTunnelProcess(clientAuth);

      // 8. Start local MCP-SuperAssistant streamableHttp proxy bridged to the live Maple Hub.
      const mcpProxyUrl = await launchMcpProxyProcess();

      assertNotCancelled();
      lifecycle = 'RUNNING';
      if (isNativeChildLive(hubInfo.childPid)) {
        setGatewayState('RUNNING', null);
        gatewayStartedAtMs = Date.now();
        gatewayReadyAtMs = Date.now();
      } else {
        setGatewayState('DEGRADED', 'native_child_not_running');
      }

      if (enableUi && openBrowser && uiUrl) {
        openUrl(uiUrl);
      }

      safeLog(
        `[Maple Unified] READY — Dashboard: ${uiUrl || '(disabled)'} | ` +
        `Hub: ${hubInfo.hubUrl} | Remote OAuth: ${oauthPort > 0 ? `http://127.0.0.1:${oauthPort}` : 'ephemeral'} | ` +
        `Control API: ${hubInfo.controlUrl} | ` +
        `MCP Proxy: ${mcpProxyUrl || 'disabled'} | ` +
        `Tunnel: ${enableTunnel ? `active (${chatgptClientId})` : 'disabled'} | ` +
        `Native child PID: ${hubInfo.childPid} (Ctrl+C to stop)`
      );

      if (hubProc) {
        componentLifecycle.hub = 'RUNNING';
        armHubMonitor(hubProc);
      }
      if (uiProc) {
        componentLifecycle.ui = 'RUNNING';
        armUiMonitor(uiProc);
      }
      registerRuntime();

      return {
        hubUrl: hubInfo.hubUrl,
        hubPort: hubInfo.hubPort,
        controlUrl: hubInfo.controlUrl,
        controlPort: hubInfo.controlPort,
        controlBootstrapFile: hubInfo.controlBootstrapFile,
        uiUrl,
        childPid: hubInfo.childPid,
        clientAuth
      };
    } catch (err) {
      await shutdown();
      throw new Error(scrubSecretText(err?.message || 'startup_failed', tunnelSecret()));
    }
  }

  async function startTunnel() {
    return runTransition('tunnel-start', async () => {
      if (lifecycle !== 'RUNNING') {
        throw lifecycleError('supervisor_unavailable', `supervisor_${lifecycle.toLowerCase()}`);
      }
      if (!hubProc || hubProc.exitCode !== null || !hubInfo?.hubUrl) {
        throw lifecycleError('gateway_not_running', 'gateway_not_running');
      }
      if (tunnelProc && tunnelProc.exitCode === null) {
        return { ok: true, decision: 'already_running', pid: childPidOf(tunnelProc), state: getLifecycleState() };
      }
      if (!spawnTunnelProcess && !fs.existsSync(tunnelBin)) {
        throw lifecycleError('tunnel_binary_missing', `tunnel_binary_missing:${tunnelBin}`);
      }
      if (!spawnTunnelProcess) {
        const existingTunnels = listRunningTunnels();
        if (existingTunnels.length > 0) {
          throw lifecycleError('tunnel_already_running_external', `existing_tunnel_pid:${existingTunnels[0].pid}`);
        }
        const resolved = resolveTunnelCredential({ store: tunnelCredentialStore });
        if (!resolved.ok) {
          const errCode = resolved.reason === 'tunnel_api_key_missing' ? 'tunnel_api_key_missing' : 'tunnel_credential_unreadable';
          throw lifecycleError(errCode, resolved.reason || errCode);
        }
        resolvedTunnelSecret = resolved.secret;
      }
      const clientAuth = ensureChatGptClientToken({
        storePath,
        clientId: chatgptClientId,
        tokenFile: chatgptTokenFile,
        verifyAcl
      });
      await launchTunnelProcess(clientAuth, { force: true });
      const pid = childPidOf(tunnelProc);
      updateRegistryComponent('tunnel', { pid, ppid: process.pid, spawnedAtMs: Date.now(), lifecycle: 'RUNNING' });
      safeLog(`[Maple Unified] ChatGPT tunnel started on demand (${chatgptClientId}, PID: ${pid ?? 'unknown'}).`);
      return { ok: true, decision: 'started', pid, state: getLifecycleState() };
    });
  }

  async function stopTunnel() {
    return runTransition('tunnel-stop', async () => {
      if (!tunnelProc || tunnelProc.exitCode !== null) {
        tunnelProc = null;
        resolvedTunnelSecret = null;
        return { ok: true, decision: 'already_stopped', state: getLifecycleState() };
      }
      const proc = tunnelProc;
      const term = await terminateChild(proc, 4000);
      if (term && term.stopped === false) {
        safeLog('[Maple Unified] ChatGPT tunnel stop could not be confirmed.');
        return { ok: false, decision: 'stop_unconfirmed', state: getLifecycleState() };
      }
      tunnelProc = null;
      resolvedTunnelSecret = null;
      updateRegistryComponent('tunnel', { pid: null, lifecycle: 'STOPPED' });
      safeLog('[Maple Unified] ChatGPT tunnel stopped on demand.');
      return { ok: true, decision: 'stopped', state: getLifecycleState() };
    });
  }

  return Object.freeze({
    start,
    shutdown,
    stopDeferredUi,
    startGateway,
    stopGateway,
    restartGateway,
    startTunnel,
    stopTunnel,
    fullRestartAll,
    shutdownAll,
    getLifecycleState,
    getState: () => ({
      lifecycle,
      hubRunning: Boolean(hubProc && hubProc.exitCode === null),
      uiRunning: Boolean(uiProc && uiProc.exitCode === null),
      tunnelRunning: Boolean(tunnelProc && tunnelProc.exitCode === null),
      childPid: hubInfo?.childPid ?? null,
      hubAcked: hubStoppedAck,
      hubChildExitedAck,
      gateway: { state: gatewayState, reason: gatewayReason },
      transition: transition ? { ...transition } : null,
      recovery: {
        hub: { attempts: recoveryCounters.hub.attempts, lifecycle: componentLifecycle.hub },
        ui: enableUi ? { attempts: recoveryCounters.ui.attempts, lifecycle: componentLifecycle.ui } : null
      },
      registry: registry ? registry.read() : null,
      registryDisabled: !registry
    })
  });
}

// Node-style long flags plus the PowerShell-style aliases used by the Windows launcher/scripts.
// The supervisor CLI is deliberately local-only by default: the tunnel is enabled only by an
// explicit --tunnel/-EnableTunnel. --no-tunnel/-NoTunnel always wins if both forms are supplied.
const SUPERVISOR_FLAG_ALIASES = Object.freeze({
  tunnel: ['--tunnel', '-EnableTunnel'],
  noTunnel: ['--no-tunnel', '-NoTunnel'],
  noUi: ['--no-ui', '-NoUi'],
  noBrowser: ['--no-browser', '-NoBrowser'],
  enableHttpDevWrites: ['--enable-http-dev-writes', '-EnableHttpDevWrites'],
  enableFeedback: ['--enable-feedback', '-EnableFeedback'],
  enableFeedbackRead: ['--enable-feedback-read', '-EnableFeedbackRead']
});

function parseSupervisorArgs(argv = process.argv.slice(2)) {
  const tokens = (Array.isArray(argv) ? argv : []).map(value => String(value));
  const parseArg = flag => {
    const idx = tokens.indexOf(flag);
    return idx >= 0 && idx + 1 < tokens.length ? tokens[idx + 1] : null;
  };
  const hasFlag = flag => tokens.includes(flag);
  const hasAnyFlag = flags => flags.some(hasFlag);

  const tunnelExplicitlyDisabled = hasAnyFlag(SUPERVISOR_FLAG_ALIASES.noTunnel);
  const tunnelExplicitlyEnabled = hasAnyFlag(SUPERVISOR_FLAG_ALIASES.tunnel);

  return Object.freeze({
    stateDir: parseArg('--state-dir') ||
      path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'handover-unified'),
    storePath: parseArg('--store') || null,
    hubPort: Number.parseInt(parseArg('--hub-port') || String(DEFAULT_HUB_PORT), 10),
    oauthPort: Number.parseInt(parseArg('--oauth-port') || process.env.MAPLE_OAUTH_PORT || String(DEFAULT_OAUTH_PORT), 10),
    oauthPublicUrl: parseArg('--oauth-public-url') || process.env.MAPLE_OAUTH_PUBLIC_URL || DEFAULT_OAUTH_PUBLIC_URL,
    controlPort: Number.parseInt(parseArg('--control-port') || String(DEFAULT_CONTROL_PORT), 10),
    uiPort: Number.parseInt(parseArg('--ui-port') || String(DEFAULT_UI_PORT), 10),
    lifecyclePort: Number.parseInt(parseArg('--lifecycle-port') || String(DEFAULT_LIFECYCLE_PORT), 10),
    enableUi: !hasAnyFlag(SUPERVISOR_FLAG_ALIASES.noUi),
    enableMcpProxy: !hasFlag('--no-mcp-proxy'),
    mcpProxyPort: Number.parseInt(parseArg('--mcp-proxy-port') || '3006', 10),
    // Safe default: local-only unless remote connectivity is explicitly requested.
    enableTunnel: tunnelExplicitlyEnabled && !tunnelExplicitlyDisabled,
    enableHttpDevWrites: hasAnyFlag(SUPERVISOR_FLAG_ALIASES.enableHttpDevWrites),
    enableFeedback: hasAnyFlag(SUPERVISOR_FLAG_ALIASES.enableFeedback),
    enableFeedbackRead: hasAnyFlag(SUPERVISOR_FLAG_ALIASES.enableFeedbackRead),
    openBrowser: !hasAnyFlag(SUPERVISOR_FLAG_ALIASES.noBrowser),
    chatgptClientId: parseArg('--chatgpt-client-id') || DEFAULT_CHATGPT_CLIENT_ID,
    chatgptTokenFile: parseArg('--chatgpt-token-file') || null,
    tunnelBin: parseArg('--tunnel-bin') || DEFAULT_TUNNEL_BIN,
    tunnelCredentialPath: parseArg('--tunnel-credential-path') || null,
    profileName: parseArg('--profile') || DEFAULT_PROFILE_NAME,
    profileDir: parseArg('--profile-dir') || null
  });
}

if (require.main === module) {
  const args = parseSupervisorArgs(process.argv.slice(2));
  const resolvedStateDir = args.stateDir;

  // Single-instance admission: one supervisor per state directory. Acquired before any port or
  // process work so two concurrent launches cannot race past the port preflight.
  try {
    fs.mkdirSync(resolvedStateDir, { recursive: true });
  } catch (err) {
    process.stderr.write(`[Maple Unified] state directory unavailable: ${err?.message || 'unknown'}\n`);
    process.exit(1);
  }
  const admission = acquireLifetimeLock({
    lockPath: supervisorLockPathForDir(resolvedStateDir),
    isPidDeadFn: isSupervisorOwnerGone,
    payloadExtra: { role: 'supervisor', entry: 'unified-local-supervisor.cjs' }
  });
  if (!admission.ok) {
    process.stderr.write(
      `[Maple Unified] supervisor_already_running:pid=${admission.pid ?? 'unknown'} (${admission.reason})\n` +
      `[Maple Unified] Another Maple supervisor owns ${resolvedStateDir}. Stop it first or open the existing Control Center.\n`
    );
    process.exit(3);
  }
  let admissionReleased = false;
  const releaseAdmission = () => {
    if (admissionReleased) return;
    admissionReleased = true;
    try {
      const rel = admission.release();
      if (rel && rel.released === false) {
        process.stderr.write(`[Maple Unified] supervisor lock release failed: ${rel.reason}\n`);
      }
    } catch {}
  };
  process.on('exit', releaseAdmission);

  const runtimeRegistry = createRuntimeRegistry({ stateDir: resolvedStateDir, isPidDeadFn: isSupervisorOwnerGone });
  const tunnelCredentialStore = createTunnelCredentialStore({
    storePath: args.tunnelCredentialPath || null
  });

  const lifecycleTokenStore = createLifecycleTokenStore({ stateDir: resolvedStateDir });
  let lifecycleToken;
  try {
    lifecycleToken = lifecycleTokenStore.ensure();
  } catch (err) {
    process.stderr.write(`[Maple Unified] Lifecycle token file unavailable: ${err?.message || 'unknown'}\n`);
    releaseAdmission();
    process.exit(1);
  }
  const lifecycleAudit = createLifecycleAuditLog({
    filePath: path.join(resolvedStateDir, 'logs', 'lifecycle-audit.jsonl')
  });
  const lifecyclePort = Number.isInteger(args.lifecyclePort) && args.lifecyclePort >= 0 && args.lifecyclePort <= 65535
    ? args.lifecyclePort
    : DEFAULT_LIFECYCLE_PORT;

  const supervisor = createUnifiedSupervisor({
    storePath: args.storePath || undefined,
    stateDir: resolvedStateDir,
    runtimeRegistry,
    tunnelCredentialStore,
    lifecycleControlPort: lifecyclePort,
    lifecycleTokenPath: lifecycleTokenStore.path,
    hubPort: args.hubPort,
    oauthPort: args.oauthPort,
    oauthPublicUrl: args.oauthPublicUrl,
    controlPort: args.controlPort,
    uiPort: args.uiPort,
    enableUi: args.enableUi,
    enableMcpProxy: args.enableMcpProxy,
    mcpProxyPort: args.mcpProxyPort,
    enableTunnel: args.enableTunnel,
    enableHttpDevWrites: args.enableHttpDevWrites,
    enableFeedback: args.enableFeedback,
    enableFeedbackRead: args.enableFeedbackRead,
    openBrowser: args.openBrowser,
    chatgptClientId: args.chatgptClientId,
    chatgptTokenFile: args.chatgptTokenFile || undefined,
    tunnelBin: args.tunnelBin,
    profileName: args.profileName,
    profileDir: args.profileDir || undefined
  });

  let controlServer = null;
  let finalized = false;
  const spawnReplacementSupervisor = () => {
    const launcherScript = path.join(__dirname, 'start-maple.cjs');
    const handoffArgs = [
      launcherScript,
      '--wait-for-exit', String(process.pid),
      '--no-browser',
      '--state-dir', resolvedStateDir,
      '--hub-port', String(args.hubPort),
      '--control-port', String(args.controlPort),
      '--ui-port', String(args.uiPort),
      '--lifecycle-port', String(lifecyclePort),
      ...(Number.isInteger(args.oauthPort) && args.oauthPort > 0 ? ['--oauth-port', String(args.oauthPort)] : []),
      ...(args.oauthPublicUrl ? ['--oauth-public-url', args.oauthPublicUrl] : []),
      ...(args.storePath ? ['--store', args.storePath] : []),
      ...(args.enableHttpDevWrites ? ['--enable-http-dev-writes'] : []),
      ...(args.enableFeedback ? ['--enable-feedback'] : []),
      ...(args.enableFeedbackRead ? ['--enable-feedback-read'] : []),
      ...(args.enableTunnel ? ['--tunnel'] : ['--no-tunnel']),
      ...(!args.enableMcpProxy ? ['--no-mcp-proxy'] : []),
      ...(args.mcpProxyPort ? ['--mcp-proxy-port', String(args.mcpProxyPort)] : []),
      ...(args.chatgptClientId ? ['--chatgpt-client-id', args.chatgptClientId] : []),
      ...(args.chatgptTokenFile ? ['--chatgpt-token-file', args.chatgptTokenFile] : []),
      ...(args.tunnelBin ? ['--tunnel-bin', args.tunnelBin] : []),
      ...(args.tunnelCredentialPath ? ['--tunnel-credential-path', args.tunnelCredentialPath] : []),
      ...(args.profileName ? ['--profile', args.profileName] : []),
      ...(args.profileDir ? ['--profile-dir', args.profileDir] : []),
      ...(!args.enableUi ? ['--no-ui'] : [])
    ];
    try {
      const replacement = spawn(process.execPath, handoffArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        cwd: __dirname,
        env: buildNonTunnelEnv(process.env)
      });
      replacement.unref();
    } catch (err) {
      process.stderr.write(`[Maple Unified] Replacement launcher handoff failed: ${err?.message || 'unknown'}\n`);
    }
  };
  const finalize = async (exitCode, { spawnReplacement = false } = {}) => {
    if (finalized) return;
    finalized = true;
    try { await supervisor.stopDeferredUi(); } catch {}
    if (controlServer) {
      // Remediation A.1: close() is internally bounded by DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS and
      // always resolves, so a lingering lifecycle client cannot delay process exit indefinitely.
      try { await controlServer.close(); } catch {}
    }
    try { lifecycleTokenStore.remove(); } catch {}
    // Remediation A.1: finalization must never reject; a cleanup failure must not strand the
    // supervisor after the terminal registry write.
    try { releaseAdmission(); } catch {}
    if (spawnReplacement) {
      spawnReplacementSupervisor();
    }
    process.exit(exitCode);
  };

  let stopTriggered = false;
  try {
    controlServer = createSupervisorControlServer({
      host: '127.0.0.1',
      port: lifecyclePort,
      token: lifecycleToken,
      expectedOrigin: `http://127.0.0.1:${args.uiPort}`,
      audit: lifecycleAudit,
      onLog: msg => process.stderr.write(`${msg}\n`),
      actions: {
        getState: () => supervisor.getLifecycleState(),
        status: () => supervisor.getLifecycleState(),
        start: () => supervisor.startGateway(),
        stop: () => supervisor.stopGateway(),
        restart: () => supervisor.restartGateway(),
        'tunnel-start': () => supervisor.startTunnel(),
        'tunnel-stop': () => supervisor.stopTunnel(),
        'full-restart': () => {
          stopTriggered = true;
          return supervisor.fullRestartAll({ deferUi: true });
        },
        shutdown: () => {
          stopTriggered = true;
          return supervisor.shutdownAll({ deferUi: true });
        }
      },
      onShutdown: result => finalize(shutdownExitCode(result?.outcome || result)),
      onFullRestart: result => finalize(shutdownExitCode(result?.outcome || result), { spawnReplacement: true })
    });
  } catch (err) {
    process.stderr.write(`[Maple Unified] Lifecycle control unavailable: ${err?.message || 'unknown'}\n`);
    lifecycleTokenStore.remove();
    releaseAdmission();
    process.exit(1);
  }

  const handleStop = () => {
    if (stopTriggered) return;
    stopTriggered = true;
    process.stderr.write('\n[Maple Unified] Shutting down...\n');
    void supervisor.shutdown().then(res => {
      process.stderr.write(
        `[Maple Unified] Stopped (hubGraceful=${res.hubGraceful}, hubAcked=${res.hubAcked}, childOrphaned=${res.childOrphaned}, graceful=${res.graceful}).\n`
      );
      void finalize(shutdownExitCode(res));
    }, () => {
      void finalize(1);
    });
  };
  process.on('SIGINT', handleStop);
  process.on('SIGTERM', handleStop);

  void (async () => {
    try {
      const address = await controlServer.start();
      process.stderr.write(
        `[Maple Unified] Lifecycle control: http://${address.host}:${address.port} (loopback-only, token required)\n`
      );
    } catch (err) {
      process.stderr.write(`[Maple Unified] Lifecycle control failed: ${err?.message || 'unknown_error'}\n`);
      await finalize(1);
      return;
    }
    try {
      await supervisor.start();
    } catch (err) {
      if (stopTriggered) return;
      process.stderr.write(`[Maple Unified] Startup failed: ${err?.message || 'unknown_error'}\n`);
      await finalize(1);
    }
  })();
}

module.exports = {
  DEFAULT_HUB_PORT,
  DEFAULT_OAUTH_PORT,
  DEFAULT_OAUTH_PUBLIC_URL,
  DEFAULT_CONTROL_PORT,
  DEFAULT_UI_PORT,
  DEFAULT_LIFECYCLE_PORT,
  DEFAULT_CHATGPT_CLIENT_ID,
  SUPERVISOR_FLAG_ALIASES,
  parseSupervisorArgs,
  isPidAlive,
  shutdownExitCode,
  buildNonTunnelEnv,
  resolveTunnelCredential,
  checkPortAvailable,
  defaultListRunningTunnels,
  ensureChatGptClientToken,
  createUnifiedSupervisor
};
