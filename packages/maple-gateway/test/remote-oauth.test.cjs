'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  buildProtectedResourceMetadata,
  buildAuthorizationServerMetadata,
  buildWwwAuthenticateHeader
} = require('../src/oauth-discovery.cjs');
const {
  ALLOWED_GOOGLE_REDIRECT_HOSTS,
  validatePublicUrl,
  validateRedirectUri,
  validateDcrPayload,
  verifyPkceS256,
  extractClientAuth
} = require('../src/oauth-validation.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createRemoteOAuthGateway, requestOAuthLinkApproval } = require('../src/remote-oauth-gateway.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createHubTokenStore, verifyOwnerOnlyAcl, writeNoOverwriteProtectedTokenFile } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createOAuthMapleCredentialResolver } = require('../src/oauth-maple-credentials.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url');
  return { verifier, challenge };
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(body !== null ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('OAuth discovery, provider redirect allowlists, DCR validation, PKCE S256, and account-linking consent dialog', async () => {
  const pub = 'https://maple-test.example.com';
  const prm = buildProtectedResourceMetadata(pub);
  assert.equal(prm.resource, 'https://maple-test.example.com/mcp');
  assert.deepEqual(prm.authorization_servers, ['https://maple-test.example.com']);

  const asm = buildAuthorizationServerMetadata(pub);
  assert.equal(asm.issuer, pub);
  assert.equal(asm.authorization_endpoint, `${pub}/oauth/authorize`);
  assert.equal(asm.token_endpoint, `${pub}/oauth/token`);
  assert.equal(asm.registration_endpoint, `${pub}/register`);
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);
  assert.ok(asm.token_endpoint_auth_methods_supported.includes('none'));
  assert.ok(buildWwwAuthenticateHeader(pub).includes(`${pub}/.well-known/oauth-protected-resource`));

  // Reject non-HTTPS or path-bearing public URLs
  assert.throws(() => validatePublicUrl('http://maple.example.com'), /public_url_must_be_https/);
  assert.throws(() => validatePublicUrl('https://maple.example.com/mcp'), /public_url_must_not_include_path/);

  // Allow all 3 observed Google redirect hosts
  for (const h of ALLOWED_GOOGLE_REDIRECT_HOSTS) {
    assert.equal(validateRedirectUri(`https://${h}/r/user_bound_custom-mcp-abc`).ok, true);
  }
  // Reject arbitrary domains, suffix spoofing, HTTP, ports, userinfo, fragments
  for (const bad of [
    'http://oauth-redirect.googleusercontent.com/r/x',
    'https://evil.example.com/callback',
    'https://oauth-redirect.googleusercontent.com.evil.com/r/x',
    'https://evil-oauth-redirect.googleusercontent.com/r/x',
    'https://oauth-redirect.googleusercontent.com:8443/r/x',
    'https://user:pass@oauth-redirect.googleusercontent.com/r/x',
    'https://oauth-redirect.googleusercontent.com/r/x#frag'
  ]) {
    assert.equal(validateRedirectUri(bad).ok, false, `must reject redirect URI: ${bad}`);
  }

  // Claude's published remote MCP callback is accepted only at its exact HTTPS path.
  const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';
  assert.equal(validateRedirectUri(claudeCallback).ok, true);
  for (const bad of [
    'https://claude.ai/other/callback',
    'https://claude.ai/api/mcp/auth_callback/extra',
    'https://claude.ai/api/mcp/auth_callback?next=https://evil.example',
    'https://sub.claude.ai/api/mcp/auth_callback'
  ]) {
    assert.equal(validateRedirectUri(bad).ok, false, `must reject non-canonical Claude callback: ${bad}`);
  }

  const claudeDcr = validateDcrPayload({
    client_name: 'Claude',
    redirect_uris: [claudeCallback],
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'none'
  });
  assert.equal(claudeDcr.ok, true);

  const publicClientAuth = extractClientAuth({}, new URLSearchParams({ client_id: 'public-client' }));
  assert.deepEqual(publicClientAuth, { ok: true, method: 'none', clientId: 'public-client', clientSecret: '' });
  assert.equal(extractClientAuth({}, new URLSearchParams({ client_id: 'public-client', client_secret: 'unexpected' })).method, 'client_secret_post');
  assert.equal(extractClientAuth({}, new URLSearchParams({ client_id: 'public-client', client_secret: '' })).ok, false);

  // DCR validation accepts Gemini's 6-URI payload
  const dcrOk = validateDcrPayload({
    client_name: 'Google',
    redirect_uris: [
      'https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-1',
      'https://oauth-redirect-test.googleusercontent.com/r/user_bound_custom-mcp-1',
      'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-1'
    ],
    response_types: ['code'],
    grant_types: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_method: 'client_secret_post'
  });
  assert.equal(dcrOk.ok, true);

  // PKCE S256
  const pkce = makePkce();
  assert.equal(verifyPkceS256(pkce.verifier, pkce.challenge), true);
  assert.equal(verifyPkceS256('wrong-verifier-'.padEnd(50, 'x'), pkce.challenge), false);

  // Dedicated account-linking consent dialog wording & deny-by-default receipt
  let capturedPrompt = '';
  const fakeRunner = (_ps, _args, _opts, cb) => {
    const stdin = { on: () => {}, end: text => { capturedPrompt = text; cb(null, 'MAPLE_OAUTH_APPROVE|gemini-web'); } };
    return { stdin };
  };
  const consentRes = await requestOAuthLinkApproval({
    clientName: 'Google',
    oauthClientId: 'moa_1234',
    mapleClientId: 'gemini-web',
    mapleClients: [{ clientId: 'gemini-web', name: 'Gemini Web', shared: true }],
    resource: 'https://maple-test.example.com/mcp',
    scope: 'maple:mcp',
    redirectUri: 'https://oauth-redirect.googleusercontent.com/r/test'
  }, { runner: fakeRunner });
  assert.equal(consentRes.status, 'APPROVED');
  assert.match(capturedPrompt, /REMOTE ACCOUNT LINKING REQUEST/);
  assert.match(capturedPrompt, /Choose a dedicated, owner-provisioned Maple identity below/);
  assert.match(capturedPrompt, /gemini-web/);
  assert.match(capturedPrompt, /SHARED/, 'the consent preview must visibly disclose intentional identity sharing');
  assert.match(capturedPrompt, /Gemini Web \[SHARED\]/, 'shared identity label must remain readable and explicit');
});

