'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createHubTokenStore, writeNoOverwriteProtectedTokenFile } = require('../src/hub-tokens.cjs');
const { createOAuthMapleCredentialResolver } = require('../src/oauth-maple-credentials.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(bodyBuf ? { 'Content-Length': bodyBuf.length } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function issueInitialTokens(oauthStore, { oauthClientId, mapleClientId, generation = 1, redirectUri, expectedResource }) {
  const pkce = makePkce();
  const binding = oauthStore.bindClient({ oauthClientId, mapleClientId, mapleClientGeneration: generation });
  assert.equal(binding.ok, true);
  const code = oauthStore.issueAuthorizationCode({
    oauthClientId,
    mapleClientId,
    mapleClientGeneration: generation,
    redirectUri,
    codeChallenge: pkce.challenge,
    resource: expectedResource,
    scope: 'maple:mcp'
  });
  const ex = oauthStore.exchangeAuthorizationCode({
    rawCode: code,
    oauthClientId,
    redirectUri,
    codeVerifier: pkce.verifier,
    expectedResource
  });
  assert.equal(ex.ok, true);
  return ex;
}

test('Phase 2.4.8 A2: Deterministic OAuth concurrency matrix (10 scenarios)', async () => {
  const dir = makeTempDir('maple-248-oauth-');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const publicUrl = 'https://maple-248.example.com';
  const expectedResource = `${publicUrl}/mcp`;
  const redirectUri = 'https://oauth-redirect.googleusercontent.com/r/maple-248';

  let clock = 1_700_000_000_000;
  let hub;
  let gateway;
  let runtime;

  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json'), now: () => clock });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });

    const mapleClient = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const mapleClient2 = tokenStore.provisionClient({ clientId: 'gemini-web-2', name: 'Gemini Web 2' });
    const oauthTokenDir = path.join(coordDir, 'oauth-client-tokens');
    writeNoOverwriteProtectedTokenFile(path.join(oauthTokenDir, 'gemini-web.g1.token'), mapleClient.token);
    writeNoOverwriteProtectedTokenFile(path.join(oauthTokenDir, 'gemini-web-2.g1.token'), mapleClient2.token);
    const credentialResolver = createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory: oauthTokenDir });
    const resolveMapleCredential = (clientId, generation) => credentialResolver.resolve(clientId, generation);
    resolveMapleCredential.listAvailable = credentialResolver.listAvailable;
    runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: false });
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0, maxSessions: 16 });
    const hubAddr = await hub.listen();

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
      maxSessions: 16,
      now: () => clock,
      approveConsent: async () => ({ status: 'APPROVED' })
    });
    const gwAddr = await gateway.listen();

    const c1 = oauthStore.registerClient({
      client_name: 'Google-1',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    }, 'gemini-web');

    const c2 = oauthStore.registerClient({
      client_name: 'Google-2',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    }, 'gemini-web');

    const tok1 = issueInitialTokens(oauthStore, {
      oauthClientId: c1.client_id,
      mapleClientId: 'gemini-web',
      generation: 1,
      redirectUri,
      expectedResource
    });

    const tok2 = issueInitialTokens(oauthStore, {
      oauthClientId: c2.client_id,
      mapleClientId: 'gemini-web-2',
      generation: 1,
      redirectUri,
      expectedResource
    });

    // Scenario 1: Multiple parallel requests using the same valid access token -> all 200
    const parallelSame = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        httpReq(gwAddr.port, {
          method: 'POST',
          urlPath: '/mcp',
          headers: {
            Authorization: `Bearer ${tok1.accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: i + 1,
            method: 'initialize',
            params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'gemini', version: '1' } }
          })
        })
      )
    );
    for (const r of parallelSame) {
      assert.equal(r.statusCode, 200, 'all 5 parallel requests with valid access token must succeed');
      assert.ok(r.headers['mcp-session-id']);
    }

    // Scenario 4 & 5: In-flight / immediate requests using old AT1 while another request rotates RT1 -> AT2, RT2
    const refreshForm = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tok1.refreshToken,
      client_id: c1.client_id,
      client_secret: c1.client_secret,
      resource: expectedResource
    }).toString();

    const [beforeRot, rotResp, concurrentWithRot] = await Promise.all([
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${tok1.accessToken}` } }),
      httpReq(gwAddr.port, {
        method: 'POST',
        urlPath: '/oauth/token',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: refreshForm
      }),
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${tok1.accessToken}` } })
    ]);
    assert.equal(beforeRot.statusCode, 200);
    assert.equal(rotResp.statusCode, 200);
    assert.equal(concurrentWithRot.statusCode, 200, 'old unexpired access token remains valid for in-flight requests during refresh');
    const rot1 = JSON.parse(rotResp.body);
    assert.ok(rot1.access_token && rot1.refresh_token && rot1.refresh_token !== tok1.refreshToken);

    // Request immediately after rotation using BOTH old (unexpired) AT1 and new AT2 -> both 200
    const [afterOldAt, afterNewAt] = await Promise.all([
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${tok1.accessToken}` } }),
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${rot1.access_token}` } })
    ]);
    assert.equal(afterOldAt.statusCode, 200);
    assert.equal(afterNewAt.statusCode, 200);

    // Scenario 10: Concurrent requests across independent OAuth clients (c1 and c2) -> isolated, no cross-talk
    const [c1Head, c2Head] = await Promise.all([
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${rot1.access_token}` } }),
      httpReq(gwAddr.port, { method: 'HEAD', urlPath: '/mcp', headers: { Authorization: `Bearer ${tok2.accessToken}` } })
    ]);
    assert.equal(c1Head.statusCode, 200);
    assert.equal(c2Head.statusCode, 200);

    // Scenario 2 & 3: Two simultaneous refresh attempts using the SAME refresh token (rot1.refresh_token)
    // Strict replay detection: exactly ONE succeeds, the second triggers refresh_token_reuse_detected
    // and revokes the entire c1 family (while c2 remains unaffected!).
    const dupRefreshForm = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rot1.refresh_token,
      client_id: c1.client_id,
      client_secret: c1.client_secret,
      resource: expectedResource
    }).toString();

    const [dupA, dupB] = await Promise.all([
      httpReq(gwAddr.port, {
        method: 'POST',
        urlPath: '/oauth/token',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: dupRefreshForm
      }),
      httpReq(gwAddr.port, {
        method: 'POST',
        urlPath: '/oauth/token',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: dupRefreshForm
      })
    ]);
    const codes = [dupA.statusCode, dupB.statusCode].sort((a, b) => a - b);
    assert.deepEqual(codes, [200, 400], 'simultaneous refresh with same RT must allow 1 and reject replay with 400');

    // Scenario 6: After replay detection, c1 family is revoked, while independent c2 family stays valid!
    const winner = dupA.statusCode === 200 ? JSON.parse(dupA.body) : JSON.parse(dupB.body);
    const c1RevokedCheck = await httpReq(gwAddr.port, {
      method: 'HEAD',
      urlPath: '/mcp',
      headers: { Authorization: `Bearer ${winner.access_token}` }
    });
    assert.equal(c1RevokedCheck.statusCode, 401, 'replayed family access token must be immediately invalidated');

    const c2StillValid = await httpReq(gwAddr.port, {
      method: 'HEAD',
      urlPath: '/mcp',
      headers: { Authorization: `Bearer ${tok2.accessToken}` }
    });
    assert.equal(c2StillValid.statusCode, 200, 'independent OAuth client c2 must not be affected by c1 replay');

    // Scenario 9: Persistence failure during token rotation (injected rename error) -> fail closed, old store intact
    const failStorePath = path.join(coordDir, 'oauth-store-fail.json');
    let failRename = false;
    const failStore = createOAuthStore({
      storePath: failStorePath,
      now: () => clock,
      injectRename: (src, dst) => {
        if (failRename) throw Object.assign(new Error('EACCES_INJECTED'), { code: 'EACCES' });
        fs.renameSync(src, dst);
      }
    });
    const fc = failStore.registerClient({
      client_name: 'FailTest',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post'
    }, 'gemini-web');
    const ftok = issueInitialTokens(failStore, {
      oauthClientId: fc.client_id,
      mapleClientId: 'gemini-web',
      generation: 1,
      redirectUri,
      expectedResource
    });
    failRename = true;
    assert.throws(() => {
      failStore.rotateRefreshToken({
        rawRefreshToken: ftok.refreshToken,
        oauthClientId: fc.client_id,
        expectedResource,
        getActiveMapleClient: () => ({ ok: true, generation: 1 })
      });
    }, /EACCES_INJECTED/);
    failRename = false;
    // Prior committed store remains valid and consistent
    assert.equal(failStore.validateAccessToken({ rawAccessToken: ftok.accessToken, expectedResource }).ok, true);

    // Scenario 7 & 8: Refresh after client revocation and with old client generation
    tokenStore.revokeClient('gemini-web-2');
    const revRefresh = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tok2.refreshToken,
        client_id: c2.client_id,
        client_secret: c2.client_secret,
        resource: expectedResource
      }).toString()
    });
    assert.equal(revRefresh.statusCode, 400, 'refresh after client revocation must fail closed');

    // Reactivate client (generation becomes 3) -> old generation=1 token must remain invalid
    tokenStore.reactivateClient('gemini-web-2');
    const tokGen1 = issueInitialTokens(oauthStore, {
      oauthClientId: c2.client_id,
      mapleClientId: 'gemini-web-2',
      generation: 1,
      redirectUri,
      expectedResource
    });
    const oldGenRefresh = await httpReq(gwAddr.port, {
      method: 'POST',
      urlPath: '/oauth/token',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokGen1.refreshToken,
        client_id: c2.client_id,
        client_secret: c2.client_secret,
        resource: expectedResource
      }).toString()
    });
    assert.equal(oldGenRefresh.statusCode, 400, 'refresh with old client generation must be rejected');

    // Verify rejected Bearer token on /mcp is audit-logged as oauth_token_rejected without leaking raw token
    const auditText = fs.readFileSync(path.join(auditDir, 'events.jsonl'), 'utf8');
    assert.match(auditText, /"eventType":"oauth_token_rejected"/);
    assert.equal(auditText.includes(winner.access_token), false, 'raw access token must never appear in audit log');
  } finally {
    if (gateway) await gateway.close();
    if (hub) await hub.close();
    if (runtime) runtime.shutdown?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
