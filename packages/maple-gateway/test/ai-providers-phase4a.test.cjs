'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const {
  PROVIDER_KINDS,
  SAFE_FETCH_OPTIONS,
  validateProviderEndpoint,
  createProviderAdapterRegistry
} = require('../src/ai-provider-contract.cjs');
const {
  createWindowsDpapiProvider,
  encryptCredentialSecret,
  decryptCredentialSecret,
  maskSecret,
  createProviderCredentialStore
} = require('../src/provider-credential-store.cjs');
const { LOCK_RANK, withFileLock } = require('../src/file-lock.cjs');
const { createHubTokenStore, verifyOwnerOnlyAcl } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createTestCredentialResolver } = require('./remote-oauth-credential-fixture.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function makeMockDpapi() {
  const key = crypto.randomBytes(32);
  return {
    kind: 'mock_dpapi',
    protect(buf) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
    },
    unprotect(buf) {
      if (buf.length <= 28) throw new Error('dpapi_unprotect_failed');
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(buf.length - 16);
      const enc = buf.subarray(12, buf.length - 16);
      const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(enc), d.final()]);
    }
  };
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function extractCookie(setCookie, name) {
  const arr = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
  for (const h of arr) {
    const m = h.match(new RegExp(`^${name}=([^;]+)`));
    if (m) return m[1];
  }
  return null;
}

test('Phase 4.1A: Windows DPAPI protect/unprotect roundtrip and explicit failure handling', () => {
  if (process.platform === 'win32') {
    const dpapi = createWindowsDpapiProvider();
    const raw = crypto.randomBytes(32);
    const wrapped = dpapi.protect(raw);
    assert.ok(Buffer.isBuffer(wrapped) && wrapped.length > raw.length);
    assert.equal(wrapped.equals(raw), false);
    const unwrapped = dpapi.unprotect(wrapped);
    assert.equal(unwrapped.equals(raw), true);

    // Corrupted DPAPI blob must fail closed
    const tampered = Buffer.from(wrapped);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => dpapi.unprotect(tampered), /dpapi_unprotect_failed/);
  }

  // Failing runner surfaces explicit DPAPI error
  const failing = createWindowsDpapiProvider({ runner: () => ({ status: 1, stdout: '' }) });
  assert.throws(() => failing.protect(Buffer.from('test')), /dpapi_protect_failed/);
  assert.throws(() => failing.unprotect(Buffer.from('test')), /dpapi_unprotect_failed/);
});

test('Phase 4.1A: AES-256-GCM encryption, unique nonces, tamper rejection, and AAD provider isolation', () => {
  const masterKey = crypto.randomBytes(32);
  const fakeKey = 'sk-fake-unit-test-secret-000123456789';
  const ctxA = { providerId: 'prv_aaaaaaaaaaaaaaaa', credentialId: 'crd_1111111111111111', keyVersion: 1 };
  const ctxB = { providerId: 'prv_bbbbbbbbbbbbbbbb', credentialId: 'crd_1111111111111111', keyVersion: 1 };

  const enc1 = encryptCredentialSecret(masterKey, fakeKey, ctxA);
  const enc2 = encryptCredentialSecret(masterKey, fakeKey, ctxA);
  assert.notEqual(enc1.iv, enc2.iv, 'every encryption must use a unique 96-bit nonce');
  assert.notEqual(enc1.ciphertext, enc2.ciphertext);
  assert.equal(decryptCredentialSecret(masterKey, enc1, ctxA), fakeKey);

  // Tampering ciphertext fails authentication
  const ctBuf = Buffer.from(enc1.ciphertext, 'base64');
  ctBuf[0] ^= 0x01;
  assert.throws(
    () => decryptCredentialSecret(masterKey, { ...enc1, ciphertext: ctBuf.toString('base64') }, ctxA),
    /credential_authentication_failed/
  );

  // Tampering auth tag fails authentication
  const tagBuf = Buffer.from(enc1.tag, 'base64');
  tagBuf[0] ^= 0x80;
  assert.throws(
    () => decryptCredentialSecret(masterKey, { ...enc1, tag: tagBuf.toString('base64') }, ctxA),
    /credential_authentication_failed/
  );

  // Cross-provider AAD isolation: Provider A's ciphertext cannot decrypt under Provider B
  assert.throws(
    () => decryptCredentialSecret(masterKey, enc1, ctxB),
    /credential_authentication_failed/
  );

  // Key version AAD binding: changing keyVersion fails authentication
  assert.throws(
    () => decryptCredentialSecret(masterKey, { ...enc1, keyVersion: 2 }, ctxA),
    /credential_authentication_failed/
  );
});