test('OAuth store: NTFS owner-only ACL, hashed storage, single-use codes, access expiry, refresh rotation, and family replay detection', () => {
  const dir = makeTempDir('maple-oauth-store-');
  const storePath = path.join(dir, 'oauth-store.json');
  let clock = 1_700_000_000_000;
  try {
    const store = createOAuthStore({
      storePath,
      maxRegistrations: 2,
      codeTtlMs: 60_000,
      accessTtlMs: 300_000,
      refreshTtlMs: 3_600_000,
      now: () => clock
    });

    const c1 = store.registerClient({
      client_name: 'Google',
      redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/1'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    });
    assert.equal(verifyOwnerOnlyAcl(storePath).ok, true, 'oauth-store.json must have owner-only NTFS ACL');

    // Registration limit enforcement
    store.registerClient({
      client_name: 'Google 2',
      redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/2'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic'
    });
    assert.throws(() => store.registerClient({
      client_name: 'Google 3',
      redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/3'],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    }), /oauth_registration_limit_reached/);

    // Single-use code + expiry + PKCE
    const pkce = makePkce();
    const resUrl = 'https://maple-test.example.com/mcp';
    assert.equal(store.bindClient({ oauthClientId: c1.client_id, mapleClientId: 'gemini-web', mapleClientGeneration: 1 }).ok, true);
    const code1 = store.issueAuthorizationCode({
      oauthClientId: c1.client_id,
      mapleClientId: 'gemini-web',
      mapleClientGeneration: 1,
      redirectUri: c1.redirect_uris[0],
      codeChallenge: pkce.challenge,
      resource: resUrl,
      scope: 'maple:mcp'
    });

    // Wrong resource fails AND burns single-use code
    const badRes = store.exchangeAuthorizationCode({
      rawCode: code1,
      oauthClientId: c1.client_id,
      redirectUri: c1.redirect_uris[0],
      codeVerifier: pkce.verifier,
      expectedResource: 'https://other.example.com/mcp'
    });
    assert.equal(badRes.ok, false);
    const replayCode = store.exchangeAuthorizationCode({
      rawCode: code1,
      oauthClientId: c1.client_id,
      redirectUri: c1.redirect_uris[0],
      codeVerifier: pkce.verifier,
      expectedResource: resUrl
    });
    assert.equal(replayCode.ok, false, 'authorization code must be single-use');

    // Valid code exchange
    const code2 = store.issueAuthorizationCode({
      oauthClientId: c1.client_id,
      mapleClientId: 'gemini-web',
      mapleClientGeneration: 1,
      redirectUri: c1.redirect_uris[0],
      codeChallenge: pkce.challenge,
      resource: resUrl,
      scope: 'maple:mcp'
    });
    const ex = store.exchangeAuthorizationCode({
      rawCode: code2,
      oauthClientId: c1.client_id,
      redirectUri: c1.redirect_uris[0],
      codeVerifier: pkce.verifier,
      expectedResource: resUrl
    });
    assert.equal(ex.ok, true);

    // Ensure ZERO raw secrets/tokens/codes persisted on disk
    const rawDisk = fs.readFileSync(storePath, 'utf8');
    assert.equal(rawDisk.includes(c1.client_secret), false);
    assert.equal(rawDisk.includes(code2), false);
    assert.equal(rawDisk.includes(ex.accessToken), false);
    assert.equal(rawDisk.includes(ex.refreshToken), false);

    // Access token valid now, expires after 300s
    assert.equal(store.validateAccessToken({ rawAccessToken: ex.accessToken, expectedResource: resUrl }).ok, true);
    clock += 301_000;
    assert.equal(store.validateAccessToken({ rawAccessToken: ex.accessToken, expectedResource: resUrl }).reason, 'access_token_expired');

    // Refresh token rotation
    const rot1 = store.rotateRefreshToken({
      rawRefreshToken: ex.refreshToken,
      oauthClientId: c1.client_id,
      expectedResource: resUrl,
      getActiveMapleClient: () => ({ ok: true, generation: 1 })
    });
    assert.equal(rot1.ok, true);
    assert.equal(store.validateAccessToken({ rawAccessToken: rot1.accessToken, expectedResource: resUrl }).ok, true);

    // Replay of OLD refresh token -> revokes ENTIRE family including rot1.accessToken!
    const replayRt = store.rotateRefreshToken({
      rawRefreshToken: ex.refreshToken,
      oauthClientId: c1.client_id,
      expectedResource: resUrl,
      getActiveMapleClient: () => ({ ok: true, generation: 1 })
    });
    assert.equal(replayRt.ok, false);
    assert.equal(replayRt.reason, 'refresh_token_reuse_detected');
    assert.equal(store.validateAccessToken({ rawAccessToken: rot1.accessToken, expectedResource: resUrl }).ok, false, 'family revocation must invalidate rotated access token');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('OAuth Maple identity bindings support explicit sharing and rebind invalidation', () => {
  const dir = makeTempDir('maple-oauth-binding-');
  const store = createOAuthStore({ storePath: path.join(dir, 'oauth-store.json') });
  try {
    const register = name => store.registerClient({
      client_name: name,
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    });
    const c1 = register('Remote AI One');
    const c2 = register('Remote AI Two');
    const legacyStore = JSON.parse(fs.readFileSync(path.join(dir, 'oauth-store.json'), 'utf8'));
    delete legacyStore.bindings;
    fs.writeFileSync(path.join(dir, 'oauth-store.json'), JSON.stringify(legacyStore, null, 2));
    assert.equal(store.getClientBinding(c1.client_id), null, 'legacy store without bindings must remain readable');
    assert.equal(store.bindClient({
      oauthClientId: c1.client_id,
      mapleClientId: 'remote-one',
      mapleClientGeneration: 1
    }).ok, true);
    assert.equal(store.bindClient({
      oauthClientId: c2.client_id,
      mapleClientId: 'remote-one',
      mapleClientGeneration: 1
    }).ok, true, 'owner may explicitly share one Maple identity across OAuth registrations');

    const pkce = makePkce();
    const code = store.issueAuthorizationCode({
      oauthClientId: c1.client_id,
      mapleClientId: 'remote-one',
      mapleClientGeneration: 1,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeChallenge: pkce.challenge,
      resource: 'https://maple-test.example.com/mcp'
    });
    const issued = store.exchangeAuthorizationCode({
      rawCode: code,
      oauthClientId: c1.client_id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeVerifier: pkce.verifier,
      expectedResource: 'https://maple-test.example.com/mcp'
    });
    assert.equal(issued.ok, true);

    const pkce2 = makePkce();
    const code2 = store.issueAuthorizationCode({
      oauthClientId: c2.client_id,
      mapleClientId: 'remote-one',
      mapleClientGeneration: 1,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeChallenge: pkce2.challenge,
      resource: 'https://maple-test.example.com/mcp'
    });
    const issued2 = store.exchangeAuthorizationCode({
      rawCode: code2,
      oauthClientId: c2.client_id,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      codeVerifier: pkce2.verifier,
      expectedResource: 'https://maple-test.example.com/mcp'
    });
    assert.equal(issued2.ok, true);
    const rebound = store.bindClient({
      oauthClientId: c1.client_id,
      mapleClientId: 'remote-one-v2',
      mapleClientGeneration: 1
    });
    assert.equal(rebound.ok, true);
    assert.equal(rebound.changed, true);
    assert.equal(store.getClientBinding(c1.client_id).mapleClientId, 'remote-one-v2');
    assert.equal(store.validateAccessToken({ rawAccessToken: issued2.accessToken, expectedResource: 'https://maple-test.example.com/mcp' }).ok, true, 'rebinding one OAuth registration must not revoke a different registration sharing the old identity');
    assert.equal(store.validateAccessToken({
      rawAccessToken: issued.accessToken,
      expectedResource: 'https://maple-test.example.com/mcp'
    }).ok, false);
    const sharedIdentityRevocation = store.revokeByMapleClient('remote-one');
    assert.equal(sharedIdentityRevocation.ok, true);
    assert.ok(sharedIdentityRevocation.revokedCount >= 2);
    assert.equal(store.validateAccessToken({ rawAccessToken: issued2.accessToken, expectedResource: 'https://maple-test.example.com/mcp' }).ok, false, 'revoking a shared Maple identity must revoke every linked OAuth family');
    assert.equal(store.getClientBinding(c2.client_id).mapleClientId, 'remote-one', 'ordinary token revocation keeps the owner binding for recovery');
    assert.equal(store.rotateRefreshToken({
      rawRefreshToken: issued.refreshToken,
      oauthClientId: c1.client_id,
      expectedResource: 'https://maple-test.example.com/mcp'
    }).ok, false);
    const revoked = store.revokeByMapleClient('remote-one-v2', { releaseBinding: true });
    assert.equal(revoked.ok, true);
    assert.equal(store.getClientBinding(c1.client_id), null, 'revoked Maple identity must release its OAuth binding');
    assert.equal(store.bindClient({
      oauthClientId: c2.client_id,
      mapleClientId: 'remote-one-v2',
      mapleClientGeneration: 1
    }).ok, true, 'another OAuth registration may bind the released identity');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test('OAuth public clients: auth method none issues no client secret and rejects secret-based authentication', () => {
  const dir = makeTempDir('maple-oauth-public-client-');
  const store = createOAuthStore({ storePath: path.join(dir, 'oauth-store.json') });
  try {
    const created = store.registerClient({
      client_name: 'Claude Web',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none'
    });
    assert.equal(created.token_endpoint_auth_method, 'none');
    assert.equal(Object.hasOwn(created, 'client_secret'), false);
    assert.equal(Object.hasOwn(created, 'client_secret_expires_at'), false);

    assert.equal(store.verifyClientCredentials({
      clientId: created.client_id,
      clientSecret: '',
      method: 'none'
    }).ok, true);

    assert.equal(store.verifyClientCredentials({
      clientId: created.client_id,
      clientSecret: 'unexpected-secret',
      method: 'none'
    }).ok, false);

    assert.equal(store.verifyClientCredentials({
      clientId: created.client_id,
      clientSecret: '',
      method: 'client_secret_post'
    }).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('End-to-end OAuth 2.1 gateway + isolated Maple Hub: Gemini flow, concurrent session churn, idle eviction, CLI revocation, SSE cleanup, and zero secret leaks', async () => {
  const dir = makeTempDir('maple-oauth-e2e-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  const prevAudit = process.env.MAPLE_AUDIT_DIR;
  process.env.MAPLE_AUDIT_DIR = auditDir;

  const tokenStorePath = path.join(coordDir, 'hub-clients.json');
  const grantStorePath = path.join(coordDir, 'grants.json');
  const oauthStorePath = path.join(coordDir, 'oauth-store.json');
  const hubServerPath = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');
  const publicUrl = 'https://maple-e2e.example.com';
  const expectedResource = `${publicUrl}/mcp`;

  let hub;
  let gateway;
  try {
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath, coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: grantStorePath, coordinationDir: coordDir });
    const oauthStore = createOAuthStore({ storePath: oauthStorePath });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });

    const geminiClient = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const claudeMapleClient = tokenStore.provisionClient({ clientId: 'claude-web', name: 'Claude Web' });
    const oauthTokenDir = path.join(coordDir, 'oauth-client-tokens');
    writeNoOverwriteProtectedTokenFile(path.join(oauthTokenDir, 'gemini-web.g1.token'), geminiClient.token);
    writeNoOverwriteProtectedTokenFile(path.join(oauthTokenDir, 'claude-web.g1.token'), claudeMapleClient.token);
    const credentialResolver = createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory: oauthTokenDir });
    const resolveMapleCredential = (clientId, generation) => credentialResolver.resolve(clientId, generation);
    resolveMapleCredential.listAvailable = credentialResolver.listAvailable;

    const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: false });
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0, maxSessions: 8 });
    const hubAddr = await hub.listen();

    let consentCount = 0;
    gateway = createRemoteOAuthGateway({
      publicUrl,
      hubUrl: hubAddr.url,
      mapleClientId: 'gemini-web',
      resolveMapleCredential,
      oauthStore,
      tokenStore,
      auditLogger,
      host: '127.0.0.1',
      port: 0,
      allowLoopbackHost: true,
      maxSessions: 2,
      idleSessionTtlMs: 60_000,
      sweepIntervalMs: 200,
      approveConsent: async req => {
        consentCount += 1;
        const mapleClientId = req.clientName === 'Claude Web' ? 'claude-web' : 'gemini-web';
        return { status: 'APPROVED', mapleClientId };
      }
    });
    const gwAddr = await gateway.listen();

    // 1. Unauthenticated HEAD/POST /mcp -> 401 + RFC 9728 WWW-Authenticate
    const rHead = await httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp' });
    assert.equal(rHead.statusCode, 401);
    assert.match(String(rHead.headers['www-authenticate'] || ''), /resource_metadata="https:\/\/maple-e2e\.example\.com\/\.well-known\/oauth-protected-resource"/);

    // Public gateway rejects a mismatched Host even when forwarded-host claims the expected issuer.
    const rBadHost = await httpReq(gwAddr.port, {
      method: 'GET', urlPath: '/.well-known/oauth-protected-resource',
      headers: { Host: 'attacker.example.net', 'X-Forwarded-Host': 'maple-e2e.example.com' }
    });
    assert.equal(rBadHost.statusCode, 421);

    const rPublicHost = await httpReq(gwAddr.port, {
      method: 'GET', urlPath: '/.well-known/oauth-protected-resource',
      headers: { Host: 'maple-e2e.example.com' }
    });
    assert.equal(rPublicHost.statusCode, 200);

    // Public gateway must NOT expose /health or arbitrary paths
    const rHealth = await httpReq(gwAddr.port, { method: 'GET', urlPath: '/health' });
    assert.equal(rHealth.statusCode, 404);

    // 2. Discovery
    const rPrm = await httpReq(gwAddr.port, { method: 'GET', urlPath: '/.well-known/oauth-protected-resource' });
    assert.equal(rPrm.statusCode, 200);
    assert.equal(JSON.parse(rPrm.body).resource, expectedResource);

    const rAsm = await httpReq(gwAddr.port, { method: 'GET', urlPath: '/.well-known/oauth-authorization-server' });
    assert.equal(rAsm.statusCode, 200);

    // 3. DCR (Gemini's 6 redirect URIs + client_secret_post)
    const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-test';
    const dcrBody = JSON.stringify({
      client_name: 'Google',
      redirect_uris: [
        'https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-test',
        'https://oauth-redirect-test.googleusercontent.com/r/user_bound_custom-mcp-test',
        redirectUri
      ],
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'client_secret_post'
    });
    const rDcr = await httpReq(gwAddr.port, { method: 'POST', urlPath: '/register', headers: { 'Content-Type': 'application/json' }, body: dcrBody });
    assert.equal(rDcr.statusCode, 201);
    const dcr = JSON.parse(rDcr.body);

    // 4. Authorize with 1259-char state + PKCE S256 + RFC 8707 resource -> local owner consent -> 302 code
    const pkce = makePkce();
    const longState = 's'.repeat(1259);
    const authUrl = `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(dcr.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=maple%3Amcp&resource=${encodeURIComponent(expectedResource)}&code_challenge=${encodeURIComponent(pkce.challenge)}&code_challenge_method=S256&state=${encodeURIComponent(longState)}`;
    const rAuth = await httpReq(gwAddr.port, { method: 'GET', urlPath: authUrl });
    assert.equal(rAuth.statusCode, 302);
    assert.equal(consentCount, 1);
    const loc = new URL(rAuth.headers.location);
    assert.equal(loc.searchParams.get('state'), longState, '1259-byte state must round-trip verbatim');
    const authCode = loc.searchParams.get('code');
    assert.ok(authCode);

    // 5. Token exchange (client_secret_post)
    const tokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code: authCode,
      redirect_uri: redirectUri,
      client_id: dcr.client_id,
      client_secret: dcr.client_secret,
      code_verifier: pkce.verifier,
      resource: expectedResource
    }).toString();
    const rTok = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenForm
    });
    assert.equal(rTok.statusCode, 200);
    const tok = JSON.parse(rTok.body);
    assert.ok(tok.access_token && tok.refresh_token);

    // 5b. Claude-style public OAuth client: exact callback + auth method none (no client secret).
    const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';
    const rClaudeDcr = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/register',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude Web',
        redirect_uris: [claudeCallback],
        response_types: ['code'],
        grant_types: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_method: 'none'
      })
    });
    assert.equal(rClaudeDcr.statusCode, 201);
    const claudeClient = JSON.parse(rClaudeDcr.body);
    assert.equal(Object.hasOwn(claudeClient, 'client_secret'), false);

    const claudePkce = makePkce();
    const claudeAuthUrl = `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(claudeClient.client_id)}&redirect_uri=${encodeURIComponent(claudeCallback)}&scope=maple%3Amcp&resource=${encodeURIComponent(expectedResource)}&code_challenge=${encodeURIComponent(claudePkce.challenge)}&code_challenge_method=S256&state=claude-state`;
    const rClaudeAuth = await httpReq(gwAddr.port, { method: 'GET', urlPath: claudeAuthUrl });
    assert.equal(rClaudeAuth.statusCode, 302);
    const claudeCode = new URL(rClaudeAuth.headers.location).searchParams.get('code');
    assert.ok(claudeCode);

    const claudeTokenForm = new URLSearchParams({
      grant_type: 'authorization_code',
      code: claudeCode,
      redirect_uri: claudeCallback,
      client_id: claudeClient.client_id,
      code_verifier: claudePkce.verifier,
      resource: expectedResource
    }).toString();
    const rClaudeToken = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: claudeTokenForm
    });
    assert.equal(rClaudeToken.statusCode, 200);
    const claudeTok = JSON.parse(rClaudeToken.body);
    assert.ok(claudeTok.access_token && claudeTok.refresh_token);
    assert.equal(consentCount, 2);

    // 6. MCP initialize -> GET SSE -> notifications/initialized -> tools/list -> maple_status -> maple_dev_repos -> deferred BLOCKED
    const mcpPost = (msg, sid = null, accessTok = tok.access_token) => httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${accessTok}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
        ...(sid ? { 'Mcp-Session-Id': sid } : {})
      },
      body: JSON.stringify(msg)
    });
    const modernMeta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'Claude Web', version: '1.0.0' },
      'io.modelcontextprotocol/clientCapabilities': {}
    };
    const mcpModernPost = (msg, accessTok = claudeTok.access_token, overrides = {}) => httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${accessTok}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': msg.method,
        ...(typeof msg.params?.name === 'string' ? { 'Mcp-Name': msg.params.name } : {}),
        ...overrides
      },
      body: JSON.stringify(msg)
    });

    const rClaudeInit = await mcpPost({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Claude', version: '1.0.0' } }
    }, null, claudeTok.access_token);
    assert.equal(rClaudeInit.statusCode, 200);
    const sidClaude = rClaudeInit.headers['mcp-session-id'];
    assert.ok(sidClaude);

    const rInit1 = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Gemini', version: '1.0.0' } } });
    assert.equal(rInit1.statusCode, 200);
    const sid1 = rInit1.headers['mcp-session-id'];
    assert.ok(sid1);

    const crossClaudeSession = await mcpPost({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }, sidClaude, tok.access_token);
    assert.equal(crossClaudeSession.statusCode, 403, 'a different OAuth client must not reuse Claude session');
    const crossGeminiSession = await mcpPost({ jsonrpc: '2.0', id: 98, method: 'tools/list', params: {} }, sid1, claudeTok.access_token);
    assert.equal(crossGeminiSession.statusCode, 403, 'a different OAuth client must not reuse Gemini session');

    const rNotif = await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' }, sid1);
    assert.equal(rNotif.statusCode, 202);

    const rList = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sid1);
    assert.equal(rList.statusCode, 200);
    const httpTools = JSON.parse(rList.body).result.tools;
    const httpToolNames = new Set(httpTools.map(tool => tool.name));
    for (const required of ['maple_status', 'maple_dev_repos', 'maple_dev_git', 'maple_dev_search', 'maple_dev_read_file', 'maple_dev_check', 'maple_rank_session', 'maple_repo_status', 'maple_windows_diagnostic', 'maple_media_status', 'maple_playwright_preflight']) {
      assert.ok(httpToolNames.has(required), `HTTP discovery missing supported tool: ${required}`);
    }
    for (const deferred of ['maple_dev_git_commit', 'maple_dev_git_push_review', 'maple_terminal', 'maple_foreground_app_status', 'maple_read_project_file']) {
      assert.ok(!httpToolNames.has(deferred), `HTTP discovery must omit deferred tool: ${deferred}`);
    }
    assert.deepEqual(httpTools.find(tool => tool.name === 'maple_dev_check').inputSchema.properties.operation.enum, ['git_diff_check', 'node_syntax']);

    const rStatus = await mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sid1);
    const statusJson = JSON.parse(JSON.parse(rStatus.body).result.content[0].text);
    assert.equal(statusJson.authenticatedClient.clientId, 'gemini-web');

    const rClaudeStatus = await mcpPost({ jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sidClaude, claudeTok.access_token);
    const claudeStatusJson = JSON.parse(JSON.parse(rClaudeStatus.body).result.content[0].text);
    assert.equal(claudeStatusJson.authenticatedClient.clientId, 'claude-web', 'Claude must reach the Hub with its own Maple identity');

    // 6b. Modern stateless Streamable HTTP (2026-07-28): no initialize or MCP session.
    const sessionsBeforeModern = hub.getSessionCount();
    const modernDiscover = await mcpModernPost({
      jsonrpc: '2.0', id: 59, method: 'server/discover',
      params: { _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {}
      } }
    });
    assert.equal(modernDiscover.statusCode, 200, modernDiscover.body);
    const discoverResult = JSON.parse(modernDiscover.body).result;
    assert.equal(discoverResult.resultType, 'complete');
    assert.ok(discoverResult.supportedVersions.includes('2026-07-28'));
    assert.ok(discoverResult.supportedVersions.includes('2025-11-25'));
    assert.deepEqual(discoverResult.capabilities, { tools: {} });
    assert.match(discoverResult.instructions, /Maple/);
    assert.equal(discoverResult._meta?.['io.modelcontextprotocol/serverInfo'], undefined);
    assert.equal(discoverResult.ttlMs, 0);
    assert.equal(discoverResult.cacheScope, 'private');

    const modernList = await mcpModernPost({ jsonrpc: '2.0', id: 60, method: 'tools/list', params: { _meta: modernMeta } }, claudeTok.access_token, {
      'Mcp-Session-Id': 'ignored-legacy-session',
      'Last-Event-ID': 'ignored-event-id'
    });
    assert.equal(modernList.statusCode, 200, modernList.body);
    const modernListResult = JSON.parse(modernList.body).result;
    assert.equal(modernList.headers['mcp-session-id'], undefined, 'modern requests must not mint or echo protocol sessions');
    assert.equal(hub.getSessionCount(), sessionsBeforeModern, 'modern requests must not allocate legacy Hub sessions');
    // Remote modern transport must expose the same canonical HTTP-safe catalog as legacy HTTP.
    // The canonical authorization contract intentionally hides unapproved write tools by default.
    const modernToolNames = new Set(modernListResult.tools.map(tool => tool.name));
    assert.ok(modernToolNames.has('maple_status'));
    assert.ok(modernToolNames.has('maple_dev_repos'));
    assert.ok(modernToolNames.has('maple_dev_read_file'));
    assert.equal(modernToolNames.has('maple_dev_replace_text'), false);
    assert.equal(modernToolNames.has('maple_dev_create_file'), false);    assert.equal(modernToolNames.has('maple_repo_status'), true);
    assert.equal(modernToolNames.has('maple_windows_diagnostic'), true);
    assert.equal(modernToolNames.has('maple_media_status'), true);
    assert.equal(modernToolNames.has('maple_playwright_preflight'), true);
    assert.equal(modernToolNames.has('maple_foreground_app_status'), false);
    assert.equal(modernToolNames.has('maple_host_command'), false);
    assert.equal(modernToolNames.has('maple_host_read_file'), false);
    assert.equal(modernListResult.resultType, 'complete');
    assert.equal(modernListResult._meta?.['io.modelcontextprotocol/serverInfo'], undefined);
    assert.equal(modernListResult.ttlMs, 0);
    assert.equal(modernListResult.cacheScope, 'private');

    const modernStatus = await mcpModernPost({
      jsonrpc: '2.0', id: 61, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernMeta }
    });
    assert.equal(modernStatus.statusCode, 200, modernStatus.body);
    const modernStatusResult = JSON.parse(modernStatus.body).result;
    const modernStatusJson = JSON.parse(modernStatusResult.content[0].text);
    assert.equal(modernStatusJson.authenticatedClient.clientId, 'claude-web', 'stateless modern calls must retain the OAuth-bound Maple identity');
    assert.equal(modernStatusResult.resultType, 'complete');
    assert.equal(modernStatusResult._meta?.['io.modelcontextprotocol/serverInfo'], undefined);

    const legacyWithOptionalModernHeaders = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeTok.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
        'Mcp-Method': 'tools/list',
        'Mcp-Session-Id': sidClaude
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 76, method: 'tools/list', params: {} })
    });
    assert.equal(legacyWithOptionalModernHeaders.statusCode, 200, legacyWithOptionalModernHeaders.body);
    assert.equal(legacyWithOptionalModernHeaders.headers['mcp-session-id'], sidClaude, 'legacy session remains active when optional modern routing headers are present');

    const modernPing = await mcpModernPost({ jsonrpc: '2.0', id: 74, method: 'ping', params: { _meta: modernMeta } });
    assert.equal(modernPing.statusCode, 404, 'ping is removed from the 2026 protocol revision');
    assert.equal(JSON.parse(modernPing.body).error.code, -32601);

    const missingClientCapabilities = await mcpModernPost({
      jsonrpc: '2.0', id: 75, method: 'tools/list',
      params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }
    });
    assert.equal(missingClientCapabilities.statusCode, 400);
    assert.equal(JSON.parse(missingClientCapabilities.body).error.code, -32020);

    const modernGeminiMeta = {
      ...modernMeta,
      'io.modelcontextprotocol/clientInfo': { name: 'Gemini Web', version: '1.0.0' }
    };
    const modernGeminiStatus = await mcpModernPost({
      jsonrpc: '2.0', id: 70, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernGeminiMeta }
    }, tok.access_token);
    assert.equal(modernGeminiStatus.statusCode, 200, modernGeminiStatus.body);
    const modernGeminiStatusJson = JSON.parse(JSON.parse(modernGeminiStatus.body).result.content[0].text);
    assert.equal(modernGeminiStatusJson.authenticatedClient.clientId, 'gemini-web', 'stateless requests must preserve each OAuth registration identity');

    const encodedModernName = await mcpModernPost({
      jsonrpc: '2.0', id: 66, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernMeta }
    }, claudeTok.access_token, { 'Mcp-Name': '=?base64?bWFwbGVfc3RhdHVz?=' });
    assert.equal(encodedModernName.statusCode, 200, encodedModernName.body);
    const invalidEncodedModernName = await mcpModernPost({
      jsonrpc: '2.0', id: 67, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernMeta }
    }, claudeTok.access_token, { 'Mcp-Name': '=?base64?!!!?=' });
    assert.equal(invalidEncodedModernName.statusCode, 400);
    assert.equal(JSON.parse(invalidEncodedModernName.body).error.code, -32020);

    const badModernMethod = await mcpModernPost({
      jsonrpc: '2.0', id: 62, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernMeta }
    }, claudeTok.access_token, { 'Mcp-Method': 'tools/list' });
    assert.equal(badModernMethod.statusCode, 400);
    assert.equal(JSON.parse(badModernMethod.body).error.code, -32020);

    const missingModernMethod = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeTok.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 71, method: 'tools/list', params: { _meta: modernMeta } })
    });
    assert.equal(missingModernMethod.statusCode, 400);
    assert.equal(JSON.parse(missingModernMethod.body).error.code, -32020);

    const missingModernName = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeTok.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 72, method: 'tools/call', params: { name: 'maple_status', arguments: {}, _meta: modernMeta } })
    });
    assert.equal(missingModernName.statusCode, 400);
    assert.equal(JSON.parse(missingModernName.body).error.code, -32020);

    const badModernName = await mcpModernPost({
      jsonrpc: '2.0', id: 63, method: 'tools/call',
      params: { name: 'maple_status', arguments: {}, _meta: modernMeta }
    }, claudeTok.access_token, { 'Mcp-Name': 'other_tool' });
    assert.equal(badModernName.statusCode, 400);
    assert.equal(JSON.parse(badModernName.body).error.code, -32020);

    const badModernVersion = await mcpModernPost({
      jsonrpc: '2.0', id: 64, method: 'tools/list',
      params: { _meta: { ...modernMeta, 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } }
    });
    assert.equal(badModernVersion.statusCode, 400);
    assert.equal(JSON.parse(badModernVersion.body).error.code, -32020);

    const badModernAccept = await mcpModernPost({
      jsonrpc: '2.0', id: 65, method: 'tools/list', params: { _meta: modernMeta }
    }, claudeTok.access_token, { Accept: 'application/json' });
    assert.equal(badModernAccept.statusCode, 406);

    const missingModernVersion = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeTok.access_token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Method': 'tools/list'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 68, method: 'tools/list', params: { _meta: modernMeta } })
    });
    assert.equal(missingModernVersion.statusCode, 400);
    assert.equal(JSON.parse(missingModernVersion.body).error.code, -32020, 'missing modern protocol header must not fall through to legacy session errors');

    const unsupportedModernVersion = await mcpModernPost({
      jsonrpc: '2.0', id: 69, method: 'tools/list',
      params: { _meta: { ...modernMeta, 'io.modelcontextprotocol/protocolVersion': '2026-08-01' } }
    }, claudeTok.access_token, { 'MCP-Protocol-Version': '2026-08-01' });
    assert.equal(unsupportedModernVersion.statusCode, 400);
    assert.equal(JSON.parse(unsupportedModernVersion.body).error.code, -32022);

    const modernGet = await httpReq(gwAddr.port, {
      method: 'GET', urlPath: '/mcp',
      headers: { Authorization: `Bearer ${claudeTok.access_token}`, Accept: 'text/event-stream', 'MCP-Protocol-Version': '2026-07-28' }
    });
    assert.equal(modernGet.statusCode, 405);
    const modernDelete = await httpReq(gwAddr.port, {
      method: 'DELETE', urlPath: '/mcp',
      headers: { Authorization: `Bearer ${claudeTok.access_token}`, 'MCP-Protocol-Version': '2026-07-28' }
    });
    assert.equal(modernDelete.statusCode, 405);

    const hubModernGet = await httpReq(hubAddr.port, {
      method: 'GET', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeMapleClient.token}`,
        Accept: 'text/event-stream',
        'MCP-Protocol-Version': '2026-07-28'
      }
    });
    assert.equal(hubModernGet.statusCode, 405, 'Hub itself must reject legacy GET streams for modern protocol');
    const hubModernDelete = await httpReq(hubAddr.port, {
      method: 'DELETE', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeMapleClient.token}`,
        'MCP-Protocol-Version': '2026-07-28'
      }
    });
    assert.equal(hubModernDelete.statusCode, 405, 'Hub itself must reject legacy session deletion for modern protocol');

    const hubSessionsBeforeModern = hub.getSessionCount();
    const directHubModern = await httpReq(hubAddr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: {
        Authorization: `Bearer ${claudeMapleClient.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/list',
        'Mcp-Session-Id': 'must-be-ignored',
        'Last-Event-ID': 'must-be-ignored'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 73, method: 'tools/list', params: { _meta: modernMeta } })
    });
    assert.equal(directHubModern.statusCode, 200, directHubModern.body);
    assert.equal(directHubModern.headers['mcp-session-id'], undefined);
    assert.equal(hub.getSessionCount(), hubSessionsBeforeModern, 'Hub must not create sessions for modern stateless requests');

    const geminiCredentialFile = path.join(oauthTokenDir, 'gemini-web.g1.token');
    const temporarilyUnavailableFile = geminiCredentialFile + '.temporarily-unavailable';
    fs.renameSync(geminiCredentialFile, temporarilyUnavailableFile);
    try {
      gateway.syncRevocationState();
      const blockedForMissingCredential = await mcpPost({ jsonrpc: '2.0', id: 31, method: 'tools/list', params: {} }, sid1);
      assert.equal(blockedForMissingCredential.statusCode, 503, 'missing credential file must block forwarding without invalidating a still-active OAuth identity');
      const refreshWhileCredentialMissing = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tok.refresh_token,
        client_id: dcr.client_id,
        client_secret: dcr.client_secret,
        resource: expectedResource
      }).toString();
      const refreshedWhileMissing = await httpReq(gwAddr.port, {
        method: 'POST',
        urlPath: '/oauth/token',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: refreshWhileCredentialMissing
      });
      assert.equal(refreshedWhileMissing.statusCode, 200, 'temporary credential absence must not revoke a still-active OAuth refresh family');
    } finally {
      fs.renameSync(temporarilyUnavailableFile, geminiCredentialFile);
    }
    const restoredCredential = credentialResolver.resolve('gemini-web', 1);
    assert.equal(restoredCredential.ok, true, JSON.stringify(restoredCredential));
    const restoredAccess = oauthStore.validateAccessToken({ rawAccessToken: tok.access_token, expectedResource });
    assert.equal(restoredAccess.ok, true, JSON.stringify(restoredAccess));
    const recoveredAfterCredentialRestore = await mcpPost({ jsonrpc: '2.0', id: 32, method: 'tools/list', params: {} }, sid1);
    assert.equal(recoveredAfterCredentialRestore.statusCode, 200, 'restoring the same-generation protected credential must recover without re-linking or leaking an in-flight session count');
    assert.equal(statusJson.authenticatedClient.httpDevWritesEnabled, false);

    const rRepos = await mcpPost({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: {} } }, sid1);
    assert.equal(JSON.parse(JSON.parse(rRepos.body).result.content[0].text).status, 'OK');
    const rRepoStatus = await mcpPost({ jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: 'maple_repo_status', arguments: {} } }, sid1);
    assert.equal(rRepoStatus.statusCode, 200, rRepoStatus.body);
    assert.notEqual(JSON.parse(JSON.parse(rRepoStatus.body).result.content[0].text).status, 'BLOCKED', JSON.stringify(JSON.parse(JSON.parse(rRepoStatus.body).result.content[0].text)));

    const rWindowsDiagnostic = await mcpPost({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'maple_windows_diagnostic', arguments: { check: 'node_version' } } }, sid1);
    assert.equal(rWindowsDiagnostic.statusCode, 200, rWindowsDiagnostic.body);
    assert.notEqual(JSON.parse(JSON.parse(rWindowsDiagnostic.body).result.content[0].text).status, 'BLOCKED', JSON.stringify(JSON.parse(JSON.parse(rWindowsDiagnostic.body).result.content[0].text)));

    const rMediaStatus = await mcpPost({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'maple_media_status', arguments: {} } }, sid1);
    assert.equal(rMediaStatus.statusCode, 200, rMediaStatus.body);
    assert.notEqual(JSON.parse(JSON.parse(rMediaStatus.body).result.content[0].text).status, 'BLOCKED', JSON.stringify(JSON.parse(JSON.parse(rMediaStatus.body).result.content[0].text)));

    const rPlaywrightPreflight = await mcpPost({ jsonrpc: '2.0', id: 43, method: 'tools/call', params: { name: 'maple_playwright_preflight', arguments: {} } }, sid1);
    assert.equal(rPlaywrightPreflight.statusCode, 200, rPlaywrightPreflight.body);
    assert.notEqual(JSON.parse(JSON.parse(rPlaywrightPreflight.body).result.content[0].text).status, 'BLOCKED', JSON.stringify(JSON.parse(JSON.parse(rPlaywrightPreflight.body).result.content[0].text)));
    // Hidden tools remain blocked even when a remote client crafts direct tools/call requests.
    for (const [name, args] of [
      ['maple_foreground_app_status', {}],
      ['maple_host_command', { action: 'run', program: 'powershell.exe', args: [], cwd: 'C:\\', timeoutMs: 1000 }],
      ['maple_host_read_file', { file: 'C:\\Windows\\win.ini' }]
    ]) {
      const blockedDirectCall = await mcpPost({ jsonrpc: '2.0', id: 44, method: 'tools/call', params: { name, arguments: args } }, sid1);
      const blockedPayload = JSON.parse(JSON.parse(blockedDirectCall.body).result.content[0].text);
      assert.equal(blockedPayload.status, 'BLOCKED', `${name} must remain unavailable over default HTTP`);
      assert.equal(blockedPayload.decisionOutcome, 'TRANSPORT_UNAVAILABLE');
      assert.equal(blockedPayload.reason, 'http_privileged_action_requires_phase2_client_scoping');
    }

    const rCommit = await mcpPost({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'maple_dev_git_commit', arguments: { paths: ['a.js'], message: 'x', expectedBranch: 'b', expectedHead: '0'.repeat(40) } } }, sid1);
    const commitResult = JSON.parse(JSON.parse(rCommit.body).result.content[0].text);
    assert.equal(commitResult.status, 'BLOCKED');
    assert.equal(commitResult.decisionOutcome, 'TRANSPORT_UNAVAILABLE');

    // 7. Gemini-style session churn WITHOUT DELETE /mcp (maxSessions=2 -> 3rd initialize evicts oldest idle session cleanly!)
    const rInit2 = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
    assert.equal(rInit2.statusCode, 200);
    const sid2 = rInit2.headers['mcp-session-id'];

    const rInit3 = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
    assert.equal(rInit3.statusCode, 200, 'idle session eviction must prevent 503 on Gemini session churn');
    const sid3 = rInit3.headers['mcp-session-id'];
    assert.equal(gateway.sessionManager.getSessionCount(), 2);

    // 8. Open live SSE stream on sid3, then revoke gemini-web via separate OS CLI process -> SSE closes & next request is 401!
    let sseClosed = false;
    let resolveConnected;
    let resolveClosed;
    const sseConnected = new Promise(resolve => { resolveConnected = resolve; });
    const sseClosedPromise = new Promise(resolve => { resolveClosed = resolve; });
    const markSseClosed = () => {
      if (!sseClosed) {
        sseClosed = true;
        resolveClosed();
      }
    };
    const awaitWithTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${label}_after_${ms}ms`)), ms);
      t.unref?.();
      promise.then(
        val => { clearTimeout(t); resolve(val); },
        err => { clearTimeout(t); reject(err); }
      );
    });

    const sseReq = http.request({
      hostname: '127.0.0.1',
      port: gwAddr.port,
      path: '/mcp',
      method: 'GET',
      headers: {
        Host: `127.0.0.1:${gwAddr.port}`,
        Authorization: `Bearer ${tok.access_token}`,
        Accept: 'text/event-stream',
        'Mcp-Session-Id': sid3
      }
    }, sseRes => {
      if (sseRes.statusCode !== 200) {
        const errorChunks = [];
        sseRes.on('data', chunk => errorChunks.push(chunk));
        sseRes.on('end', () => assert.fail(`expected SSE 200, got ${sseRes.statusCode}: ${Buffer.concat(errorChunks).toString('utf8')}`));
        return;
      }
      sseRes.once('data', () => resolveConnected());
      sseRes.on('end', markSseClosed);
      sseRes.on('close', markSseClosed);
      sseRes.resume();
    });
    sseReq.on('error', markSseClosed);
    sseReq.end();
    await awaitWithTimeout(sseConnected, 5000, 'sse_stream_connect_timeout');

    const cliRev = spawnSync(process.execPath, [
      hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--oauth-store', oauthStorePath, '--revoke', 'gemini-web'
    ], { env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000 });
    assert.equal(cliRev.status, 0, cliRev.stderr);

    gateway.syncRevocationState();
    await awaitWithTimeout(sseClosedPromise, 5000, 'sse_revocation_close_timeout');
    assert.equal(sseClosed, true, 'revocation must terminate live SSE stream');

    const rAfterRev = await mcpPost({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }, sid2);
    assert.equal(rAfterRev.statusCode, 401, 'revoked Maple client must immediately invalidate OAuth access token');

    // Refresh token must also be rejected after Maple client revocation
    const refForm = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tok.refresh_token,
      client_id: dcr.client_id,
      client_secret: dcr.client_secret,
      resource: expectedResource
    }).toString();
    const rRefAfterRev = await httpReq(gwAddr.port, {
      method: 'POST', urlPath: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: refForm
    });
    assert.equal(rRefAfterRev.statusCode, 400);

    // 9. Audit log verifies OAuth events recorded with ZERO raw secrets/tokens/codes/verifiers
    const auditRaw = fs.readFileSync(path.join(auditDir, 'events.jsonl'), 'utf8');
    for (const secret of [geminiClient.token, dcr.client_secret, authCode, pkce.verifier, tok.access_token, tok.refresh_token]) {
      assert.equal(auditRaw.includes(secret), false, 'audit log must NEVER contain raw secret/token');
    }
    assert.match(auditRaw, /"eventType":"oauth_dcr"/);
    assert.match(auditRaw, /"eventType":"oauth_authorize_approved"/);
    assert.match(auditRaw, /"eventType":"oauth_token_issued"/);
    assert.match(auditRaw, /"eventType":"oauth_session_evicted"/);
  } finally {
    if (gateway) await gateway.close();
    if (hub) await hub.close({ shutdownRuntime: true });
    if (prevAudit === undefined) delete process.env.MAPLE_AUDIT_DIR; else process.env.MAPLE_AUDIT_DIR = prevAudit;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
