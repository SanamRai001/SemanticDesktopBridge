'use strict';
// Phase 3: DPAPI-backed tunnel credential store and CLI.
// Unit tests inject a reversible fake protector; one Windows-only integration test exercises the
// real DPAPI round-trip. No test writes to the live %LOCALAPPDATA%\Maple store.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  SCHEMA,
  ALG,
  LABEL,
  MAX_SECRET_BYTES,
  defaultTunnelCredentialPath,
  validateSecret,
  createTunnelCredentialStore
} = require('../src/tunnel-credential-store.cjs');
const { createWindowsDpapiProvider } = require('../src/provider-credential-store.cjs');
const {
  createUnifiedSupervisor,
  resolveTunnelCredential
} = require('../scripts/unified-local-supervisor.cjs');

const CLI = path.join(__dirname, '..', 'scripts', 'tunnel-credential-cli.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const fakeProtector = Object.freeze({
  kind: 'fake',
  protect: buf => Buffer.from(`fake-dpapi:${buf.toString('base64')}`, 'utf8'),
  unprotect: buf => {
    const text = buf.toString('utf8');
    if (!text.startsWith('fake-dpapi:')) throw new Error('fake_unprotect_failed');
    return Buffer.from(text.slice('fake-dpapi:'.length), 'base64');
  }
});

function makeStore(overrides = {}) {
  const dir = makeTempDir('maple-tunnel-cred-');
  return {
    dir,
    storePath: path.join(dir, 'control-plane-tunnel.dpapi'),
    store: createTunnelCredentialStore({
      storePath: path.join(dir, 'control-plane-tunnel.dpapi'),
      protector: fakeProtector,
      verifyAcl: () => ({ ok: true, ownerSid: 'S-1-5-21-test' }),
      ...overrides
    })
  };
}