test('Phase 4.1A: endpoint SSRF, untrusted cloud host, redirect prohibition, and adapter contract', () => {
  assert.equal(SAFE_FETCH_OPTIONS.redirect, 'error');
  const reg = createProviderAdapterRegistry();
  assert.equal(reg.listSupportedKinds().length, PROVIDER_KINDS.length);
  for (const kind of PROVIDER_KINDS) {
    assert.ok(reg.getAdapter(kind));
  }

  // Valid canonical & local endpoints
  assert.equal(validateProviderEndpoint('openai', null).ok, true);
  assert.equal(validateProviderEndpoint('openrouter', 'https://openrouter.ai/api/v1').ok, true);
  assert.equal(validateProviderEndpoint('gemini', null).ok, true);
  assert.equal(validateProviderEndpoint('anthropic', null).ok, true);
  assert.equal(validateProviderEndpoint('ollama', 'http://127.0.0.1:11434').ok, true);
  assert.equal(validateProviderEndpoint('lmstudio', 'http://localhost:1234/v1').ok, true);
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://api.custom-llm.example/v1').ok, true);
  assert.equal(validateProviderEndpoint('openai_compatible', 'http://127.0.0.1:8080/v1').ok, true);

  // Untrusted cloud hosts, downgrade, SSRF, credentials-in-URL, obfuscated IPs
  assert.equal(validateProviderEndpoint('openai', 'http://api.openai.com/v1').reason, 'https_required_for_cloud_provider');
  assert.equal(validateProviderEndpoint('openai', 'https://evil.example/v1').reason, 'untrusted_cloud_provider_host');
  assert.equal(validateProviderEndpoint('anthropic', 'https://evil.example/v1').reason, 'untrusted_cloud_provider_host');
  assert.equal(validateProviderEndpoint('gemini', 'https://evil.example/v1').reason, 'untrusted_cloud_provider_host');
  assert.equal(validateProviderEndpoint('openrouter', 'https://evil.example/v1').reason, 'untrusted_cloud_provider_host');
  assert.equal(validateProviderEndpoint('openai_compatible', 'http://169.254.169.254/latest/meta-data').reason, 'ssrf_private_or_metadata_host_blocked');
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://10.0.0.5/v1').reason, 'ssrf_private_or_metadata_host_blocked');
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://192.168.1.20/v1').reason, 'ssrf_private_or_metadata_host_blocked');
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://metadata.google.internal/computeMetadata').reason, 'ssrf_private_or_metadata_host_blocked');
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://2130706433/v1').reason, 'ssrf_private_or_metadata_host_blocked');
  assert.equal(validateProviderEndpoint('openai_compatible', 'http://public.example/v1').reason, 'https_required_for_non_loopback_endpoint');
  assert.equal(validateProviderEndpoint('openai_compatible', 'https://user:secret@api.example/v1').reason, 'credentials_in_url_forbidden');
});

