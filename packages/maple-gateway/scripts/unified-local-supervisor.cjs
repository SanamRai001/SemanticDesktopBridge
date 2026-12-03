#!/usr/bin/env node
'use strict';
// Unified Local Startup Supervisor for Maple (Phase U1 — Hardened).
//
// Starts ONE Maple Gateway runtime (hub-server.cjs --enable-control-api on 127.0.0.1:47821 & :47823),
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

const DEFAULT_HUB_PORT = 47821;
const DEFAULT_CONTROL_PORT = 47823;
const DEFAULT_UI_PORT = 5173;
const DEFAULT_CHATGPT_CLIENT_ID = 'chatgpt-tunnel';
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
      name: 'ChatGPT Tunnel (Unified)'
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
  controlPort = DEFAULT_CONTROL_PORT,
  uiPort = DEFAULT_UI_PORT,
  enableUi = true,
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
  stateDir = path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'handover-unified'),
  listRunningTunnels = defaultListRunningTunnels,
  verifyAcl = verifyOwnerOnlyAcl,
  openUrl = defaultOpenBrowser,
  spawnHubProcess = null,
  spawnUiProcess = null,
  spawnTunnelProcess = null,
  hubReadyTimeoutMs = 15000,
  uiReadyTimeoutMs = 15000,
  shutdownTimeoutMs = 8000,
  childExitWaitMs = 2000,
  onStage = null,
  onLog = msg => process.stderr.write(`${msg}\n`)
} = {}) {
  const gatewayRoot = path.join(repoRoot, 'packages', 'maple-gateway');
  const controlCenterRoot = path.join(repoRoot, 'packages', 'maple-control-center');
  const hubScript = path.join(gatewayRoot, 'src', 'hub-server.cjs');
  const proxyScript = path.join(gatewayRoot, 'src', 'stdio-http-proxy.cjs');
  const viteBin = path.join(controlCenterRoot, 'node_modules', 'vite', 'bin', 'vite.js');

  let lifecycle = 'IDLE'; // IDLE | STARTING | RUNNING | STOPPING | STOPPED
  let cancelRequested = false;
  let hubProc = null;
  let uiProc = null;
  let tunnelProc = null;
  let hubInfo = null;
  let hubStoppedAck = false;
  let hubStoppedError = false;
  let hubChildExitedAck = false;
  let stoppingPromise = null;
  let cancelHubWait = null;

  const tunnelSecret = () => process.env.CONTROL_PLANE_API_KEY || '';
  const safeLog = msg => onLog(scrubSecretText(msg, tunnelSecret()));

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

  async function shutdown() {
    cancelRequested = true;
    if (lifecycle !== 'STOPPED') {
      lifecycle = 'STOPPING';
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
        hubGraceful: true,
        hubAcked: false,
        hubExitCode: null,
        childPid: hubInfo?.childPid ?? null,
        childOrphaned: false
      };

      if (tunnelProc) {
        const tRes = await terminateChild(tunnelProc, 3000);
        results.tunnelStopped = tRes.stopped;
        tunnelProc = null;
      }
      if (uiProc) {
        const uRes = await terminateChild(uiProc, 3000);
        results.uiStopped = uRes.stopped;
        uiProc = null;
      }
      if (hubProc) {
        const hRes = await shutdownHubGracefully(shutdownTimeoutMs);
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
      return results;
    })();
    return stoppingPromise;
  }

  async function start() {
    if (lifecycle !== 'IDLE') {
      throw new Error(`supervisor_invalid_lifecycle_state:${lifecycle}`);
    }
    if (enableFeedbackRead && !enableFeedback) {
      throw new Error('enable_feedback_read_requires_enable_feedback');
    }

    lifecycle = 'STARTING';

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

      // 4. Verify tunnel binary & provision/verify ChatGPT Hub client token file (with owner-only ACL check).
      let clientAuth = null;
      if (enableTunnel) {
        if (!spawnTunnelProcess && !fs.existsSync(tunnelBin)) {
          throw new Error(`tunnel_binary_missing:${tunnelBin}`);
        }
        if (!spawnTunnelProcess && !String(process.env.CONTROL_PLANE_API_KEY || '').trim()) {
          throw new Error('tunnel_api_key_missing:Set CONTROL_PLANE_API_KEY or pass -NoTunnel');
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
      const hubArgs = [
        ...(storePath ? ['--store', storePath] : []),
        '--port', String(hubPort),
        '--enable-control-api',
        '--control-port', String(controlPort),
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

      hubInfo = await new Promise((resolve, reject) => {
        const proc = typeof spawnHubProcess === 'function'
          ? spawnHubProcess({ hubScript, hubArgs, cwd: gatewayRoot, env: hubEnv })
          : fork(hubScript, hubArgs, {
            cwd: gatewayRoot,
            env: hubEnv,
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            windowsHide: true
          });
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

      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('after_hub');
      assertNotCancelled();

      // 6. Start Control Center Vite dev server (sanitized env WITHOUT CONTROL_PLANE_API_KEY, WITH MAPLE_CONTROL_PORT).
      let uiUrl = null;
      if (enableUi) {
        const viteEnv = buildNonTunnelEnv(process.env, {
          MAPLE_CONTROL_PORT: String(hubInfo.controlPort)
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
        uiUrl = `http://127.0.0.1:${uiPort}`;
      }

      assertNotCancelled();
      if (typeof onStage === 'function') await onStage('before_tunnel');
      assertNotCancelled();

      // 7. Start ChatGPT tunnel running stdio-http-proxy.cjs (ONLY process receiving CONTROL_PLANE_API_KEY).
      if (enableTunnel) {
        const tunnelEnv = {
          ...process.env,
          MAPLE_HUB_URL: hubInfo.hubUrl,
          MAPLE_HUB_TOKEN_FILE: clientAuth.tokenFile
        };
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
          fs.mkdirSync(stateDir, { recursive: true });
          const runId = crypto.randomBytes(12).toString('hex');
          const tunnelArgs = [
            'run',
            '--profile', profileName,
            '--profile-dir', profileDir,
            '--mcp.command', proxyCmd,
            '--mcp.stdio-failure-policy', 'exit',
            '--health.listen-addr', '127.0.0.1:0',
            '--health.url-file', path.join(stateDir, `${runId}.txt`),
            '--pid.file', path.join(stateDir, `${runId}.pid`),
            '--log.level', 'warn'
          ];
          tunnelProc = spawn(tunnelBin, tunnelArgs, {
            cwd: gatewayRoot,
            env: tunnelEnv,
            stdio: ['ignore', 'inherit', 'inherit'],
            windowsHide: true
          });
        }
      }

      assertNotCancelled();
      lifecycle = 'RUNNING';

      if (enableUi && openBrowser && uiUrl) {
        openUrl(uiUrl);
      }

      safeLog(
        `[Maple Unified] READY — Dashboard: ${uiUrl || '(disabled)'} | ` +
        `Hub: ${hubInfo.hubUrl} | Control API: ${hubInfo.controlUrl} | ` +
        `Tunnel: ${enableTunnel ? `active (${chatgptClientId})` : 'disabled'} | ` +
        `Native child PID: ${hubInfo.childPid} (Ctrl+C to stop)`
      );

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

  return Object.freeze({
    start,
    shutdown,
    getState: () => ({
      lifecycle,
      hubRunning: Boolean(hubProc && hubProc.exitCode === null),
      uiRunning: Boolean(uiProc && uiProc.exitCode === null),
      tunnelRunning: Boolean(tunnelProc && tunnelProc.exitCode === null),
      childPid: hubInfo?.childPid ?? null,
      hubAcked: hubStoppedAck,
      hubChildExitedAck
    })
  });
}

if (require.main === module) {
  const parseArg = flag => {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : null;
  };
  const hasFlag = flag => process.argv.includes(flag);

  const supervisor = createUnifiedSupervisor({
    storePath: parseArg('--store') || undefined,
    hubPort: Number.parseInt(parseArg('--hub-port') || String(DEFAULT_HUB_PORT), 10),
    controlPort: Number.parseInt(parseArg('--control-port') || String(DEFAULT_CONTROL_PORT), 10),
    uiPort: Number.parseInt(parseArg('--ui-port') || String(DEFAULT_UI_PORT), 10),
    enableUi: !hasFlag('--no-ui'),
    enableTunnel: !hasFlag('--no-tunnel'),
    enableHttpDevWrites: hasFlag('--enable-http-dev-writes'),
    enableFeedback: hasFlag('--enable-feedback'),
    enableFeedbackRead: hasFlag('--enable-feedback-read'),
    openBrowser: !hasFlag('--no-browser'),
    chatgptClientId: parseArg('--chatgpt-client-id') || DEFAULT_CHATGPT_CLIENT_ID,
    chatgptTokenFile: parseArg('--chatgpt-token-file') || undefined,
    tunnelBin: parseArg('--tunnel-bin') || DEFAULT_TUNNEL_BIN,
    profileName: parseArg('--profile') || DEFAULT_PROFILE_NAME,
    profileDir: parseArg('--profile-dir') || undefined
  });

  let stopTriggered = false;
  const handleStop = () => {
    if (stopTriggered) return;
    stopTriggered = true;
    process.stderr.write('\n[Maple Unified] Shutting down...\n');
    void supervisor.shutdown().then(res => {
      process.stderr.write(
        `[Maple Unified] Stopped (hubGraceful=${res.hubGraceful}, hubAcked=${res.hubAcked}, childOrphaned=${res.childOrphaned}).\n`
      );
      process.exit(res.childOrphaned ? 2 : 0);
    }, () => process.exit(1));
  };
  process.on('SIGINT', handleStop);
  process.on('SIGTERM', handleStop);

  void supervisor.start().catch(err => {
    if (stopTriggered) return;
    process.stderr.write(`[Maple Unified] Startup failed: ${err?.message || 'unknown_error'}\n`);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_HUB_PORT,
  DEFAULT_CONTROL_PORT,
  DEFAULT_UI_PORT,
  DEFAULT_CHATGPT_CLIENT_ID,
  isPidAlive,
  buildNonTunnelEnv,
  checkPortAvailable,
  defaultListRunningTunnels,
  ensureChatGptClientToken,
  createUnifiedSupervisor
};