test('default store path lives under LOCALAPPDATA\\Maple', () => {
  const p = defaultTunnelCredentialPath({ LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' });
  assert.equal(p, path.join('C:\\Users\\test\\AppData\\Local', 'Maple', 'control-plane-tunnel.dpapi'));
});

test('validateSecret rejects empty, oversized and control-character values', () => {
  assert.throws(() => validateSecret(''), /invalid_tunnel_secret/);
  assert.throws(() => validateSecret('   '), /invalid_tunnel_secret/);
  assert.throws(() => validateSecret(123), /invalid_tunnel_secret/);
  assert.throws(() => validateSecret('a'.repeat(MAX_SECRET_BYTES + 1)), /tunnel_secret_too_long/);
  assert.throws(() => validateSecret('line1\nline2'), /invalid_tunnel_secret_characters/);
  assert.equal(validateSecret('  sk-test-value  '), 'sk-test-value');
});

test('set/status/read round-trip and no plaintext on disk', () => {
  const { storePath, store } = makeStore();
  const secret = 'tunnel-secret-value-1234567890';

  const saved = store.set(`  ${secret}  `);
  assert.equal(saved.ok, true);
  assert.equal(fs.existsSync(storePath), true);

  const raw = fs.readFileSync(storePath, 'utf8');
  assert.equal(raw.includes(secret), false, 'plaintext must never be written');
  const envelope = JSON.parse(raw);
  assert.equal(envelope.schema, SCHEMA);
  assert.equal(envelope.alg, ALG);
  assert.equal(envelope.label, LABEL);
  assert.equal(typeof envelope.protected, 'string');
  assert.equal('secret' in envelope, false);

  const status = store.status();
  assert.equal(status.configured, true);
  assert.equal(status.ok, true);
  assert.equal(status.updatedAt, saved.updatedAt);

  const read = store.read();
  assert.equal(read.ok, true);
  assert.equal(read.secret, secret);
});

test('status and read report not_configured when absent', () => {
  const { store } = makeStore();
  assert.equal(store.status().configured, false);
  assert.equal(store.status().reason, 'not_configured');
  assert.deepEqual(store.read(), { ok: false, reason: 'not_configured' });
});

test('corrupted files fail closed and are never deleted', () => {
  const { storePath, store } = makeStore();
  fs.writeFileSync(storePath, '{not json');
  assert.equal(store.status().reason, 'corrupted_json');
  assert.equal(store.read().ok, false);
  assert.equal(fs.existsSync(storePath), true);

  fs.writeFileSync(storePath, JSON.stringify({ schema: 'wrong', alg: ALG, label: LABEL, protected: 'x', updatedAt: 1 }));
  assert.equal(store.status().reason, 'unsupported_schema');

  fs.writeFileSync(storePath, JSON.stringify({ schema: SCHEMA, alg: ALG, label: LABEL, protected: 'x', updatedAt: 1 }));
  assert.equal(store.status().configured, true);
});

test('ACL verification failure is reported and blocks reading', () => {
  const { storePath, store } = makeStore({ verifyAcl: () => ({ ok: false, reason: 'unexpected_acl_principal:everyone' }) });
  store.set('some-secret-value');
  assert.equal(store.status().ok, false);
  assert.match(store.status().reason, /^acl_/);
  assert.equal(store.read().ok, false);
  assert.equal(fs.existsSync(storePath), true);
});

test('an unreadable DPAPI blob is reported, not guessed', () => {
  const { storePath, store } = makeStore();
  fs.writeFileSync(storePath, JSON.stringify({
    schema: SCHEMA,
    alg: ALG,
    label: LABEL,
    protected: Buffer.from('not-our-format', 'utf8').toString('base64'),
    updatedAt: Date.now()
  }));
  const read = store.read();
  assert.equal(read.ok, false);
  assert.match(read.reason, /^unprotect_failed/);
});

test('clear removes the credential exactly once', () => {
  const { storePath, store } = makeStore();
  store.set('some-secret-value');
  const first = store.clear();
  assert.equal(first.ok, true);
  assert.equal(first.cleared, true);
  assert.equal(fs.existsSync(storePath), false);
  const second = store.clear();
  assert.equal(second.ok, true);
  assert.equal(second.cleared, false);
  assert.equal(second.reason, 'not_configured');
});

test('real DPAPI round-trip protects and recovers the credential', { skip: process.platform !== 'win32' }, () => {
  const { store } = makeStore({ protector: createWindowsDpapiProvider() });
  const secret = 'dpapi-integration-secret-abcdef';
  store.set(secret);
  const read = store.read();
  assert.equal(read.ok, true);
  assert.equal(read.secret, secret);
});

test('CLI set (piped stdin) stores without printing the secret, then status/clear work', () => {
  const dir = makeTempDir('maple-tunnel-cli-');
  const storePath = path.join(dir, 'tunnel.dpapi');
  const secret = 'cli-secret-value-0987654321';

  const setRes = spawnSync(process.execPath, [CLI, 'set', '--path', storePath], {
    input: `${secret}\n`,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  assert.equal(setRes.status, 0, setRes.stderr);
  assert.equal(setRes.stdout.includes(secret), false, 'CLI must never echo the secret');
  assert.equal(setRes.stderr.includes(secret), false);
  assert.equal(fs.readFileSync(storePath, 'utf8').includes(secret), false);

  const statusRes = spawnSync(process.execPath, [CLI, 'status', '--path', storePath], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  assert.equal(statusRes.status, 0, statusRes.stderr);
  const statusJson = JSON.parse(statusRes.stdout);
  assert.equal(statusJson.configured, true);
  assert.equal(statusJson.readable, true);
  assert.equal(statusRes.stdout.includes(secret), false);

  const clearRes = spawnSync(process.execPath, [CLI, 'clear', '--path', storePath], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  assert.equal(clearRes.status, 0, clearRes.stderr);
  assert.equal(JSON.parse(clearRes.stdout).cleared, true);
  assert.equal(fs.existsSync(storePath), false);
});

test('CLI status exits non-zero when unconfigured', () => {
  const dir = makeTempDir('maple-tunnel-cli-empty-');
  const res = spawnSync(process.execPath, [CLI, 'status', '--path', path.join(dir, 'missing.dpapi')], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  assert.equal(res.status, 1);
  assert.equal(JSON.parse(res.stdout).configured, false);
});

// ---- supervisor credential resolution -----------------------------------------------------

test('an explicit environment credential wins over the stored credential', () => {
  const store = { read: () => ({ ok: true, secret: 'from-store' }) };
  const resolved = resolveTunnelCredential({ envKey: '  from-env  ', store });
  assert.deepEqual(resolved, { ok: true, secret: 'from-env', source: 'env' });
});

test('the stored credential is used when the environment is empty', () => {
  const store = { read: () => ({ ok: true, secret: 'from-store', updatedAt: 1 }) };
  const resolved = resolveTunnelCredential({ envKey: '', store });
  assert.deepEqual(resolved, { ok: true, secret: 'from-store', source: 'store' });
});

test('a missing store or unconfigured store reports tunnel_api_key_missing', () => {
  assert.equal(resolveTunnelCredential({ envKey: '', store: null }).reason, 'tunnel_api_key_missing');
  assert.equal(
    resolveTunnelCredential({ envKey: '', store: { read: () => ({ ok: false, reason: 'not_configured' }) } }).reason,
    'tunnel_api_key_missing'
  );
});

test('a corrupt or unreadable stored credential fails with a distinct reason', () => {
  assert.equal(
    resolveTunnelCredential({ envKey: '', store: { read: () => ({ ok: false, reason: 'corrupted_json' }) } }).reason,
    'tunnel_credential_unreadable:corrupted_json'
  );
  assert.match(
    resolveTunnelCredential({ envKey: '', store: { read: () => { throw new Error('dpapi_down'); } } }).reason,
    /^tunnel_credential_unreadable:read_failed:dpapi_down/
  );
});

test('local-only startup never reads the tunnel credential store', async () => {
  let storeRead = false;
  const stateDir = makeTempDir('maple-local-only-');
  const supervisor = createUnifiedSupervisor({
    stateDir,
    hubPort: 0,
    oauthPort: 0,
    controlPort: 0,
    lifecycleControlPort: 0,
    enableUi: false,
    enableTunnel: false,
    openBrowser: false,
    tunnelCredentialStore: {
      read: () => {
        storeRead = true;
        throw new Error('store_must_not_be_read');
      }
    },
    onLog: () => {}
  });

  let started;
  try {
    started = await supervisor.start();
    assert.ok(started.hubUrl.startsWith('http://127.0.0.1:'));
    assert.ok(Number.isSafeInteger(started.childPid) && started.childPid > 0);
    assert.equal(storeRead, false, 'local-only startup must not touch the credential store');
  } finally {
    const stopped = await supervisor.shutdown();
    assert.equal(stopped.childOrphaned, false, 'native child must not be orphaned');
  }
});
