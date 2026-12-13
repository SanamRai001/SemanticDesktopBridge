'use strict';
// Acceptance tests for the reusable workspace Development grant:
//   1. One owner approval supports >= 30 eligible file edits (create/edit).
//   2. >= 10 test runs reuse the same grant (no fresh exact approval).
//   3. Builds, lint and typechecks reuse the same grant.
//   4. Ordinary branch switching does not require another approval.
//   5. Another requester cannot inherit the grant.
//   6. Another repository cannot inherit the grant.
//   7. Missing identity fails closed (never silently inherits).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, shell: false });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}
function initRepo(repo) {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'feat/autonomy']);
  git(repo, ['config', 'user.email', 'test@maple.local']);
  git(repo, ['config', 'user.name', 'Maple Test']);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'root', scripts: {} }));
  // Parent directories must exist for scopedFile's realpath containment check.
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
}
function makeDispatcher(repoConfig, resolveRequester, counters) {
  return createDevRankDispatcher({
    repoConfig,
    resolveRequester,
    approve: async () => { counters.approve += 1; return { status: 'ALLOW_RANK' }; },
    approveTest: async () => { counters.approveTest += 1; return { status: 'APPROVED' }; },
    invoke: (name, args) => ({ status: 'OK', tool: name, args })
  });
}

test('one Development approval covers 30 edits, 10 tests, builds, lint, typechecks and branch switching', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ws-grant-'));
  try {
    const repo = path.join(base, 'repoA');
    initRepo(repo);
    const repos = { a: { path: repo } };
    const counters = { approve: 0, approveTest: 0 };
    const d = makeDispatcher({ repositories: repos }, () => 'a'.repeat(64), counters);

    // 30 file creates (each is `source.edit`).
    for (let i = 0; i < 30; i++) {
      const r = await d.dispatch('maple_dev_create_file', {
        repo: 'a', path: `src/file-${i}.cjs`, content: `module.exports = ${i};\n`
      });
      assert.equal(r.status, 'OK', `create ${i}: ${JSON.stringify(r)}`);
    }
    assert.equal(counters.approve, 1, 'exactly one approval for 30 creates');
    assert.equal(counters.approveTest, 0);

    // 10 test files + 10 test runs (must reuse the grant, no fresh exact approval).
    for (let i = 0; i < 10; i++) {
      const p = `test/t-${i}.test.cjs`;
      fs.writeFileSync(path.join(repo, p), 'module.exports = true;\n');
      const r = await d.dispatch('maple_dev_check', { repo: 'a', operation: 'node_test', path: p });
      assert.equal(r.status, 'OK', `test ${i}: ${JSON.stringify(r)}`);
    }
    assert.equal(counters.approve, 1, 'tests reuse the same grant');
    assert.equal(counters.approveTest, 0, 'no fresh exact approval used while grant is live');

    // Builds / lint / typecheck reuse the same grant.
    fs.mkdirSync(path.join(repo, 'packages', 'sample'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'packages', 'sample', 'package.json'),
      JSON.stringify({ name: 'sample', scripts: { build: 'echo build', lint: 'echo lint', typecheck: 'echo tc', test: 'echo test' } }));
    for (const script of ['build', 'lint', 'typecheck']) {
      const r = await d.dispatch('maple_dev_check', {
        repo: 'a', operation: 'npm_script', cwd: 'packages/sample', script
      });
      assert.equal(r.status, 'OK', `${script}: ${JSON.stringify(r)}`);
    }
    assert.equal(counters.approve, 1, 'builds/lint/typechecks reuse the same grant');

    // Ordinary branch switch must NOT require a new grant.
    git(repo, ['checkout', '-b', 'feat/other']);
    const moved = await d.dispatch('maple_dev_create_file', {
      repo: 'a', path: 'src/after-switch.cjs', content: 'module.exports = 1;\n'
    });
    assert.equal(moved.status, 'OK', JSON.stringify(moved));
    assert.equal(counters.approve, 1, 'branch switch does not require another approval');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('another requester cannot inherit a workspace grant', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ws-iso-'));
  try {
    const repo = path.join(base, 'repoA');
    initRepo(repo);
    const repos = { a: { path: repo } };
    const c1 = { approve: 0, approveTest: 0 };
    const c2 = { approve: 0, approveTest: 0 };
    const d1 = makeDispatcher({ repositories: repos }, () => 'a'.repeat(64), c1);
    const d2 = makeDispatcher({ repositories: repos }, () => 'b'.repeat(64), c2);

    const r1 = await d1.dispatch('maple_dev_create_file', { repo: 'a', path: 'src/one.cjs', content: 'x\n' });
    assert.equal(r1.status, 'OK');
    assert.equal(c1.approve, 1);

    // Requester 2 must get its own approval; it must not reuse requester 1's grant.
    const r2 = await d2.dispatch('maple_dev_create_file', { repo: 'a', path: 'src/two.cjs', content: 'y\n' });
    assert.equal(r2.status, 'OK');
    assert.equal(c2.approve, 1);
    assert.equal(c1.approve, 1);

    // Requester 1 still reuses its own grant.
    const r1b = await d1.dispatch('maple_dev_create_file', { repo: 'a', path: 'src/three.cjs', content: 'z\n' });
    assert.equal(r1b.status, 'OK');
    assert.equal(c1.approve, 1);
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('another repository cannot inherit a workspace grant', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ws-repo-'));
  try {
    const repoA = path.join(base, 'repoA');
    const repoB = path.join(base, 'repoB');
    initRepo(repoA);
    initRepo(repoB);
    const repos = { a: { path: repoA }, b: { path: repoB } };
    const counters = { approve: 0, approveTest: 0 };
    const d = makeDispatcher({ repositories: repos }, () => 'a'.repeat(64), counters);

    const rA = await d.dispatch('maple_dev_create_file', { repo: 'a', path: 'src/a.cjs', content: 'a\n' });
    assert.equal(rA.status, 'OK');
    assert.equal(counters.approve, 1);

    const rB = await d.dispatch('maple_dev_create_file', { repo: 'b', path: 'src/b.cjs', content: 'b\n' });
    assert.equal(rB.status, 'OK', JSON.stringify(rB));
    assert.equal(counters.approve, 2, 'repository B needs its own approval');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('missing requester identity fails closed (no silent grant, no silent allow)', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ws-noid-'));
  try {
    const repo = path.join(base, 'repoA');
    initRepo(repo);
    const counters = { approve: 0, approveTest: 0 };
    // resolveRequester omitted: identity cannot be established.
    const d = createDevRankDispatcher({
      repoConfig: { repositories: { a: { path: repo } } },
      approve: async () => { counters.approve += 1; return { status: 'ALLOW_RANK' }; },
      approveTest: async () => { counters.approveTest += 1; return { status: 'APPROVED' }; },
      invoke: () => ({ status: 'OK' })
    });
    const r = await d.dispatch('maple_dev_create_file', { repo: 'a', path: 'src/x.cjs', content: 'x\n' });
    assert.equal(r.status, 'BLOCKED');
    assert.ok(/requester/.test(r.reason), r.reason);
    assert.equal(counters.approve, 0, 'no dialog, no grant without verified identity');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
