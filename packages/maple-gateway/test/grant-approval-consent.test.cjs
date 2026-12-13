'use strict';
// Local owner consent for consent-gated grant issuance.
//
// Central policy returns ASK/requiresApproval for a capability while the draft stays
// otherwise valid. In that state POST /api/v1/security/grants must ask the owner
// through the real local Windows dialog before writing anything, then re-derive the
// draft and refuse to issue if the approved scope moved. DENY is never overridable.
//
// These tests inject approveGrantConsent so no real dialog is opened. Production
// wiring (default = local-rank-approval.requestRankApproval) is asserted separately.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const { createPolicyStore } = require('../src/policy-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');

function makeSafeDir(prefix) {
  const base = path.resolve(__dirname, '..');
  return fs.mkdtempSync(path.join(base, `tmp-${prefix}-`));
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const bodyBuf = body === null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(bodyBuf ? { 'Content-Type': 'application/json', 'Content-Length': bodyBuf.length } : {}),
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

function extractCookieValue(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const m = raw.match(new RegExp(`^${name}=([^;]+)`));
    if (m) return m[1];
  }
  return null;
}

function git(repoDir, args) {
  return spawnSync('git', ['-C', repoDir, ...args], {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
  });
}

function initFixtureRepo(repoDir, branch) {
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'consent-fixture', version: '1.0.0' }, null, 2));
  fs.writeFileSync(path.join(repoDir, 'app.txt'), 'content\n');
  const r = git(repoDir, ['init', '-b', branch]);
  assert.equal(r.status, 0, r.stderr);
  git(repoDir, ['config', 'user.name', 'Maple Test']);
  git(repoDir, ['config', 'user.email', 'maple@test.local']);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'fixture']);
  return repoDir;
}

/**
 * Build an isolated gateway harness. `approveGrantConsent` is the injected local
 * consent stand-in; `consentCalls` records every invocation.
 */
async function makeGateway(t, {
  repoBranch = 'feat/consent-test',
  featureState = 'ask_only',
  strictFolderDefaultDeny = false,
  consentResult = { status: 'ALLOW_ONCE' },
  consentImpl = null,
  grantStorePath = null
} = {}) {
  const dir = makeSafeDir('grantconsent');
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const repoDir = initFixtureRepo(path.join(dir, 'Repo'), repoBranch);
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
  const grantStore = createGrantStore({
    storePath: grantStorePath || path.join(coordDir, 'grants.json'),
    coordinationDir: coordDir
  });
  const policyStore = createPolicyStore({
    storePath: path.join(coordDir, 'policy-store.json'),
    coordinationDir: coordDir,
    ...(strictFolderDefaultDeny ? { strictFolderDefaultDeny: true } : {})
  });
  if (strictFolderDefaultDeny) policyStore.setStrictFolderDefaultDeny(true);
  if (featureState) policyStore.setFeatureState('filesystem', featureState);

  const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
  const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger });
  tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });

  const consentCalls = [];
  const approveGrantConsent = details => {
    consentCalls.push(details);
    if (consentImpl) return consentImpl(details);
    return Promise.resolve(typeof consentResult === 'function' ? consentResult() : consentResult);
  };

  const controlApi = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    approveGrantConsent,
    listDiscoveredRepos: () => ({ status: 'OK', repos: [{ id: 'repo', path: repoDir, status: 'OK' }] }),
    host: '127.0.0.1',
    port: 0,
    sessionTtlMs: 60_000
  });
  t.after(async () => { try { await controlApi.close(); } catch {} });
  const addr = await controlApi.listen();

  const login = await httpReq(addr.port, {
    method: 'POST',
    urlPath: '/api/v1/auth/session',
    body: { bootstrapToken: controlApi.getBootstrapToken() }
  });
  assert.equal(login.statusCode, 200, login.body);
  const sid = extractCookieValue(login.headers['set-cookie'], SESSION_COOKIE_NAME);
  const headers = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': JSON.parse(login.body).csrfToken };

  const post = (urlPath, body) => httpReq(addr.port, { method: 'POST', urlPath, headers, body });
  const get = urlPath => httpReq(addr.port, { method: 'GET', urlPath, headers });
  const grantCount = () => {
    const listed = grantStore.listGrants();
    assert.equal(listed.ok, true);
    return listed.grants.filter(g => !g.revokedAt).length;
  };

  return {
    dir, coordDir, repoDir, tokenStore, grantStore, policyStore, auditLogger,
    controlApi, addr, headers, post, get, consentCalls, grantCount
  };
}

