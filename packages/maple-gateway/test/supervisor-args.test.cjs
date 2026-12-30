'use strict';
// Phase 1: supervisor CLI argument parsing.
// The supervisor CLI must be local-only by default, accept both Node-style (--no-tunnel) and
// PowerShell-style (-NoTunnel) forms, and enable the tunnel only on an explicit request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  SUPERVISOR_FLAG_ALIASES,
  DEFAULT_OAUTH_PORT,
  DEFAULT_OAUTH_PUBLIC_URL,
  parseSupervisorArgs,
  createUnifiedSupervisor
} = require('../scripts/unified-local-supervisor.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

test('alias table is frozen and covers both flag conventions', () => {
  assert.equal(Object.isFrozen(SUPERVISOR_FLAG_ALIASES), true);
  assert.deepEqual([...SUPERVISOR_FLAG_ALIASES.tunnel], ['--tunnel', '-EnableTunnel']);
  assert.deepEqual([...SUPERVISOR_FLAG_ALIASES.noTunnel], ['--no-tunnel', '-NoTunnel']);
});

test('no arguments means local-only: tunnel off, UI and browser on', () => {
  const args = parseSupervisorArgs([]);
  assert.equal(args.enableTunnel, false);
  assert.equal(args.enableUi, true);
  assert.equal(args.openBrowser, true);
  assert.equal(args.enableHttpDevWrites, false);
  assert.equal(args.chatgptClientId, 'chatgpt-tunnel');
  assert.equal(args.oauthPort, DEFAULT_OAUTH_PORT);
  assert.equal(args.oauthPort, 47822);
  assert.equal(args.oauthPublicUrl, DEFAULT_OAUTH_PUBLIC_URL);
  assert.equal(args.oauthPublicUrl, 'https://maple-mcp.sanam-rai.com.np');
});

test('OAuth port and public URL are parsed as values and can be overridden', () => {
  const args = parseSupervisorArgs([
    '--oauth-port', '49104',
    '--oauth-public-url', 'https://oauth.example.com'
  ]);
  assert.equal(args.oauthPort, 49104);
  assert.equal(args.oauthPublicUrl, 'https://oauth.example.com');
});

test('OAuth environment values are used when no flag is supplied', () => {
  const previousPort = process.env.MAPLE_OAUTH_PORT;
  const previousUrl = process.env.MAPLE_OAUTH_PUBLIC_URL;
  process.env.MAPLE_OAUTH_PORT = '49105';
  process.env.MAPLE_OAUTH_PUBLIC_URL = 'https://env-oauth.example.com';
  try {
    const args = parseSupervisorArgs([]);
    assert.equal(args.oauthPort, 49105);
    assert.equal(args.oauthPublicUrl, 'https://env-oauth.example.com');
  } finally {
    if (previousPort === undefined) delete process.env.MAPLE_OAUTH_PORT;
    else process.env.MAPLE_OAUTH_PORT = previousPort;
    if (previousUrl === undefined) delete process.env.MAPLE_OAUTH_PUBLIC_URL;
    else process.env.MAPLE_OAUTH_PUBLIC_URL = previousUrl;
  }
});

test('normal supervisor startup enables the Remote OAuth Gateway in the Hub spawn args', async () => {
  const stateDir = makeTempDir('maple-args-oauth-');
  const oauthPort = await freePort();
  let capturedArgs = null;
  const supervisor = createUnifiedSupervisor({
    stateDir,
    hubPort: 0,
    oauthPort,
    controlPort: 0,
    lifecycleControlPort: 0,
    enableUi: false,
    enableTunnel: false,
    openBrowser: false,
    spawnHubProcess: ({ hubArgs }) => {
      capturedArgs = hubArgs.slice();
      throw new Error('spawn_capture_only');
    },
    onLog: () => {}
  });
  try {
    await assert.rejects(() => supervisor.start(), /spawn_capture_only/);
  } finally {
    try { await supervisor.shutdown(); } catch {}
    fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }

  assert.ok(Array.isArray(capturedArgs), 'Hub spawn arguments must be captured');
  assert.equal(capturedArgs.filter(value => value === '--enable-remote-oauth').length, 1);
  assert.equal(capturedArgs[capturedArgs.indexOf('--oauth-port') + 1], String(oauthPort));
  assert.equal(capturedArgs[capturedArgs.indexOf('--public-url') + 1], DEFAULT_OAUTH_PUBLIC_URL);
  // Existing Hub and Control API arguments must be preserved.
  assert.equal(capturedArgs.includes('--enable-control-api'), true);
  assert.equal(capturedArgs[capturedArgs.indexOf('--control-port') + 1], '0');
});

test('an occupied Remote OAuth port fails startup before any Hub process is spawned', async () => {
  const stateDir = makeTempDir('maple-args-oauth-busy-');
  const occupied = net.createServer();
  await new Promise(resolve => occupied.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const oauthPort = occupied.address().port;
  let spawnCalls = 0;

  const supervisor = createUnifiedSupervisor({
    stateDir,
    hubPort: 0,
    oauthPort,
    controlPort: 0,
    lifecycleControlPort: 0,
    enableUi: false,
    enableTunnel: false,
    openBrowser: false,
    spawnHubProcess: () => {
      spawnCalls += 1;
      throw new Error('hub_must_not_spawn');
    },
    onLog: () => {}
  });

  try {
    await assert.rejects(() => supervisor.start(), /port_in_use:Remote OAuth/);
    assert.equal(spawnCalls, 0, 'a port preflight failure must not spawn a Hub');
    assert.equal(supervisor.getState().hubRunning, false);
  } finally {
    await new Promise(resolve => occupied.close(resolve));
    try { await supervisor.shutdown(); } catch {}
    fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('--no-tunnel and -NoTunnel are equivalent and disable the tunnel', () => {
  for (const flag of ['--no-tunnel', '-NoTunnel']) {
    const args = parseSupervisorArgs([flag]);
    assert.equal(args.enableTunnel, false, `${flag} must disable the tunnel`);
  }
});

test('--tunnel and -EnableTunnel are equivalent and enable the tunnel', () => {
  for (const flag of ['--tunnel', '-EnableTunnel']) {
    const args = parseSupervisorArgs([flag]);
    assert.equal(args.enableTunnel, true, `${flag} must enable the tunnel`);
  }
});

test('an explicit disable wins over an explicit enable', () => {
  const args = parseSupervisorArgs(['--tunnel', '-NoTunnel']);
  assert.equal(args.enableTunnel, false);
});

test('PowerShell-style UI and browser aliases are honoured', () => {
  const args = parseSupervisorArgs(['-NoUi', '-NoBrowser']);
  assert.equal(args.enableUi, false);
  assert.equal(args.openBrowser, false);
});

test('feedback aliases work in both conventions', () => {
  const args = parseSupervisorArgs(['--enable-feedback', '-EnableFeedbackRead']);
  assert.equal(args.enableFeedback, true);
  assert.equal(args.enableFeedbackRead, true);
});

test('port, store and profile arguments are parsed as values, not flags', () => {
  const args = parseSupervisorArgs([
    '--hub-port', '49101',
    '--control-port', '49102',
    '--ui-port', '49103',
    '--store', 'C:\\tmp\\store.json',
    '--profile', 'test-profile',
    '--profile-dir', 'C:\\tmp\\profiles',
    '--chatgpt-client-id', 'test-client',
    '--tunnel-bin', 'C:\\tmp\\tunnel.exe'
  ]);
  assert.equal(args.hubPort, 49101);
  assert.equal(args.controlPort, 49102);
  assert.equal(args.uiPort, 49103);
  assert.equal(args.storePath, 'C:\\tmp\\store.json');
  assert.equal(args.profileName, 'test-profile');
  assert.equal(args.profileDir, 'C:\\tmp\\profiles');
  assert.equal(args.chatgptClientId, 'test-client');
  assert.equal(args.tunnelBin, 'C:\\tmp\\tunnel.exe');
});

test('default state directory lives under LOCALAPPDATA', () => {
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = path.join(os.tmpdir(), 'maple-args-localappdata');
  try {
    const args = parseSupervisorArgs([]);
    assert.equal(
      args.stateDir,
      path.join(process.env.LOCALAPPDATA, 'Maple', 'bridge', 'handover-unified')
    );
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
  }
});

test('tunnel-enabled startup without a credential fails with an accurate message', async () => {
  const stateDir = makeTempDir('maple-args-state-');
  const tunnelBin = path.join(stateDir, 'fake-tunnel.exe');
  fs.writeFileSync(tunnelBin, '');
  const [hubPort, controlPort] = await Promise.all([freePort(), freePort()]);

  const previousKey = process.env.CONTROL_PLANE_API_KEY;
  delete process.env.CONTROL_PLANE_API_KEY;
  try {
    const supervisor = createUnifiedSupervisor({
      stateDir,
      hubPort,
      oauthPort: 0,
      controlPort,
      lifecycleControlPort: 0,
      enableUi: false,
      enableTunnel: true,
      openBrowser: false,
      tunnelBin,
      listRunningTunnels: () => [],
      onLog: () => {}
    });

    await assert.rejects(
      () => supervisor.start(),
      err => {
        assert.match(err.message, /tunnel_api_key_missing/);
        assert.match(err.message, /--no-tunnel/);
        assert.match(err.message, /-NoTunnel/);
        assert.match(err.message, /--tunnel/);
        return true;
      }
    );
  } finally {
    if (previousKey === undefined) delete process.env.CONTROL_PLANE_API_KEY;
    else process.env.CONTROL_PLANE_API_KEY = previousKey;
  }
});

const SUPERVISOR_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'unified-local-supervisor.cjs');

// Drives the real CLI with an occupied Hub port so the supervisor fails its port preflight
// before spawning any child process. This proves the flag is accepted by the actual entrypoint
// and that local-only startup never reaches the tunnel credential check, without leaving orphans.
function runCliAgainstOccupiedHubPort(flag) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const hubPort = server.address().port;
      const controlPort = hubPort < 65535 ? hubPort + 1 : hubPort - 1;
      const stateDir = makeTempDir('maple-args-cli-');
      const env = { ...process.env };
      delete env.CONTROL_PLANE_API_KEY;
      const res = spawnSync(process.execPath, [
        SUPERVISOR_SCRIPT,
        flag,
        '--no-ui',
        '--no-browser',
        '--state-dir', stateDir,
        '--hub-port', String(hubPort),
        '--oauth-port', '0',
        '--control-port', String(controlPort),
        '--lifecycle-port', '0',
        '--tunnel-bin', path.join(stateDir, 'missing-tunnel.exe')
      ], { env, encoding: 'utf8', timeout: 30000, windowsHide: true });
      server.close(() => resolve(res));
    });
  });
}

for (const flag of ['--no-tunnel', '-NoTunnel']) {
  test(`CLI accepts ${flag} and never requires a tunnel credential`, async () => {
    const res = await runCliAgainstOccupiedHubPort(flag);
    const stderr = `${res.stderr || ''}`;
    assert.equal(res.status, 1, `expected startup failure, got status ${res.status}: ${stderr}`);
    assert.match(stderr, /port_in_use:Hub/);
    assert.equal(/tunnel_api_key_missing/.test(stderr), false);
  });
}