test('Phase 4.1A: credential store lifecycle, ACLs, atomic interrupted-write recovery, missing/corrupted master key, and lock ordering', () => {
  const dir = makeSafeDir('p4a-store');
  try {
    const dpapi = makeMockDpapi();
    const storePath = path.join(dir, 'ai-providers.json');
    const masterKeyPath = path.join(dir, 'provider-master.dpapi');
    const store = createProviderCredentialStore({ storePath, masterKeyPath, coordinationDir: dir, dpapiProvider: dpapi });

    // Create two providers and multiple credentials
    const openrouter = store.addProvider({ kind: 'openrouter', name: 'OpenRouter Pool', selectionStrategy: 'round_robin' }).provider;
    const openai = store.addProvider({ kind: 'openai', name: 'OpenAI Primary', defaultModel: 'gpt-4.1' }).provider;

    const fakeKey1 = 'sk-or-fake-pool-key-alpha-1111';
    const fakeKey2 = 'sk-or-fake-pool-key-beta-2222';
    const fakeKeyReplaced = 'sk-or-fake-pool-key-gamma-3333';

    const c1 = store.addCredential(openrouter.providerId, { apiKey: fakeKey1, label: 'Key A', priority: 1 }).credential;
    const c2 = store.addCredential(openrouter.providerId, { apiKey: fakeKey2, label: 'Key B', priority: 2 }).credential;

    assert.equal(c1.maskedPreview, maskSecret(fakeKey1));
    assert.equal(JSON.stringify(c1).includes(fakeKey1), false);
    assert.equal(store.resolveCredentialSecret(openrouter.providerId, c1.credentialId), fakeKey1);
    assert.equal(store.resolveCredentialSecret(openrouter.providerId, c2.credentialId), fakeKey2);

    // Owner-only NTFS ACLs on both store & master key files
    assert.equal(verifyOwnerOnlyAcl(storePath).ok, true);
    assert.equal(verifyOwnerOnlyAcl(masterKeyPath).ok, true);

    // Raw keys must never appear in ai-providers.json on disk
    const rawDisk = fs.readFileSync(storePath, 'utf8');
    assert.equal(rawDisk.includes(fakeKey1), false);
    assert.equal(rawDisk.includes(fakeKey2), false);

    // Replace credential -> bumps keyVersion and updates secret
    const replaced = store.replaceCredential(openrouter.providerId, c1.credentialId, { apiKey: fakeKeyReplaced }).credential;
    assert.equal(replaced.keyVersion, 2);
    assert.equal(replaced.maskedPreview, maskSecret(fakeKeyReplaced));
    assert.equal(store.resolveCredentialSecret(openrouter.providerId, c1.credentialId), fakeKeyReplaced);

    // Disable credential -> resolveCredentialSecret refuses
    const disabled = store.setCredentialEnabled(openrouter.providerId, c2.credentialId, false).credential;
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.status, 'disabled');
    assert.throws(() => store.resolveCredentialSecret(openrouter.providerId, c2.credentialId), /credential_disabled/);

    // Lock ordering: holding PROVIDER_STORE (5) cannot acquire lower-rank POLICY_STORE (4) or ADMISSION (1)
    assert.equal(LOCK_RANK.PROVIDER_STORE > LOCK_RANK.POLICY_STORE, true);
    assert.throws(() => {
      store.withStoreLock(() => {
        withFileLock({ lockPath: path.join(dir, 'policy-store.json.lock'), rank: LOCK_RANK.POLICY_STORE }, () => {});
      });
    }, /lock_order_violation/);
    assert.throws(() => {
      store.withStoreLock(() => {
        withFileLock({ lockPath: path.join(dir, 'authz-admission.lock'), rank: LOCK_RANK.ADMISSION }, () => {});
      });
    }, /lock_order_violation/);

    // Atomic write failure recovery: injected rename failure preserves prior valid store
    const beforeFault = fs.readFileSync(storePath, 'utf8');
    const faultyStore = createProviderCredentialStore({
      storePath,
      masterKeyPath,
      coordinationDir: dir,
      dpapiProvider: dpapi,
      injectRename: () => { throw new Error('injected_interrupted_rename'); }
    });
    assert.throws(() => faultyStore.addProvider({ kind: 'ollama', name: 'Will Fail' }), /injected_interrupted_rename/);
    assert.equal(fs.readFileSync(storePath, 'utf8'), beforeFault);
    faultyStore.close();

    // Missing master key with existing credentials -> FAIL CLOSED, NEVER regenerate!
    store.close();
    const savedMasterKey = fs.readFileSync(masterKeyPath, 'utf8');
    fs.unlinkSync(masterKeyPath);
    const storeAfterMissing = createProviderCredentialStore({ storePath, masterKeyPath, coordinationDir: dir, dpapiProvider: dpapi });
    assert.throws(
      () => storeAfterMissing.resolveCredentialSecret(openrouter.providerId, c1.credentialId),
      /master_key_missing_with_existing_credentials/
    );
    assert.throws(
      () => storeAfterMissing.addCredential(openai.providerId, { apiKey: 'sk-fake-should-not-regen-9999' }),
      /master_key_missing_with_existing_credentials/
    );
    assert.equal(fs.existsSync(masterKeyPath), false, 'missing master key must NEVER be silently regenerated');

    // Corrupted master key -> FAIL CLOSED, NEVER regenerate!
    fs.writeFileSync(masterKeyPath, '{"schema":"maple.ai-provider-master/1","protectedKey":"AAAA"}');
    assert.throws(
      () => storeAfterMissing.resolveCredentialSecret(openrouter.providerId, c1.credentialId),
      /master_key_corrupted_or_dpapi_failed/
    );

    // Restore valid master key -> credentials decrypt again & remove works
    fs.writeFileSync(masterKeyPath, savedMasterKey);
    assert.equal(storeAfterMissing.resolveCredentialSecret(openrouter.providerId, c1.credentialId), fakeKeyReplaced);
    storeAfterMissing.removeCredential(openrouter.providerId, c2.credentialId);
    assert.equal(storeAfterMissing.listCredentials(openrouter.providerId).credentials.length, 1);
    storeAfterMissing.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.1A Control API: safe metadata endpoints, zero secret leakage in responses/audit, concurrency, policy isolation, and remote-oauth 404', async () => {
  const dir = makeSafeDir('p4a-api');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let controlApi;
  let remoteGw;
  let providerStore;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json') });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives });
    providerStore = createProviderCredentialStore({
      storePath: path.join(coordDir, 'ai-providers.json'),
      masterKeyPath: path.join(coordDir, 'provider-master.dpapi'),
      coordinationDir: coordDir,
      dpapiProvider: makeMockDpapi()
    });
    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const resolveMapleCredential = createTestCredentialResolver({ tokenStore, clientId: 'gemini-web', token: gemini.token });

    controlApi = createControlApiServer({
      policyStore, grantStore, tokenStore, authzEngine, auditLogger, oauthStore, providerStore,
      host: '127.0.0.1', port: 0
    });
    const addr = await controlApi.listen();

    // Unauthenticated rejected
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/providers' })).statusCode, 401);

    // Login
    const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    const sid = extractCookie(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf = JSON.parse(login.body).csrfToken;
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': csrf };

    // Missing CSRF rejected on mutation
    assert.equal((await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/providers',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid}` },
      body: { kind: 'openai', name: 'No CSRF' }
    })).statusCode, 403);

    // SSRF / untrusted host rejected via API
    const ssrfRes = await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/providers', headers: authHeaders,
      body: { kind: 'openai_compatible', name: 'Bad SSRF', baseUrl: 'http://169.254.169.254/latest' }
    });
    assert.equal(ssrfRes.statusCode, 400);
    assert.equal(JSON.parse(ssrfRes.body).error, 'ssrf_private_or_metadata_host_blocked');

    // Create provider + concurrent credential additions
    const policyVersionBefore = policyStore.getSnapshot().version;
    const createProv = await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/providers', headers: authHeaders,
      body: { kind: 'openrouter', name: 'OpenRouter Pool', selectionStrategy: 'priority' }
    });
    assert.equal(createProv.statusCode, 201);
    const providerId = JSON.parse(createProv.body).provider.providerId;

    const fakeA = 'sk-or-api-secret-concurrent-aaaa1111';
    const fakeB = 'sk-or-api-secret-concurrent-bbbb2222';
    const fakeC = 'sk-or-api-secret-replaced-cccc3333';

    const [addA, addB] = await Promise.all([
      httpReq(addr.port, { method: 'POST', urlPath: `/api/v1/providers/${providerId}/credentials`, headers: authHeaders, body: { apiKey: fakeA, label: 'Pool 1', priority: 1 } }),
      httpReq(addr.port, { method: 'POST', urlPath: `/api/v1/providers/${providerId}/credentials`, headers: authHeaders, body: { apiKey: fakeB, label: 'Pool 2', priority: 2 } })
    ]);
    assert.equal(addA.statusCode, 201);
    assert.equal(addB.statusCode, 201);
    assert.equal(addA.body.includes(fakeA), false);
    assert.equal(addB.body.includes(fakeB), false);

    const credIdA = JSON.parse(addA.body).credential.credentialId;

    // Replace & disable via PATCH
    const patchRes = await httpReq(addr.port, {
      method: 'PATCH', urlPath: `/api/v1/providers/${providerId}/credentials/${credIdA}`, headers: authHeaders,
      body: { apiKey: fakeC, enabled: false }
    });
    assert.equal(patchRes.statusCode, 200);
    assert.equal(patchRes.body.includes(fakeC), false);
    assert.equal(JSON.parse(patchRes.body).credential.keyVersion, 2);
    assert.equal(JSON.parse(patchRes.body).credential.enabled, false);

    // List providers & audit activity -> ZERO secrets anywhere
    const listRes = await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/providers', headers: authHeaders });
    assert.equal(listRes.statusCode, 200);
    assert.equal(JSON.parse(listRes.body).providers[0].credentialCount, 2);
    for (const s of [fakeA, fakeB, fakeC]) {
      assert.equal(listRes.body.includes(s), false);
    }

    const actRes = await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/security/activity?limit=50', headers: authHeaders });
    assert.equal(actRes.statusCode, 200);
    for (const s of [fakeA, fakeB, fakeC]) {
      assert.equal(actRes.body.includes(s), false, 'raw provider secret must never appear in audit events');
    }

    // Provider configuration must NOT modify Maple's execution policy
    assert.equal(policyStore.getSnapshot().version, policyVersionBefore);

    // Delete credential & provider
    assert.equal((await httpReq(addr.port, { method: 'DELETE', urlPath: `/api/v1/providers/${providerId}/credentials/${credIdA}`, headers: authHeaders })).statusCode, 200);
    assert.equal((await httpReq(addr.port, { method: 'DELETE', urlPath: `/api/v1/providers/${providerId}`, headers: authHeaders })).statusCode, 200);

    // Remote OAuth gateway must NEVER expose /api/v1/providers
    remoteGw = createRemoteOAuthGateway({
      publicUrl: 'https://maple-p4a-test.example.com',
      hubUrl: 'http://127.0.0.1:47821/mcp',
      mapleClientId: 'gemini-web',
      resolveMapleCredential,
      oauthStore, tokenStore, auditLogger,
      host: '127.0.0.1', port: 0,
      allowLoopbackHost: true,
      approveConsent: async () => ({ status: 'DENIED' })
    });
    const gwAddr = await remoteGw.listen();
    assert.equal((await httpReq(gwAddr.port, { method: 'GET', urlPath: '/api/v1/providers' })).statusCode, 404);
  } finally {
    if (remoteGw) await remoteGw.close();
    if (controlApi) await controlApi.close();
    if (providerStore) providerStore.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
