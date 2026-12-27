'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const catalog = require('../src/authz-catalog.cjs');
const {
  createGrantStore,
  normalizeNativePath,
  sameCanonicalPath,
  isPathWithinRoot
} = require('../src/grant-store.cjs');
const {
  createHubTokenStore,
  verifyOwnerOnlyAcl,
  writeNoOverwriteProtectedTokenFile
} = require('../src/hub-tokens.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createClientOverlayManager } = require('../src/project-selection.cjs');
const { createResolvedExecutionContext } = require('../src/project-routing.cjs');
const { LOCK_RANK, withFileLock } = require('../src/file-lock.cjs');
const discovery = require('../src/discovery.cjs');
const { requestRankApproval } = require('../src/local-rank-approval.cjs');
const { requestExactApproval } = require('../src/ranked-exact-approval.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  // Place under package root (non-AppData, non-Temp) so real NTFS paths satisfy volume-policy denylist.
  const dir = path.join(path.resolve(__dirname, '..'), `${prefix}-${Math.random().toString(16).slice(2, 10)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function initGitRepo(dir, branch = 'feat/m21-test') {
  const git = args => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, shell: false });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(['init', '-b', branch]);
  git(['config', 'user.email', 'test@maple.local']);
  git(['config', 'user.name', 'Maple Test']);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'm21-fixture',
    version: '1.0.0',
    scripts: {
      pretest: 'node -e "process.exit(0)"',
      test: 'node --test test/sample.test.cjs',
      posttest: 'node -e "process.exit(0)"',
      helper: 'node -e "process.exit(0)"'
    }
  }, null, 2));
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test', 'sample.test.cjs'), 'const assert = require("node:assert"); assert.equal(1, 1);\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
}

function listRegisteredToolsFromServer({ terminalEnabled = false } = {}) {
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-m21-list-'));
  const serverPath = path.resolve(__dirname, '..', 'src', 'server.cjs');
  try {
    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'm21-drift', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ];
    const res = spawnSync(process.execPath, [serverPath], {
      cwd: tmpAppData,
      env: {
        ...process.env,
        LOCALAPPDATA: tmpAppData,
        MAPLE_LONG_TASKS: '1',
        MAPLE_DURABLE_JOBS: '1',
        MAPLE_OWNER_TRANSPORT_GRANT: '0',
        MAPLE_FEEDBACK_ENABLED: '1',
        MAPLE_FEEDBACK_READ_ENABLED: '1',
        ...(terminalEnabled ? { MAPLE_TERMINAL_ENABLED: '1' } : { MAPLE_TERMINAL_ENABLED: '0' })
      },
      input: reqs.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, `server.cjs tools/list failed: ${res.stderr}`);
    const msgs = res.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    return msgs.find(m => m.id === 2).result.tools.map(t => t.name).sort();
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
}

test('authz-catalog: drift-detection against live 50-tool and 51-tool registrations + genuine immutability', () => {
  // Catalog exports frozen arrays, NOT mutable Sets
  assert.equal(Array.isArray(catalog.DEFAULT_REGISTERED_TOOL_NAMES), true);
  assert.equal(Object.isFrozen(catalog.DEFAULT_REGISTERED_TOOL_NAMES), true);
  assert.equal(Object.isFrozen(catalog.ALL_CATALOG_TOOL_NAMES), true);
  assert.throws(() => { catalog.DEFAULT_REGISTERED_TOOL_NAMES.push('maple_fake'); }, TypeError);

  const live50 = listRegisteredToolsFromServer({ terminalEnabled: false });
  assert.equal(live50.length, 50, 'default server must register exactly 50 tools');
  assert.deepEqual(live50, [...catalog.DEFAULT_REGISTERED_TOOL_NAMES].sort(), 'every default registered tool must have an exact catalog entry');
  for (const name of live50) {
    assert.equal(catalog.isCatalogedTool(name), true, `missing catalog entry for ${name}`);
  }

  const live51 = listRegisteredToolsFromServer({ terminalEnabled: true });
  assert.equal(live51.length, 51, 'terminal-enabled server must register 51 tools');
  for (const name of live51) {
    assert.equal(catalog.isCatalogedTool(name), true, `missing catalog entry for ${name}`);
  }
});

test('authz-catalog: aliases, mixed actions, malformed args, unknown ops, and Rank 1/2/3 boundaries', () => {
  // All 9 maple_project_* aliases normalize cleanly before classification
  for (const [alias, canonical] of Object.entries(catalog.PROJECT_ALIASES)) {
    assert.equal(catalog.canonicalToolName(alias), canonical);
  }
  const aliasEdit = catalog.normalizeToolCall('maple_project_replace_text', { repo: 'maple', path: 'src/a.cjs' });
  assert.equal(aliasEdit.ok, true);
  assert.equal(aliasEdit.canonicalTool, 'maple_dev_replace_text');
  assert.equal(aliasEdit.riskRank, catalog.RISK_RANK.CONTROLLED);
  assert.equal(aliasEdit.reusableGrantAllowed, true);

  // Critical boundaries: arbitrary host commands, custom scripts, desktop invoke, terminal, signed-in browser DOM writes
  const rank3Cases = [
    ['maple_host_command', { action: 'run', program: 'cmd.exe' }],
    ['maple_host_job', { action: 'start', program: 'node.exe' }],
    ['maple_host_job', { action: 'recover', jobRef: 'a'.repeat(64) }],
    ['maple_host_job', { action: 'start_dev', check: { operation: 'npm_script', script: 'custom-unallowlisted' } }],
    ['maple_dev_check', { operation: 'npm_script', script: 'custom-unallowlisted' }],
    ['maple_managed_process', { action: 'start', program: 'node.exe' }],
    ['maple_desktop', { action: 'invoke', elementRef: 'a'.repeat(32) }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'dom_fill', tabRef: 'a'.repeat(32), selector: '#name', value: 'Maple' } }],
    ['maple_demo_workflow', { workflow: 'preview_health', after: 'shutdown_pc' }],
    ['maple_terminal', { action: 'open' }]
  ];
  for (const [tool, args] of rank3Cases) {
    const r = catalog.normalizeToolCall(tool, args);
    assert.equal(r.ok, true, `expected valid classification for ${tool}`);
    assert.equal(r.riskRank, catalog.RISK_RANK.CRITICAL, `${tool} ${JSON.stringify(args)} must be Rank 3`);
    assert.equal(r.reusableGrantAllowed, false, `Rank 3 ${tool} must NEVER be reusable`);
    assert.equal(r.sensitiveAuditRequired, true);
  }

  // Opt-in Rank 2 guarded Git commit & non-force review push (non-protected branches only)
  for (const [tool, args] of [
    ['maple_dev_git_commit', { paths: ['a.js'], message: 'msg' }],
    ['maple_project_git_push_review', { reviewBranch: 'review/x' }]
  ]) {
    const r = catalog.normalizeToolCall(tool, args);
    assert.equal(r.ok, true, `expected valid classification for ${tool}`);
    assert.equal(r.riskRank, catalog.RISK_RANK.CONTROLLED, `${tool} must be opt-in Rank 2`);
    assert.equal(r.reusableGrantAllowed, true);
    assert.equal(r.sensitiveAuditRequired, true);
  }

  // Desktop Commander submit is a bounded read-only sidecar operation, not shell execution.
  const dcRead = catalog.normalizeToolCall('maple_dc_submit', {
    operation: 'read', path: 'C:\\Maple\\third-party\\local-desktop-commander\\local-dc-home\\README.md'
  });
  assert.equal(dcRead.ok, true);
  assert.equal(dcRead.capability, 'dc.read_submit');
  assert.equal(dcRead.riskRank, catalog.RISK_RANK.CONTROLLED);
  assert.equal(dcRead.reusableGrantAllowed, false);
  assert.equal(dcRead.consentPolicy.owner, 'central');
  assert.equal(catalog.normalizeToolCall('maple_dc_submit', { operation: 'shell' }).ok, false);

  // Existing-browser operations are controlled because the paired resource
  // broker is restricted to one approved origin list and Maple-created tabs.
  const pairedBrowserCases = [
    ['maple_browser', { action: 'existing_begin', existingOrigins: ['https://example.com'] }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tabs' } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_select', tabRef: 'a'.repeat(32) } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_open', url: 'https://example.com' } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_close', tabRef: 'a'.repeat(32) } }]
  ];
  for (const [tool, args] of pairedBrowserCases) {
    const r = catalog.normalizeToolCall(tool, args);
    assert.equal(r.ok, true, `expected valid paired-browser classification for ${JSON.stringify(args)}`);
    assert.equal(r.riskRank, catalog.RISK_RANK.CONTROLLED);
    assert.equal(r.reusableGrantAllowed, true);
    assert.equal(r.consentPolicy.owner, 'resource');
    assert.equal(r.consentPolicy.mode, 'resource_approval');
  }

  // Bounded Rank 2 test recipes vs Rank 1 checks
  const boundedNpm = catalog.normalizeToolCall('maple_dev_check', { operation: 'npm_script', script: 'test', cwd: '.' });
  assert.equal(boundedNpm.ok, true);
  assert.equal(boundedNpm.capability, 'tests.run');
  assert.equal(boundedNpm.riskRank, catalog.RISK_RANK.CONTROLLED);
  assert.equal(boundedNpm.reusableGrantAllowed, true);

  const syntaxCheck = catalog.normalizeToolCall('maple_dev_check', { operation: 'node_syntax', path: 'a.cjs' });
  assert.equal(syntaxCheck.ok, true);
  assert.equal(syntaxCheck.riskRank, catalog.RISK_RANK.LOW);

  // Unknown tools, unknown actions, malformed arguments fail closed
  assert.equal(catalog.normalizeToolCall('maple_nonexistent', {}).ok, false);
  assert.equal(catalog.normalizeToolCall('maple_host_command', { action: 'eval' }).ok, false);
  assert.equal(catalog.normalizeToolCall('maple_host_job', { action: 'launch' }).ok, false);
  assert.equal(catalog.normalizeToolCall('maple_dev_check', { operation: 'shell' }).ok, false);
  assert.equal(catalog.normalizeToolCall('maple_dev_replace_text', 'not-an-object').ok, false);
  assert.equal(catalog.normalizeToolCall('maple_dev_replace_text', []).ok, false);
  assert.equal(catalog.normalizeToolCall('maple_browser', { action: 'existing_step', existingStep: { op: 'unknown' } }).ok, false);
});

test('authz-catalog: full package.json scripts-object recipe hashing invalidates on any script, lifecycle, or test-file change', () => {
  const dir = makeSafeDir('test-m21-recipe');
  try {
    initGitRepo(dir, 'feat/recipe');
    const pkgPath = path.join(dir, 'package.json');
    const testFile = path.join(dir, 'test', 'sample.test.cjs');

    const base = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/recipe',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.equal(base.sandboxed, false);
    assert.match(base.securityNote, /NOT a sandbox/i);
    assert.equal(base.scriptCount, 4);

    // Deterministic repeat produces identical hash
    const repeat = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/recipe',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.equal(repeat.recipeHash, base.recipeHash);

    // Changing branch invalidates hash
    const diffBranch = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/other',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.notEqual(diffBranch.recipeHash, base.recipeHash);

    // Changing pretest lifecycle hook invalidates hash
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    pkg.scripts.pretest = 'node -e "console.log(1)"';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const afterPretest = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/recipe',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.notEqual(afterPretest.recipeHash, base.recipeHash);

    // Changing ANOTHER script in package.json (e.g., helper) ALSO invalidates hash (full scripts object hashed!)
    pkg.scripts.helper = 'node -e "console.log(2)"';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const afterHelper = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/recipe',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.notEqual(afterHelper.recipeHash, afterPretest.recipeHash);

    // Changing test file bytes invalidates hash
    fs.writeFileSync(testFile, 'const assert = require("node:assert"); assert.equal(2, 2);\n');
    const afterTestEdit = catalog.computeTestRecipeHash({
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: dir,
      repoPath: dir,
      branch: 'feat/recipe',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    });
    assert.notEqual(afterTestEdit.recipeHash, afterHelper.recipeHash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Windows path identity and containment helpers reject UNC, sibling prefixes, and case mismatches properly', () => {
  assert.throws(() => normalizeNativePath('\\\\server\\share\\repo'), /network_or_unc_path_blocked/);
  if (process.platform === 'win32') {
    assert.equal(sameCanonicalPath('E:\\Projects\\Repo', 'e:/projects/repo\\'), true);
    assert.equal(isPathWithinRoot('E:\\Projects\\Repo\\src\\a.js', 'e:\\projects\\repo'), true);
    assert.equal(isPathWithinRoot('E:\\Projects\\Repo2\\src\\a.js', 'E:\\Projects\\Repo'), false, 'sibling prefix must NOT match');
    assert.equal(isPathWithinRoot('D:\\Projects\\Repo\\src\\a.js', 'E:\\Projects\\Repo'), false, 'different drive must NOT match');
  }
});

test('hub-tokens: legacy generation=1 default, revoke/reactivate generation increments, and failure-safe rotation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-m21-tok-'));
  const storePath = path.join(dir, 'hub-clients.json');

  try {
    // 1. Legacy hub-clients.json record WITHOUT generation field loads cleanly as generation 1 (no live-file mutation)
    const legacyToken = 'maple_hub_' + 'a'.repeat(64);
    const legacyHash = require('node:crypto').createHash('sha256').update(legacyToken).digest('hex');
    const legacyRaw = JSON.stringify({
      schema: 'maple.hub-clients/1',
      updatedAt: new Date().toISOString(),
      clients: [{ clientId: 'legacy-ai', name: 'Legacy AI', tokenHash: legacyHash, createdAt: new Date().toISOString(), revokedAt: null }]
    });
    fs.writeFileSync(storePath, legacyRaw, 'utf8');

    const store = createHubTokenStore({ storePath });
    const legacyAuth = store.authenticateClient(`Bearer ${legacyToken}`);
    assert.equal(legacyAuth.ok, true);
    assert.equal(legacyAuth.generation, 1);
    assert.equal(fs.readFileSync(storePath, 'utf8'), legacyRaw, 'legacy file must not be mutated on read');

    // 2. Provision -> Revoke (gen 2) -> Reactivate (gen 3, fresh token)
    const c = store.provisionClient({ clientId: 'claude', name: 'Claude' });
    assert.equal(c.generation, 1);
    assert.equal(store.getActiveClient('claude').generation, 1);

    const rev = store.revokeClient('claude');
    assert.equal(rev.status, 'REVOKED');
    assert.equal(rev.generation, 2);
    assert.equal(store.authenticateClient(`Bearer ${c.token}`).ok, false);
    assert.equal(store.getActiveClient('claude').ok, false);

    const react = store.reactivateClient('claude');
    assert.equal(react.status, 'REACTIVATED');
    assert.equal(react.generation, 3);
    assert.notEqual(react.token, c.token);
    assert.equal(store.authenticateClient(`Bearer ${c.token}`).ok, false, 'pre-revocation token must remain rejected');
    assert.equal(store.authenticateClient(`Bearer ${react.token}`).generation, 3);

    // 3. Failure-safe rotation preserves prior valid store if atomic rename fails
    const beforeFail = fs.readFileSync(storePath, 'utf8');
    const failingStore = createHubTokenStore({
      storePath,
      injectRename: () => { throw new Error('simulated_rename_failure'); }
    });
    assert.throws(() => failingStore.provisionClient({ clientId: 'claude', replace: true }), /simulated_rename_failure/);
    assert.equal(fs.readFileSync(storePath, 'utf8'), beforeFail, 'prior valid token store must be preserved on write failure');
    assert.equal(store.authenticateClient(`Bearer ${react.token}`).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('grant-store: globalEpoch binding, Rank 3 rejection, Windows ACLs, failed-write preservation, and corruption/symlink fail-closed', () => {
  const dir = makeSafeDir('test-m21-store');
  const storePath = path.join(dir, 'grants.json');
  const repoDir = path.join(dir, 'RepoA');
  fs.mkdirSync(repoDir, { recursive: true });

  try {
    initGitRepo(repoDir, 'feat/g1');
    const store = createGrantStore({ storePath });

    // Rank 3 grant creation must be rejected
    assert.throws(() => store.addGrant({
      clientId: 'claude', clientGeneration: 1, rank: 3, capability: 'git.commit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' }
    }), /rank3_never_reusable/);

    // Valid Rank 2 grant
    const added = store.addGrant({
      clientId: 'claude', clientGeneration: 1, rank: 2, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' },
      lifetime: 'temporary', ttlMs: 60000
    });
    assert.equal(added.storeVersion, 1);
    assert.equal(added.globalEpoch, 1);
    assert.equal(added.grant.globalEpoch, 1);

    // Verify Windows NTFS owner-only ACL on grants.json
    const acl = verifyOwnerOnlyAcl(storePath);
    assert.equal(acl.ok, true, `grants.json ACL check failed: ${JSON.stringify(acl)}`);

    // Match succeeds on exact epoch + clientGeneration
    const matched = store.findMatchingGrant({
      clientId: 'claude', clientGeneration: 1, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' }
    });
    assert.equal(matched?.grantId, added.grant.grantId);

    // Failed atomic write preserves last valid grants.json and leaves no leftover .tmp files
    const snapshotBeforeFail = fs.readFileSync(storePath, 'utf8');
    const failingStore = createGrantStore({
      storePath,
      injectRename: () => { throw new Error('simulated_disk_full'); }
    });
    assert.throws(() => failingStore.addGrant({
      clientId: 'gemini', clientGeneration: 1, rank: 2, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' }
    }), /simulated_disk_full/);
    assert.equal(fs.readFileSync(storePath, 'utf8'), snapshotBeforeFail);
    assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0, 'temp file must be cleaned up on write failure');

    // Global revocation requires ownerAuthorized:true; bumps globalEpoch and invalidates older grants
    assert.equal(store.revokeAllGlobal({ ownerAuthorized: false }).status, 'BLOCKED');
    const revGlobal = store.revokeAllGlobal({ ownerAuthorized: true });
    assert.equal(revGlobal.status, 'REVOKED');
    assert.equal(revGlobal.globalEpoch, 2);

    // Even if an old unrevoked epoch-1 grant OR a Rank 3 grant is manually injected on disk, matching rejects BOTH!
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    raw.grants.push({ ...added.grant, grantId: 'grt_' + '1'.repeat(32), revokedAt: null, globalEpoch: 1 });
    raw.grants.push({ ...added.grant, grantId: 'grt_' + '2'.repeat(32), revokedAt: null, globalEpoch: 2, rank: 3 });
    fs.writeFileSync(storePath, JSON.stringify(raw, null, 2));
    assert.equal(store.findMatchingGrant({
      clientId: 'claude', clientGeneration: 1, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' }
    }), null, 'old-epoch and Rank 3 injected grants must never match');

    // Corrupted JSON fails closed without overwriting file
    const corruptRaw = '{ broken json';
    fs.writeFileSync(storePath, corruptRaw);
    assert.equal(store.getStoreHealth().status, 'CORRUPTED_FAIL_CLOSED');
    assert.equal(store.findMatchingGrant({
      clientId: 'claude', clientGeneration: 1, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/g1' }
    }), null);
    assert.equal(fs.readFileSync(storePath, 'utf8'), corruptRaw, 'corrupted store must be preserved for owner inspection');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('grant-store: lock ownership, competing stale-lock recovery, and multi-process concurrent mutations', async () => {
  const dir = makeSafeDir('test-m21-lock');
  const storePath = path.join(dir, 'grants.json');
  const repoDir = path.join(dir, 'RepoL');
  fs.mkdirSync(repoDir, { recursive: true });

  try {
    initGitRepo(repoDir, 'feat/lock');

    // 1. Live-PID lock must NEVER be stolen even if timestamp is old
    const storeShort = createGrantStore({ storePath, lockTimeoutMs: 120, staleLockMs: 10 });
    fs.writeFileSync(storeShort.lockPath, JSON.stringify({ lockToken: 'live-owner-token', pid: process.pid, createdAt: Date.now() - 60000 }));
    assert.throws(() => storeShort.addGrant({
      clientId: 'claude', clientGeneration: 1, rank: 2, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/lock' }
    }), /grant_store_lock_timeout/);
    assert.equal(storeShort.readLockInfo(storeShort.lockPath)?.lockToken, 'live-owner-token', 'live lock must remain untouched');
    fs.unlinkSync(storeShort.lockPath);

    // 2. Dead-PID stale lock IS safely recovered via serialized recoverLockPath
    const storeStale = createGrantStore({
      storePath,
      lockTimeoutMs: 1000,
      staleLockMs: 10,
      isPidDeadFn: pid => pid === 999999
    });
    fs.writeFileSync(storeStale.lockPath, JSON.stringify({ lockToken: 'dead-token', pid: 999999, createdAt: Date.now() - 60000 }));
    const recovered = storeStale.addGrant({
      clientId: 'claude', clientGeneration: 1, rank: 2, capability: 'source.edit',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/lock' }
    });
    assert.equal(recovered.storeVersion, 1);
    assert.equal(fs.existsSync(storeStale.lockPath), false, 'primary lock must be released');
    assert.equal(fs.existsSync(storeStale.recoverLockPath), false, 'recovery lock must be released');

    // 3. Multi-process concurrent addGrant + revokeClientGrants race
    const grantStoreModule = path.resolve(__dirname, '..', 'src', 'grant-store.cjs').replaceAll('\\', '/');
    const workerScript = `
      const { createGrantStore } = require(${JSON.stringify(grantStoreModule)});
      const s = createGrantStore({ storePath: process.env.S, lockTimeoutMs: 5000 });
      if (process.env.OP === 'add') {
        s.addGrant({
          clientId: process.env.CID, clientGeneration: 1, rank: 2, capability: 'source.edit',
          target: { kind: 'repository', canonicalPath: process.env.REPO, branch: 'feat/lock' }
        });
      } else {
        s.revokeClientGrants(process.env.CID);
      }
    `;
    const runWorker = (op, cid) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', workerScript], {
        env: { ...process.env, S: storePath, REPO: repoDir, OP: op, CID: cid },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let err = '';
      child.stderr.on('data', d => { err += d.toString(); });
      child.on('close', code => code === 0 ? resolve() : reject(new Error(`worker ${op}/${cid} failed (${code}): ${err}`)));
    });

    await Promise.all([
      runWorker('add', 'client-1'),
      runWorker('add', 'client-2'),
      runWorker('add', 'client-3'),
      runWorker('revoke', 'claude'),
      runWorker('add', 'client-4')
    ]);

    const final = storeStale.listGrants();
    assert.equal(final.ok, true);
    assert.equal(final.storeVersion, 6, '1 initial + 5 concurrent mutations must all serialize cleanly');
    assert.equal(final.grants.filter(g => g.clientId === 'claude' && g.revokedAt === null).length, 0);
    assert.equal(final.grants.filter(g => g.clientId.startsWith('client-')).length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('grant-store: verifyGrantForExecution revalidates generation, epoch, branch, recipeHash, and Windows NTFS junction', () => {
  const dir = makeSafeDir('test-m21-exec');
  const repoDir = path.join(dir, 'RepoExec');
  const junctionDir = path.join(dir, 'RepoExecJunction');
  const tokenStorePath = path.join(dir, 'hub-clients.json');
  const grantStorePath = path.join(dir, 'grants.json');
  fs.mkdirSync(repoDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoDir, 'feat/exec');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath });
    const grantStore = createGrantStore({ storePath: grantStorePath });

    const claude = tokenStore.provisionClient({ clientId: 'claude', name: 'Claude' });
    const pkgPath = path.join(repoDir, 'package.json');
    const testFile = path.join(repoDir, 'test', 'sample.test.cjs');
    const recipeInput = {
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: repoDir,
      repoPath: repoDir,
      branch: 'feat/exec',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    };
    const recipe = catalog.computeTestRecipeHash(recipeInput);

    const added = grantStore.addGrant({
      clientId: 'claude',
      clientGeneration: claude.generation,
      rank: 2,
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      constraints: { recipeHash: recipe.recipeHash, allowedTestOps: ['node_test'] },
      lifetime: 'temporary',
      ttlMs: 120000
    });

    // 1. Valid execution-time verification passes
    const okRes = grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'claude',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      tokenStore,
      driveProbe: mockDrives,
      recipeInput
    });
    assert.equal(okRes.allowed, true, `expected allowed: ${JSON.stringify(okRes)}`);

    // 2. Real Windows NTFS junction pointing to valid repo MUST be rejected
    if (process.platform === 'win32') {
      fs.symlinkSync(repoDir, junctionDir, 'junction');
      const juncRes = grantStore.verifyGrantForExecution({
        grantId: added.grant.grantId,
        clientId: 'claude',
        capability: 'tests.run',
        target: { kind: 'repository', canonicalPath: junctionDir, branch: 'feat/exec' },
        tokenStore,
        driveProbe: mockDrives,
        recipeInput
      });
      assert.equal(juncRes.allowed, false, 'NTFS junction target must be rejected at execution time');
    }

    // 3. Mutating package.json scripts invalidates execution immediately (recipe_changed)
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const origPretest = pkg.scripts.pretest;
    pkg.scripts.pretest = 'node -e "console.log(999)"';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const recipeDrift = grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'claude',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      tokenStore,
      driveProbe: mockDrives,
      recipeInput
    });
    assert.equal(recipeDrift.allowed, false);
    assert.equal(recipeDrift.reason, 'recipe_changed');
    // Restore package.json
    pkg.scripts.pretest = origPretest;
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

    // 4. Branch switch invalidates execution immediately (repository_branch_mismatch)
    const co = spawnSync('git', ['checkout', '-b', 'feat/other'], { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });
    assert.equal(co.status, 0, co.stderr);
    const branchDrift = grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'claude',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      tokenStore,
      driveProbe: mockDrives,
      recipeInput
    });
    assert.equal(branchDrift.allowed, false);
    assert.equal(branchDrift.reason, 'repository_branch_mismatch');
    spawnSync('git', ['checkout', 'feat/exec'], { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });

    // 5. Revoke + reactivate client invalidates pre-revocation grant permanently (client_generation_mismatch)
    tokenStore.revokeClient('claude');
    assert.equal(grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'claude',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      tokenStore,
      driveProbe: mockDrives,
      recipeInput
    }).reason, 'client_not_active');

    tokenStore.reactivateClient('claude');
    const afterReact = grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'claude',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/exec' },
      tokenStore,
      driveProbe: mockDrives,
      recipeInput
    });
    assert.equal(afterReact.allowed, false);
    assert.equal(afterReact.reason, 'client_generation_mismatch');
  } finally {
    try { fs.rmdirSync(junctionDir); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('grant-store: one repository test manifest reuses approval across exact discovered recipes and rejects additions', () => {
  const dir = makeSafeDir('test-repository-recipe-manifest');
  const repoDir = path.join(dir, 'RepoManifest');
  fs.mkdirSync(repoDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoDir, 'feat/manifest');
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const client = tokenStore.provisionClient({ clientId: 'manifest-client', name: 'Manifest Client' });
    const secondPath = path.join(repoDir, 'test', 'second.test.cjs');
    const addedPath = path.join(repoDir, 'test', 'added-later.test.cjs');
    fs.writeFileSync(secondPath, 'module.exports = 2;\n');

    const makeRecipeInput = relPath => ({
      executable: process.execPath,
      args: ['--test', relPath],
      cwd: repoDir,
      repoPath: repoDir,
      branch: 'feat/manifest',
      packageJsonPath: null,
      testFilePath: path.join(repoDir, ...relPath.split('/'))
    });
    const recipeA = catalog.computeTestRecipeHash(makeRecipeInput('test/sample.test.cjs'));
    const recipeB = catalog.computeTestRecipeHash(makeRecipeInput('test/second.test.cjs'));
    const recipeHashes = [recipeA.recipeHash, recipeB.recipeHash].sort();
    const manifestHash = require('node:crypto').createHash('sha256').update(recipeHashes.join('|'), 'utf8').digest('hex');
    const added = grantStore.addGrant({
      clientId: 'manifest-client',
      clientGeneration: client.generation,
      rank: 2,
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/manifest' },
      constraints: {
        recipeManifestVersion: 1,
        recipeHashes,
        recipeManifestHash: manifestHash,
        allowedTestOps: ['node_test'],
        allowedNpmScripts: [],
        recipeCount: recipeHashes.length
      },
      lifetime: 'temporary',
      ttlMs: 120000
    });

    // A newly added test file is not covered by the already-approved manifest.
    fs.writeFileSync(addedPath, 'module.exports = 3;\n');
    const recipeNotGranted = catalog.computeTestRecipeHash(makeRecipeInput('test/added-later.test.cjs'));

    for (const recipe of [recipeA, recipeB]) {
      const constraints = { recipeHash: recipe.recipeHash, testOp: 'node_test', script: null };
      assert.ok(grantStore.findMatchingGrant({
        clientId: 'manifest-client',
        clientGeneration: client.generation,
        capability: 'tests.run',
        target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/manifest' },
        constraints
      }));
      const verified = grantStore.verifyGrantForExecution({
        grantId: added.grant.grantId,
        clientId: 'manifest-client',
        capability: 'tests.run',
        target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/manifest' },
        constraints,
        tokenStore,
        driveProbe: mockDrives,
        recipeInput: makeRecipeInput(recipe === recipeA ? 'test/sample.test.cjs' : 'test/second.test.cjs')
      });
      assert.equal(verified.allowed, true, JSON.stringify(verified));
    }

    const unapprovedConstraints = { recipeHash: recipeNotGranted.recipeHash, testOp: 'node_test', script: null };
    assert.equal(grantStore.findMatchingGrant({
      clientId: 'manifest-client',
      clientGeneration: client.generation,
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/manifest' },
      constraints: unapprovedConstraints
    }), null);
    const rejected = grantStore.verifyGrantForExecution({
      grantId: added.grant.grantId,
      clientId: 'manifest-client',
      capability: 'tests.run',
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/manifest' },
      constraints: unapprovedConstraints,
      tokenStore,
      driveProbe: mockDrives,
      recipeInput: makeRecipeInput('test/added-later.test.cjs')
    });
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.reason, 'recipe_changed_or_not_in_approved_manifest');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.2 authz-engine: Rank 1/2/3 under balanced & maximum modes, cross-client isolation, and Rank 3 non-reusability', async () => {
  const dir = makeSafeDir('test-m22-modes');
  const repoDir = path.join(dir, 'RepoModes');
  const tokenStorePath = path.join(dir, 'hub-clients.json');
  const grantStorePath = path.join(dir, 'grants.json');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(repoDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoDir, 'feat/m22');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath });
    const grantStore = createGrantStore({ storePath: grantStorePath });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });

    tokenStore.provisionClient({ clientId: 'claude', name: 'Claude Desktop' });
    tokenStore.provisionClient({ clientId: 'gemini', name: 'Gemini CLI' });

    const ctxClaude = { transport: 'http', clientId: 'claude', clientName: 'Claude Desktop', sessionId: 's-c', authenticated: true };
    const ctxGemini = { transport: 'http', clientId: 'gemini', clientName: 'Gemini CLI', sessionId: 's-g', authenticated: true };

    let currentMode = 'balanced';
    const seenDialogs = [];
    let nextDialogDecision = { status: 'DENIED' };

    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      getAutonomyMode: () => currentMode,
      driveProbe: mockDrives,
      approveDialog: async req => {
        seenDialogs.push(req);
        return nextDialogDecision;
      }
    });

    const repoTarget = { kind: 'repository', canonicalPath: repoDir, branch: 'feat/m22' };
    const pkgPath = path.join(repoDir, 'package.json');
    const testFile = path.join(repoDir, 'test', 'sample.test.cjs');
    const recipeInput = {
      executable: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: repoDir,
      repoPath: repoDir,
      branch: 'feat/m22',
      packageJsonPath: pkgPath,
      testFilePath: testFile
    };

    // 1. Unauthenticated context fails closed
    const unauth = await engine.authorize({ tool: 'maple_status', args: {}, ctx: { transport: 'http', clientId: 'claude', authenticated: false } });
    assert.equal(unauth.allowed, false);
    assert.equal(unauth.reason, 'unauthenticated_transport_context');

    // 2. Rank 1 auto-allows ONLY after identity + resource + ownership checks
    const r1Ok = await engine.authorize({
      tool: 'maple_dev_read_file',
      args: { path: 'package.json', clientId: 'spoofed' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(r1Ok.allowed, true);
    assert.equal(r1Ok.approvalMode, 'AUTO_RANK1');
    assert.equal(r1Ok.clientId, 'claude', 'must ignore spoofed arg clientId');

    const r1CrossOwner = await engine.authorize({
      tool: 'maple_rank_session',
      args: { action: 'status' },
      ctx: ctxGemini,
      resourceOwnerClientId: 'claude'
    });
    assert.equal(r1CrossOwner.allowed, false);
    assert.equal(r1CrossOwner.reason, 'cross_client_resource_denied');

    // 3. Balanced mode: Rank 2 source.edit prompts; explicit ALLOW_TEMPORARY creates reusable grant for claude ONLY
    nextDialogDecision = { status: 'ALLOW_TEMPORARY' };
    const edit1 = await engine.authorize({
      tool: 'maple_project_replace_text',
      args: { path: 'package.json', oldText: 'SECRET_OLD', newText: 'SECRET_NEW', token: 'maple_hub_secret' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(edit1.allowed, true);
    assert.equal(edit1.approvalMode, 'NEW_GRANT');
    assert.equal(edit1.grantLifetime, 'temporary');
    assert.equal(seenDialogs.length, 1);
    assert.equal(seenDialogs[0].clientLabel, 'Claude Desktop (claude)');
    assert.equal(seenDialogs[0].allowTemporary, true);
    assert.equal(seenDialogs[0].allowPersistent, true);

    // Second edit by claude reuses grant without prompting
    const edit2 = await engine.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(edit2.allowed, true);
    assert.equal(edit2.approvalMode, 'GRANT_REUSE');
    assert.equal(seenDialogs.length, 1, 'claude must reuse its own active grant');

    // Cross-client isolation: gemini MUST NOT inherit claude's grant!
    nextDialogDecision = { status: 'DENIED' };
    const editGemini = await engine.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxGemini,
      target: repoTarget
    });
    assert.equal(editGemini.allowed, false);
    assert.equal(editGemini.status, 'DENIED');
    assert.equal(seenDialogs.length, 2, 'gemini must trigger its own approval dialog');

    // 4. Balanced mode: tests.run does NOT offer reusable grant
    nextDialogDecision = { status: 'ALLOW_ONCE' };
    const testBalanced = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'node_test', path: 'test/sample.test.cjs' },
      ctx: ctxClaude,
      target: repoTarget,
      recipeInput
    });
    assert.equal(testBalanced.allowed, true);
    assert.equal(testBalanced.approvalMode, 'ONCE');
    assert.equal(seenDialogs[2].allowTemporary, false);
    assert.match(String(seenDialogs[2].nonSandboxWarning || ''), /Windows user privileges/);

    // 5. Maximum mode: NEVER silently grants, but allows explicit owner-approved bounded tests.run grant
    currentMode = 'maximum';
    nextDialogDecision = { status: 'DENIED' };
    const testMaxDenied = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'node_test', path: 'test/sample.test.cjs' },
      ctx: ctxClaude,
      target: repoTarget,
      recipeInput
    });
    assert.equal(testMaxDenied.allowed, false, 'maximum mode must NEVER silently grant without owner approval');
    assert.equal(seenDialogs[3].allowTemporary, true);

    nextDialogDecision = { status: 'ALLOW_PERSISTENT' };
    const testMaxApproved = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'node_test', path: 'test/sample.test.cjs' },
      ctx: ctxClaude,
      target: repoTarget,
      recipeInput
    });
    assert.equal(testMaxApproved.allowed, true);
    assert.equal(testMaxApproved.grantLifetime, 'persistent');

    const testMaxReuse = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'node_test', path: 'test/sample.test.cjs' },
      ctx: ctxClaude,
      target: repoTarget,
      recipeInput
    });
    assert.equal(testMaxReuse.allowed, true);
    assert.equal(testMaxReuse.approvalMode, 'GRANT_REUSE');

    // 6. Rank 3 (unallowlisted custom script) ALWAYS requires fresh one-time approval even in maximum mode; reusable choice rejected!
    nextDialogDecision = { status: 'ALLOW_TEMPORARY' };
    const r3BadChoice = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'npm_script', script: 'custom-unallowlisted' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(r3BadChoice.allowed, false);
    assert.equal(r3BadChoice.reason, 'rank3_never_reusable');

    nextDialogDecision = { status: 'ALLOW_ONCE' };
    const r3Once = await engine.authorize({
      tool: 'maple_dev_check',
      args: { operation: 'npm_script', script: 'custom-unallowlisted' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(r3Once.allowed, true);
    assert.equal(r3Once.approvalMode, 'EXACT_ONE_RUN');
    assert.equal(r3Once.grantId, null);

    // 7. Audit log secret & content redaction check
    const auditRaw = fs.readFileSync(path.join(auditDir, 'events.jsonl'), 'utf8');
    assert.equal(auditRaw.includes('SECRET_OLD'), false);
    assert.equal(auditRaw.includes('SECRET_NEW'), false);
    assert.equal(auditRaw.includes('maple_hub_secret'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.2 authz-engine: TOCTOU drift, revocation/epoch during approval, fail-closed audit, and non-blocking concurrent grants', async () => {
  const dir = makeSafeDir('test-m22-toctou');
  const repoDir = path.join(dir, 'RepoToctou');
  const tokenStorePath = path.join(dir, 'hub-clients.json');
  const grantStorePath = path.join(dir, 'grants.json');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(repoDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoDir, 'feat/toctou');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath });
    const grantStore = createGrantStore({ storePath: grantStorePath });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });

    tokenStore.provisionClient({ clientId: 'claude', name: 'Claude' });
    tokenStore.provisionClient({ clientId: 'gemini', name: 'Gemini' });
    tokenStore.provisionClient({ clientId: 'deepseek', name: 'DeepSeek' });

    const ctxClaude = { transport: 'http', clientId: 'claude', clientName: 'Claude', sessionId: 's1', authenticated: true };
    const ctxGemini = { transport: 'http', clientId: 'gemini', clientName: 'Gemini', sessionId: 's2', authenticated: true };
    const ctxDeepSeek = { transport: 'http', clientId: 'deepseek', clientName: 'DeepSeek', sessionId: 's3', authenticated: true };
    const repoTarget = { kind: 'repository', canonicalPath: repoDir, branch: 'feat/toctou' };

    // 1. Branch switch DURING approval dialog -> TOCTOU rejected, no grant persisted
    const engineToctou = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe: mockDrives,
      approveDialog: async () => {
        spawnSync('git', ['checkout', '-b', 'feat/drifted'], { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });
        return { status: 'ALLOW_TEMPORARY' };
      }
    });
    const drifted = await engineToctou.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(drifted.allowed, false);
    assert.equal(drifted.reason, 'target_changed_after_approval');
    assert.equal(grantStore.listGrants({ clientId: 'claude' }).grants.length, 0);
    spawnSync('git', ['checkout', 'feat/toctou'], { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });

    // 2. Global epoch bump DURING approval dialog -> rejected, no grant persisted
    const engineEpoch = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe: mockDrives,
      approveDialog: async () => {
        grantStore.revokeAllGlobal({ ownerAuthorized: true });
        return { status: 'ALLOW_TEMPORARY' };
      }
    });
    const epochDrift = await engineEpoch.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(epochDrift.allowed, false);
    assert.equal(epochDrift.reason, 'global_epoch_changed_during_approval');

    // 3. Client revocation DURING approval dialog -> rejected, no grant persisted
    const engineRev = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe: mockDrives,
      approveDialog: async () => {
        tokenStore.revokeClient('deepseek');
        return { status: 'ALLOW_TEMPORARY' };
      }
    });
    const revDuring = await engineRev.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxDeepSeek,
      target: repoTarget
    });
    assert.equal(revDuring.allowed, false);
    assert.equal(revDuring.reason, 'revoked_during_approval');

    // 4. Fail-closed pre-execution audit for Rank 2/3 when audit fails (disabled or unwritable)
    const disabledAudit = createAuditLogger({ dir: path.join(dir, 'disabled-audit'), enabled: false });
    const engineAuditFail = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger: disabledAudit,
      driveProbe: mockDrives,
      approveDialog: async () => ({ status: 'ALLOW_TEMPORARY' })
    });
    const r2AuditFail = await engineAuditFail.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget
    });
    assert.equal(r2AuditFail.allowed, false);
    assert.equal(r2AuditFail.reason, 'audit_log_unavailable');
    assert.equal(grantStore.listGrants({ clientId: 'claude' }).grants.length, 0, 'grant must NOT be persisted when pre-exec audit fails');

    // Rank 1 still succeeds even when audit is disabled (best-effort for Rank 1)
    const r1AuditFail = await engineAuditFail.authorize({ tool: 'maple_status', args: {}, ctx: ctxClaude });
    assert.equal(r1AuditFail.allowed, true);

    // 5. Concurrent dialog serialization WITHOUT blocking already-granted requests
    grantStore.addGrant({
      clientId: 'gemini',
      clientGeneration: tokenStore.getActiveClient('gemini').generation,
      rank: 2,
      capability: 'source.edit',
      target: repoTarget,
      lifetime: 'temporary',
      ttlMs: 120000
    });

    let releaseFirstDialog;
    let activeDialogs = 0;
    let maxConcurrentDialogs = 0;
    const engineConc = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe: mockDrives,
      approveDialog: async () => {
        activeDialogs += 1;
        maxConcurrentDialogs = Math.max(maxConcurrentDialogs, activeDialogs);
        if (!releaseFirstDialog) {
          await new Promise(resolve => { releaseFirstDialog = resolve; });
        }
        activeDialogs -= 1;
        return { status: 'ALLOW_ONCE' };
      }
    });

    // Claude enters interactive dialog and blocks
    const claudePending = engineConc.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget
    });
    // Wait a tick so Claude is inside approveDialog
    await new Promise(r => setTimeout(r, 20));

    // Gemini already has a valid grant -> MUST complete immediately while Claude's dialog is still open!
    const geminiFast = await engineConc.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxGemini,
      target: repoTarget
    });
    assert.equal(geminiFast.allowed, true);
    assert.equal(geminiFast.approvalMode, 'GRANT_REUSE');
    assert.equal(activeDialogs, 1, 'Claude dialog must still be open when Gemini completes');

    // Second dialog-requiring request serializes behind Claude (never overlaps!)
    const claudeSecond = engineConc.authorize({
      tool: 'maple_dev_git_commit',
      args: { paths: ['package.json'], message: 'm' },
      ctx: ctxClaude,
      target: repoTarget
    });
    releaseFirstDialog();
    const [res1, res2] = await Promise.all([claudePending, claudeSecond]);
    assert.equal(res1.allowed, true);
    assert.equal(res2.allowed, true);
    assert.equal(maxConcurrentDialogs, 1, 'interactive dialogs must strictly serialize');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.2 approval dialogs: optional clientLabel attribution preserves legacy caller compatibility', async () => {
  let capturedRankText = '';
  const fakeRankRunner = (_exe, _args, opts, cb) => {
    capturedRankText = opts.env.MAPLE_RANK_APPROVAL_TEXT;
    cb(null, 'MAPLE_ALLOW_ONCE');
  };
  const legacyRank = await requestRankApproval({
    rank: 2, rankName: 'Develop', durationMs: 60000, canRemember: true, rankOnly: false, actions: ['source.edit']
  }, { runner: fakeRankRunner });
  assert.equal(legacyRank.status, 'ALLOW_ONCE');
  assert.equal(capturedRankText.includes('Requesting AI client:'), false, 'legacy call without clientLabel stays unchanged');

  const attributedRank = await requestRankApproval({
    rank: 2, rankName: 'Develop', durationMs: 60000, canRemember: true, rankOnly: false, actions: ['source.edit'],
    clientLabel: 'Claude Desktop (claude)'
  }, { runner: fakeRankRunner });
  assert.equal(attributedRank.status, 'ALLOW_ONCE');
  assert.match(capturedRankText, /Requesting AI client: Claude Desktop \(claude\)/);

  let capturedExactText = '';
  const fakeExactRunner = (_exe, _args, _opts, cb) => {
    const stdin = {
      on: () => {},
      end: text => { capturedExactText = text; cb(null, 'MAPLE_EXACT_ALLOW'); }
    };
    return { stdin };
  };
  const legacyExact = await requestExactApproval('Run command X', 'exact_launch', { runner: fakeExactRunner });
  assert.equal(legacyExact.status, 'APPROVED');
  assert.equal(capturedExactText.includes('Requesting AI client:'), false);

  const attributedExact = await requestExactApproval('Run command X', 'exact_launch', { runner: fakeExactRunner, clientLabel: 'Gemini CLI (gemini)' });
  assert.equal(attributedExact.status, 'APPROVED');
  assert.match(capturedExactText, /Requesting AI client: Gemini CLI \(gemini\)/);
});

test('Milestone 2.3.1: per-client overlays, deep immutability of ResolvedExecutionContext, and Safeguards A & B', async () => {
  const dir = makeSafeDir('test-m23-231');
  const repoA = path.join(dir, 'RepoA');
  const repoB = path.join(dir, 'RepoB');
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoA, 'feat/a');
    initGitRepo(repoB, 'feat/b');

    // 1. Per-client overlays are isolated and never mutate base repoConfig.repositories
    const baseRepoConfig = { repositories: { base: { path: repoA } }, discovery: { enabled: true } };
    const overlayMgr = createClientOverlayManager({ repoConfig: baseRepoConfig, discovery, driveProbe: mockDrives, maxPerClient: 1 });
    const selA = await overlayMgr.handleForClient('claude', { action: 'select', path: repoB });
    assert.equal(selA.status, 'OK');
    assert.equal(Object.hasOwn(baseRepoConfig.repositories, selA.project.id), false, 'base repoConfig must NEVER be mutated');
    assert.ok(overlayMgr.lookup('claude', selA.project.id), 'claude sees its own overlay');
    assert.equal(overlayMgr.lookup('gemini', selA.project.id), null, 'gemini must NOT see claude overlay');
    assert.equal(overlayMgr.getClientOverlayCount('claude'), 1);
    assert.equal(overlayMgr.getClientOverlayCount('gemini'), 0);

    // 2. Deep immutability of ResolvedExecutionContext (verify actual non-mutation, not just TypeError)
    const headA = spawnSync('git', ['-C', repoA, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
    const ctxObj = createResolvedExecutionContext({
      repoId: 'base',
      canonicalPath: repoA,
      branch: 'feat/a',
      head: headA,
      canonicalTool: 'maple_dev_replace_text',
      resolvedArgs: { path: 'package.json', paths: ['package.json'] }
    });
    assert.equal(Object.isFrozen(ctxObj), true);
    assert.equal(Object.isFrozen(ctxObj.repo), true);
    assert.equal(Object.isFrozen(ctxObj.target), true);
    assert.equal(Object.isFrozen(ctxObj.resolvedArgs), true);
    assert.equal(Object.isFrozen(ctxObj.resolvedArgs.paths), true);
    try { ctxObj.target.branch = 'main'; } catch {}
    try { ctxObj.resolvedArgs.paths[0] = 'evil.js'; } catch {}
    assert.equal(ctxObj.target.branch, 'feat/a', 'nested property value must remain unchanged');
    assert.equal(ctxObj.resolvedArgs.paths[0], 'package.json', 'nested array element must remain unchanged');
    assert.throws(() => createResolvedExecutionContext({
      repoId: 'base', canonicalPath: repoA, branch: 'feat/a', head: headA,
      canonicalTool: 'maple_dev_git', resolvedArgs: { bad: new Map() }
    }), /resolved_execution_context_must_be_plain_data/);

    // 3. Safeguard A: partially written / malformed lock metadata is NEVER reclaimed as stale
    const partialLock = path.join(dir, 'partial.lock');
    fs.writeFileSync(partialLock, '{"lockToken":"incomplete', 'utf8');
    assert.throws(() => withFileLock({
      lockPath: partialLock,
      rank: LOCK_RANK.ADMISSION,
      lockTimeoutMs: 120,
      staleLockMs: 1,
      timeoutError: 'partial_lock_timeout'
    }, () => {}), /partial_lock_timeout/);
    assert.equal(fs.readFileSync(partialLock, 'utf8'), '{"lockToken":"incomplete', 'partial lock must remain untouched');
    fs.unlinkSync(partialLock);

    // 4. Safeguard B: acquiring ADMISSION (rank 1) while holding GRANT_STORE (rank 2) throws lock_order_violation
    const gLock = path.join(dir, 'grants.json.lock');
    const aLock = path.join(dir, 'authz-admission.lock');
    assert.throws(() => withFileLock({ lockPath: gLock, rank: LOCK_RANK.GRANT_STORE }, () => {
      withFileLock({ lockPath: aLock, rank: LOCK_RANK.ADMISSION }, () => {});
    }), /lock_order_violation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.3.2 & 2.3.3: HTTP JSON-RPC allowlist, default-off writes, Tier B scoped execution, session vs client overlay, and cross-process two-process races', async () => {
  const dir = makeSafeDir('test-m23-e2e');
  const repoA = path.join(dir, 'RepoA');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(coordDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  const prevAudit = process.env.MAPLE_AUDIT_DIR;
  const prevWrites = process.env.MAPLE_PHASE2_HTTP_DEV_WRITES;
  process.env.MAPLE_AUDIT_DIR = auditDir;

  try {
    initGitRepo(repoA, 'feat/m23');
    const tokenStorePath = path.join(coordDir, 'hub-clients.json');
    const grantStorePath = path.join(coordDir, 'grants.json');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath, coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: grantStorePath, coordinationDir: coordDir });
    const cClaude = tokenStore.provisionClient({ clientId: 'claude', name: 'Claude' });
    const cGemini = tokenStore.provisionClient({ clientId: 'gemini', name: 'Gemini' });

    // 1. Default-off HTTP writes (including invalid env value "true")
    process.env.MAPLE_PHASE2_HTTP_DEV_WRITES = 'true';
    const rtDefaultOff = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, driveProbe: mockDrives });
    try {
      assert.equal(rtDefaultOff.httpDevWritesEnabled, false, 'non-"1" env values must fail closed to OFF');
      const ctxC = { transport: 'http', clientId: 'claude', clientName: 'Claude', sessionId: 's1', authenticated: true };

      // Unsupported HTTP JSON-RPC method returns -32601; non-initialized notification returns null
      const badMethod = await rtDefaultOff.handleMessage({ jsonrpc: '2.0', id: 1, method: 'resources/list', params: {} }, ctxC);
      assert.equal(badMethod.error?.code, -32601);
      const badNotif = await rtDefaultOff.handleMessage({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, ctxC);
      assert.equal(badNotif, null);

      const blockedEdit = await rtDefaultOff.handleMessage({
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 'maple_dev_replace_text', arguments: { repo: repoA, path: 'package.json', expectedSha256: 'a'.repeat(64), oldText: '1', newText: '2' } }
      }, ctxC);
      assert.equal(JSON.parse(blockedEdit.result.content[0].text).status, 'BLOCKED');
    } finally {
      await rtDefaultOff.shutdown({ killChild: true });
    }

    // 2. Enabled Tier B HTTP dev writes: exact authorized target == executed target, cross-client isolation, commit/push still blocked
    let approvals = 0;
    const rtEnabled = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      httpDevWritesEnabled: true,
      driveProbe: mockDrives,
      approveDialog: async req => {
        approvals += 1;
        return req.clientId === 'claude' ? { status: 'ALLOW_TEMPORARY' } : { status: 'DENIED' };
      }
    });
    const hub = createHubHttpServer({ runtime: rtEnabled, tokenStore, host: '127.0.0.1', port: 0 });
    const addr = await hub.listen();
    const http = require('node:http');
    const postMcp = (token, msg, sid = null) => new Promise((resolve, reject) => {
      const body = JSON.stringify(msg);
      const req = http.request({
        hostname: '127.0.0.1', port: addr.port, path: '/mcp', method: 'POST',
        headers: {
          Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body), ...(sid ? { 'Mcp-Session-Id': sid } : {})
        }
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(body);
    });
    const delMcp = (token, sid) => new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port: addr.port, path: '/mcp', method: 'DELETE',
        headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${token}`, 'Mcp-Session-Id': sid }
      }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end();
    });

    try {
      // Two sessions of SAME client (claude) + one session of gemini
      const sC1 = (await postMcp(cClaude.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      const sC2 = (await postMcp(cClaude.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      const sG1 = (await postMcp(cGemini.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];

      // Session 1 of claude selects repoA; DELETE Session 1 must NOT clear Session 2's overlay!
      const sel = JSON.parse(JSON.parse((await postMcp(cClaude.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { action: 'select', path: repoA } } }, sC1)).body).result.content[0].text);
      assert.equal(sel.status, 'OK');
      const repoId = sel.project.id;
      assert.equal(await delMcp(cClaude.token, sC1), 204);

      // Session 2 of claude reads package.json using repoId from claude's overlay
      const readC2 = JSON.parse(JSON.parse((await postMcp(cClaude.token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_dev_read_file', arguments: { repo: repoId, path: 'package.json' } } }, sC2)).body).result.content[0].text);
      assert.equal(readC2.status, 'OK');

      // Claude performs Tier B source.edit (creates client-scoped grant via authz-engine, NOT legacy rankDispatcher!)
      const editC = JSON.parse(JSON.parse((await postMcp(cClaude.token, {
        jsonrpc: '2.0', id: 4, method: 'tools/call',
        params: { name: 'maple_dev_replace_text', arguments: { repo: repoId, path: 'package.json', expectedSha256: readC2.sha256, oldText: '"1.0.0"', newText: '"1.0.1"' } }
      }, sC2)).body).result.content[0].text);
      assert.equal(editC.status, 'OK');
      assert.equal(approvals, 1);
      assert.match(fs.readFileSync(path.join(repoA, 'package.json'), 'utf8'), /"1\.0\.1"/);

      // Gemini MUST NOT inherit claude's grant!
      const editG = JSON.parse(JSON.parse((await postMcp(cGemini.token, {
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'maple_dev_replace_text', arguments: { repo: repoA, path: 'package.json', expectedSha256: editC.afterSha256, oldText: '"1.0.1"', newText: '"1.0.2"' } }
      }, sG1)).body).result.content[0].text);
      assert.equal(editG.status, 'DENIED');

      // Git commit over HTTP requires explicit opt-in authorization (not covered by source.edit grant)
      const approvalsBeforeCommit = approvals;
      const commitC = JSON.parse(JSON.parse((await postMcp(cClaude.token, {
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: { name: 'maple_dev_git_commit', arguments: { repo: repoId, paths: ['package.json'], message: 'x', expectedBranch: 'feat/m23', expectedHead: sel.project.head } }
      }, sC2)).body).result.content[0].text);
      assert.equal(commitC.status, 'OK');
      assert.equal(approvals, approvalsBeforeCommit + 1, 'git.commit must NOT reuse source.edit grant; requires its own authorization');

      // 3. REAL TWO-PROCESS CLI REVOCATION TEST (hub-server.cjs --revoke-all-global in separate OS process!)
      const hubServerPath = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');
      const cliGlobal = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke-all-global'], {
        env: { ...process.env, MAPLE_AUDIT_DIR: auditDir },
        encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
      });
      assert.equal(cliGlobal.status, 0, cliGlobal.stderr);
      assert.equal(JSON.parse(cliGlobal.stdout).globalEpoch, 2);

      // Next edit by claude MUST NOT reuse pre-epoch grant (triggers fresh approval)
      const approvalsBeforeGlobal = approvals;
      const editAfterGlobal = JSON.parse(JSON.parse((await postMcp(cClaude.token, {
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'maple_dev_replace_text', arguments: { repo: repoId, path: 'package.json', expectedSha256: editC.afterSha256, oldText: '"1.0.1"', newText: '"1.0.2"' } }
      }, sC2)).body).result.content[0].text);
      assert.equal(editAfterGlobal.status, 'OK');
      assert.equal(approvals, approvalsBeforeGlobal + 1, 'globalEpoch bump from separate CLI process must invalidate pre-epoch grant');

      // 4. REAL TWO-PROCESS ADMISSION-WINS vs REVOCATION-WINS + CRASH RECOVERY
      // 4a. Revocation wins before admission (separate CLI process --revoke claude)
      const ctxC2 = { transport: 'http', clientId: 'claude', clientName: 'Claude', sessionId: sC2, authenticated: true };
      const preAuthz = await rtEnabled.authzEngine.authorize({ tool: 'maple_status', args: {}, ctx: ctxC2 });
      assert.equal(preAuthz.allowed, true);
      let execCount = 0;
      const revWins = rtEnabled.authzEngine.admitAndExecute({
        authzReceipt: preAuthz,
        ctx: ctxC2,
        beforeAdmissionHook: () => {
          const r = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke', 'claude'], {
            env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
          });
          assert.equal(r.status, 0, r.stderr);
        },
        executeSync: () => { execCount += 1; return 'ran'; }
      });
      assert.equal(revWins.admitted, false, 'CLI revocation before admission must block execution');
      assert.equal(execCount, 0);

      // 4b. Admission wins before CLI revocation -> admitted op finishes, subsequent admission is blocked!
      const ctxG1 = { transport: 'http', clientId: 'gemini', clientName: 'Gemini', sessionId: sG1, authenticated: true };
      const authzG = await rtEnabled.authzEngine.authorize({ tool: 'maple_status', args: {}, ctx: ctxG1 });
      const admWins = rtEnabled.authzEngine.admitAndExecute({
        authzReceipt: authzG,
        ctx: ctxG1,
        executeSync: () => {
          const r = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke', 'gemini'], {
            env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
          });
          assert.equal(r.status, 0, r.stderr);
          return 'completed_ok';
        }
      });
      assert.equal(admWins.admitted, true);
      assert.equal(admWins.value, 'completed_ok');
      const afterAdmRev = rtEnabled.authzEngine.admitAndExecute({ authzReceipt: authzG, ctx: ctxG1, executeSync: () => 'nope' });
      assert.equal(afterAdmRev.admitted, false, 'subsequent admission after CLI revocation must be blocked');

      // 4c. Real child process crash while holding authz-admission.lock -> serialized stale recovery reclaims it!
      const crashHelper = spawn(process.execPath, ['-e', `
        const fs = require('node:fs');
        fs.writeFileSync(process.env.LP, JSON.stringify({ lockToken: 'crashed-holder', pid: process.pid, createdAt: Date.now() - 60000 }));
        setTimeout(() => {}, 30000);
      `], { env: { ...process.env, LP: grantStore.admissionLockPath }, stdio: 'ignore', windowsHide: true });
      await new Promise(r => setTimeout(r, 150));
      crashHelper.kill();
      await new Promise(r => crashHelper.on('close', r));
      // Revoking a grant via grantStore must cleanly recover the dead-PID admission lock
      const afterCrash = grantStore.revokeAllGlobal({ ownerAuthorized: true });
      assert.equal(afterCrash.status, 'REVOKED');
    } finally {
      await hub.close({ shutdownRuntime: true });
    }
  } finally {
    if (prevAudit === undefined) delete process.env.MAPLE_AUDIT_DIR; else process.env.MAPLE_AUDIT_DIR = prevAudit;
    if (prevWrites === undefined) delete process.env.MAPLE_PHASE2_HTTP_DEV_WRITES; else process.env.MAPLE_PHASE2_HTTP_DEV_WRITES = prevWrites;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.3.4: owner CLI --reactivate/--list-grants/--revoke-grant and no-overwrite NTFS --token-out security', () => {
  const dir = makeSafeDir('test-m23-cli');
  const coordDir = path.join(dir, 'coord');
  const tokenStorePath = path.join(coordDir, 'hub-clients.json');
  const grantStorePath = path.join(coordDir, 'grants.json');
  const auditDir = path.join(dir, 'audit');
  const hubServerPath = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');
  const tokenOut = path.join(dir, 'claude.token');
  const juncDir = path.join(dir, 'junc-dir');
  fs.mkdirSync(coordDir, { recursive: true });

  try {
    // 1. Provision with --token-out creates ACL-verified file and does NOT print raw token to stdout
    const prov = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--provision', 'claude', '--token-out', tokenOut], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(prov.status, 0, prov.stderr);
    const provJson = JSON.parse(prov.stdout);
    assert.equal(provJson.status, 'PROVISIONED');
    assert.equal(provJson.token, undefined, 'stdout must not leak raw token when --token-out is used');
    assert.equal(verifyOwnerOnlyAcl(tokenOut).ok, true);
    const origToken = fs.readFileSync(tokenOut, 'utf8').trim();
    assert.ok(origToken.startsWith('maple_hub_'));

    // 2. Overwrite prevention: --reactivate --token-out <existing-file> MUST fail closed without overwriting or leaking raw token
    const overwriteAttempt = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--reactivate', 'claude', '--token-out', tokenOut], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.notEqual(overwriteAttempt.status, 0);
    assert.equal(fs.readFileSync(tokenOut, 'utf8').trim(), origToken, 'existing token file must NOT be overwritten');
    assert.equal(overwriteAttempt.stderr.includes('maple_hub_'), false, 'stderr must NEVER leak raw token');

    // 3. --reactivate to a new path succeeds with incremented generation
    const tokenOut2 = path.join(dir, 'claude-v2.token');
    const react = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--reactivate', 'claude', '--token-out', tokenOut2], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(react.status, 0, react.stderr);
    assert.equal(JSON.parse(react.stdout).generation, 2);
    assert.equal(verifyOwnerOnlyAcl(tokenOut2).ok, true);

    // 4. Direct writeNoOverwriteProtectedTokenFile: NTFS junction rejection & simulated linkSync failure cleans up .tmp
    if (process.platform === 'win32') {
      fs.symlinkSync(coordDir, juncDir, 'junction');
      assert.throws(() => writeNoOverwriteProtectedTokenFile(path.join(juncDir, 'x.token'), origToken), /symlink/);
    }
    const failPath = path.join(dir, 'linkfail.token');
    assert.throws(() => writeNoOverwriteProtectedTokenFile(failPath, origToken, {
      injectLinkSync: () => { const e = new Error('unsupported'); e.code = 'ENOTSUP'; throw e; }
    }), /token_file_finalize_failed:ENOTSUP/);
    assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0, 'temp file must be cleaned up on link failure');

    // 5. --list-grants & --revoke-grant CLI
    const gs = createGrantStore({ storePath: grantStorePath, coordinationDir: coordDir });
    const gAdded = gs.addGrant({
      clientId: 'claude', clientGeneration: 2, rank: 2, capability: 'source.edit',
      target: { kind: 'directory', canonicalPath: coordDir }, lifetime: 'temporary', ttlMs: 60000
    });
    const listed = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--list-grants', '--client', 'claude'], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(JSON.parse(listed.stdout).grants.length, 1);

    const revG = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke-grant', gAdded.grant.grantId], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(revG.status, 0, revG.stderr);
    assert.equal(JSON.parse(revG.stdout).status, 'REVOKED');
  } finally {
    try { fs.rmdirSync(juncDir); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Milestone 2.3 Remediation (HIGH-1, HIGH-2, MEDIUM-3, MEDIUM-4, LOW-1): cross-process grant/provision/revoke races, recover-lock crash, broken symlink, and partial CLI revocation', async () => {
  const dir = makeSafeDir('test-m23-rem1');
  const repoDir = path.join(dir, 'RepoRem1');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const hubServerPath = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(coordDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  const tokenStorePath = path.join(coordDir, 'hub-clients.json');
  const grantStorePath = path.join(coordDir, 'grants.json');

  const spawnAsync = (args, envExtra = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir, ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => resolve({ status: code, stdout, stderr }));
  });

  const brokenLink = path.join(dir, 'broken.token');
  try {
    initGitRepo(repoDir, 'feat/rem1');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath, coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: grantStorePath, coordinationDir: coordDir });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });

    tokenStore.provisionClient({ clientId: 'claude', name: 'Claude' });
    tokenStore.provisionClient({ clientId: 'gemini', name: 'Gemini' });
    const repoTarget = { kind: 'repository', canonicalPath: repoDir, branch: 'feat/rem1' };
    const ctxClaude = { transport: 'http', clientId: 'claude', clientName: 'Claude', sessionId: 's1', authenticated: true };

    // 1. HIGH-1: Cross-process post-dialog grant creation racing with CLI --revoke-all-global
    const engineHigh1 = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe: mockDrives,
      approveDialog: async () => ({ status: 'ALLOW_TEMPORARY' })
    });
    const racedAuthz = await engineHigh1.authorize({
      tool: 'maple_dev_replace_text',
      args: { path: 'package.json', oldText: 'a', newText: 'b' },
      ctx: ctxClaude,
      target: repoTarget,
      beforeGrantPersistHook: () => {
        const cliRev = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke-all-global'], {
          env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
        });
        assert.equal(cliRev.status, 0, cliRev.stderr);
      }
    });
    assert.equal(racedAuthz.allowed, false, 'post-dialog grant persistence must fail closed after concurrent global revoke');
    assert.equal(racedAuthz.reason, 'global_epoch_changed_during_approval');
    assert.equal(grantStore.listGrants({ clientId: 'claude' }).grants.length, 0, 'NO grant may survive global revocation');

    // 2. HIGH-2a: Active client token replacement (--provision --replace) increments generation and invalidates old grants
    const gBeforeReplace = grantStore.addGrant({
      clientId: 'claude',
      clientGeneration: tokenStore.getActiveClient('claude').generation,
      rank: 2,
      capability: 'source.edit',
      target: repoTarget,
      lifetime: 'temporary',
      ttlMs: 120000
    });
    const replaced = tokenStore.provisionClient({ clientId: 'claude', name: 'Claude', replace: true });
    assert.equal(replaced.generation, 2, 'active client token replacement must increment generation');
    const verifyAfterReplace = grantStore.verifyGrantForExecution({
      grantId: gBeforeReplace.grant.grantId,
      clientId: 'claude',
      capability: 'source.edit',
      target: repoTarget,
      tokenStore,
      driveProbe: mockDrives
    });
    assert.equal(verifyAfterReplace.allowed, false, 'old grant must not survive active client token replacement');
    assert.equal(verifyAfterReplace.reason, 'client_generation_mismatch');

    // 3. HIGH-2b: Real two-process concurrent CLI --provision racing with CLI --revoke (no lost update!)
    const [provRes, revRes] = await Promise.all([
      spawnAsync([hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--provision', 'deepseek']),
      spawnAsync([hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke', 'gemini'])
    ]);
    assert.equal(provRes.status, 0, provRes.stderr);
    assert.equal(revRes.status, 0, revRes.stderr);
    assert.equal(tokenStore.isClientActive('deepseek'), true, 'provisioned client must persist');
    assert.equal(tokenStore.isClientActive('gemini'), false, 'revoked client must NOT be resurrected by concurrent provision');

    // 4. Concurrent two-process token provisioning to the exact same --token-out destination
    const sharedOut = path.join(dir, 'shared-race.token');
    const [rOut1, rOut2] = await Promise.all([
      spawnAsync([hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--provision', 'race-a', '--token-out', sharedOut]),
      spawnAsync([hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--provision', 'race-b', '--token-out', sharedOut])
    ]);
    const statuses = [rOut1.status, rOut2.status].sort();
    assert.equal(statuses[0], 0, 'exactly one concurrent writer must succeed');
    assert.notEqual(statuses[1], 0, 'second concurrent writer must fail without overwriting');
    assert.equal((rOut1.stderr + rOut2.stderr).includes('maple_hub_'), false, 'stderr must never leak raw tokens on race failure');
    assert.equal(verifyOwnerOnlyAcl(sharedOut).ok, true, 'winning token file must retain owner-only NTFS ACL');

    // 5. LOW-1: Broken symlink at --token-out is rejected BEFORE mutating hub-clients.json
    let symlinkCreated = false;
    try {
      fs.symlinkSync(path.join(dir, 'nonexistent-target-xyz.txt'), brokenLink, 'file');
      symlinkCreated = true;
    } catch {
      // On Windows without Developer Mode / SeCreateSymbolicLinkPrivilege, test with a directory junction to a deleted dir.
      const tempTarget = path.join(dir, 'dangling-target-dir');
      fs.mkdirSync(tempTarget, { recursive: true });
      fs.symlinkSync(tempTarget, brokenLink, 'junction');
      fs.rmdirSync(tempTarget);
      symlinkCreated = true;
    }
    assert.equal(symlinkCreated, true);
    const genBeforeBroken = tokenStore.getActiveClient('claude').generation;
    const brokenCli = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--reactivate', 'claude', '--token-out', brokenLink], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.notEqual(brokenCli.status, 0, 'broken symlink destination must be rejected');
    assert.equal(tokenStore.getActiveClient('claude').generation, genBeforeBroken, 'broken symlink must fail BEFORE rotating hub-clients.json');

    // 6. MEDIUM-4: Crashed recovery lock (*.recover.lock) is safely recovered for dead PID, while malformed recover lock fails closed
    const crashLock = path.join(dir, 'rec-test.lock');
    const crashRecover = `${crashLock}.recover.lock`;
    fs.writeFileSync(crashLock, JSON.stringify({ lockToken: 'dead-main-lock', pid: 99999999, createdAt: Date.now() - 60000 }), 'utf8');
    fs.writeFileSync(crashRecover, JSON.stringify({ lockToken: 'dead-recover-lock', pid: 99999998, createdAt: Date.now() - 60000 }), 'utf8');
    let ranAfterRecoverCrash = false;
    withFileLock({
      lockPath: crashLock,
      recoverLockPath: crashRecover,
      rank: LOCK_RANK.ADMISSION,
      lockTimeoutMs: 500,
      staleLockMs: 10,
      isPidDeadFn: pid => pid === 99999999 || pid === 99999998
    }, () => { ranAfterRecoverCrash = true; });
    assert.equal(ranAfterRecoverCrash, true, 'dead-PID stale recover.lock must be safely reclaimed');
    assert.equal(fs.existsSync(crashRecover), false, 'recover.lock must be cleaned up after recovery');

    // Malformed recover.lock must NEVER be reclaimed (Safeguard A)
    fs.writeFileSync(crashLock, JSON.stringify({ lockToken: 'dead-main-2', pid: 99999999, createdAt: Date.now() - 60000 }), 'utf8');
    fs.writeFileSync(crashRecover, '{"lockToken":"partial-rec', 'utf8');
    assert.throws(() => withFileLock({
      lockPath: crashLock,
      recoverLockPath: crashRecover,
      rank: LOCK_RANK.ADMISSION,
      lockTimeoutMs: 120,
      staleLockMs: 10,
      timeoutError: 'malformed_recover_timeout',
      isPidDeadFn: pid => pid === 99999999
    }, () => {}), /malformed_recover_timeout/);
    assert.equal(fs.readFileSync(crashRecover, 'utf8'), '{"lockToken":"partial-rec', 'malformed recover.lock must remain untouched');

    // 7. MEDIUM-3: CLI --revoke with corrupted grant store reports PARTIAL_FAILURE & exits non-zero; nonexistent client exits non-zero
    const notFoundCli = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', grantStorePath, '--revoke', 'does-not-exist'], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.notEqual(notFoundCli.status, 0, '--revoke nonexistent must exit non-zero');
    assert.equal(JSON.parse(notFoundCli.stdout).status, 'NOT_FOUND');

    const badGrantsPath = path.join(dir, 'corrupted-grants.json');
    fs.writeFileSync(badGrantsPath, '{not-valid-json', 'utf8');
    const partialCli = spawnSync(process.execPath, [hubServerPath, '--store', tokenStorePath, '--grants-store', badGrantsPath, '--revoke', 'deepseek'], {
      env: { ...process.env, MAPLE_AUDIT_DIR: auditDir }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.notEqual(partialCli.status, 0, '--revoke with corrupted grant store must exit non-zero');
    const partialJson = JSON.parse(partialCli.stdout);
    assert.equal(partialJson.status, 'PARTIAL_FAILURE');
    assert.equal(partialJson.tokenRevocation.status, 'REVOKED');
    assert.equal(partialJson.grantRevocation.status, 'BLOCKED');
    assert.equal(tokenStore.isClientActive('deepseek'), false, 'token revocation must NOT be undone on grant-store failure');
  } finally {
    try { fs.rmdirSync(brokenLink); } catch {}
    try { fs.unlinkSync(brokenLink); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Milestone 2.3 Remediation (HIGH-3, MEDIUM-1, MEDIUM-2, MEDIUM-5, LOW-2): HTTP git.stage, node_test/npm_script under balanced & maximum, overlay revocation races & cleanup, and accurate status', async () => {
  const dir = makeSafeDir('test-m23-rem2');
  const repoDir = path.join(dir, 'RepoRem2');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const settingsPath = path.join(dir, 'settings.json');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(coordDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  const prevAudit = process.env.MAPLE_AUDIT_DIR;
  process.env.MAPLE_AUDIT_DIR = auditDir;

  const http = require('node:http');
  const makeClient = port => (token, msg, sid = null) => new Promise((resolve, reject) => {
    const body = JSON.stringify(msg);
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/mcp', method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body), ...(sid ? { 'Mcp-Session-Id': sid } : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });

  try {
    initGitRepo(repoDir, 'feat/rem2');
    const tokenStorePath = path.join(coordDir, 'hub-clients.json');
    const grantStorePath = path.join(coordDir, 'grants.json');
    const tokenStore = createHubTokenStore({ storePath: tokenStorePath, coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: grantStorePath, coordinationDir: coordDir });
    const cClaude = tokenStore.provisionClient({ clientId: 'claude', name: 'Claude' });
    const cGemini = tokenStore.provisionClient({ clientId: 'gemini', name: 'Gemini' });

    // --- Part A: Balanced mode (Tier B enabled): git.stage, node_test, npm_script, status accuracy, preflight blocked, overlay cleanup ---
    fs.writeFileSync(settingsPath, JSON.stringify({ autonomyMode: 'balanced' }), 'utf8');
    let balancedDialogs = 0;
    const rtBal = createGatewayRuntime({
      onStderr: () => {},
      settingsPath,
      tokenStore,
      grantStore,
      httpDevWritesEnabled: true,
      driveProbe: mockDrives,
      approveDialog: async req => {
        balancedDialogs += 1;
        return req.allowTemporary ? { status: 'ALLOW_TEMPORARY' } : { status: 'ALLOW_ONCE' };
      }
    });
    const hubBal = createHubHttpServer({ runtime: rtBal, tokenStore, host: '127.0.0.1', port: 0, revocationCheckMs: 100 });
    const addrBal = await hubBal.listen();
    const postBal = makeClient(addrBal.port);

    try {
      const sidC = (await postBal(cClaude.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      const sidG = (await postBal(cGemini.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];

      // LOW-2: maple_status reflects actual Tier B policy & HTTP Rank 2 preflight is observation-only
      const stBody = JSON.parse(JSON.parse((await postBal(cClaude.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sidC)).body).result.content[0].text);
      assert.equal(stBody.authenticatedClient.httpDevWritesEnabled, true);
      assert.equal(stBody.authenticatedClient.httpPolicy, 'PHASE2_TIER_B_DEV_WRITES_ENABLED');
      assert.equal(stBody.authenticatedClient.phase1Policy, undefined);

      const preflightBody = JSON.parse(JSON.parse((await postBal(cClaude.token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_rank_session', arguments: { action: 'preflight', repo: repoDir } } }, sidC)).body).result.content[0].text);
      assert.equal(preflightBody.status, 'NEEDS_RENEWAL');
      assert.equal(preflightBody.workflowReady, false);
      assert.equal(preflightBody.observationOnly, true);
      assert.equal(preflightBody.mutationPerformed, false);
      assert.ok(preflightBody.eligibleOperations.includes('source.edit'));

      // Select repo for claude
      const selC = JSON.parse(JSON.parse((await postBal(cClaude.token, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { action: 'select', path: repoDir } } }, sidC)).body).result.content[0].text);
      assert.equal(selC.status, 'OK');
      const repoId = selC.project.id;
      const head1 = selC.project.head;

      // HIGH-3: End-to-end HTTP maple_dev_git_stage (first modifies a file, then stages it via HTTP Tier B!)
      fs.writeFileSync(path.join(repoDir, 'package.json'), fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8').replace('"1.0.0"', '"1.0.1"'), 'utf8');
      const stageResp = await postBal(cClaude.token, {
        jsonrpc: '2.0', id: 5, method: 'tools/call',
        params: { name: 'maple_dev_git_stage', arguments: { repo: repoId, paths: ['package.json'], expectedBranch: 'feat/rem2', expectedHead: head1 } }
      }, sidC);
      assert.equal(stageResp.statusCode, 200, `git_stage must not throw HTTP 500: ${stageResp.body}`);
      const stageJson = JSON.parse(JSON.parse(stageResp.body).result.content[0].text);
      assert.equal(stageJson.status, 'OK', JSON.stringify(stageJson));
      assert.equal(stageJson.execution, 'SCOPED_GIT_STAGE');

      // MEDIUM-1: Grant-backed git.stage MUST still enforce expectedHead inside authz-admission.lock!
      const stageBadHead = JSON.parse(JSON.parse((await postBal(cClaude.token, {
        jsonrpc: '2.0', id: 6, method: 'tools/call',
        params: { name: 'maple_dev_git_stage', arguments: { repo: repoId, paths: ['package.json'], expectedBranch: 'feat/rem2', expectedHead: '0'.repeat(40) } }
      }, sidC)).body).result.content[0].text);
      assert.equal(stageBadHead.status, 'BLOCKED');
      assert.equal(stageBadHead.reason, 'head_mismatch');

      // HTTP maple_dev_check node_test under Balanced (prompts every time; no reusable grant)
      const beforeNodeTestDialogs = balancedDialogs;
      const nt1 = JSON.parse(JSON.parse((await postBal(cClaude.token, {
        jsonrpc: '2.0', id: 7, method: 'tools/call',
        params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'node_test', path: 'test/sample.test.cjs' } }
      }, sidC)).body).result.content[0].text);
      assert.equal(nt1.status, 'OK', JSON.stringify(nt1));
      const nt2 = JSON.parse(JSON.parse((await postBal(cClaude.token, {
        jsonrpc: '2.0', id: 8, method: 'tools/call',
        params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'node_test', path: 'test/sample.test.cjs' } }
      }, sidC)).body).result.content[0].text);
      assert.equal(nt2.status, 'OK', JSON.stringify(nt2));
      assert.equal(balancedDialogs, beforeNodeTestDialogs + 2, 'balanced mode must prompt on every node_test');

      // HTTP maple_dev_check npm_script under Balanced (prompts every time)
      const beforeNpmDialogs = balancedDialogs;
      const npm1 = JSON.parse(JSON.parse((await postBal(cClaude.token, {
        jsonrpc: '2.0', id: 9, method: 'tools/call',
        params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'npm_script', cwd: '.', script: 'test' } }
      }, sidC)).body).result.content[0].text);
      assert.equal(npm1.status, 'OK', JSON.stringify(npm1));
      assert.equal(balancedDialogs, beforeNpmDialogs + 1);

      // MEDIUM-2: HTTP repository overlay mutation racing with client revocation (revoked during select commit -> blocked, overlay NOT mutated)
      const revAuthz = await rtBal.authzEngine.authorize({ tool: 'maple_dev_repos', args: { action: 'select', path: repoDir }, ctx: { transport: 'http', clientId: 'gemini', clientName: 'Gemini', sessionId: sidG, authenticated: true } });
      assert.equal(revAuthz.allowed, true);
      const raceSel = await rtBal.overlayManager.handleForClient('gemini', { action: 'select', path: repoDir }, {
        admitCommit: commit => {
          tokenStore.revokeClient('gemini');
          return rtBal.authzEngine.admitAndExecute({
            authzReceipt: revAuthz,
            ctx: { transport: 'http', clientId: 'gemini', clientName: 'Gemini', sessionId: sidG, authenticated: true },
            executeSync: commit
          });
        }
      });
      assert.equal(raceSel.status, 'BLOCKED', 'revoked client must not commit overlay mutation');
      assert.equal(rtBal.overlayManager.getClientOverlayCount('gemini'), 0);

      // MEDIUM-5: Revocation followed by reactivation MUST NOT restore stale overlay state
      assert.equal(rtBal.overlayManager.getClientOverlayCount('claude'), 1);
      tokenStore.revokeClient('claude');
      hubBal.evictRevokedSessions();
      assert.equal(rtBal.overlayManager.getClientOverlayCount('claude'), 0, 'eviction must immediately clear revoked client overlay');
      const reactC = tokenStore.reactivateClient('claude');
      const sidCNew = (await postBal(reactC.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      assert.equal(rtBal.overlayManager.lookup('claude', repoId), null, 'reactivated client must NOT inherit stale pre-revocation overlay');
      // Even if a stale entry existed before sweep, syncClientGeneration wipes it on next call
      const selAgain = JSON.parse(JSON.parse((await postBal(reactC.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { action: 'select', path: repoDir } } }, sidCNew)).body).result.content[0].text);
      assert.equal(selAgain.status, 'OK');
      assert.equal(rtBal.overlayManager.getClientOverlayCount('claude'), 1);
      tokenStore.revokeClient('claude');
      const reactC2 = tokenStore.reactivateClient('claude');
      const sidCNew2 = (await postBal(reactC2.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      const afterReactStatus = await postBal(reactC2.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sidCNew2);
      assert.equal(afterReactStatus.statusCode, 200);
      assert.equal(rtBal.overlayManager.getClientOverlayCount('claude'), 0, 'generation change must wipe stale overlay even without sweep');
      assert.ok(sidCNew);
    } finally {
      await hubBal.close({ shutdownRuntime: true });
    }

    // --- Part B: Maximum mode (Tier B enabled): node_test & npm_script allow explicit reusable bounded grants ---
    fs.writeFileSync(settingsPath, JSON.stringify({ autonomyMode: 'maximum' }), 'utf8');
    const cMax = tokenStore.provisionClient({ clientId: 'max-client', name: 'Max Client' });
    let maxDialogs = 0;
    const rtMax = createGatewayRuntime({
      onStderr: () => {},
      settingsPath,
      tokenStore,
      grantStore,
      httpDevWritesEnabled: true,
      driveProbe: mockDrives,
      approveDialog: async req => {
        maxDialogs += 1;
        assert.equal(req.allowTemporary, true, 'maximum mode must offer reusable grant for bounded tests.run');
        return { status: 'ALLOW_TEMPORARY' };
      }
    });
    const hubMax = createHubHttpServer({ runtime: rtMax, tokenStore, host: '127.0.0.1', port: 0 });
    const addrMax = await hubMax.listen();
    const postMax = makeClient(addrMax.port);

    try {
      const sidM = (await postMax(cMax.token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })).headers['mcp-session-id'];
      const selM = JSON.parse(JSON.parse((await postMax(cMax.token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { action: 'select', path: repoDir } } }, sidM)).body).result.content[0].text);
      const repoId = selM.project.id;

      // node_test: first call prompts & creates grant, second call reuses grant without prompting
      const mNt1 = JSON.parse(JSON.parse((await postMax(cMax.token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'node_test', path: 'test/sample.test.cjs' } } }, sidM)).body).result.content[0].text);
      assert.equal(mNt1.status, 'OK', JSON.stringify(mNt1));
      assert.equal(maxDialogs, 1);
      const mNt2 = JSON.parse(JSON.parse((await postMax(cMax.token, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'node_test', path: 'test/sample.test.cjs' } } }, sidM)).body).result.content[0].text);
      assert.equal(mNt2.status, 'OK', JSON.stringify(mNt2));
      assert.equal(maxDialogs, 1, 'second identical node_test in maximum mode must reuse explicit bounded grant');

      // npm_script: first call prompts & creates grant, second call reuses grant without prompting
      const mNpm1 = JSON.parse(JSON.parse((await postMax(cMax.token, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'npm_script', cwd: '.', script: 'test' } } }, sidM)).body).result.content[0].text);
      assert.equal(mNpm1.status, 'OK', JSON.stringify(mNpm1));
      assert.equal(maxDialogs, 2);
      const mNpm2 = JSON.parse(JSON.parse((await postMax(cMax.token, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'maple_dev_check', arguments: { repo: repoId, operation: 'npm_script', cwd: '.', script: 'test' } } }, sidM)).body).result.content[0].text);
      assert.equal(mNpm2.status, 'OK', JSON.stringify(mNpm2));
      assert.equal(maxDialogs, 2, 'second identical npm_script in maximum mode must reuse explicit bounded grant');
    } finally {
      await hubMax.close({ shutdownRuntime: true });
    }
  } finally {
    if (prevAudit === undefined) delete process.env.MAPLE_AUDIT_DIR; else process.env.MAPLE_AUDIT_DIR = prevAudit;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
