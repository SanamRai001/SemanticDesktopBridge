'use strict';
// =============================================================================
// MVP Acceptance: one Rank 2 repository-scoped grant completes a small dev task
// through the REAL production authorization -> execution pipeline.
//
// What this test proves
// ---------------------
//   * One temporary Rank 2 grant is minted through the production broker /
//     dispatcher path (createDevRankDispatcher.mintWorkspaceGrant ->
//     broker.mintWorkspaceGrant, the same path the Control Center workspace-
//     grants endpoint uses).
//   * The grant is bound to a verified requester principal derived by the real
//     requester-principal derivation (the same function the runtime uses for an
//     authenticated HTTP requester).
//   * Authorized `source.edit` (create + replace) and `tests.run` (node_test)
//     actually execute against the repo through the REAL invoke from
//     operations.cjs: files are written on disk, `node --test` really runs,
//     and a predictable first-run test failure is corrected through the
//     authorized replace path and rerun to green WITHOUT any new approval or
//     grant (broker check reuses the standing grant).
//   * Final file contents and the real `git diff` are verified.
//   * Execution audit receipts (operations.cjs `audit()`) record every
//     authorized operation and its outcome.
//   * Isolation: another requester and another repository cannot reuse the
//     grant without their own fresh owner consent (owner denies here -> DENIED,
//     and no grant is minted). Missing identity fails closed.
//   * Protected-branch restriction (main/master/production/release) is denied
//     before any dialog (rank policy DENY protected_branch).
//   * The temporary grant is revoked through the production revokeRepository
//     lifecycle and the broker is left empty.
//
// What this test does NOT prove (boundaries)
// ------------------------------------------
//   * It exercises the dispatcher/broker authorization-adapter, not the HTTP
//     transport/authz-engine/grantStore path (that path is covered by
//     authz-phase2, rank-session-attestation, and authorization-contract
//     suites). The human consent channel (approve/approveTest) is injected, as
//     in every existing dispatcher test; the authorization DECISION and the
//     EXECUTION are real production code.
//   * `git.stage` is intentionally NOT used (minimum capabilities: source.edit
//     + tests.run only).
//   * No credentials, network, external services, or dependency install.
// =============================================================================
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const test = require('node:test');

// ---- Hermetic environment: keep all side effects inside one temp base -------
// Must run BEFORE requiring src modules so operations.cjs loads the disposable
// repoConfig (MAPLE_REPOS_CONFIG) and writes execution receipts into the temp
// LOCALAPPDATA instead of the real user profile.
const HERMETIC_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-mvp-base-'));
process.env.MAPLE_REPOS_CONFIG = path.join(HERMETIC_BASE, 'repos.json');
process.env.LOCALAPPDATA = path.join(HERMETIC_BASE, 'LocalAppData');

// Remove the test-runner child marker so the gateway's spawned `node --test`
// REALLY executes the fixture (a production gateway process does not carry this
// variable; without removal Node would skip the inner test file with a
// recursive-run warning and exit 0, masking the recoverable failure).
const PREV_NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT;
delete process.env.NODE_TEST_CONTEXT;

const repoAPath = path.join(HERMETIC_BASE, 'repoA');
const repoBPath = path.join(HERMETIC_BASE, 'repoB');

fs.writeFileSync(process.env.MAPLE_REPOS_CONFIG, JSON.stringify({
  schema: 'maple.dev.repos/0.4',
  repositories: {
    mvp: { path: repoAPath },
    mvp2: { path: repoBPath }
  },
  discovery: { enabled: false }
}));

const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { derivePrincipal, SOURCE } = require('../src/requester-principal.cjs');
const { invoke } = require('../src/operations.cjs');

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
  // Parent directories must exist for scopedFile's realpath containment check.
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
}

