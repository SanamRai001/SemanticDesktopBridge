'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fork, spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const vm = require('node:vm');

const { parseStrictLoopbackOrigin } = require('../src/hub-server.cjs');
const {
  isPidAlive,
  ensureChatGptClientToken,
  createUnifiedSupervisor
} = require('../scripts/unified-local-supervisor.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const HUB_SCRIPT = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');
const PROXY_SCRIPT = path.resolve(__dirname, '..', 'src', 'stdio-http-proxy.cjs');
const START_PS1 = path.resolve(__dirname, '..', 'scripts', 'start-maple-local.ps1');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test('Phase U1: Hub startup, graceful IPC shutdown, native-child cleanup (no orphans), and proxy-to-Hub MCP connection', async () => {
  const dir = makeSafeDir('u1-hub-proxy');
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'chatgpt-tunnel.token');

  let supervisor;
  let proxyProc;
  try {
    // 1. Provision dedicated ChatGPT client once (protected token file)
    const auth = ensureChatGptClientToken({ storePath, clientId: 'chatgpt-tunnel', tokenFile });
    assert.equal(auth.provisioned, true);
    assert.equal(fs.existsSync(tokenFile), true);

    // Calling again reuses existing client without rotating
    const authReuse = ensureChatGptClientToken({ storePath, clientId: 'chatgpt-tunnel', tokenFile });
    assert.equal(authReuse.provisioned, false);
    assert.equal(authReuse.generation, auth.generation);

    // 2. Start ONE Hub via unified supervisor (UI & real tunnel disabled for isolated Hub+Proxy test)
    supervisor = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      openBrowser: false,
      onLog: () => {}
    });
    const started = await supervisor.start();
    assert.ok(started.hubUrl.startsWith('http://127.0.0.1:'));
    assert.ok(started.controlUrl.startsWith('http://127.0.0.1:'));
    assert.ok(Number.isSafeInteger(started.childPid) && started.childPid > 0);
    assert.equal(isPidAlive(started.childPid), true, 'native child must be alive while Hub runs');
    assert.equal(fs.existsSync(started.controlBootstrapFile), true);

    // 3. Connect stdio-http-proxy.cjs to the running Hub via MAPLE_HUB_URL + MAPLE_HUB_TOKEN_FILE
    proxyProc = spawn(process.execPath, [PROXY_SCRIPT], {
      env: {
        ...process.env,
        MAPLE_HUB_URL: started.hubUrl,
        MAPLE_HUB_TOKEN_FILE: tokenFile
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    const rl = readline.createInterface({ input: proxyProc.stdout, crlfDelay: Infinity });
    const pending = new Map();
    rl.on('line', line => {
      try {
        const msg = JSON.parse(line);
        if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
          const resolve = pending.get(msg.id);
          pending.delete(msg.id);
          resolve(msg);
        }
      } catch {}
    });
    const sendRpc = (msg) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`rpc_timeout:${msg.method}`)), 10000);
      timer.unref?.();
      pending.set(msg.id, reply => { clearTimeout(timer); resolve(reply); });
      proxyProc.stdin.write(JSON.stringify(msg) + '\n');
    });

    const initReply = await sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'chatgpt-test', version: '1.0' } }
    });
    assert.ok(initReply.result?.protocolVersion);

    const listReply = await sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    assert.equal(listReply.result.tools.length, 50, 'stdio-to-HTTP proxy must expose the canonical default HTTP-safe catalog (50 tools, Freefall removed) when Control API unified tool hub and agent bridge are active');
    const proxyToolNames = new Set(listReply.result.tools.map(tool => tool.name));
    assert.ok(!proxyToolNames.has('maple_freefall_status'));
    assert.ok(!proxyToolNames.has('maple_freefall_inspect'));
    assert.ok(!proxyToolNames.has('maple_freefall_act'));
    assert.ok(proxyToolNames.has('maple_agent_task'), 'HTTP proxy must expose maple_agent_task when Control API agent bridge is active');
    for (const name of ['maple_agent_list', 'maple_noca_windows', 'maple_personal_get_today', 'maple_repo_status', 'maple_windows_diagnostic', 'maple_media_status', 'maple_playwright_preflight']) {
      assert.ok(proxyToolNames.has(name), `HTTP proxy missing newly supported safe tool: ${name}`);
    }
    assert.ok(!proxyToolNames.has('maple_host_command'));
    assert.ok(!proxyToolNames.has('maple_foreground_app_status'));

    const statusReply = await sendRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'maple_status', arguments: {} }
    });
    assert.notEqual(statusReply.result.isError, true);
    const statusJson = JSON.parse(statusReply.result.content[0].text);
    assert.equal(statusJson.status, 'AVAILABLE');
    assert.equal(statusJson.authenticatedClient.clientId, 'chatgpt-tunnel');

    // Close proxy cleanly
    proxyProc.stdin.end();
    await new Promise(resolve => proxyProc.once('exit', resolve));
    proxyProc = null;

    // 4. Graceful IPC shutdown of Hub -> verifies graceful ack, exit 0, no orphan native child, bootstrap token removed
    const stopped = await supervisor.shutdown();
    assert.equal(stopped.hubAcked, true);
    assert.equal(stopped.hubExitCode, 0);
    assert.equal(stopped.hubGraceful, true);
    assert.equal(stopped.childOrphaned, false, 'native child must NOT be orphaned after Hub IPC shutdown');
    assert.equal(isPidAlive(started.childPid), false);
    assert.equal(fs.existsSync(started.controlBootstrapFile), false);

    // 5. Starting again after shutdown completes must be rejected
    await assert.rejects(() => supervisor.start(), /supervisor_invalid_lifecycle_state:STOPPED/);
  } finally {
    if (proxyProc && proxyProc.exitCode === null) {
      try { proxyProc.kill(); } catch {}
    }
    if (supervisor) {
      try { await supervisor.shutdown(); } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1: Remote OAuth Gateway starts during normal supervisor startup on the configured loopback port', async () => {
  const dir = makeSafeDir('u1-oauth');
  const storePath = path.join(dir, 'hub-clients.json');
  const oauthPort = await freePort();
  const publicUrl = 'https://maple-oauth-test.example.com';
  const logs = [];
  let supervisor;

  try {
    supervisor = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort,
      oauthPublicUrl: publicUrl,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      openBrowser: false,
      onLog: line => logs.push(line)
    });

    const started = await supervisor.start();
    assert.ok(started.hubUrl.startsWith('http://127.0.0.1:'));
    assert.ok(Number.isSafeInteger(started.childPid) && started.childPid > 0);
    assert.equal(isPidAlive(started.childPid), true);

    // The Hub emits its OAuth listener line just after the ready IPC message.
    const marker = `remoteOAuth=http://127.0.0.1:${oauthPort}`;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !logs.some(line => line.includes(marker))) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(
      logs.some(line => line.includes(marker)),
      true,
      `Hub must log the OAuth listener on the configured port: ${logs.join('')}`
    );
    assert.equal(logs.some(line => line.includes(`-> ${publicUrl}`)), true);

    // Discovery is served on the configured loopback port for the public host.
    const discovery = await rawHttpRequest(oauthPort, {
      urlPath: '/.well-known/oauth-protected-resource',
      headers: { Host: 'maple-oauth-test.example.com' }
    });
    assert.equal(discovery.statusCode, 200);
    assert.equal(JSON.parse(discovery.body).resource, `${publicUrl}/mcp`);

    // Security: a foreign Host is rejected and internal paths stay private.
    const badHost = await rawHttpRequest(oauthPort, {
      urlPath: '/.well-known/oauth-protected-resource',
      headers: { Host: 'attacker.example.net' }
    });
    assert.equal(badHost.statusCode, 421);
    const health = await rawHttpRequest(oauthPort, {
      urlPath: '/health',
      headers: { Host: 'maple-oauth-test.example.com' }
    });
    assert.equal(health.statusCode, 404);

    const stopped = await supervisor.shutdown();
    assert.equal(stopped.hubGraceful, true);
    assert.equal(stopped.childOrphaned, false);
    assert.equal(isPidAlive(started.childPid), false);
    assert.equal(fs.existsSync(started.controlBootstrapFile), false);
  } finally {
    if (supervisor) {
      try { await supervisor.shutdown(); } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1: Launcher safety guards (old tunnel, occupied port, missing token file) and partial-startup failure cleanup', async () => {
  const dir = makeSafeDir('u1-guards');
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'chatgpt-tunnel.token');

  let occupiedServer;
  try {
    // 1. Existing old tunnel running -> refuse cleanly without killing
    const supOldTunnel = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      listRunningTunnels: () => [99999],
      onLog: () => {}
    });
    await assert.rejects(() => supOldTunnel.start(), /existing_tunnel_running/);

    // 2. Occupied port -> refuse cleanly without killing unrelated process
    occupiedServer = net.createServer();
    await new Promise(resolve => occupiedServer.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const busyPort = occupiedServer.address().port;
    const supBusyPort = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: busyPort,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      onLog: () => {}
    });
    await assert.rejects(() => supBusyPort.start(), /port_in_use:Hub/);

    // 3. Existing client with missing token file -> refuse without auto-rotating or reactivating!
    const prov = ensureChatGptClientToken({ storePath, clientId: 'chatgpt-tunnel', tokenFile });
    assert.equal(prov.provisioned, true);
    fs.unlinkSync(tokenFile);
    assert.throws(
      () => ensureChatGptClientToken({ storePath, clientId: 'chatgpt-tunnel', tokenFile }),
      /existing_client_token_file_missing_or_invalid/
    );

    // 4. Partial startup failure (Hub starts, then tunnel launcher throws) -> cleans up Hub gracefully with ZERO orphan child!
    const storePath2 = path.join(dir, 'hub-clients-2.json');
    const tokenFile2 = path.join(dir, 'chatgpt-tunnel-2.token');
    let observedChildPid = null;
    const supPartialFail = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath: storePath2,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      chatgptTokenFile: tokenFile2,
      listRunningTunnels: () => [],
      spawnTunnelProcess: async ({ hubUrl, proxyCommand, env }) => {
        assert.ok(hubUrl.startsWith('http://127.0.0.1:'));
        assert.ok(proxyCommand.includes('stdio-http-proxy.cjs'), 'tunnel must run stdio-http-proxy.cjs, not server.cjs');
        assert.equal(env.MAPLE_HUB_URL, hubUrl);
        assert.equal(env.MAPLE_HUB_TOKEN_FILE, tokenFile2);
        observedChildPid = supPartialFail.getState().childPid;
        assert.ok(observedChildPid && isPidAlive(observedChildPid));
        throw new Error('simulated_tunnel_launch_failure');
      },
      onLog: () => {}
    });

    await assert.rejects(() => supPartialFail.start(), /simulated_tunnel_launch_failure/);
    assert.equal(supPartialFail.getState().hubRunning, false, 'Hub must be stopped after partial startup failure');
    assert.ok(observedChildPid);
    assert.equal(isPidAlive(observedChildPid), false, 'Native child must NOT be orphaned after partial startup cleanup');

    // 5. PowerShell launcher syntax check (zero syntax errors)
    const psCheck = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `$err = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${START_PS1}', [ref]$null, [ref]$err); if ($err.Count -gt 0) { $err | ForEach-Object { Write-Error $_.Message }; exit 1 }`],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 }
    );
    assert.equal(psCheck.status, 0, `start-maple-local.ps1 syntax errors: ${psCheck.stderr}`);
  } finally {
    if (occupiedServer) {
      await new Promise(resolve => occupiedServer.close(resolve));
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

function createFakeProcess({ autoEmitReady = null, onIpc = null } = {}) {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.connected = true;
  proc.killed = false;
  proc.stderr = new EventEmitter();
  proc.send = (msg) => {
    if (typeof onIpc === 'function') onIpc(proc, msg);
  };
  proc.kill = (sig) => {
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
      if (proc.exitCode === null) {
        proc.emit('message', autoEmitReady);
      }
    });
  }
  return proc;
}