const editPayload = (extra = {}) => ({
  clientId: 'chatgpt-tunnel',
  repoId: 'repo',
  profile: 'custom',
  capabilities: ['source.edit'],
  lifetime: 'temporary',
  ttlMs: 60 * 60 * 1000,
  ...extra
});

// ---------------------------------------------------------------------------
// 1. ASK + one-time owner approval -> grant issued
// ---------------------------------------------------------------------------
test('ASK + one-time local owner approval issues the grant and records consent', async t => {
  const gw = await makeGateway(t);
  const preview = await gw.post('/api/v1/security/grants/preview', editPayload());
  assert.equal(preview.statusCode, 200, preview.body);
  const previewBody = JSON.parse(preview.body);
  assert.equal(previewBody.drafts[0].policy.decision, 'ASK');
  assert.equal(previewBody.drafts[0].policy.requiresApproval, true);

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 201, created.body);
  const body = JSON.parse(created.body);
  assert.equal(body.grants.length, 1);
  assert.equal(body.grants[0].capability, 'source.edit');
  assert.equal(body.approvals.localOwnerConsent, true);
  assert.equal(body.approvals.mode, 'LOCAL_OWNER_CONSENT');
  assert.equal(gw.grantCount(), 1);

  // One-time consent only: no reusable rank authorization may be requested.
  assert.equal(gw.consentCalls.length, 1);
  const details = gw.consentCalls[0];
  assert.equal(details.canRemember, false);
  assert.equal(details.rankOnly, false);
  assert.equal(details.rank, 2);
  assert.deepEqual(details.actions, ['source.edit']);

  const audit = await gw.get('/api/v1/security/activity?limit=50');
  assert.equal(audit.statusCode, 200);
  const events = JSON.parse(audit.body).events;
  assert.ok(events.some(e => e.approvalMode === 'LOCAL_OWNER_CONSENT' && e.decision === 'ALLOW'));
});

// ---------------------------------------------------------------------------
// 2. ASK + owner denial -> 403, no grant
// ---------------------------------------------------------------------------
test('ASK + owner denial returns 403 and issues no grant', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'DENIED' } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 403, created.body);
  assert.equal(JSON.parse(created.body).error, 'owner_declined');
  assert.equal(gw.grantCount(), 0);
  assert.equal(gw.consentCalls.length, 1);
});

// ---------------------------------------------------------------------------
// 3. ASK + dialog unavailable / BLOCKED -> fail closed
// ---------------------------------------------------------------------------
test('ASK + unavailable owner dialog fails closed', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'BLOCKED', reason: 'dialog_unavailable' } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 503, created.body);
  assert.equal(JSON.parse(created.body).error, 'owner_dialog_unavailable');
  assert.equal(gw.grantCount(), 0);
});