function sha256Hex(absPath) {
  return createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

test('MVP acceptance: one Rank 2 grant completes a dev task via real authorization->execution (edit, recoverable failure, test pass, diff, audit, isolation)', async t => {
  const counters = { approve: 0, approveTest: 0 };
  let currentPrincipal = null;
  let ownerAllowsInteractive = true; // when false the injected consent channel DENIES

  // identity dispatcher with REAL invoke from operations.cjs, REAL broker and
  // REAL rank policy. Only the human consent channel and the requester supply
  // are injected (both are production-wired dependency injection points).
  const dispatcher = createDevRankDispatcher({
    repoConfig: {
      repositories: { mvp: { path: repoAPath }, mvp2: { path: repoBPath } },
      discovery: { enabled: false }
    },
    resolveRequester: () => currentPrincipal,
    approve: async () => {
      counters.approve += 1;
      return { status: ownerAllowsInteractive ? 'ALLOW_RANK' : 'DENIED' };
    },
    approveTest: async () => {
      counters.approveTest += 1;
      return { status: 'APPROVED' };
    },
    invoke
  });
  t.after(() => { try { dispatcher.shutdown(); } catch {} });

  try {
    // ---------------------------------------------------------------------
    // Fixture repositories on a NON-protected branch.
    // ---------------------------------------------------------------------
    initRepo(repoAPath);
    initRepo(repoBPath);

    // Verified requester principals (same derivation the runtime uses for an
    // authenticated HTTP requester: HUB_DIRECT client id + credential generation).
    const principalA = derivePrincipal({ source: SOURCE.HUB_DIRECT, clientId: 'mvp-client-a', generation: 1 });
    const principalB = derivePrincipal({ source: SOURCE.HUB_DIRECT, clientId: 'mvp-client-b', generation: 1 });
    assert.ok(principalA && principalB && principalA !== principalB, 'principals must be distinct');

    // ---------------------------------------------------------------------
    // 1. Mint ONE temporary Rank 2 repository-scoped grant (production broker/
    //    dispatcher path). No interactive approval is used.
    // ---------------------------------------------------------------------
    currentPrincipal = principalA;
    const mint = dispatcher.mintWorkspaceGrant({ principal: principalA, repoId: 'mvp', rank: 2, ttlMs: 8 * 60 * 60 * 1000 });
    assert.equal(mint.status, 'ALLOW', JSON.stringify(mint));
    assert.equal(mint.approvalMode, 'RANK');
    assert.equal(mint.repoId, 'mvp');
    let grants = dispatcher.listGrants();
    assert.equal(grants.length, 1, 'exactly one grant after mint');
    assert.equal(grants[0].principal, principalA);
    assert.equal(grants[0].repository, 'mvp');
    assert.ok(grants[0].actions.includes('source.edit'));
    assert.ok(grants[0].actions.includes('tests.run'));
    assert.equal(counters.approve, 0, 'mint is owner-consent channel, not interactive dialog');

    // ---------------------------------------------------------------------
    // 2. Authorized source.edit: create a small (intentionally buggy) module.
    // ---------------------------------------------------------------------
    const buggyMath = 'function add(a, b) {\n  return 0;\n}\nmodule.exports = { add };\n';
    const rCreate = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'math.js', content: buggyMath
    });
    assert.equal(rCreate.status, 'OK', JSON.stringify(rCreate));
    assert.equal(rCreate.authorizationMode, 'RANK');
    assert.equal(rCreate.developmentGrantActive, true);
    assert.equal(fs.readFileSync(path.join(repoAPath, 'math.js'), 'utf8'), buggyMath, 'file actually written on disk');
    // Track the buggy module as the baseline so the fix is visible in `git diff`.
    git(repoAPath, ['add', 'math.js']);
    git(repoAPath, ['commit', '-m', 'feat: add math (buggy)']);

    // ---------------------------------------------------------------------
    // 3. Authorized source.edit: create the test fixture (no dependency install).
    // ---------------------------------------------------------------------
    const testSource = [
      "const test = require('node:test');",
      "const assert = require('node:assert/strict');",
      "const { add } = require('./math.js');",
      "test('add sums two numbers', () => {",
      '  assert.equal(add(2, 3), 5);',
      '});',
      ''
    ].join('\n');
    const rTestCreate = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'math.test.cjs', content: testSource
    });
    assert.equal(rTestCreate.status, 'OK', JSON.stringify(rTestCreate));
    assert.equal(fs.readFileSync(path.join(repoAPath, 'math.test.cjs'), 'utf8'), testSource);

    // ---------------------------------------------------------------------
    // 4. Authorized tests.run: first run FAILS predictably (buggy math.js).
    //    This is the recoverable-failure signal: FAILED / check_failed.
    // ---------------------------------------------------------------------
    const rFail = await dispatcher.dispatch('maple_dev_check', {
      repo: 'mvp', operation: 'node_test', path: 'math.test.cjs'
    });
    assert.equal(rFail.status, 'FAILED', JSON.stringify(rFail));
    assert.equal(rFail.reason, 'check_failed');
    assert.match(rFail.output || '', /AssertionError|fail 1/);
    assert.equal(rFail.developmentGrantActive, true);
    assert.equal(counters.approve, 0, 'no approval consumed by the failing run');
    assert.equal(counters.approveTest, 0, 'no fresh exact test approval consumed');

    // ---------------------------------------------------------------------
    // 5. Correct through the AUTHORIZED path (replaceText) and rerun.
    //    The rerun must pass with NO new grant / approval.
    // ---------------------------------------------------------------------
    const beforeFix = sha256Hex(path.join(repoAPath, 'math.js'));
    const rFix = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'mvp', path: 'math.js', expectedSha256: beforeFix,
      oldText: 'return 0;', newText: 'return a + b;'
    });
    assert.equal(rFix.status, 'OK', JSON.stringify(rFix));
    assert.equal(rFix.execution, 'SCOPED_FILE_EDIT');
    assert.equal(fs.readFileSync(path.join(repoAPath, 'math.js'), 'utf8'),
      'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n',
      'fix applied on disk');

    const rPass = await dispatcher.dispatch('maple_dev_check', {
      repo: 'mvp', operation: 'node_test', path: 'math.test.cjs'
    });
    assert.equal(rPass.status, 'OK', JSON.stringify(rPass));
    assert.match(rPass.output || '', /\bpass 1\b/);
    assert.equal(rPass.authorizationMode, 'RANK', 'rerun reuses the standing Rank 2 grant');
    assert.equal(rPass.developmentGrantActive, true);

    // No new approval/grant was needed across create -> fail -> fix -> pass.
    assert.equal(counters.approve, 0, 'zero interactive approvals across the whole workflow');
    assert.equal(counters.approveTest, 0);
    grants = dispatcher.listGrants();
    assert.equal(grants.length, 1, 'still exactly one grant');
    assert.equal(grants[0].principal, principalA);

    // ---------------------------------------------------------------------
    // 6. Final file contents + actual `git diff` evidence.
    // ---------------------------------------------------------------------
    const statusOut = git(repoAPath, ['status', '--porcelain']);
    assert.match(statusOut, /M math\.js/);
    assert.match(statusOut, /\?\? math\.test\.cjs/);
    const diffOut = git(repoAPath, ['diff', '--', 'math.js']);
    assert.match(diffOut, /-.*return 0;/);
    assert.match(diffOut, /\+.*return a \+ b;/);

    // ---------------------------------------------------------------------
    // 7. Execution audit receipts (real operations.cjs audit()).
    // ---------------------------------------------------------------------
    const receiptsPath = path.join(process.env.LOCALAPPDATA, 'Maple', 'dev-bridge', 'receipts.jsonl');
    assert.ok(fs.existsSync(receiptsPath), 'receipts file must exist');
    const receipts = fs.readFileSync(receiptsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const seen = receipts.map(r => [r.tool, r.status]);
    assert.deepEqual(seen.filter(([t]) => t === 'maple_dev_create_file'), [
      ['maple_dev_create_file', 'OK'],
      ['maple_dev_create_file', 'OK']
    ]);
    assert.deepEqual(seen.filter(([t]) => t === 'maple_dev_replace_text'), [
      ['maple_dev_replace_text', 'OK']
    ]);
    const checkReceipts = seen.filter(([t]) => t === 'maple_dev_check');
    assert.deepEqual(checkReceipts[0], ['maple_dev_check', 'FAILED']);
    assert.deepEqual(checkReceipts[1], ['maple_dev_check', 'OK']);
    assert.ok(receipts.every(r => r.schema === 'maple.dev.receipt/0.2' && r.repo === 'mvp'));

    // ---------------------------------------------------------------------
    // 8. Isolation: another requester cannot reuse the grant.
    //    Owner denies -> B is refused and no second grant is minted.
    // ---------------------------------------------------------------------
    const approveBeforeB = counters.approve;
    const grantsBeforeB = dispatcher.listGrants().length;
    currentPrincipal = principalB;
    ownerAllowsInteractive = false;
    const rB = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'src/b.cjs', content: 'module.exports = 2;\n'
    });
    assert.equal(rB.status, 'BLOCKED', JSON.stringify(rB));
    assert.match(rB.reason, /owner_declined/);
    assert.equal(counters.approve, approveBeforeB + 1, 'B required its own (denied) owner consent');
    assert.equal(dispatcher.listGrants().length, grantsBeforeB, 'no grant minted for B');
    currentPrincipal = principalA;
    ownerAllowsInteractive = true;

    // ---------------------------------------------------------------------
    // 9. Isolation: another repository cannot reuse the grant.
    // ---------------------------------------------------------------------
    const approveBeforeRepoB = counters.approve;
    const grantsBeforeRepoB = dispatcher.listGrants().length;
    ownerAllowsInteractive = false;
    const rRepoB = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp2', path: 'src/math.cjs', content: 'module.exports = 3;\n'
    });
    assert.equal(rRepoB.status, 'BLOCKED', JSON.stringify(rRepoB));
    assert.match(rRepoB.reason, /owner_declined/);
    assert.equal(counters.approve, approveBeforeRepoB + 1, 'repo B required its own (denied) owner consent');
    assert.equal(dispatcher.listGrants().length, grantsBeforeRepoB, 'grant remains scoped to mvp only');
    ownerAllowsInteractive = true;

    // ---------------------------------------------------------------------
    // 10. Missing requester identity fails closed (no dialog, no grant).
    // ---------------------------------------------------------------------
    currentPrincipal = null;
    const approveBeforeNoId = counters.approve;
    const rNoId = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'src/noid.cjs', content: 'module.exports = 4;\n'
    });
    assert.equal(rNoId.status, 'BLOCKED', JSON.stringify(rNoId));
    assert.match(rNoId.reason, /requester/);
    assert.equal(counters.approve, approveBeforeNoId, 'no dialog without a verified identity');
    currentPrincipal = principalA;

    // ---------------------------------------------------------------------
    // 11. Protected-branch restriction (DENY before any dialog).
    // ---------------------------------------------------------------------
    git(repoAPath, ['checkout', '-b', 'main']);
    const approveBeforeProtected = counters.approve;
    const rProtected = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'src/protected.cjs', content: 'module.exports = 5;\n'
    });
    assert.equal(rProtected.status, 'BLOCKED', JSON.stringify(rProtected));
    assert.match(rProtected.reason, /protected_branch/);
    assert.equal(counters.approve, approveBeforeProtected, 'protected branch is denied before consent');
    git(repoAPath, ['checkout', 'dev']);

    // ---------------------------------------------------------------------
    // 12. Cleanup: revoke the temporary grant via the production lifecycle.
    // ---------------------------------------------------------------------
    const revoke = dispatcher.revokeRepository(principalA, 'mvp');
    assert.equal(revoke.status, 'REVOKED');
    assert.equal(revoke.hadGrant, true);
    assert.deepEqual(dispatcher.listGrants(), [], 'broker left empty after revocation');

    // After revocation the standing grant no longer authorizes the operation; a
    // fresh attempt requires brand-new owner consent (denied here -> BLOCKED).
    ownerAllowsInteractive = false;
    const rAfterRevoke = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'mvp', path: 'src/after-revoke.cjs', content: 'module.exports = 6;\n'
    });
    assert.equal(rAfterRevoke.status, 'BLOCKED', JSON.stringify(rAfterRevoke));
    assert.match(rAfterRevoke.reason, /owner_declined|rank_approval_required/);
    assert.deepEqual(dispatcher.listGrants(), [], 'no new grant minted by the post-revoke attempt');
  } finally {
    try { dispatcher.revokeAll(); } catch {}
    if (PREV_NODE_TEST_CONTEXT !== undefined) process.env.NODE_TEST_CONTEXT = PREV_NODE_TEST_CONTEXT;
    else delete process.env.NODE_TEST_CONTEXT;
    try { fs.rmSync(HERMETIC_BASE, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); } catch {}
  }
});