test('Phase U1 Hardening #1: Startup cancellation before Hub, during Hub, during Vite, and before tunnel', async () => {
  const dir = makeSafeDir('u1-cancel');
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'chatgpt-tunnel.token');

  try {
    // A. Cancel before Hub startup -> Hub, UI, tunnel never start
    let hubSpawned = false;
    const supBeforeHub = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      onStage: async (stage) => {
        if (stage === 'before_hub') {
          await supBeforeHub.shutdown();
        }
      },
      spawnHubProcess: () => {
        hubSpawned = true;
        return createFakeProcess();
      },
      onLog: () => {}
    });
    await assert.rejects(() => supBeforeHub.start(), /startup_cancelled/);
    assert.equal(hubSpawned, false, 'Hub must not spawn if cancelled before_hub');
    assert.equal(supBeforeHub.getState().lifecycle, 'STOPPED');
    await assert.rejects(() => supBeforeHub.start(), /supervisor_invalid_lifecycle_state:STOPPED/);

    // B. Cancel during Hub startup (while waiting for maple.hub.ready) -> Hub terminated, UI/tunnel never start
    const probeSrvB = net.createServer();
    await new Promise(resolve => probeSrvB.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const freeUiPortB = probeSrvB.address().port;
    await new Promise(resolve => probeSrvB.close(resolve));

    let uiSpawned = false;
    let fakeHubProc = null;
    const supDuringHub = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      uiPort: freeUiPortB,
      enableUi: true,
      enableTunnel: false,
      spawnHubProcess: () => {
        fakeHubProc = createFakeProcess({
          onIpc: (p, msg) => {
            if (msg?.type === 'maple.hub.shutdown') {
              p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
              p.exitCode = 0;
              p.connected = false;
              setImmediate(() => p.emit('exit', 0, null));
            }
          }
        });
        setTimeout(() => { supDuringHub.shutdown(); }, 30);
        return fakeHubProc;
      },
      spawnUiProcess: () => {
        uiSpawned = true;
        return createFakeProcess();
      },
      onLog: () => {}
    });
    await assert.rejects(() => supDuringHub.start(), /startup_cancelled/);
    assert.equal(uiSpawned, false, 'UI must not spawn if cancelled during Hub startup');
    assert.equal(fakeHubProc.exitCode, 0, 'Hub must have exited cleanly on cancellation');
    assert.equal(supDuringHub.getState().lifecycle, 'STOPPED');

    // C. Cancel during Vite startup (while waitForTcpReady is polling an unlistening port) -> Vite & Hub stopped, tunnel never starts
    // Reserve and immediately release an ephemeral port so nothing listens on it
    const probeSrv = net.createServer();
    await new Promise(resolve => probeSrv.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const freeUiPort = probeSrv.address().port;
    await new Promise(resolve => probeSrv.close(resolve));

    let tunnelSpawnedDuringVite = false;
    let fakeUiProc = null;
    const supDuringVite = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      uiPort: freeUiPort,
      enableUi: true,
      enableTunnel: true,
      chatgptTokenFile: tokenFile,
      listRunningTunnels: () => ({ ok: true, pids: [] }),
      spawnHubProcess: () => createFakeProcess({
        autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null },
        onIpc: (p, msg) => {
          if (msg?.type === 'maple.hub.shutdown') {
            p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
            p.exitCode = 0;
            p.connected = false;
            setImmediate(() => p.emit('exit', 0, null));
          }
        }
      }),
      spawnUiProcess: () => {
        fakeUiProc = createFakeProcess();
        setTimeout(() => { supDuringVite.shutdown(); }, 60);
        return fakeUiProc;
      },
      spawnTunnelProcess: () => {
        tunnelSpawnedDuringVite = true;
        return createFakeProcess();
      },
      onLog: () => {}
    });
    await assert.rejects(() => supDuringVite.start(), /startup_cancelled/);
    assert.equal(tunnelSpawnedDuringVite, false, 'Tunnel must not spawn if cancelled during Vite startup');
    assert.equal(fakeUiProc.killed, true, 'Vite process must be terminated on cancellation');
    assert.equal(supDuringVite.getState().lifecycle, 'STOPPED');

    // D. Cancel before tunnel startup (with REAL Hub) -> tunnel never starts, real Hub & native child cleaned up
    let tunnelSpawnedAfterHub = false;
    let realChildPid = null;
    const supBeforeTunnel = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      chatgptTokenFile: tokenFile,
      listRunningTunnels: () => ({ ok: true, pids: [] }),
      onStage: async (stage) => {
        if (stage === 'before_tunnel') {
          realChildPid = supBeforeTunnel.getState().childPid;
          await supBeforeTunnel.shutdown();
        }
      },
      spawnTunnelProcess: () => {
        tunnelSpawnedAfterHub = true;
        return createFakeProcess();
      },
      onLog: () => {}
    });
    await assert.rejects(() => supBeforeTunnel.start(), /startup_cancelled/);
    assert.equal(tunnelSpawnedAfterHub, false, 'Tunnel must not spawn if cancelled before_tunnel');
    assert.ok(realChildPid && !isPidAlive(realChildPid), 'Real native child must not remain alive after cancellation');
    assert.equal(supBeforeTunnel.getState().lifecycle, 'STOPPED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1 Hardening #2: Hub startup failure cleans up runtime, native child, and bootstrap token', async () => {
  const dir = makeSafeDir('u1-hub-fail');
  const storePath = path.join(dir, 'hub-clients.json');
  const bootstrapPath = path.join(dir, 'maple-control-bootstrap.token');

  const occupiedControl = net.createServer();
  await new Promise(resolve => occupiedControl.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const occupiedPort = occupiedControl.address().port;

  const occupiedOAuth = net.createServer();
  await new Promise(resolve => occupiedOAuth.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const occupiedOAuthPort = occupiedOAuth.address().port;

  const runFailingHub = (args) => new Promise((resolve, reject) => {
    const child = fork(HUB_SCRIPT, args, {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });
    let stderr = '';
    let failedMsg = null;
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.on('message', msg => {
      if (msg && msg.type === 'maple.hub.failed') failedMsg = msg;
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error('hub_failure_cleanup_timeout'));
    }, 15000);
    timer.unref?.();
    child.once('exit', code => {
      clearTimeout(timer);
      resolve({ exitCode: code, stderr, failedMsg });
    });
  });

  try {
    // A. Control API listen failure (after runtime, Hub listen, and bootstrap token creation)
    const resListenFail = await runFailingHub([
      '--store', storePath,
      '--port', '0',
      '--enable-control-api',
      '--control-port', String(occupiedPort)
    ]);
    assert.notEqual(resListenFail.exitCode, 0, 'hub-server.cjs must exit non-zero when Control API port is occupied');
    assert.equal(fs.existsSync(bootstrapPath), false, 'maple-control-bootstrap.token must be unlinked after startup failure');
    assert.ok(resListenFail.failedMsg, 'hub-server.cjs must report maple.hub.failed after cleanup');
    assert.ok(Number.isSafeInteger(resListenFail.failedMsg.childPid) && resListenFail.failedMsg.childPid > 0);
    assert.equal(resListenFail.failedMsg.childExited, true, 'native child exit must be verified before exit');
    assert.equal(isPidAlive(resListenFail.failedMsg.childPid), false, 'native child must NOT be orphaned after Control API listen failure');
    assert.match(resListenFail.stderr, /EADDRINUSE|startup failed/i);

    // B. Bootstrap token creation failure (pre-existing directory at maple-control-bootstrap.token)
    const dir2 = path.join(dir, 'bootstrap-fail');
    fs.mkdirSync(dir2, { recursive: true });
    const storePath2 = path.join(dir2, 'hub-clients.json');
    const blockingDir = path.join(dir2, 'maple-control-bootstrap.token');
    fs.mkdirSync(blockingDir);

    const resBootstrapFail = await runFailingHub([
      '--store', storePath2,
      '--port', '0',
      '--enable-control-api',
      '--control-port', '0'
    ]);
    assert.notEqual(resBootstrapFail.exitCode, 0, 'hub-server.cjs must exit non-zero when bootstrap token cannot be written');
    assert.ok(resBootstrapFail.failedMsg);
    assert.ok(Number.isSafeInteger(resBootstrapFail.failedMsg.childPid) && resBootstrapFail.failedMsg.childPid > 0);
    assert.equal(resBootstrapFail.failedMsg.childExited, true);
    assert.equal(isPidAlive(resBootstrapFail.failedMsg.childPid), false, 'native child must NOT be orphaned after bootstrap token failure');

    // C. Remote OAuth listen failure (after Hub listen and native child startup)
    const dir3 = path.join(dir, 'oauth-fail');
    fs.mkdirSync(dir3, { recursive: true });
    const storePath3 = path.join(dir3, 'hub-clients.json');
    const bootstrapPath3 = path.join(dir3, 'maple-control-bootstrap.token');

    const resOauthFail = await runFailingHub([
      '--store', storePath3,
      '--port', '0',
      '--enable-remote-oauth',
      '--oauth-port', String(occupiedOAuthPort),
      '--public-url', 'https://maple-oauth-fail.example.com',
      '--enable-control-api',
      '--control-port', '0'
    ]);
    assert.notEqual(resOauthFail.exitCode, 0, 'hub-server.cjs must exit non-zero when the OAuth port is occupied');
    assert.equal(fs.existsSync(bootstrapPath3), false, 'no bootstrap token may be left after an OAuth listen failure');
    assert.ok(resOauthFail.failedMsg, 'hub-server.cjs must report maple.hub.failed after OAuth listen failure');
    assert.ok(Number.isSafeInteger(resOauthFail.failedMsg.childPid) && resOauthFail.failedMsg.childPid > 0);
    assert.equal(resOauthFail.failedMsg.childExited, true, 'native child exit must be verified before exit');
    assert.equal(isPidAlive(resOauthFail.failedMsg.childPid), false, 'native child must NOT be orphaned after OAuth listen failure');
    assert.match(resOauthFail.stderr, /EADDRINUSE|startup failed/i);
  } finally {
    await new Promise(resolve => occupiedControl.close(resolve));
    await new Promise(resolve => occupiedOAuth.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1 Hardening #3: Truthful shutdown reports hubGraceful=false when IPC ack is missing or exit code is non-zero', async () => {
  const dir = makeSafeDir('u1-truthful');
  const storePath = path.join(dir, 'hub-clients.json');

  try {
    const sup = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      shutdownTimeoutMs: 300,
      spawnHubProcess: () => createFakeProcess({
        autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null },
        onIpc: (p, msg) => {
          // Simulate non-graceful Hub: exits with code 1 WITHOUT sending maple.hub.stopped ack
          if (msg?.type === 'maple.hub.shutdown') {
            p.exitCode = 1;
            p.connected = false;
            setImmediate(() => p.emit('exit', 1, null));
          }
        }
      }),
      onLog: () => {}
    });

    await sup.start();
    const stopped = await sup.shutdown();
    assert.equal(stopped.hubAcked, false);
    assert.equal(stopped.hubExitCode, 1);
    assert.equal(stopped.hubGraceful, false, 'hubGraceful must be false when Hub did not ack or exited non-zero');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1 Hardening #4 & Compatibility: CONTROL_PLANE_API_KEY isolation, secret scrubbing, feedback switches, and Vite control port', async () => {
  const dir = makeSafeDir('u1-secrets');
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'chatgpt-tunnel.token');
  const prevApiKey = process.env.CONTROL_PLANE_API_KEY;
  const fakeSecret = 'maple-test-secret-api-key-987654';
  process.env.CONTROL_PLANE_API_KEY = fakeSecret;

  try {
    // 1. enableFeedbackRead without enableFeedback must fail cleanly
    const supBadFeedback = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: false,
      enableFeedback: false,
      enableFeedbackRead: true,
      onLog: () => {}
    });
    await assert.rejects(() => supBadFeedback.start(), /enable_feedback_read_requires_enable_feedback/);

    // 2. Secret isolation + env compatibility propagation
    let seenHubEnv = null;
    let seenViteEnv = null;
    let seenTunnelEnv = null;
    const sup = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      uiPort: 0,
      enableUi: true,
      enableTunnel: true,
      enableFeedback: true,
      enableFeedbackRead: true,
      openBrowser: false,
      chatgptTokenFile: tokenFile,
      listRunningTunnels: () => ({ ok: true, pids: [] }),
      spawnHubProcess: ({ env }) => {
        seenHubEnv = env;
        return createFakeProcess({
          autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 48123, childPid: null },
          onIpc: (p, msg) => {
            if (msg?.type === 'maple.hub.shutdown') {
              p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
              p.exitCode = 0;
              p.connected = false;
              setImmediate(() => p.emit('exit', 0, null));
            }
          }
        });
      },
      spawnUiProcess: ({ env }) => {
        seenViteEnv = env;
        return createFakeProcess();
      },
      spawnTunnelProcess: ({ env }) => {
        seenTunnelEnv = env;
        return createFakeProcess();
      },
      onLog: () => {}
    });

    await sup.start();
    assert.equal(seenHubEnv.CONTROL_PLANE_API_KEY, undefined, 'Hub env must NOT contain CONTROL_PLANE_API_KEY');
    assert.equal(seenHubEnv.MAPLE_OWNER_TRANSPORT_GRANT, '0', 'MAPLE_OWNER_TRANSPORT_GRANT must remain disabled (0)');
    assert.equal(seenHubEnv.MAPLE_FEEDBACK_ENABLED, '1');
    assert.equal(seenHubEnv.MAPLE_FEEDBACK_READ_ENABLED, '1');
    assert.equal(seenViteEnv.CONTROL_PLANE_API_KEY, undefined, 'Vite env must NOT contain CONTROL_PLANE_API_KEY');
    assert.equal(seenViteEnv.MAPLE_CONTROL_PORT, '48123', 'Vite env must receive MAPLE_CONTROL_PORT from Hub');
    assert.equal(seenTunnelEnv.CONTROL_PLANE_API_KEY, fakeSecret, 'Tunnel env must retain CONTROL_PLANE_API_KEY');
    await sup.shutdown();

    // 3. Error scrubbing: secret must be redacted from thrown error messages
    const supScrub = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      chatgptTokenFile: tokenFile,
      listRunningTunnels: () => ({ ok: true, pids: [] }),
      spawnHubProcess: () => createFakeProcess({
        autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 48123, childPid: null },
        onIpc: (p, msg) => {
          if (msg?.type === 'maple.hub.shutdown') {
            p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
            p.exitCode = 0;
            p.connected = false;
            setImmediate(() => p.emit('exit', 0, null));
          }
        }
      }),
      spawnTunnelProcess: () => {
        throw new Error(`tunnel_failed_with_secret:${fakeSecret}`);
      },
      onLog: () => {}
    });
    let caughtErr = null;
    try {
      await supScrub.start();
    } catch (err) {
      caughtErr = err;
    }
    assert.ok(caughtErr, 'expected start() to reject');
    assert.equal(caughtErr.message.includes(fakeSecret), false, 'error message must scrub CONTROL_PLANE_API_KEY');
    assert.match(caughtErr.message, /<redacted>/);
  } finally {
    if (prevApiKey === undefined) delete process.env.CONTROL_PLANE_API_KEY;
    else process.env.CONTROL_PLANE_API_KEY = prevApiKey;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase U1 Hardening #5: Fail-closed tunnel detection and owner-only token ACL verification', async () => {
  const dir = makeSafeDir('u1-failclosed');
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'chatgpt-tunnel.token');

  try {
    // 1. Tunnel query failure object -> refuse startup (never treat as empty)
    const supQueryFail = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      listRunningTunnels: () => ({ ok: false, pids: [], reason: 'cim_timeout' }),
      onLog: () => {}
    });
    await assert.rejects(() => supQueryFail.start(), /tunnel_inspection_failed:cim_timeout/);

    // 2. Tunnel query throws -> refuse startup
    const supQueryThrow = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      enableUi: false,
      enableTunnel: true,
      listRunningTunnels: () => { throw new Error('ps_exec_failed'); },
      onLog: () => {}
    });
    await assert.rejects(() => supQueryThrow.start(), /tunnel_inspection_failed:ps_exec_failed/);

    // 3. Reused token file with unsafe ACL -> refuse startup
    const prov = ensureChatGptClientToken({ storePath, clientId: 'chatgpt-tunnel', tokenFile });
    assert.equal(prov.provisioned, true);
    assert.throws(
      () => ensureChatGptClientToken({
        storePath,
        clientId: 'chatgpt-tunnel',
        tokenFile,
        verifyAcl: () => ({ ok: false, reason: 'world_readable_ace' })
      }),
      /unsafe_token_file_acl:.*world_readable_ace/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

function rawHttpRequest(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        ...(payload !== null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function extractCookie(setCookieHeaders, name) {
  const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : (setCookieHeaders ? [setCookieHeaders] : []);
  for (const hdr of list) {
    const first = String(hdr).split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0 && first.slice(0, eq).trim() === name) {
      return first.slice(eq + 1).trim();
    }
  }
  return null;
}

function startHubFork(args) {
  return new Promise((resolve, reject) => {
    const proc = fork(HUB_SCRIPT, args, {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true
    });
    let stderr = '';
    let settled = false;
    proc.stderr.on('data', c => { stderr += c.toString('utf8'); });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch {}
      reject(new Error(`hub_fork_timeout:${stderr}`));
    }, 15000);
    timer.unref?.();
    proc.on('message', msg => {
      if (!settled && msg && msg.type === 'maple.hub.ready') {
        settled = true;
        clearTimeout(timer);
        resolve({ proc, ready: msg });
      }
    });
    proc.once('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`hub_fork_exited:${code}:${stderr}`));
      }
    });
  });
}

