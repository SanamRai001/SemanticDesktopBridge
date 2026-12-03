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
  verifyPkceS256
} = require('../src/oauth-validation.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createRemoteOAuthGateway, requestOAuthLinkApproval } = require('../src/remote-oauth-gateway.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createHubTokenStore, verifyOwnerOnlyAcl } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');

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

test('OAuth discovery, DCR validation, Google redirect allowlist, PKCE S256, and account-linking consent dialog', async () => {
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
    const stdin = { on: () => {}, end: text => { capturedPrompt = text; cb(null, 'MAPLE_OAUTH_APPROVE'); } };
    return { stdin };
  };
  const consentRes = await requestOAuthLinkApproval({
    clientName: 'Google',
    oauthClientId: 'moa_1234',
    mapleClientId: 'gemini-web',
    resource: 'https://maple-test.example.com/mcp',
    scope: 'maple:mcp',
    redirectUri: 'https://oauth-redirect.googleusercontent.com/r/test'
  }, { runner: fakeRunner });
  assert.equal(consentRes.status, 'APPROVED');
  assert.match(capturedPrompt, /REMOTE ACCOUNT LINKING REQUEST/);
  assert.match(capturedPrompt, /Mapped Maple identity: gemini-web/);
  assert.match(capturedPrompt, /Tier A read-only/);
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

    const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: false });
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0, maxSessions: 8 });
    const hubAddr = await hub.listen();

    let consentCount = 0;
    gateway = createRemoteOAuthGateway({
      publicUrl,
      hubUrl: hubAddr.url,
      mapleClientId: 'gemini-web',
      mapleInternalToken: geminiClient.token,
      oauthStore,
      tokenStore,
      auditLogger,
      host: '127.0.0.1',
      port: 0,
      maxSessions: 2,
      idleSessionTtlMs: 60_000,
      sweepIntervalMs: 200,
      approveConsent: async req => {
        consentCount += 1;
        assert.equal(req.mapleClientId, 'gemini-web');
        return { status: 'APPROVED' };
      }
    });
    const gwAddr = await gateway.listen();

    // 1. Unauthenticated HEAD/POST /mcp -> 401 + RFC 9728 WWW-Authenticate
    const rHead = await httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp' });
    assert.equal(rHead.statusCode, 401);
    assert.match(String(rHead.headers['www-authenticate'] || ''), /resource_metadata="https:\/\/maple-e2e\.example\.com\/\.well-known\/oauth-protected-resource"/);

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

    const rInit1 = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Gemini', version: '1.0.0' } } });
    assert.equal(rInit1.statusCode, 200);
    const sid1 = rInit1.headers['mcp-session-id'];
    assert.ok(sid1);

    const rNotif = await mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' }, sid1);
    assert.equal(rNotif.statusCode, 202);

    const rList = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sid1);
    assert.equal(rList.statusCode, 200);
    assert.ok(JSON.parse(rList.body).result.tools.length >= 48);

    const rStatus = await mcpPost({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sid1);
    const statusJson = JSON.parse(JSON.parse(rStatus.body).result.content[0].text);
    assert.equal(statusJson.authenticatedClient.clientId, 'gemini-web');
    assert.equal(statusJson.authenticatedClient.httpDevWritesEnabled, false);

    const rRepos = await mcpPost({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: {} } }, sid1);
    assert.equal(JSON.parse(JSON.parse(rRepos.body).result.content[0].text).status, 'OK');

    const rCommit = await mcpPost({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'maple_dev_git_commit', arguments: { paths: ['a.js'], message: 'x', expectedBranch: 'b', expectedHead: '0'.repeat(40) } } }, sid1);
    assert.equal(JSON.parse(JSON.parse(rCommit.body).result.content[0].text).status, 'BLOCKED');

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
      assert.equal(sseRes.statusCode, 200, `expected SSE 200, got ${sseRes.statusCode}`);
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