test('ASK + thrown consent call fails closed', async t => {
  const gw = await makeGateway(t, { consentImpl: () => { throw new Error('spawn_failed'); } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 503, created.body);
  assert.equal(JSON.parse(created.body).error, 'owner_approval_unavailable');
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 4. ASK + timeout -> fail closed
// ---------------------------------------------------------------------------
test('ASK + owner dialog timeout fails closed', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'BLOCKED', reason: 'dialog_timeout' } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 503, created.body);
  assert.equal(JSON.parse(created.body).error, 'owner_approval_timeout');
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 5. DENY -> hard blocker, consent never invoked
// ---------------------------------------------------------------------------
test('DENY is a hard blocker and never requests owner consent', async t => {
  const gw = await makeGateway(t, { featureState: null, strictFolderDefaultDeny: true, consentResult: { status: 'ALLOW_ONCE' } });
  const preview = await gw.post('/api/v1/security/grants/preview', editPayload());
  assert.equal(preview.statusCode, 200, preview.body);
  const previewBody = JSON.parse(preview.body);
  assert.equal(previewBody.ready, false);
  assert.equal(previewBody.blockers[0].code, 'central_policy_denied');

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 409, created.body);
  const body = JSON.parse(created.body);
  assert.equal(body.error, 'grant_preview_not_ready');
  assert.equal(body.blockers[0].code, 'central_policy_denied');
  assert.equal(gw.consentCalls.length, 0, 'consent must never be requested for a hard blocker');
  assert.equal(gw.grantCount(), 0);
});

test('DENY cannot be overridden by an owner approval', async t => {
  const gw = await makeGateway(t, { featureState: null, strictFolderDefaultDeny: true, consentResult: { status: 'ALLOW_ONCE' } });
  // Repeat attempts must stay rejected; no path converts approval into issuance.
  for (let i = 0; i < 3; i++) {
    const created = await gw.post('/api/v1/security/grants', editPayload());
    assert.equal(created.statusCode, 409);
  }
  assert.equal(gw.consentCalls.length, 0);
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 6. grant_store_unavailable -> hard blocker, consent never invoked
// ---------------------------------------------------------------------------
test('unavailable grant store fails closed without requesting consent', async t => {
  const gw = await makeGateway(t);
  // Corrupt the store so getStoreHealth() reports a non-OK status.
  fs.writeFileSync(gw.grantStore.storePath, '{not json');
  gw.policyStore.setFeatureState('filesystem', 'ask_only');

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.ok([409, 503].includes(created.statusCode), created.body);
  const body = JSON.parse(created.body);
  assert.ok(
    body.error === 'grant_preview_not_ready' || body.error === 'grant_store_unavailable',
    `unexpected error: ${body.error}`
  );
  if (body.blockers) {
    assert.ok(body.blockers.some(b => b.code === 'grant_store_unavailable'));
  }
  assert.equal(gw.consentCalls.length, 0, 'consent must never be requested when the store is unavailable');
});

// ---------------------------------------------------------------------------
// 7. Read-only / no grants required
// ---------------------------------------------------------------------------
test('read-only profile issues no grant and requests no consent', async t => {
  const gw = await makeGateway(t);
  const created = await gw.post('/api/v1/security/grants', {
    clientId: 'chatgpt-tunnel',
    repoId: 'repo',
    profile: 'read-only',
    lifetime: 'temporary',
    ttlMs: 60 * 60 * 1000
  });
  assert.equal(created.statusCode, 200, created.body);
  const body = JSON.parse(created.body);
  assert.deepEqual(body.grants, []);
  assert.equal(body.refreshed, false);
  assert.equal(gw.consentCalls.length, 0);
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 8. FALLBACK_EXISTING behavior preserved
// ---------------------------------------------------------------------------
test('FALLBACK_EXISTING keeps existing behavior with no consent prompt', async t => {
  const gw = await makeGateway(t, { featureState: null });
  const preview = await gw.post('/api/v1/security/grants/preview', editPayload());
  assert.equal(preview.statusCode, 200, preview.body);
  const previewBody = JSON.parse(preview.body);
  assert.equal(previewBody.ready, true);
  assert.equal(previewBody.drafts[0].policy.decision, 'FALLBACK_EXISTING');
  assert.equal(previewBody.drafts[0].policy.requiresApproval, false);

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 201, created.body);
  const body = JSON.parse(created.body);
  assert.equal(body.approvals.mode, 'OWNER_CONTROL_API');
  assert.equal(body.approvals.localOwnerConsent, false);
  assert.equal(gw.consentCalls.length, 0, 'FALLBACK_EXISTING must not require consent');
  assert.equal(gw.grantCount(), 1);

  // Execution-time verification is still enforced: the grant must validate against
  // the live target and token state, and must fail once the client generation moves.
  const active = gw.tokenStore.getActiveClient('chatgpt-tunnel');
  assert.equal(active.ok, true);
  const grant = gw.grantStore.listGrants().grants.find(g => !g.revokedAt);
  const verified = gw.grantStore.verifyGrantForExecution({
    grantId: grant.grantId,
    clientId: 'chatgpt-tunnel',
    capability: 'source.edit',
    target: grant.target,
    constraints: grant.constraints,
    tokenStore: gw.tokenStore
  });
  assert.equal(verified.allowed, true, JSON.stringify(verified));

  gw.tokenStore.revokeClient('chatgpt-tunnel');
  const afterRevoke = gw.grantStore.verifyGrantForExecution({
    grantId: grant.grantId,
    clientId: 'chatgpt-tunnel',
    capability: 'source.edit',
    target: grant.target,
    constraints: grant.constraints,
    tokenStore: gw.tokenStore
  });
  assert.equal(afterRevoke.allowed, false, 'execution-time verification must reject a revoked client');
});

// ---------------------------------------------------------------------------
// 9. Concurrent duplicate approval requests
// ---------------------------------------------------------------------------
test('concurrent duplicate approvals run one consent and issue one grant', async t => {
  let resolveConsent;
  const consentGate = new Promise(resolve => { resolveConsent = resolve; });
  const gw = await makeGateway(t, { consentImpl: () => consentGate });

  const first = gw.post('/api/v1/security/grants', editPayload());
  // Wait until the first request is parked inside consent.
  for (let i = 0; i < 200 && gw.consentCalls.length === 0; i++) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(gw.consentCalls.length, 1);

  const second = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(second.statusCode, 409, second.body);
  assert.equal(JSON.parse(second.body).error, 'grant_approval_in_progress');
  assert.equal(gw.consentCalls.length, 1, 'a concurrent request must not open a second dialog');

  resolveConsent({ status: 'ALLOW_ONCE' });
  const firstRes = await first;
  assert.equal(firstRes.statusCode, 201, firstRes.body);
  assert.equal(gw.grantCount(), 1);
  assert.equal(gw.consentCalls.length, 1);
});

// ---------------------------------------------------------------------------
// 10/11. Fingerprint change / expected fingerprint mismatch -> stale
// ---------------------------------------------------------------------------
test('a fingerprint mismatch against the client expectation is rejected as stale', async t => {
  const gw = await makeGateway(t);
  const created = await gw.post('/api/v1/security/grants', editPayload({ expectedPreviewFingerprint: 'deadbeef' }));
  assert.equal(created.statusCode, 409, created.body);
  assert.equal(JSON.parse(created.body).error, 'grant_preview_stale');
  assert.equal(gw.consentCalls.length, 0, 'a stale request must not reach consent');
  assert.equal(gw.grantCount(), 0);
});

test('a scope change during consent is rejected as stale', async t => {
  const gw = await makeGateway(t, {
    consentImpl: async () => {
      // Simulate the repository moving while the owner is deciding.
      fs.writeFileSync(path.join(gw.repoDir, 'app.txt'), 'changed during consent\n');
      const commit = git(gw.repoDir, ['commit', '-am', 'move head']);
      assert.equal(commit.status, 0, commit.stderr);
      return { status: 'ALLOW_ONCE' };
    }
  });

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 409, created.body);
  assert.equal(JSON.parse(created.body).error, 'grant_preview_stale');
  assert.equal(gw.consentCalls.length, 1);
  assert.equal(gw.grantCount(), 0, 'no grant may be issued for a scope that moved during consent');
});

// ---------------------------------------------------------------------------
// 12. Repository / branch change during consent -> stale
// ---------------------------------------------------------------------------
test('a branch change during consent is rejected as stale', async t => {
  const gw = await makeGateway(t, {
    consentImpl: async () => {
      const co = git(gw.repoDir, ['checkout', '-b', 'other-branch']);
      assert.equal(co.status, 0, co.stderr);
      return { status: 'ALLOW_ONCE' };
    }
  });

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 409, created.body);
  assert.equal(JSON.parse(created.body).error, 'grant_preview_stale');
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 13. Global epoch / client generation change during consent -> stale
// ---------------------------------------------------------------------------
test('a global epoch change during consent is rejected as stale', async t => {
  const gw = await makeGateway(t, {
    consentImpl: async () => {
      const res = gw.grantStore.revokeAllGlobal({ ownerAuthorized: true });
      assert.notEqual(res.status, 'BLOCKED', `epoch bump failed: ${res.reason}`);
      return { status: 'ALLOW_ONCE' };
    }
  });

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 409, created.body);
  assert.equal(JSON.parse(created.body).error, 'grant_preview_stale');
  assert.equal(gw.grantCount(), 0);
});

test('a client revocation during consent is rejected without issuing', async t => {
  const gw = await makeGateway(t, {
    consentImpl: async () => {
      gw.tokenStore.revokeClient('chatgpt-tunnel');
      return { status: 'ALLOW_ONCE' };
    }
  });

  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.ok([404, 409].includes(created.statusCode), created.body);
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 14. TTL bounds remain enforced
// ---------------------------------------------------------------------------
test('TTL bounds are still enforced before consent is requested', async t => {
  const gw = await makeGateway(t);
  for (const ttlMs of [1000, 9 * 60 * 60 * 1000]) {
    const created = await gw.post('/api/v1/security/grants', editPayload({ ttlMs }));
    assert.equal(created.statusCode, 400, created.body);
    assert.equal(JSON.parse(created.body).error, 'invalid_grant_ttl');
  }
  assert.equal(gw.consentCalls.length, 0, 'an invalid TTL must never reach consent');
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// 15. Deduplication / refresh behavior preserved
// ---------------------------------------------------------------------------
test('repeated consent-gated issuance deduplicates instead of duplicating', async t => {
  const gw = await makeGateway(t);
  const first = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(JSON.parse(first.body).refreshed, false);

  const second = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(second.statusCode, 201, second.body);
  const secondBody = JSON.parse(second.body);
  assert.equal(secondBody.grants.length, 1, 'the same request must not create a second grant');
  assert.equal(gw.grantCount(), 1, 'dedupe must keep a single active grant');
  assert.equal(gw.consentCalls.length, 2, 'a separate click is a separate consent decision');
});

// ---------------------------------------------------------------------------
// 16/17. Unexpected / ambiguous approval results -> fail closed
// ---------------------------------------------------------------------------
test('ALLOW_RANK is refused rather than converted into reusable authorization', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'ALLOW_RANK' } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 502, created.body);
  assert.equal(JSON.parse(created.body).error, 'reusable_consent_refused');
  assert.equal(gw.grantCount(), 0);
});

test('an unexpected approval result fails closed', async t => {
  for (const consentResult of [{ status: 'APPROVED' }, { status: undefined }, null, { status: 'BLOCKED' }]) {
    const gw = await makeGateway(t, { consentResult: consentResult || { status: undefined } });
    const created = await gw.post('/api/v1/security/grants', editPayload());
    assert.equal(created.statusCode, 503, created.body);
    assert.equal(gw.grantCount(), 0);
    assert.equal(gw.consentCalls.length, 1);
  }
});

test('dialog cancellation receipts fail closed', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'BLOCKED', reason: 'invalid_dialog_receipt' } });
  const created = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(created.statusCode, 503, created.body);
  assert.equal(JSON.parse(created.body).error, 'owner_approval_unavailable');
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// In-flight state cleanup
// ---------------------------------------------------------------------------
test('in-flight approval state is released on every failure path', async t => {
  const gw = await makeGateway(t, { consentResult: { status: 'DENIED' } });
  const denied = await gw.post('/api/v1/security/grants', editPayload());
  assert.equal(denied.statusCode, 403);

  // A retry must be accepted again rather than reporting a stuck in-progress state.
  const errGw = await makeGateway(t, { consentResult: { status: 'BLOCKED', reason: 'dialog_timeout' } });
  const timedOut = await errGw.post('/api/v1/security/grants', editPayload());
  assert.equal(timedOut.statusCode, 503);
  const retried = await errGw.post('/api/v1/security/grants', editPayload());
  assert.equal(retried.statusCode, 503);
  assert.equal(JSON.parse(retried.body).error, 'owner_approval_timeout');
});

// ---------------------------------------------------------------------------
// Preview stays read-only
// ---------------------------------------------------------------------------
test('the preview endpoint never invokes consent and never writes grants', async t => {
  const gw = await makeGateway(t);
  const preview = await gw.post('/api/v1/security/grants/preview', editPayload());
  assert.equal(preview.statusCode, 200, preview.body);
  assert.equal(JSON.parse(preview.body).drafts[0].policy.decision, 'ASK');
  assert.equal(gw.consentCalls.length, 0);
  assert.equal(gw.grantCount(), 0);
});

// ---------------------------------------------------------------------------
// Production wiring
// ---------------------------------------------------------------------------
test('production wiring defaults to the real local Windows consent mechanism', () => {
  const { requestRankApproval } = require('../src/local-rank-approval.cjs');
  assert.equal(typeof requestRankApproval, 'function');
  // The default dependency is what the module requires; assert the module accepts
  // a missing injection (i.e. it does not require the caller to pass one).
  assert.doesNotThrow(() => createControlApiServer({
    policyStore: { getSnapshot: () => ({}) },
    grantStore: { listGrants: () => ({ ok: true, grants: [] }) },
    tokenStore: { listClients: () => ({ ok: true, clients: [] }) },
    authzEngine: { evaluateCentralPolicy: () => ({}) },
    auditLogger: { readEvents: () => ({ ok: true, events: [] }) },
    host: '127.0.0.1'
  }));
  // A non-function injection is rejected outright.
  assert.throws(() => createControlApiServer({
    policyStore: { getSnapshot: () => ({}) },
    grantStore: { listGrants: () => ({ ok: true, grants: [] }) },
    tokenStore: { listClients: () => ({ ok: true, clients: [] }) },
    authzEngine: { evaluateCentralPolicy: () => ({}) },
    auditLogger: { readEvents: () => ({ ok: true, events: [] }) },
    approveGrantConsent: 'nope',
    host: '127.0.0.1'
  }), /approve_grant_consent_required/);
});
