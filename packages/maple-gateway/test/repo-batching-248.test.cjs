'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createClientOverlayManager } = require('../src/project-selection.cjs');
const {
  resolveExecutionContext,
  parseBatchedGitMetadata,
  readGitMetadataBatchAsync
} = require('../src/project-routing.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

test('Phase 2.4.8 B2: single-process async Git metadata batching handles all repository edge cases without caching mutable HEAD/branch', async () => {
  const base = path.resolve(__dirname, '..');
  const tmpRoot = fs.mkdtempSync(path.join(base, '.tmp-248-git-'));
  const repoDir = path.join(tmpRoot, 'MainRepo');
  const wtDir = path.join(tmpRoot, 'WorktreeRepo');
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-248-nongit-'));

  try {
    fs.mkdirSync(path.join(repoDir, 'src', 'nested'), { recursive: true });
    fs.mkdirSync(nonGitDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 1;\n');

    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'trial@example.invalid']);
    gitSync(repoDir, ['config', 'user.name', 'Maple Trial']);
    gitSync(repoDir, ['add', '-A']);
    gitSync(repoDir, ['commit', '-m', 'initial commit']);
    const head1 = gitSync(repoDir, ['rev-parse', 'HEAD']);

    const overlayManager = createClientOverlayManager({
      repoConfig: { repositories: {}, discovery: { enabled: true } },
      discovery: { identifier: p => `proj-${path.basename(p).toLowerCase()}` }
    });

    // 1. Normal branch + clean working tree
    const rClean = await resolveExecutionContext(
      'maple_dev_read_file',
      { repo: repoDir, path: 'src/app.cjs' },
      { clientId: 'gemini-web', overlayManager }
    );
    assert.equal(rClean.status, 'OK');
    assert.equal(rClean.context.branch, 'main');
    assert.equal(rClean.context.head, head1);
    const repoId = rClean.context.repoId;

    // 2. Dirty working tree still resolves accurately
    fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 2;\n');
    const rDirty = await resolveExecutionContext(
      'maple_dev_read_file',
      { repo: repoId, path: 'src/app.cjs' },
      { clientId: 'gemini-web', overlayManager }
    );
    assert.equal(rDirty.status, 'OK');
    assert.equal(rDirty.context.branch, 'main');
    assert.equal(rDirty.context.head, head1);

    // 3. No stale caching: new commit is observed immediately on next call
    gitSync(repoDir, ['add', '-A']);
    gitSync(repoDir, ['commit', '-m', 'second commit']);
    const head2 = gitSync(repoDir, ['rev-parse', 'HEAD']);
    assert.notEqual(head2, head1);
    const rUpdated = await resolveExecutionContext(
      'maple_dev_read_file',
      { repo: repoId, path: 'src/app.cjs' },
      { clientId: 'gemini-web', overlayManager }
    );
    assert.equal(rUpdated.status, 'OK');
    assert.equal(rUpdated.context.head, head2, 'mutable HEAD must never be served stale');

    // 4. Unusual but valid branch name
    const unusualBranch = 'release/v2.4+hotfix_1';
    gitSync(repoDir, ['checkout', '-b', unusualBranch]);
    const rUnusual = await resolveExecutionContext(
      'maple_dev_read_file',
      { repo: repoId, path: 'src/app.cjs' },
      { clientId: 'gemini-web', overlayManager }
    );
    assert.equal(rUnusual.status, 'OK');
    assert.equal(rUnusual.context.branch, unusualBranch);

    // 5. Git worktree support
    gitSync(repoDir, ['worktree', 'add', '-b', 'wt/feature-248', wtDir]);
    const wtMeta = await readGitMetadataBatchAsync(wtDir);
    assert.ok(wtMeta);
    assert.equal(wtMeta.branch, 'wt/feature-248');
    assert.equal(wtMeta.head, head2);
    assert.equal(path.resolve(wtMeta.top).toLowerCase(), fs.realpathSync.native(wtDir).toLowerCase());

    // 6. Nested path inside repo -> toplevel is repoDir, NOT nested subdir
    const nestedDir = path.join(repoDir, 'src', 'nested');
    const nestedMeta = await readGitMetadataBatchAsync(nestedDir);
    assert.ok(nestedMeta);
    assert.notEqual(path.resolve(nestedMeta.top).toLowerCase(), fs.realpathSync.native(nestedDir).toLowerCase());

    // 7. Detached HEAD -> fails closed with repository_branch_unavailable
    gitSync(repoDir, ['checkout', '--detach', head2]);
    const rDetached = await resolveExecutionContext(
      'maple_dev_read_file',
      { repo: repoId, path: 'src/app.cjs' },
      { clientId: 'gemini-web', overlayManager }
    );
    assert.equal(rDetached.status, 'BLOCKED');
    assert.equal(rDetached.reason, 'repository_branch_unavailable');

    // 8. Invalid (non-git) repository -> null
    assert.equal(await readGitMetadataBatchAsync(nonGitDir), null);

    // 9. Missing Git executable -> null (never throws)
    assert.equal(await readGitMetadataBatchAsync(repoDir, { gitBin: 'nonexistent-git-binary-248' }), null);

    // 10. Parser rejects malformed/truncated output
    assert.equal(parseBatchedGitMetadata('only-two\nlines\n'), null);
    assert.deepEqual(
      parseBatchedGitMetadata(`E:/Repo\n${head2}\nHEAD\n`),
      { top: 'E:/Repo', head: head2, branch: '' }
    );

    // Cleanup worktree cleanly before removing temp root
    gitSync(repoDir, ['checkout', 'main']);
    gitSync(repoDir, ['worktree', 'remove', '--force', wtDir]);
    overlayManager.shutdown();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});
