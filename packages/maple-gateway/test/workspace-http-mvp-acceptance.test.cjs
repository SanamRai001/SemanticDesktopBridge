'use strict';
// =============================================================================
// Authenticated HTTP MVP acceptance: the same dev task as
// workspace-mvp-acceptance.test.cjs, but through the REAL production Hub/HTTP
// request path (Bearer auth -> MCP session -> runtime.handleMessage -> authz
// engine -> grantStore grants -> runAuthorized -> operations) with CENTRAL
// audit-log verification.
//
// Proves:
//   * Real HTTP authentication (Hub bearer tokens) gates every MCP request;
//     unauthenticated / invalid auth fail closed (401) and a session id alone
//     never establishes authorization.
//   * Requester identity is derived server-side from the authenticated client
//     (credential generation); caller-supplied identity is never used.
//   * A repository grant is minted through the production Control API path
//     (/api/v1/security/grants, owner session + CSRF), and the matching
//     capability-store grants are what authorize HTTP source.edit / tests.run.
//   * HTTP file creation, corrective edit, failing test, and successful rerun
//     all execute REAL operations; rerun reuses the same grant without any new
//     approval (authz decision approvalMode GRANT_REUSE).
//   * Final file contents and the real `git diff` are verified.
//   * Central audit (events.jsonl) records: mint, authz decisions for every
//     operation (incl. GRANT_REUSE reuses and denials), tool outcomes
//     (incl. FAILED test), requester/repository/protected-branch denials, and
//     grant revocation; no secret values are recorded.
//   * Isolation: requester B cannot inherit A's grant; repo mvp2 cannot reuse
//     it; protected branch main is denied; grant revocation denies further use.
//
// Not covered here (see boundaries in the audit report): provider-backed
// internal agent-loop E2E and live client chaining.
// =============================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const http = require('node:http');

// ---- Hermetic environment (must precede src requires) -----------------------
// NOTE: kept under packages/maple-gateway/ (existing test convention) because
// volume-policy excludes `appdata` (os.tmpdir() lives under AppData\Local\Temp).
const HERMETIC_BASE = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-http-mvp-'));
process.env.MAPLE_REPOS_CONFIG = path.join(HERMETIC_BASE, 'repos.json');
process.env.LOCALAPPDATA = path.join(HERMETIC_BASE, 'LocalAppData');
process.env.MAPLE_AUDIT_DIR = path.join(HERMETIC_BASE, 'audit');
// Remove the test-runner child marker so the gateway's spawned `node --test`
// really executes the fixture (production gateway processes do not have it).
const PREV_NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT;
delete process.env.NODE_TEST_CONTEXT;

const repoAPath = path.join(HERMETIC_BASE, 'repoA');
const repoBPath = path.join(HERMETIC_BASE, 'repoB');
const settingsPath = path.join(HERMETIC_BASE, 'settings.json');
fs.writeFileSync(settingsPath, JSON.stringify({ autonomyMode: 'balanced' }));
fs.writeFileSync(process.env.MAPLE_REPOS_CONFIG, JSON.stringify({
  schema: 'maple.dev.repos/0.4',
  repositories: { mvp: { path: repoAPath }, mvp2: { path: repoBPath } },
  discovery: { enabled: false }
}));

const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, shell: false });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function initRepo(repo) {
  fs.mkdirSync(repo, { recursive: true });
  const init = spawnSync('git', ['init', '-b', 'dev'], { cwd: repo, encoding: 'utf8', windowsHide: true, shell: false });
  if (init.status !== 0) {
    git(repo, ['init']);
    git(repo, ['checkout', '-b', 'dev']);
  }
  git(repo, ['config', 'user.email', 'test@maple.local']);
  git(repo, ['config', 'user.name', 'Maple Test']);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: {} }));
  fs.writeFileSync(path.join(repo, 'math.js'),
    'function add(a, b) {\n  return 0;\n}\nmodule.exports = { add };\n');
  fs.writeFileSync(path.join(repo, 'math.test.cjs'),
    [
      "const test = require('node:test');",
      "const assert = require('node:assert/strict');",
      "const { add } = require('./math.js');",
      "test('add sums two numbers', () => {",
      '  assert.equal(add(2, 3), 5);',
      '});',
      ''
    ].join('\n'));
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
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
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function extractCookie(setCookieHeader, name) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const raw of list) if (typeof raw === 'string' && raw.startsWith(`${name}=`)) return raw.slice(name.length + 1).split(';')[0];
  return null;
}

