'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync, spawn } = require('node:child_process');

const { createPolicyStore } = require('../src/policy-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { resolveProfileCapabilities, PROFILE_DEFINITIONS, CAPABILITY_METADATA } = require('../src/authz-profiles.cjs');
const { OWNER_GRANTABLE_CAPABILITIES } = require('../src/authz-catalog.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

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
  fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
  const pkg = { name: 'authux-fixture', version: '1.0.0', scripts: { test: 'node --test', lint: 'echo lint' } };
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.writeFileSync(path.join(repoDir, 'test', 'hub-phase1.test.cjs'), "'use strict';\nconst { test } = require('node:test');\ntest('ok', () => {});\n");
  let r = git(repoDir, ['init', '-b', branch]);
  assert.equal(r.status, 0, r.stderr);
  git(repoDir, ['config', 'user.name', 'Maple Test']);
  git(repoDir, ['config', 'user.email', 'maple@test.local']);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'fixture']);
  return repoDir;
}

test('Phase 4 User Auth UX: profiles, discovery, preview, dedup, isolation, expiry, revocation, and CLI parity', async t => {
  const dir = makeSafeDir('authux');
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const appDir = initFixtureRepo(path.join(dir, 'MyApp'), 'feat/dev-test');
  const protectedDir = initFixtureRepo(path.join(dir, 'ProtectedApp'), 'main');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let clock = 1_700_000_000_000;

  const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
  const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
  const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives, now: () => clock });
  const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
  const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives, now: () => clock });

  const chatgpt = tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });
  const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });

  const discoveredRepos = () => ({
    status: 'OK',
    repos: [
      { id: 'app', path: appDir, status: 'OK' },
      { id: 'protected', path: protectedDir, status: 'OK' }
    ]
  });

  const controlApi = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    listDiscoveredRepos: discoveredRepos,
    host: '127.0.0.1',
    port: 0,
    sessionTtlMs: 60_000,
    now: () => clock
  });
  t.after(async () => { try { await controlApi.close(); } catch {} });
  const ctlAddr = await controlApi.listen();

  // --- Unit: profile mapping over the shared catalog ---
  {
    assert.equal(PROFILE_DEFINITIONS.development.grantCapabilities.join(','), 'source.edit,tests.run,git.stage');
    assert.equal(Array.isArray(OWNER_GRANTABLE_CAPABILITIES), true);
    assert.equal(Object.isFrozen(OWNER_GRANTABLE_CAPABILITIES), true);
    assert.equal(typeof OWNER_GRANTABLE_CAPABILITIES.add, 'undefined');
    assert.throws(() => OWNER_GRANTABLE_CAPABILITIES.push('command.exec'), TypeError);
    assert.equal(PROFILE_DEFINITIONS['read-only'].grantCapabilities.length, 0);
    assert.ok(PROFILE_DEFINITIONS.custom.grantCapabilities.includes('git.stage'));
    assert.equal(CAPABILITY_METADATA['source.edit'].label.length > 0, true);
    const dev = resolveProfileCapabilities('development');
    assert.equal(dev.ok, true);
    assert.equal(dev.capabilities.join(','), 'source.edit,tests.run,git.stage');
    const custom = resolveProfileCapabilities('custom', ['tests.run']);
    assert.equal(custom.ok, true);
    assert.equal(custom.capabilities.join(','), 'tests.run');
    assert.equal(resolveProfileCapabilities('custom', []).ok, false);
    assert.equal(resolveProfileCapabilities('nope').ok, false);
    assert.equal(resolveProfileCapabilities('custom', ['command.exec']).ok, false);
  }

  // --- Login ---
  const loginRes = await httpReq(ctlAddr.port, {
    method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() }
  });
  assert.equal(loginRes.statusCode, 200);
  const sid = extractCookieValue(loginRes.headers['set-cookie'], SESSION_COOKIE_NAME);
  const loginBody = JSON.parse(loginRes.body);
  const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': loginBody.csrfToken };

  const get = urlPath => httpReq(ctlAddr.port, { method: 'GET', urlPath, headers: authHeaders });
  const post = (urlPath, body) => httpReq(ctlAddr.port, { method: 'POST', urlPath, headers: authHeaders, body });
  const del = urlPath => httpReq(ctlAddr.port, { method: 'DELETE', urlPath, headers: authHeaders });

  // --- 1. Profiles endpoint ---
  {
    const res = await get('/api/v1/security/profiles');
    assert.equal(res.statusCode, 200);
    const data = JSON.parse(res.body);
    assert.equal(data.ok, true);
    const byId = Object.fromEntries(data.profiles.map(p => [p.id, p]));
    assert.equal(byId.development.grantCapabilities.join(','), 'source.edit,tests.run,git.stage');
    assert.equal(byId['read-only'].grantCapabilities.length, 0);
    assert.ok(byId.custom.grantCapabilities.includes('git.stage'));
    assert.ok(data.capabilities['source.edit'].label);
  }

  // --- 2. Repository inspection with bounded discovery ---
  {
    const res = await get(`/api/v1/security/repos?repoId=${encodeURIComponent('app')}`);
    assert.equal(res.statusCode, 200);
    const repo = JSON.parse(res.body).repo;
    assert.equal(repo.branch, 'feat/dev-test');
    assert.equal(repo.protectedBranch, false);
    const rootPkg = repo.packageScripts.find(p => p.cwd === '.');
    assert.ok(rootPkg && rootPkg.availableScripts.includes('test'));
    assert.ok(repo.nodeTests.some(t => t.relPath === 'test/hub-phase1.test.cjs'));
    const bad = await get(`/api/v1/security/repos?repoId=${encodeURIComponent('nope')}`);
    assert.equal(bad.statusCode, 404);
  }

  // --- 3. Preview (no write) for the development profile ---
  let previewBody;
  {
    const appHead = git(appDir, ['rev-parse', 'HEAD']).stdout.trim();
    const previewPayload = {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      profile: 'development',
      ttlMs: 3600000,
      expectedBranch: 'feat/dev-test',
      expectedHead: appHead,
      testOp: 'npm_script',
      script: 'test',
      cwd: '.'
    };
    const grantsBeforePreview = grantStore.listGrants();
    const res = await post('/api/v1/security/grants/preview', previewPayload);
    assert.equal(res.statusCode, 200);
    previewBody = JSON.parse(res.body);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.branch, 'feat/dev-test');
    assert.equal(previewBody.head, appHead);
    assert.equal(previewBody.ready, true);
    assert.deepEqual(previewBody.blockers, []);
    assert.equal(previewBody.grantStore.status, 'OK');
    assert.equal(previewBody.drafts.length, 3);
    const source = previewBody.drafts.find(d => d.capability === 'source.edit');
    const tests = previewBody.drafts.find(d => d.capability === 'tests.run');
    const stage = previewBody.drafts.find(d => d.capability === 'git.stage');
    assert.ok(source && source.constraints === null);
    assert.ok(source.policy && ['ALLOW', 'ASK', 'FALLBACK_EXISTING'].includes(source.policy.decision));
    assert.ok(tests && tests.constraints.recipePinned === true);
    assert.ok(tests.policy && ['ALLOW', 'ASK', 'FALLBACK_EXISTING'].includes(tests.policy.decision));
    assert.deepEqual(tests.constraints.allowedTestOps, ['npm_script']);
    assert.deepEqual(tests.constraints.allowedNpmScripts, ['test']);
    assert.ok(stage && stage.constraints === null);
    // Store must be untouched by preview.
    const grantsNow = await get('/api/v1/security/grants');
    const grantsAfterPreview = grantStore.listGrants();
    assert.equal(JSON.parse(grantsNow.body).grants.length, 0);
    assert.equal(grantsAfterPreview.storeVersion, grantsBeforePreview.storeVersion);
    assert.equal(grantsAfterPreview.globalEpoch, grantsBeforePreview.globalEpoch);
    const staleHeadPreview = await post('/api/v1/security/grants/preview', {
      ...previewPayload,
      expectedHead: 'b'.repeat(40)
    });
    assert.equal(staleHeadPreview.statusCode, 409);
    assert.equal(JSON.parse(staleHeadPreview.body).error, 'grant_preview_stale');
  }

  // --- 3b. Legacy single-capability preview (regression: null-safe profile) ---
  {
    // Legacy payload shape (capability only, no profile) must not crash and must
    // return profile: null while still drafting exactly the requested capability.
    const legacyPreview = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      capability: 'source.edit',
      ttlMs: 3600000
    });
    assert.equal(legacyPreview.statusCode, 200);
    const legacyBody = JSON.parse(legacyPreview.body);
    assert.equal(legacyBody.ok, true);
    assert.equal(legacyBody.profile, null);
    assert.equal(legacyBody.drafts.length, 1);
    assert.equal(legacyBody.drafts[0].capability, 'source.edit');
    assert.equal(legacyBody.drafts[0].constraints, null);

    // Legacy tests.run preview still works and pins the recipe.
    const legacyTestPreview = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      capability: 'tests.run',
      ttlMs: 3600000,
      testOp: 'npm_script',
      script: 'test',
      cwd: '.'
    });
    assert.equal(legacyTestPreview.statusCode, 200);
    const legacyTestBody = JSON.parse(legacyTestPreview.body);
    assert.equal(legacyTestBody.profile, null);
    assert.equal(legacyTestBody.drafts.length, 1);
    assert.equal(legacyTestBody.drafts[0].constraints.recipePinned, true);

    // Legacy preview must NOT create any grant.
    const grantsAfterLegacyPreview = await get('/api/v1/security/grants');
    assert.equal(JSON.parse(grantsAfterLegacyPreview.body).grants.length, 0);

    // Profile-based preview still works (non-null profile) after the fix.
    const profilePreview = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      profile: 'development',
      ttlMs: 3600000,
      testOp: 'npm_script',
      script: 'test',
      cwd: '.'
    });
    assert.equal(profilePreview.statusCode, 200);
    const profileBody = JSON.parse(profilePreview.body);
    assert.equal(profileBody.profile.id, 'development');
    assert.equal(profileBody.drafts.length, 3);
  }

  // --- 4. Invalid test paths rejected with actionable guidance ---
  {
    const badTraversal = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development',
      ttlMs: 3600000, testOp: 'node_test', testPath: '../../../escape'
    });
    assert.equal(badTraversal.statusCode, 400);
    const body = JSON.parse(badTraversal.body);
    assert.equal(body.error, 'invalid_test_path');
    assert.ok(typeof body.guidance === 'string' && body.guidance.length > 0);

    const backslash = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development',
      ttlMs: 3600000, testOp: 'node_test', testPath: 'test\\x.cjs'
    });
    assert.equal(backslash.statusCode, 400);
    assert.equal(JSON.parse(backslash.body).error, 'invalid_test_path');

    const arbitrarySource = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development',
      ttlMs: 3600000, testOp: 'node_test', testPath: 'src/app.cjs'
    });
    assert.equal(arbitrarySource.statusCode, 400);
    assert.equal(JSON.parse(arbitrarySource.body).error, 'invalid_test_path');

    const badScript = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development',
      ttlMs: 3600000, testOp: 'npm_script', script: 'rm', cwd: '.'
    });
    assert.equal(badScript.statusCode, 400);
    assert.equal(JSON.parse(badScript.body).error, 'invalid_npm_script');
  }

  // --- 5. Protected branch preview denied ---
  {
    const res = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'protected', profile: 'development', ttlMs: 3600000
    });
    assert.equal(res.statusCode, 409);
    assert.equal(JSON.parse(res.body).error, 'protected_or_detached_branch');

    const readOnly = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'protected', profile: 'read-only', ttlMs: 3600000
    });
    assert.equal(readOnly.statusCode, 200);
    assert.equal(JSON.parse(readOnly.body).drafts.length, 0);
  }

  // A changed branch/path between preview and approval invalidates the preview.
  {
    const stale = await post('/api/v1/security/grants', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development', ttlMs: 3600000,
      expectedBranch: 'feat/another-branch', expectedCanonicalPath: appDir
    });
    assert.equal(stale.statusCode, 409);
    assert.equal(JSON.parse(stale.body).error, 'grant_preview_stale');

    const advanced = git(appDir, ['commit', '--allow-empty', '-m', 'advance preview HEAD']);
    assert.equal(advanced.status, 0, advanced.stderr);
    const staleHeadFingerprint = await post('/api/v1/security/grants', {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development', ttlMs: 3600000,
      testOp: 'npm_script', script: 'test', cwd: '.',
      expectedBranch: previewBody.branch,
      expectedCanonicalPath: previewBody.canonicalPath,
      expectedPreviewFingerprint: previewBody.previewFingerprint
    });
    assert.equal(staleHeadFingerprint.statusCode, 409);
    assert.equal(JSON.parse(staleHeadFingerprint.body).error, 'grant_preview_stale');
  }

  // A package-script change after preview must invalidate the exact pinned recipe.
  {
    const payload = {
      clientId: 'chatgpt-tunnel', repoId: 'app', profile: 'development', ttlMs: 3600000,
      testOp: 'npm_script', script: 'test', cwd: '.'
    };
    const preview = await post('/api/v1/security/grants/preview', payload);
    assert.equal(preview.statusCode, 200);
    const previewBody = JSON.parse(preview.body);
    assert.match(previewBody.previewFingerprint, /^[a-f0-9]{64}$/);
    const packagePath = path.join(appDir, 'package.json');
    const originalPackage = fs.readFileSync(packagePath, 'utf8');
    try {
      const changed = JSON.parse(originalPackage);
      changed.scripts.test = 'node --test --test-name-pattern=changed-after-preview';
      fs.writeFileSync(packagePath, JSON.stringify(changed, null, 2));
      const staleRecipe = await post('/api/v1/security/grants', {
        ...payload,
        expectedBranch: previewBody.branch,
        expectedCanonicalPath: previewBody.canonicalPath,
        expectedPreviewFingerprint: previewBody.previewFingerprint
      });
      assert.equal(staleRecipe.statusCode, 409);
      assert.equal(JSON.parse(staleRecipe.body).error, 'grant_preview_stale');
      const grants = await get('/api/v1/security/grants');
      assert.equal(JSON.parse(grants.body).grants.length, 0);
    } finally {
      fs.writeFileSync(packagePath, originalPackage);
    }
  }
  // Mixed legacy/profile payloads are rejected rather than silently choosing one.
  {
    const ambiguous = await post('/api/v1/security/grants/preview', {
      clientId: 'chatgpt-tunnel', repoId: 'app', capability: 'source.edit', profile: 'development', ttlMs: 3600000
    });
    assert.equal(ambiguous.statusCode, 400);
    assert.equal(JSON.parse(ambiguous.body).error, 'ambiguous_grant_request');
  }
  // --- 6. Grant creation + dedup + concurrency ---
  let createdGrants;
  {
    const payload = {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      profile: 'development',
      ttlMs: 3600000,
      testOp: 'npm_script',
      script: 'test',
      cwd: '.'
    };
    const first = await post('/api/v1/security/grants', payload);
    assert.equal(first.statusCode, 201);
    const firstBody = JSON.parse(first.body);
    assert.equal(firstBody.grants.length, 3);
    assert.equal(firstBody.refreshed, false);
    createdGrants = firstBody.grants;

    // Parallel identical creates must collapse into the same three grants (concurrency-safe dedup).
    const parallel = await Promise.all(Array.from({ length: 4 }, () => post('/api/v1/security/grants', payload)));
    for (const p of parallel) assert.equal(p.statusCode, 201);

    const listRes = await get('/api/v1/security/grants');
    const list = JSON.parse(listRes.body).grants.filter(g => g.clientId === 'chatgpt-tunnel' && g.target?.canonicalPath === appDir);
    assert.equal(list.filter(g => g.capability === 'source.edit').length, 1);
    assert.equal(list.filter(g => g.capability === 'tests.run').length, 1);
    assert.equal(list.filter(g => g.capability === 'git.stage').length, 1);
  }

  // --- 7. Client isolation (hand grant never matches another client) ---
  {
    const target = { kind: 'repository', canonicalPath: appDir, branch: 'feat/dev-test' };
    const forChat = grantStore.findMatchingGrant({
      clientId: 'chatgpt-tunnel',
      clientGeneration: chatgpt.generation,
      capability: 'source.edit',
      target
    });
    assert.ok(forChat);
    const forGemini = grantStore.findMatchingGrant({
      clientId: 'gemini-web',
      clientGeneration: gemini.generation,
      capability: 'source.edit',
      target
    });
    assert.equal(forGemini, null);
  }

  // --- 8. Expiry and revocation at the grant-store level ---
  {
    const tmpDir = makeSafeDir('authux-expiry');
    const expiryStore = createGrantStore({ storePath: path.join(tmpDir, 'grants.json'), coordinationDir: path.join(tmpDir, 'coord') });
    const added = expiryStore.addGrant({
      clientId: 'chatgpt-tunnel',
      clientGeneration: 1,
      rank: 2,
      capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: appDir, branch: 'feat/dev-test' },
      lifetime: 'temporary',
      ttlMs: 60_000,
      createdBy: 'owner_control_api'
    });
    const target = { kind: 'repository', canonicalPath: appDir, branch: 'feat/dev-test' };
    const expired = expiryStore.findMatchingGrant({
      clientId: 'chatgpt-tunnel',
      clientGeneration: 1,
      capability: 'source.edit',
      target,
      now: Date.parse(added.grant.expiresAt) + 1
    });
    assert.equal(expired, null);
    const revoked = expiryStore.revokeGrant({ grantId: added.grant.grantId, ownerAuthorized: true, reason: 'test_revoke' });
    assert.equal(revoked.status, 'REVOKED');
    assert.equal(expiryStore.findMatchingGrant({ clientId: 'chatgpt-tunnel', clientGeneration: 1, capability: 'source.edit', target }), null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // --- 9. API revocation ---
  {
    const grantId = createdGrants[0].grantId;
    const rev = await del(`/api/v1/security/grants/${grantId}`);
    assert.equal(rev.statusCode, 200);
    assert.equal(JSON.parse(rev.body).status, 'REVOKED');
  }

  // --- 10. CLI parity (same Control API, same decisions) ---
  {
    const runCliAsync = (args, expectZero = true) => {
      const cli = path.resolve(__dirname, '..', 'scripts', 'auth-cli.cjs');
      const cliEnv = { ...process.env, MAPLE_CONTROL_URL: `http://127.0.0.1:${ctlAddr.port}`, MAPLE_CONTROL_BOOTSTRAP_TOKEN: controlApi.getBootstrapToken() };
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: path.resolve(__dirname, '..'), env: cliEnv, windowsHide: true });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', d => { stdout += d; });
        child.stderr.on('data', d => { stderr += d; });
        child.on('close', code => {
          if (expectZero) {
            try { assert.equal(code, 0, `CLI ${args.join(' ')} stderr: ${stderr}`); } catch (err) { reject(err); return; }
          } else {
            try { assert.notEqual(code, 0); } catch (err) { reject(err); return; }
          }
          resolve(stdout);
        });
        child.on('error', reject);
      });
    };

    const statusJson = JSON.parse(await runCliAsync(['status', '--json']));
    assert.equal(statusJson.httpDevWritesEnabled, false);
    assert.ok(Array.isArray(statusJson.grants));

    const profilesJson = JSON.parse(await runCliAsync(['profiles', '--json']));
    assert.equal(profilesJson.profiles.length, 3);

    const inspJson = JSON.parse(await runCliAsync(['inspect', 'app', '--json']));
    assert.ok(inspJson.repo.nodeTests.some(t => t.relPath === 'test/hub-phase1.test.cjs'));

    const previewOut = await runCliAsync(['grant', '--client', 'chatgpt-tunnel', '--repo', 'app', '--profile', 'development', '--preview', '--test-op', 'npm_script', '--script', 'test', '--cwd', '.', '--ttl-hours', '1', '--json']);
    const previewJson = JSON.parse(previewOut);
    assert.equal(previewJson.drafts.length, 3);

    // Missing --confirm must NOT create a grant.
    await runCliAsync(['grant', '--client', 'chatgpt-tunnel', '--repo', 'app', '--profile', 'development', '--test-op', 'npm_script', '--script', 'test', '--cwd', '.', '--ttl-hours', '1'], false);

    const createOut = await runCliAsync(['grant', '--client', 'chatgpt-tunnel', '--repo', 'app', '--profile', 'development', '--test-op', 'npm_script', '--script', 'test', '--cwd', '.', '--ttl-hours', '1', '--confirm', '--json']);
    const createJson = JSON.parse(createOut);
    assert.ok(Array.isArray(createJson.grants));

    const revokeId = createJson.grants[0].grantId;
    const revokeOut = await runCliAsync(['revoke', '--grant', revokeId, '--confirm', '--json']);
    assert.equal(JSON.parse(revokeOut).status, 'REVOKED');
  }

  // Central policy denial is visible in preview and blocks grant issuance.
  {
    policyStore.setFeatureState('filesystem', 'disabled');
    const currentHead = git(appDir, ['rev-parse', 'HEAD']).stdout.trim();
    const payload = {
      clientId: 'chatgpt-tunnel',
      repoId: 'app',
      profile: 'custom',
      capabilities: ['source.edit'],
      ttlMs: 3600000,
      expectedBranch: 'feat/dev-test',
      expectedHead: currentHead
    };
    const deniedPreview = await post('/api/v1/security/grants/preview', payload);
    assert.equal(deniedPreview.statusCode, 200);
    const deniedBody = JSON.parse(deniedPreview.body);
    assert.equal(deniedBody.ready, false);
    assert.ok(deniedBody.blockers.some(b => b.code === 'central_policy_denied' && b.capability === 'source.edit'));
    const deniedCreate = await post('/api/v1/security/grants', {
      ...payload,
      expectedCanonicalPath: appDir,
      expectedPreviewFingerprint: deniedBody.previewFingerprint
    });
    assert.equal(deniedCreate.statusCode, 409);
    assert.equal(JSON.parse(deniedCreate.body).error, 'grant_preview_not_ready');
  }

  await controlApi.close();
});