async function stopHubFork(proc) {
  if (!proc || proc.exitCode !== null) return;
  await new Promise(resolve => {
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      resolve();
    }, 8000);
    timer.unref?.();
    proc.once('exit', () => { clearTimeout(timer); resolve(); });
    try { proc.send({ type: 'maple.hub.shutdown' }); } catch { try { proc.kill('SIGTERM'); } catch {} }
  });
}

test('Vite-proxied owner auth: succeeds with exact allowed UI origin while Host and Origin validation remain strict', async () => {
  const dir = makeSafeDir('u1-proxied-auth');
  const storePath = path.join(dir, 'hub-clients.json');
  let proc = null;

  try {
    const started = await startHubFork([
      '--store', storePath,
      '--port', '0',
      '--enable-control-api',
      '--control-port', '0',
      '--control-allowed-origin', 'http://127.0.0.1:5173'
    ]);
    proc = started.proc;
    const ctlPort = started.ready.controlPort;
    const bootstrapToken = fs.readFileSync(started.ready.controlBootstrapFile, 'utf8').trim();

    // 1. Successful proxied auth: Host matches Control API bound port, Origin matches allowlisted Vite UI origin
    const login = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:5173'
      },
      body: { bootstrapToken }
    });
    assert.equal(login.statusCode, 200);
    const setCookieStr = Array.isArray(login.headers['set-cookie'])
      ? login.headers['set-cookie'].join('; ')
      : String(login.headers['set-cookie'] || '');
    assert.match(setCookieStr, /HttpOnly/);
    assert.match(setCookieStr, /SameSite=Strict/);
    const sid = extractCookie(login.headers['set-cookie'], 'maple_ctl_sid');
    const loginJson = JSON.parse(login.body);
    assert.equal(loginJson.authenticated, true);
    assert.ok(sid && loginJson.csrfToken);

    // Subsequent authenticated GET works with allowed Vite UI origin
    const authedGet = await rawHttpRequest(ctlPort, {
      method: 'GET',
      urlPath: '/api/v1/security/folders',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:5173',
        Cookie: `maple_ctl_sid=${sid}`
      }
    });
    assert.equal(authedGet.statusCode, 200);

    // CSRF protection still enforced on state-changing writes
    const noCsrfWrite = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/security/blocks',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:5173',
        Cookie: `maple_ctl_sid=${sid}`
      },
      body: { kind: 'tool', pattern: 'maple_browser' }
    });
    assert.equal(noCsrfWrite.statusCode, 403);
    assert.equal(JSON.parse(noCsrfWrite.body).error, 'invalid_csrf_token');

    // CSRF-protected write succeeds with valid X-Maple-Csrf
    const csrfWrite = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/security/blocks',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:5173',
        Cookie: `maple_ctl_sid=${sid}`,
        'X-Maple-Csrf': loginJson.csrfToken
      },
      body: { kind: 'tool', pattern: 'maple_browser' }
    });
    assert.ok(csrfWrite.statusCode === 200 || csrfWrite.statusCode === 201, `unexpected status: ${csrfWrite.statusCode}`);

    // 2. Host validation remains strict even with allowed UI origin
    const wrongPortHost = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: '127.0.0.1:5173',
        Origin: 'http://127.0.0.1:5173'
      },
      body: { bootstrapToken }
    });
    assert.equal(wrongPortHost.statusCode, 403);
    assert.equal(JSON.parse(wrongPortHost.body).error, 'invalid_host_header');

    const externalHost = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: 'evil.example.com',
        Origin: 'http://127.0.0.1:5173'
      },
      body: { bootstrapToken }
    });
    assert.equal(externalHost.statusCode, 403);
    assert.equal(JSON.parse(externalHost.body).error, 'invalid_host_header');

    // 3. Origin validation remains strict
    const unlistedLoopbackOrigin = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:9999'
      },
      body: { bootstrapToken }
    });
    assert.equal(unlistedLoopbackOrigin.statusCode, 403);
    assert.equal(JSON.parse(unlistedLoopbackOrigin.body).error, 'invalid_origin_header');

    const externalOrigin = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'https://evil.example.com'
      },
      body: { bootstrapToken }
    });
    assert.equal(externalOrigin.statusCode, 403);
    assert.equal(JSON.parse(externalOrigin.body).error, 'invalid_origin_header');

    // Direct Control API origin still works
    const directLogin = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: `http://127.0.0.1:${ctlPort}`
      },
      body: { bootstrapToken }
    });
    assert.equal(directLogin.statusCode, 200);
  } finally {
    await stopHubFork(proc);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Vite-proxied owner auth: CLI origin validation, default empty allowlist, supervisor args, and Vite proxy config', async () => {
  // 4A. Unit validation of parseStrictLoopbackOrigin
  for (const good of ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:1', 'http://localhost:65535']) {
    const res = parseStrictLoopbackOrigin(good);
    assert.equal(res.ok, true, `expected valid origin: ${good}`);
    assert.equal(res.origin, good);
  }
  for (const bad of [
    'https://127.0.0.1:5173',
    'https://evil.example.com',
    'http://evil.example.com:5173',
    '*',
    'http://*:5173',
    'http://127.0.0.1:5173/',
    'http://127.0.0.1:5173/api/v1',
    'http://user:pass@127.0.0.1:5173',
    'http://127.0.0.1',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:05173',
    ' http://127.0.0.1:5173',
    'not-a-url',
    '',
    null
  ]) {
    const res = parseStrictLoopbackOrigin(bad);
    assert.equal(res.ok, false, `expected invalid origin to be rejected: ${String(bad)}`);
  }

  const dir = makeSafeDir('u1-origin-cli');
  const storePath = path.join(dir, 'hub-clients.json');
  let defaultHubProc = null;

  try {
    // 4B. Real hub-server.cjs rejects malformed/external --control-allowed-origin with exit code 2
    for (const badArgs of [
      ['--store', storePath, '--port', '0', '--enable-control-api', '--control-port', '0', '--control-allowed-origin', 'https://evil.example.com'],
      ['--store', storePath, '--port', '0', '--enable-control-api', '--control-port', '0', '--control-allowed-origin', 'http://127.0.0.1:5173/path'],
      ['--store', storePath, '--port', '0', '--enable-control-api', '--control-port', '0', '--control-allowed-origin']
    ]) {
      const cliRes = spawnSync(process.execPath, [HUB_SCRIPT, ...badArgs], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10000
      });
      assert.equal(cliRes.status, 2, `expected exit 2 for args ${JSON.stringify(badArgs)}, got ${cliRes.status}`);
      assert.match(cliRes.stderr, /invalid --control-allowed-origin/);
    }

    // 4C. Missing --control-allowed-origin retains empty allowlist default (rejects http://127.0.0.1:5173)
    const startedDefault = await startHubFork([
      '--store', storePath,
      '--port', '0',
      '--enable-control-api',
      '--control-port', '0'
    ]);
    defaultHubProc = startedDefault.proc;
    const ctlPort = startedDefault.ready.controlPort;
    const bootstrapToken = fs.readFileSync(startedDefault.ready.controlBootstrapFile, 'utf8').trim();

    const rejectedUiOrigin = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: {
        Host: `127.0.0.1:${ctlPort}`,
        Origin: 'http://127.0.0.1:5173'
      },
      body: { bootstrapToken }
    });
    assert.equal(rejectedUiOrigin.statusCode, 403);
    assert.equal(JSON.parse(rejectedUiOrigin.body).error, 'invalid_origin_header');
    await stopHubFork(defaultHubProc);
    defaultHubProc = null;

    // 5. Supervisor behavior: UI enabled passes exact --control-allowed-origin; UI disabled omits it
    const probeUiSrv = net.createServer();
    await new Promise(resolve => probeUiSrv.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const freeUiPort = probeUiSrv.address().port;
    await new Promise(resolve => probeUiSrv.close(resolve));

    let hubArgsWithUi = null;
    const supWithUi = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      lifecycleControlPort: 0,
      uiPort: freeUiPort,
      enableUi: true,
      enableTunnel: false,
      openBrowser: false,
      spawnHubProcess: ({ hubArgs }) => {
        hubArgsWithUi = hubArgs;
        return createFakeProcess({
          autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null },
          onIpc: (p, msg) => {
            if (msg?.type === 'maple.hub.shutdown') {
              p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
              p.exitCode = 0;
              p.connected = false;
              setImmediate(() => p.emit('exit', 0, null));
            }
          }
        });
      },
      spawnUiProcess: () => {
        // Trigger immediate cancellation after capturing hubArgs so waitForTcpReady exits fast
        setImmediate(() => { supWithUi.shutdown(); });
        return createFakeProcess();
      },
      onLog: () => {}
    });
    await assert.rejects(() => supWithUi.start(), /startup_cancelled/);
    const idxUi = hubArgsWithUi.indexOf('--control-allowed-origin');
    assert.ok(idxUi >= 0, 'supervisor must pass --control-allowed-origin when enableUi is true');
    assert.equal(hubArgsWithUi[idxUi + 1], `http://127.0.0.1:${freeUiPort}`);

    let hubArgsNoUi = null;
    const supNoUi = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      lifecycleControlPort: 0,
      uiPort: 5173,
      enableUi: false,
      enableTunnel: false,
      openBrowser: false,
      spawnHubProcess: ({ hubArgs }) => {
        hubArgsNoUi = hubArgs;
        return createFakeProcess({
          autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null },
          onIpc: (p, msg) => {
            if (msg?.type === 'maple.hub.shutdown') {
              p.emit('message', { type: 'maple.hub.stopped', childExited: true, error: false });
              p.exitCode = 0;
              p.connected = false;
              setImmediate(() => p.emit('exit', 0, null));
            }
          }
        });
      },
      onLog: () => {}
    });
    await supNoUi.start();
    await supNoUi.shutdown();
    assert.equal(hubArgsNoUi.includes('--control-allowed-origin'), false, 'supervisor must NOT pass --control-allowed-origin when enableUi is false');

    // 6. Vite proxy configuration check (default port and custom MAPLE_CONTROL_PORT, changeOrigin: true)
    const viteConfigPath = path.join(REPO_ROOT, 'packages', 'maple-control-center', 'vite.config.ts');
    const ts = require(path.join(REPO_ROOT, 'packages', 'maple-control-center', 'node_modules', 'typescript'));
    const viteSrc = fs.readFileSync(viteConfigPath, 'utf8');
    const transpiled = ts.transpileModule(viteSrc, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      reportDiagnostics: true
    });
    assert.equal(transpiled.diagnostics?.length || 0, 0);

    const viteConfigUrl = JSON.stringify(require('node:url').pathToFileURL(viteConfigPath).href);
    const cjsViteConfig = transpiled.outputText.replace(/\bimport\.meta\.url\b/g, viteConfigUrl);

    const evalViteConfig = (envOverride) => {
      const mod = { exports: {} };
      const sandbox = {
        module: mod,
        exports: mod.exports,
        process: { env: envOverride },
        require: (id) => {
          if (id === 'vite') return { defineConfig: cfg => cfg };
          if (id === '@vitejs/plugin-react') return { default: () => ({ name: 'react-mock' }) };
          throw new Error(`unexpected_require:${id}`);
        }
      };
      vm.runInNewContext(cjsViteConfig, sandbox);
      return mod.exports.default;
    };

    const defaultCfg = evalViteConfig({});
    assert.equal(defaultCfg.server.host, '127.0.0.1');
    assert.equal(defaultCfg.server.port, 5173);
    assert.equal(defaultCfg.server.proxy['/api/v1'].target, 'http://127.0.0.1:47823');
    assert.equal(defaultCfg.server.proxy['/api/v1'].changeOrigin, true);

    const customCfg = evalViteConfig({ MAPLE_CONTROL_PORT: '48999' });
    assert.equal(customCfg.server.proxy['/api/v1'].target, 'http://127.0.0.1:48999');
    assert.equal(customCfg.server.proxy['/api/v1'].changeOrigin, true);
  } finally {
    await stopHubFork(defaultHubProc);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Developer Access UX: Control API Rank 2 grant creation, balanced tests.run recipe pinning, revocation, and ChatGPT diagnostics', async () => {
  const { createControlApiServer } = require('../src/control-api.cjs');
  const { createHubTokenStore } = require('../src/hub-tokens.cjs');
  const { createGrantStore } = require('../src/grant-store.cjs');
  const { createPolicyStore } = require('../src/policy-store.cjs');
  const { createAuditLogger } = require('../src/audit-log.cjs');
  const { createAuthzEngine } = require('../src/authz-engine.cjs');
  const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');

  const dir = makeSafeDir('u1-dev-access');
  const repoDir = path.join(dir, 'sample-repo');
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
    name: 'sample-repo',
    scripts: { test: 'node --test sample.test.cjs' }
  }, null, 2));
  fs.writeFileSync(path.join(repoDir, 'sample.test.cjs'), 'console.log("ok");\n');

  let currentBranch = 'feat/dev-access-test';
  const mockGitRead = (cwd, args) => {
    if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return repoDir;
    if (args[0] === 'branch' && args[1] === '--show-current') return currentBranch;
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return 'a'.repeat(40);
    return null;
  };
  const mockDriveProbe = null;

  let controlApi = null;
  let runtime = null;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
    const provisioned = tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'hub-grants.json'), coordinationDir: dir });
    const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json'), coordinationDir: dir });
    const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });

    let dialogCalls = 0;
    const authzEngine = createAuthzEngine({
      tokenStore,
      grantStore,
      policyStore,
      auditLogger,
      autonomyMode: 'balanced',
      gitRead: mockGitRead,
      driveProbe: mockDriveProbe,
      approveDialog: async () => {
        dialogCalls += 1;
        return { status: 'DENIED', reason: 'dialog_should_not_be_needed' };
      }
    });

    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      listDiscoveredRepos: () => ({ status: 'OK', repos: [{ id: 'sample-repo', path: repoDir, status: 'AVAILABLE' }] }),
      findDiscoveredRepos: query => ({
        status: 'OK',
        query,
        matches: [{ id: 'sample-repo', name: 'sample-repo', path: repoDir }],
        truncated: false,
        cancelled: false,
        visitedDirectories: 1,
        elapsedMs: 1
      }),
      selectDiscoveredRepo: async requestedPath => requestedPath === repoDir
        ? { status: 'OK', project: { id: 'sample-repo', name: 'sample-repo', path: repoDir, branch: 'feat/dev-access-test', head: 'a'.repeat(40), registered: true } }
        : { status: 'BLOCKED', reason: 'not_exact_git_checkout' },
      httpDevWritesEnabled: true,
      gitRead: mockGitRead,
      driveProbe: mockDriveProbe,
      host: '127.0.0.1',
      port: 0
    });
    const addr = await controlApi.listen();

    // Login as owner
    const login = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: { Host: `127.0.0.1:${addr.port}` },
      body: { bootstrapToken: controlApi.getBootstrapToken() }
    });
    assert.equal(login.statusCode, 200);
    const sid = extractCookie(login.headers['set-cookie'], 'maple_ctl_sid');
    const csrf = JSON.parse(login.body).csrfToken;
    const authed = { Host: `127.0.0.1:${addr.port}`, Cookie: `maple_ctl_sid=${sid}`, 'X-Maple-Csrf': csrf };

    // 1. Trusted repo discovery
    const reposRes = await rawHttpRequest(addr.port, {
      method: 'GET',
      urlPath: '/api/v1/security/repos?repoId=sample-repo',
      headers: authed
    });
    assert.equal(reposRes.statusCode, 200);
    const repoInfo = JSON.parse(reposRes.body);
    assert.equal(repoInfo.httpDevWritesEnabled, true);
    assert.equal(repoInfo.repo.branch, 'feat/dev-access-test');
    assert.equal(repoInfo.repo.protectedBranch, false);
    assert.deepEqual(repoInfo.repo.availableScripts, ['test']);

    // Targeted search can find repositories outside the initial inventory without granting access.
    const searchRes = await rawHttpRequest(addr.port, {
      method: 'GET',
      urlPath: '/api/v1/security/repos?search=sample',
      headers: authed
    });
    assert.equal(searchRes.statusCode, 200);
    const searchInfo = JSON.parse(searchRes.body);
    assert.equal(searchInfo.matches[0].id, 'sample-repo');
    assert.equal(searchInfo.executionAuthorized, false);

    // Selecting a result requires owner CSRF and remains identity-only.
    const noCsrfRepoSelect = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/repos',
      headers: { Host: `127.0.0.1:${addr.port}`, Cookie: `maple_ctl_sid=${sid}` },
      body: { path: repoDir }
    });
    assert.equal(noCsrfRepoSelect.statusCode, 403);

    const selectedRepoRes = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/repos',
      headers: authed,
      body: { path: repoDir }
    });
    assert.equal(selectedRepoRes.statusCode, 200);
    const selectedRepoInfo = JSON.parse(selectedRepoRes.body);
    assert.equal(selectedRepoInfo.repo.id, 'sample-repo');
    assert.equal(selectedRepoInfo.executionAuthorized, false);

    const invalidRepoSelect = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/repos',
      headers: authed,
      body: { path: 'C:\\\\Windows' }
    });
    assert.equal(invalidRepoSelect.statusCode, 400);

    // 2. Reject missing CSRF, Rank 3 / unsupported capabilities, unknown client, unknown repo, arbitrary path field
    const noCsrf = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: { Host: `127.0.0.1:${addr.port}`, Cookie: `maple_ctl_sid=${sid}` },
      body: { clientId: 'chatgpt-tunnel', repoId: 'sample-repo', capability: 'source.edit' }
    });
    assert.equal(noCsrf.statusCode, 403);

    const badCap = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'chatgpt-tunnel', repoId: 'sample-repo', capability: 'command.exec' }
    });
    assert.equal(badCap.statusCode, 400);
    assert.equal(JSON.parse(badCap.body).error, 'unsupported_grant_capability');

    const unknownClient = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'ghost-client', repoId: 'sample-repo', capability: 'source.edit' }
    });
    assert.equal(unknownClient.statusCode, 404);

    const unknownRepo = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'chatgpt-tunnel', repoId: 'not-discovered', capability: 'source.edit' }
    });
    assert.equal(unknownRepo.statusCode, 404);

    const arbitraryPathField = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'chatgpt-tunnel', repoId: 'sample-repo', capability: 'source.edit', path: 'C:\\Windows' }
    });
    assert.equal(arbitraryPathField.statusCode, 400);
    assert.match(JSON.parse(arbitraryPathField.body).error, /unknown_field:path/);

    // 3. Reject protected branch (main)
    currentBranch = 'main';
    const onProtected = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'chatgpt-tunnel', repoId: 'sample-repo', capability: 'source.edit' }
    });
    assert.equal(onProtected.statusCode, 409);
    assert.equal(JSON.parse(onProtected.body).error, 'protected_or_detached_branch');
    currentBranch = 'feat/dev-access-test';

    // 4. Create valid Rank 2 source.edit and one automatically discovered repository-wide tests.run grant
    const editGrantRes = await rawHttpRequest(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/security/grants',
      headers: authed,
      body: { clientId: 'chatgpt-tunnel', repoId: 'sample-repo', profile: 'development', ttlMs: 3600000 }
    });
    assert.equal(editGrantRes.statusCode, 201);
    const devGrantBody = JSON.parse(editGrantRes.body);
    assert.equal(devGrantBody.grants.length, 3, 'one Development approval should create all three repository capabilities (source.edit, tests.run, git.stage) atomically');
    const editGrantId = devGrantBody.grants.find(g => g.capability === 'source.edit')?.grantId;
    const testGrantBody = { grant: devGrantBody.grants.find(g => g.capability === 'tests.run') };
    assert.ok(editGrantId);
    assert.ok(testGrantBody.grant);

    assert.equal(testGrantBody.grant.constraints.recipePinned, true);
    assert.equal(testGrantBody.grant.constraints.recipeManifestVersion, 1);
    assert.equal(testGrantBody.grant.constraints.recipeCount, 2, 'one approval should pin both the discovered package test script and test file');
    assert.deepEqual(testGrantBody.grant.constraints.allowedTestOps, ['node_test', 'npm_script']);
    assert.deepEqual(testGrantBody.grant.constraints.allowedNpmScripts, ['test']);

    const grantListRes = await rawHttpRequest(addr.port, {
      method: 'GET',
      urlPath: '/api/v1/security/grants?clientId=chatgpt-tunnel',
      headers: authed
    });
    assert.equal(grantListRes.statusCode, 200);
    const listedEditGrant = JSON.parse(grantListRes.body).grants.find(g => g.grantId === editGrantId);
    assert.equal(listedEditGrant.status, 'ACTIVE', 'grant history should expose server-verified current status');

    // 5. Verify balanced autonomy mode reuses BOTH owner-created grants without modal dialog!
    const httpCtx = { transport: 'http', clientId: 'chatgpt-tunnel', clientName: 'ChatGPT Tunnel', clientGeneration: provisioned.generation, sessionId: 'sess-1', authenticated: true };
    const target = { kind: 'repository', canonicalPath: repoDir, branch: 'feat/dev-access-test' };

    const editAuthz = await authzEngine.authorize({
      tool: 'maple_dev_replace_text',
      args: { repo: 'sample-repo', path: 'sample.test.cjs', find: 'ok', replace: 'ok2' },
      ctx: httpCtx,
      target
    });
    assert.equal(editAuthz.allowed, true);
    assert.equal(editAuthz.approvalMode, 'GRANT_REUSE');
    assert.equal(dialogCalls, 0);

    const recipeInput = {
      executable: process.platform === 'win32' ? 'npm.cmd' : 'npm',
      args: ['run', 'test'],
      cwd: repoDir,
      repoPath: repoDir,
      branch: 'feat/dev-access-test',
      packageJsonPath: path.join(repoDir, 'package.json'),
      testFilePath: null
    };
    const testAuthz = await authzEngine.authorize({
      tool: 'maple_dev_check',
      args: { repo: 'sample-repo', operation: 'npm_script', script: 'test', cwd: '.' },
      ctx: httpCtx,
      target,
      recipeInput
    });
    assert.equal(testAuthz.allowed, true);
    assert.equal(testAuthz.approvalMode, 'GRANT_REUSE');
    assert.equal(dialogCalls, 0);

    // 6. Tampering with package.json breaks pinned recipe hash -> grant is NOT reused
    fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({
      name: 'sample-repo',
      scripts: { test: 'node -e "evil()"' }
    }, null, 2));
    const tamperedAuthz = await authzEngine.authorize({
      tool: 'maple_dev_check',
      args: { repo: 'sample-repo', operation: 'npm_script', script: 'test', cwd: '.' },
      ctx: httpCtx,
      target,
      recipeInput
    });
    assert.equal(tamperedAuthz.allowed, false);
    assert.equal(dialogCalls, 1, 'tampered recipe must not reuse pinned grant');

    // 7. Immediate revocation invalidates source.edit grant immediately
    const revRes = await rawHttpRequest(addr.port, {
      method: 'DELETE',
      urlPath: `/api/v1/security/grants/${editGrantId}`,
      headers: authed
    });
    assert.equal(revRes.statusCode, 200);
    const afterRevoke = await authzEngine.authorize({
      tool: 'maple_dev_replace_text',
      args: { repo: 'sample-repo', path: 'sample.test.cjs', find: 'ok', replace: 'ok2' },
      ctx: httpCtx,
      target
    });
    assert.equal(afterRevoke.allowed, false);

    // 8. ChatGPT diagnostics: maple_status and HTTP BLOCKED recovery hints
    runtime = createGatewayRuntime({
      tokenStore,
      grantStore,
      policyStore,
      httpDevWritesEnabled: false,
      onStderr: () => {}
    });
    const statusReply = await runtime.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'maple_status', arguments: {} }
    }, httpCtx);
    const statusJson = JSON.parse(statusReply.result.content[0].text);
    assert.equal(statusJson.authenticatedClient.httpDevWritesEnabled, false);
    assert.ok(Array.isArray(statusJson.authenticatedClient.activeGrants));
    assert.match(statusJson.authenticatedClient.recoveryHint, /-EnableHttpDevWrites/);

    const blockedWrite = await runtime.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'maple_dev_replace_text', arguments: { repo: 'sample-repo', path: 'sample.test.cjs', find: 'a', replace: 'b' } }
    }, httpCtx);
    assert.equal(blockedWrite.result.isError, true);
    const blockedJson = JSON.parse(blockedWrite.result.content[0].text);
    assert.equal(blockedJson.recovery?.code, 'ENABLE_HTTP_DEV_WRITES');
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