function sha256Hex(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

test('HTTP MVP acceptance: authenticated Hub/broker/Control-API path completes an authorized dev task with central audit (edit, recoverable failure, rerun reuse, diff, isolation, revocation)', async t => {
  let hub = null;
  let controlApi = null;
  let runtime = null;
  const coord = path.join(HERMETIC_BASE, 'coord');
  fs.mkdirSync(coord, { recursive: true });

  try {
    // ---------------------------------------------------------------------
    // 1. Fixture repos (non-protected branch `dev`) with the buggy module and
    //    its test committed BEFORE minting (recipe pinning).
    // ---------------------------------------------------------------------
    initRepo(repoAPath);
    initRepo(repoBPath);

    // ---------------------------------------------------------------------
    // 2. Real production components sharing one token/grant/policy/audit state.
    // ---------------------------------------------------------------------
    const tokenStore = createHubTokenStore({ storePath: path.join(coord, 'hub-clients.json'), coordinationDir: coord });
    const grantStore = createGrantStore({ storePath: path.join(coord, 'grants.json'), coordinationDir: coord });
    const policyStore = createPolicyStore({ storePath: path.join(coord, 'policy-store.json'), coordinationDir: coord });
    const auditLogger = createAuditLogger(); // dir from MAPLE_AUDIT_DIR
    const authzEngine = createAuthzEngine({
      grantStore,
      tokenStore,
      policyStore,
      auditLogger,
      autonomyMode: 'balanced',
      approveDialog: async () => ({ status: 'DENIED' }) // any unexpected prompt denies
    });

    const clientA = tokenStore.provisionClient({ clientId: 'mvp-client-a', name: 'MVP Client A' });
    const clientB = tokenStore.provisionClient({ clientId: 'mvp-client-b', name: 'MVP Client B' });
    assert.ok(clientA.token && clientB.token);

    // Runtime (real gateway, real authz engine, real audit logger).
    runtime = createGatewayRuntime({
      onStderr: () => {},
      settingsPath,
      tokenStore,
      grantStore,
      policyStore,
      httpDevWritesEnabled: true,
      approveDialog: async () => ({ status: 'DENIED' })
    });
    t.after(async () => { try { await runtime.shutdown({ killChild: true }); } catch {} });

    // Real Hub HTTP server.
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0 });
    const addr = await hub.listen();
    t.after(async () => { try { await hub.close({ shutdownRuntime: false }); } catch {} });

    // Real Control API (owner session + CSRF) using real runtime discovery.
    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine,
      auditLogger,
      listDiscoveredRepos: () => runtime.listDiscoveredRepos(),
      findDiscoveredRepos: q => runtime.findDiscoveredRepos(q),
      selectDiscoveredRepo: p => runtime.selectDiscoveredRepo(p),
      httpDevWritesEnabled: true,
      host: '127.0.0.1',
      port: 0,
      sessionTtlMs: 60_000
    });
    const caddr = await controlApi.listen();
    t.after(async () => { try { await controlApi.close(); } catch {} });

    // ---------------------------------------------------------------------
    // 3. Owner login (real bootstrap session) and mint via Control API.
    // ---------------------------------------------------------------------
    const login = await httpReq(caddr.port, {
      method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() }
    });
    assert.equal(login.statusCode, 200, login.body);
    const sid = extractCookie(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf = JSON.parse(login.body).csrfToken;
    const authed = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': csrf };

    const mintRes = await httpReq(caddr.port, {
      method: 'POST', urlPath: '/api/v1/security/grants', headers: authed,
      body: { clientId: 'mvp-client-a', repoId: 'mvp', profile: 'development', ttlMs: 3600000 }
    });
    assert.equal(mintRes.statusCode, 201, mintRes.body);
    const minted = JSON.parse(mintRes.body);
    assert.equal(minted.grants.length, 3, 'one Development approval -> source.edit + tests.run + git.stage capability grants');
    const editGrant = minted.grants.find(g => g.capability === 'source.edit');
    const testGrant = minted.grants.find(g => g.capability === 'tests.run');
    assert.ok(editGrant && testGrant, 'source.edit and tests.run grants minted');
    assert.equal(testGrant.constraints.recipePinned, true);
    assert.ok(testGrant.constraints.recipeCount >= 1, 'tests.run grant pins the discovered test recipe');

    // ---------------------------------------------------------------------
    // 4. Authenticated Hub requests as requester A.
    // ---------------------------------------------------------------------
    const hubCall = async (token, sidx, name, args, id) => {
      const r = await httpReq(addr.port, {
        method: 'POST', urlPath: '/mcp',
        headers: { Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sidx },
        body: { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }
      });
      assert.equal(r.statusCode, 200, `HTTP ${r.statusCode} for ${name}: ${r.body}`);
      const reply = JSON.parse(r.body);
      assert.ok(reply.result, `no result for ${name}: ${r.body}`);
      return JSON.parse(reply.result.content[0].text);
    };
    const initSession = async token => {
      const r = await httpReq(addr.port, {
        method: 'POST', urlPath: '/mcp',
        headers: { Authorization: `Bearer ${token}` },
        body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }
      });
      assert.equal(r.statusCode, 200, r.body);
      const sidx = extractCookie(r.headers['mcp-session-id'], 'Mcp-Session-Id') || r.headers['mcp-session-id'];
      assert.ok(sidx, 'session id must be issued');
      return sidx;
    };

    const sidA = await initSession(clientA.token);

    // 4a. Authorized file creation over HTTP (util.js — new untracked file).
    const utilSource = 'module.exports = { version: 1 };\n';
    const rCreate = await hubCall(clientA.token, sidA, 'maple_dev_create_file', { repo: 'mvp', path: 'util.js', content: utilSource }, 10);
    assert.equal(rCreate.status, 'OK', JSON.stringify(rCreate));
    assert.equal(fs.readFileSync(path.join(repoAPath, 'util.js'), 'utf8'), utilSource, 'file actually written on disk');

    // 4b. Authorized test run -> predictable first failure (buggy math.js).
    const rFail = await hubCall(clientA.token, sidA, 'maple_dev_check', { repo: 'mvp', operation: 'node_test', path: 'math.test.cjs' }, 11);
    assert.equal(rFail.status, 'FAILED', JSON.stringify(rFail));
    assert.equal(rFail.reason, 'check_failed');
    assert.match(rFail.output || '', /AssertionError|fail 1/);

    // 4c. Authorized corrective edit over HTTP.
    const beforeFix = sha256Hex(path.join(repoAPath, 'math.js'));
    const rFix = await hubCall(clientA.token, sidA, 'maple_dev_replace_text', {
      repo: 'mvp', path: 'math.js', expectedSha256: beforeFix,
      oldText: 'return 0;', newText: 'return a + b;'
    }, 12);
    assert.equal(rFix.status, 'OK', JSON.stringify(rFix));
    assert.equal(rFix.execution, 'SCOPED_FILE_EDIT');

    // 4d. Rerun -> pass, reusing the same grant (no new approval).
    const rPass = await hubCall(clientA.token, sidA, 'maple_dev_check', { repo: 'mvp', operation: 'node_test', path: 'math.test.cjs' }, 13);
    assert.equal(rPass.status, 'OK', JSON.stringify(rPass));
    assert.match(rPass.output || '', /\bpass 1\b/);
    assert.equal(fs.readFileSync(path.join(repoAPath, 'math.js'), 'utf8'),
      'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n');

    // ---------------------------------------------------------------------
    // 5. Final file contents and real git diff.
    // ---------------------------------------------------------------------
    const statusOut = git(repoAPath, ['status', '--porcelain']);
    assert.match(statusOut, /M math\.js/);
    assert.match(statusOut, /\?\? util\.js/);
    const diffOut = git(repoAPath, ['diff', '--', 'math.js']);
    assert.match(diffOut, /-.*return 0;/);
    assert.match(diffOut, /\+.*return a \+ b;/);

    // ---------------------------------------------------------------------
    // 6. Isolation / denial / protected branch.
    // ---------------------------------------------------------------------
    // Unauthenticated request must fail closed (401).
    const anon = await httpReq(addr.port, {
      method: 'POST', urlPath: '/mcp',
      body: { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'maple_dev_create_file', arguments: {} } }
    });
    assert.equal(anon.statusCode, 401, 'unauthenticated request must be rejected');
    const badToken = await httpReq(addr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: { Authorization: 'Bearer not-a-real-token' },
      body: { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }
    });
    assert.equal(badToken.statusCode, 401, 'invalid bearer must be rejected');

    // MCP session id WITHOUT Bearer must fail closed (401) and execute nothing.
    const sidOnly = await httpReq(addr.port, {
      method: 'POST', urlPath: '/mcp',
      headers: { 'Mcp-Session-Id': sidA },
      body: { jsonrpc: '2.0', id: 25, method: 'tools/call', params: { name: 'maple_dev_create_file', arguments: { repo: 'mvp', path: 'nope.cjs', content: 'x\n' } } }
    });
    assert.equal(sidOnly.statusCode, 401, 'session id without bearer must be rejected');
    assert.ok(!fs.existsSync(path.join(repoAPath, 'nope.cjs')), 'no tool may execute without authentication');

    // Requester B (valid identity) cannot inherit A's grant.
    const sidB = await initSession(clientB.token);
    const rB = await hubCall(clientB.token, sidB, 'maple_dev_create_file', { repo: 'mvp', path: 'b.cjs', content: 'module.exports = 1;\n' }, 22);
    assert.ok(['BLOCKED', 'DENIED'].includes(rB.status), JSON.stringify(rB));
    assert.match(rB.reason, /approval|decline|consent/);

    // Another repository cannot use A's grant.
    const rRepoB = await hubCall(clientA.token, sidA, 'maple_dev_create_file', { repo: 'mvp2', path: 'x.cjs', content: 'module.exports = 1;\n' }, 23);
    assert.ok(['BLOCKED', 'DENIED'].includes(rRepoB.status), JSON.stringify(rRepoB));
    assert.match(rRepoB.reason, /approval|decline|consent/);

    // Protected branch is denied via the existing policy path.
    git(repoAPath, ['checkout', '-b', 'main']);
    const rProtected = await hubCall(clientA.token, sidA, 'maple_dev_create_file', { repo: 'mvp', path: 'p.cjs', content: 'module.exports = 1;\n' }, 24);
    assert.ok(['BLOCKED', 'DENIED'].includes(rProtected.status), JSON.stringify(rProtected));
    assert.match(rProtected.reason, /protected|branch/);
    git(repoAPath, ['checkout', 'dev']);

    // ---------------------------------------------------------------------
    // 7. Central audit-log verification.
    // ---------------------------------------------------------------------
    const eventsPath = path.join(process.env.MAPLE_AUDIT_DIR, 'events.jsonl');
    assert.ok(fs.existsSync(eventsPath), 'central audit events file must exist');
    const events = fs.readFileSync(eventsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const byType = type => events.filter(e => e.eventType === type);
    const decisions = byType('authz_decision');
    const outcomes = events.filter(e => !e.eventType && typeof e.tool === 'string' && typeof e.status === 'string');

    // Mint (owner Control API path).
    const mintDecisions = decisions.filter(d => d.tool === 'control_grant_create' && d.decision === 'ALLOW');
    assert.ok(mintDecisions.length >= 1, 'control_grant_create ALLOW must be in the audit log');

    // Authorization decisions for A's real operations include GRANT_REUSE.
    const aReuses = decisions.filter(d => d.clientId === 'mvp-client-a' && d.approvalMode === 'GRANT_REUSE' && d.decision === 'ALLOW');
    for (const tool of ['maple_dev_create_file', 'maple_dev_replace_text', 'maple_dev_check']) {
      assert.ok(aReuses.some(d => d.tool === tool), `GRANT_REUSE decision for ${tool}`);
    }

    // Tool outcomes: create OK, check FAILED, replace OK, check OK.
    const outcome = (tool, status) => outcomes.some(e => e.tool === tool && e.status === status && e.clientId === 'mvp-client-a');
    assert.ok(outcome('maple_dev_create_file', 'OK'));
    assert.ok(outcome('maple_dev_check', 'FAILED'));
    assert.ok(outcome('maple_dev_replace_text', 'OK'));
    assert.ok(outcome('maple_dev_check', 'OK'));

    // Denials. B (valid identity) and repo mvp2 denial + protected branch.
    const bDenials = decisions.filter(d => d.clientId === 'mvp-client-b' && d.decision !== 'ALLOW');
    assert.ok(bDenials.length >= 1, 'requester B denial must be in the audit log');
    assert.ok(decisions.some(d => d.clientId === 'mvp-client-a' && d.tool === 'maple_dev_create_file' && d.decision !== 'ALLOW' && /protected|branch/.test(d.reason || '')), 'protected-branch denial must be in the audit log');

    // Repository-isolation denial audit event (requester A on repo mvp2):
    // match requester, tool, target kind/branch and denial outcome only.
    const repoDenial = decisions.find(d =>
      d.clientId === 'mvp-client-a' &&
      d.tool === 'maple_dev_create_file' &&
      d.decision !== 'ALLOW' &&
      /decline|approval|consent/.test(d.reason || '') &&
      d.targetSummary && d.targetSummary.kind === 'repository'
    );
    assert.ok(repoDenial, 'repository-isolation denial must be in the audit log');
    assert.equal(repoDenial.targetSummary.branch, 'dev');

    // No secrets recorded: assert sensitive keys are redacted and no raw secret
    // values appear anywhere in the audit file.
    const rawAudit = fs.readFileSync(eventsPath, 'utf8');
    for (const secretValue of ['super-secret-token', 'correct horse battery staple']) {
      assert.ok(!rawAudit.includes(secretValue), 'secret value must never be recorded');
    }
    // Actual generated credentials must never appear in the audit file (and are
    // never printed by this test).
    const bootstrapToken = controlApi.getBootstrapToken();
    for (const cred of [clientA.token, clientB.token, bootstrapToken]) {
      assert.ok(typeof cred === 'string' && cred.length >= 16, 'credential present for redaction check');
      assert.ok(!rawAudit.includes(cred), 'actual credential value must never be recorded');
    }
    const createEvents = outcomes.filter(e => e.tool === 'maple_dev_create_file');
    assert.ok(createEvents.every(e => (e.args && e.args.content === '<redacted>') || e.args.content === undefined || e.args.content === null),
      'file content must not be recorded raw');

    // ---------------------------------------------------------------------
    // 8. Complete capability-grant revocation (source.edit, tests.run,
    //    git.stage) via the real Control API; verify store state + central
    //    audit, then confirm source.edit / tests.run are denied WITHOUT
    //    executing. git.stage is verified through store state and audit
    //    evidence only (never invoked).
    // ---------------------------------------------------------------------
    const grantIds = minted.grants.map(g => g.grantId);
    assert.equal(grantIds.length, 3, 'mint returned three capability grants');
    for (const grantId of grantIds) {
      const rev = await httpReq(caddr.port, {
        method: 'DELETE', urlPath: `/api/v1/security/grants/${grantId}`, headers: authed
      });
      assert.equal(rev.statusCode, 200, rev.body);
      assert.equal(JSON.parse(rev.body).status, 'REVOKED', rev.body);
    }
    // Re-read the audit file after revocation (the earlier snapshot predates it).
    const eventsAfterRevoke = fs.readFileSync(eventsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const revocationRefs = new Set(
      eventsAfterRevoke.filter(e => e.eventType === 'revocation' && e.grantRef && grantIds.includes(e.grantRef)).map(e => e.grantRef)
    );
    assert.equal(revocationRefs.size, grantIds.length, 'every minted grant revocation must be centrally audited');

    // Grant-store read API: no active grants remain for requester A / repo.
    const listed = grantStore.listGrants({ clientId: 'mvp-client-a' });
    assert.equal(listed.ok, true);
    const activeGrants = (listed.grants || []).filter(g =>
      g.revokedAt === null &&
      g.globalEpoch === listed.globalEpoch &&
      (g.expiresAt === null || Date.now() < Date.parse(g.expiresAt))
    );
    assert.equal(activeGrants.length, 0, 'no active grants may remain for mvp-client-a');

    // source.edit after full revocation: denied, and NOT executed.
    const rAfterEdit = await hubCall(clientA.token, sidA, 'maple_dev_create_file', { repo: 'mvp', path: 'after.cjs', content: 'module.exports = 1;\n' }, 30);
    assert.ok(['BLOCKED', 'DENIED'].includes(rAfterEdit.status), JSON.stringify(rAfterEdit));
    assert.match(rAfterEdit.reason, /approval|decline|consent/);
    assert.ok(!fs.existsSync(path.join(repoAPath, 'after.cjs')), 'denied edit must not execute');

    // tests.run after full revocation: denied, and NOT executed.
    const rAfterTest = await hubCall(clientA.token, sidA, 'maple_dev_check', { repo: 'mvp', operation: 'node_test', path: 'math.test.cjs' }, 31);
    assert.ok(['BLOCKED', 'DENIED'].includes(rAfterTest.status), JSON.stringify(rAfterTest));

    // Now re-read the audit file (the post-revoke denials are written by the
    // requests above) and require the most recent decision for each tool to be
    // a denial.
    const eventsFinal = fs.readFileSync(eventsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const lastDecisionFor = tool => {
      const evts = eventsFinal.filter(e => e.eventType === 'authz_decision' && e.clientId === 'mvp-client-a' && e.tool === tool);
      return evts[evts.length - 1];
    };
    const lastCreateDecision = lastDecisionFor('maple_dev_create_file');
    const lastCheckDecision = lastDecisionFor('maple_dev_check');
    assert.ok(lastCreateDecision && lastCheckDecision, 'post-revoke decisions exist');
    assert.ok(['DENIED', 'BLOCKED'].includes(lastCreateDecision.decision), 'last create decision must be a denial');
    assert.ok(['DENIED', 'BLOCKED'].includes(lastCheckDecision.decision), 'last check decision must be a denial');
  } finally {
    try { if (controlApi) await controlApi.close(); } catch {}
    try { if (hub) await hub.close({ shutdownRuntime: false }); } catch {}
    try { if (runtime) await runtime.shutdown({ killChild: true }); } catch {}
    if (PREV_NODE_TEST_CONTEXT !== undefined) process.env.NODE_TEST_CONTEXT = PREV_NODE_TEST_CONTEXT;
    else delete process.env.NODE_TEST_CONTEXT;
    try { fs.rmSync(HERMETIC_BASE, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); } catch {}
  }
});