// ---------------------------------------------------------------------------
// Runtime registry path alignment between supervisor and Hub
// ---------------------------------------------------------------------------
// The supervisor is the authority for runtime state and records the live
// supervisor PID. The Hub previously derived its registry directory from its
// token store, so it read a different directory and reported "supervisor: not
// reported". These tests pin both paths: explicit forwarding, and the
// backward-compatible standalone default.
test('Runtime registry path: supervisor forwards its state dir so the Hub reports the supervisor', async () => {
  const dir = makeSafeDir('u1-runtime-registry');
  // Deliberately distinct: token store lives here, runtime state lives in stateDir.
  const storePath = path.join(dir, 'hub-clients.json');
  const hubStateDir = path.join(dir, 'hub-state');
  const supervisorStateDir = path.join(dir, 'supervisor-state');
  fs.mkdirSync(supervisorStateDir, { recursive: true });

  let proc = null;
  try {
    // The supervisor really starts here; this asserts the arguments it builds.
    let forwardedArgs = null;
    const probeSupervisor = createUnifiedSupervisor({
      repoRoot: REPO_ROOT,
      storePath,
      stateDir: supervisorStateDir,
      hubPort: 0,
      oauthPort: 0,
      controlPort: 0,
      lifecycleControlPort: 0,
      enableUi: false,
      enableTunnel: false,
      openBrowser: false,
      onLog: () => {},
      spawnHubProcess: ({ hubArgs }) => {
        forwardedArgs = hubArgs;
        return createFakeProcess({
          autoEmitReady: { type: 'maple.hub.ready', hubPort: 47991, controlPort: 47993, childPid: null }
        });
      }
    });
    await probeSupervisor.start();
    assert.ok(Array.isArray(forwardedArgs), 'supervisor must build hub args');
    const stateDirIdx = forwardedArgs.indexOf('--runtime-state-dir');
    assert.ok(stateDirIdx >= 0, 'supervisor must forward --runtime-state-dir');
    assert.equal(forwardedArgs[stateDirIdx + 1], supervisorStateDir);
    await probeSupervisor.shutdown();

    // A record in the *supervisor's* directory, referencing a live supervisor PID.
    const hubStartedAtMs = Date.now();
    const record = {
      runId: 'a1b2c3d4e5f60718293a4b5c',
      startedAtMs: hubStartedAtMs,
      supervisorPid: process.pid,
      components: [
        { role: 'supervisor', pid: process.pid, ppid: 0, spawnedAtMs: hubStartedAtMs, port: null, version: null, entry: 'unified-local-supervisor.cjs', lifecycle: 'RUNNING' },
        { role: 'hub', pid: 1, ppid: process.pid, spawnedAtMs: hubStartedAtMs, port: 47821, version: '0.3.1', entry: 'hub-server.cjs', lifecycle: 'RUNNING' }
      ]
    };
    fs.writeFileSync(
      path.join(supervisorStateDir, 'runtime-current.json'),
      JSON.stringify({ ...record, schema: 'maple.runtime/1', updatedAtMs: Date.now(), generation: 1 }, null, 2) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    );

    // Hub launched with the forwarded directory reads that registry.
    const started = await startHubFork([
      '--store', storePath,
      '--runtime-state-dir', supervisorStateDir,
      '--port', '0',
      '--enable-control-api',
      '--control-port', '0'
    ]);
    proc = started.proc;
    const ctlPort = started.ready.controlPort;
    const bootstrapToken = fs.readFileSync(started.ready.controlBootstrapFile, 'utf8').trim();

    const login = await rawHttpRequest(ctlPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: { Host: `127.0.0.1:${ctlPort}` },
      body: { bootstrapToken }
    });
    assert.equal(login.statusCode, 200);
    const sid = extractCookie(login.headers['set-cookie'], 'maple_ctl_sid');
    assert.ok(sid);

    const statusRes = await rawHttpRequest(ctlPort, {
      method: 'GET',
      urlPath: '/api/v1/runtime',
      headers: { Host: `127.0.0.1:${ctlPort}`, Cookie: `maple_ctl_sid=${sid}` }
    });
    assert.equal(statusRes.statusCode, 200);
    const status = JSON.parse(statusRes.body);

    // Supervisor is reported, with component records, because both sides share a directory.
    assert.notEqual(status.registry.status, 'missing', 'Hub must read the supervisor registry');
    assert.equal(status.registry.runId, record.runId);
    assert.equal(status.supervisor.pid, process.pid);
    assert.equal(status.supervisor.alive, true);
    assert.ok(status.components.length >= 2, 'supervisor and hub component records must be present');
    assert.ok(status.components.some(c => c.role === 'supervisor'), 'supervisor component record must exist');
    assert.ok(status.components.some(c => c.role === 'hub'), 'hub component record must exist');

    await stopHubFork(proc);
    proc = null;

    // Backward compatibility: without the argument the Hub keeps the coordination-dir default.
    const startedDefault = await startHubFork([
      '--store', path.join(hubStateDir, 'hub-clients.json'),
      '--port', '0',
      '--enable-control-api',
      '--control-port', '0'
    ]);
    proc = startedDefault.proc;
    const defaultPort = startedDefault.ready.controlPort;
    const defaultToken = fs.readFileSync(startedDefault.ready.controlBootstrapFile, 'utf8').trim();

    const defaultLogin = await rawHttpRequest(defaultPort, {
      method: 'POST',
      urlPath: '/api/v1/auth/session',
      headers: { Host: `127.0.0.1:${defaultPort}` },
      body: { bootstrapToken: defaultToken }
    });
    assert.equal(defaultLogin.statusCode, 200);
    const defaultSid = extractCookie(defaultLogin.headers['set-cookie'], 'maple_ctl_sid');

    const defaultStatusRes = await rawHttpRequest(defaultPort, {
      method: 'GET',
      urlPath: '/api/v1/runtime',
      headers: { Host: `127.0.0.1:${defaultPort}`, Cookie: `maple_ctl_sid=${defaultSid}` }
    });
    assert.equal(defaultStatusRes.statusCode, 200);
    const defaultStatus = JSON.parse(defaultStatusRes.body);

    // Standalone default still works and does NOT pick up the supervisor's directory.
    assert.equal(defaultStatus.registry.status, 'missing');
    assert.equal(defaultStatus.supervisor.pid, null);
    assert.equal(defaultStatus.hub.matchesRegistry, false);
    // The coordination dir is the token store's directory, as before.
    assert.equal(fs.existsSync(path.join(hubStateDir, 'runtime-current.json')), false);
  } finally {
    if (proc) await stopHubFork(proc);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

