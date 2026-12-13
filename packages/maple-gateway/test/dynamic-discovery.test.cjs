'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const volumePolicy = require('../src/volume-policy.cjs');
const { loadRepoConfig } = require('../src/config-loader.cjs');
const discovery = require('../src/discovery.cjs');
const { createProjectSelection } = require('../src/project-selection.cjs');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { buildRepositoryTestConstraints } = require('../src/test-target-discovery.cjs');

function makeSafeDir(prefix) {
  // Create under package dir (non-AppData, non-Temp) so real NTFS paths pass denylist
  const dir = path.join(path.resolve(__dirname, '..'), `${prefix}-${Math.random().toString(16).slice(2, 10)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function initGitRepo(dir, branch = 'feat/test-branch') {
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, shell: false });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(['init', '-b', branch]);
  git(['config', 'user.email', 'test@maple.local']);
  git(['config', 'user.name', 'Maple Test']);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.cjs'), 'module.exports = 1;\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  return git(['rev-parse', 'HEAD']);
}

test('repository development grants automatically pin discovered test files and package test scripts without manual target selection', () => {
  const base = makeSafeDir('test-repo-test-manifest');
  const repo = path.join(base, 'WorkspaceRepo');
  try {
    fs.mkdirSync(repo, { recursive: true });
    initGitRepo(repo, 'feat/test-manifest');
    fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'packages', 'ui', 'test'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({
      scripts: { test: 'node --test', build: 'vite build', lint: 'eslint .' }
    }));
    fs.writeFileSync(path.join(repo, 'packages', 'ui', 'package.json'), JSON.stringify({
      scripts: { 'test:unit': 'node --test', typecheck: 'tsc --noEmit' }
    }));
    const rootTest = path.join(repo, 'test', 'root.test.cjs');
    const nestedTest = path.join(repo, 'packages', 'ui', 'test', 'ui.test.mjs');
    fs.writeFileSync(rootTest, "module.exports = true;\n");
    fs.writeFileSync(nestedTest, "export const ok = true;\n");

    const result = buildRepositoryTestConstraints({
      capability: 'tests.run',
      canonicalPath: repo,
      branch: 'feat/test-manifest'
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.summary.targetCount, 4);
    assert.equal(result.summary.packageScriptCount, 2);
    assert.equal(result.summary.nodeTestCount, 2);
    assert.deepEqual(result.constraints.allowedTestOps, ['node_test', 'npm_script']);
    assert.deepEqual(result.constraints.allowedNpmScripts, ['test', 'test:unit']);
    assert.equal(result.constraints.recipeHashes.length, 4);
    assert.equal(result.constraints.recipeManifestHash.length, 64);
    assert.ok(!result.targets.some(target => target.script === 'build' || target.script === 'lint' || target.script === 'typecheck'));

    const originalManifest = result.constraints.recipeManifestHash;
    fs.appendFileSync(rootTest, '// recipe changed\n');
    const changed = buildRepositoryTestConstraints({
      capability: 'tests.run',
      canonicalPath: repo,
      branch: 'feat/test-manifest'
    });
    assert.equal(changed.ok, true);
    assert.notEqual(changed.constraints.recipeManifestHash, originalManifest, 'changed test content must produce a new approved manifest');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('repository test discovery fails closed instead of silently approving a truncated target list', () => {
  const base = makeSafeDir('test-repo-test-manifest-cap');
  const repo = path.join(base, 'WorkspaceRepo');
  try {
    fs.mkdirSync(repo, { recursive: true });
    initGitRepo(repo, 'feat/test-manifest-cap');
    const testDir = path.join(repo, 'test');
    fs.mkdirSync(testDir, { recursive: true });
    for (let index = 0; index < 101; index++) {
      fs.writeFileSync(path.join(testDir, `extra-${String(index).padStart(3, '0')}.test.cjs`), 'module.exports = true;\n');
    }
    const result = buildRepositoryTestConstraints({
      capability: 'tests.run',
      canonicalPath: repo,
      branch: 'feat/test-manifest-cap'
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'test_target_discovery_truncated');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('volume-policy enforces fixed-drive default, removable opt-in, network/UNC blocks, and sensitive-path exclusions', () => {
  const mockDrives = () => [
    { root: 'C:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true },
    { root: 'E:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true },
    { root: 'F:\\', driveType: volumePolicy.DRIVE_TYPE.REMOVABLE, isReady: true },
    { root: 'Z:\\', driveType: volumePolicy.DRIVE_TYPE.NETWORK, isReady: true },
    { root: 'G:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: false }
  ];

  // Fixed drives allowed
  assert.equal(volumePolicy.checkVolumeAllowed('C:\\', { driveProbe: mockDrives }).allowed, true);
  assert.equal(volumePolicy.checkVolumeAllowed('E:\\', { driveProbe: mockDrives }).allowed, true);

  // Network & offline drives blocked
  assert.deepEqual(volumePolicy.checkVolumeAllowed('Z:\\', { driveProbe: mockDrives }), { allowed: false, reason: 'network_drive_blocked' });
  assert.deepEqual(volumePolicy.checkVolumeAllowed('G:\\', { driveProbe: mockDrives }), { allowed: false, reason: 'volume_unavailable' });

  // Removable blocked by default, allowed only on explicit opt-in
  assert.deepEqual(volumePolicy.checkVolumeAllowed('F:\\', { driveProbe: mockDrives }), { allowed: false, reason: 'removable_drive_not_enabled' });
  assert.equal(volumePolicy.checkVolumeAllowed('F:\\', { allowRemovable: true, driveProbe: mockDrives }).allowed, true);

  // UNC paths, drive roots, and sensitive dirs blocked
  assert.throws(() => volumePolicy.validateRepositoryPath('\\\\server\\share\\repo', { driveProbe: mockDrives }), /network_or_unc_path_blocked/);
  assert.throws(() => volumePolicy.validateRepositoryPath('E:\\', { driveProbe: mockDrives }), /invalid_project_path|excluded_project_path/);
  assert.throws(() => volumePolicy.validateRepositoryPath('C:\\Users\\DELL', { driveProbe: mockDrives, userProfile: 'C:\\Users\\DELL' }), /excluded_project_path/);
  assert.throws(() => volumePolicy.validateRepositoryPath('C:\\Windows\\System32\\repo', { driveProbe: mockDrives }), /excluded_project_path/);
  assert.throws(() => volumePolicy.validateRepositoryPath('C:\\Users\\DELL\\.ssh\\repo', { driveProbe: mockDrives }), /excluded_project_path/);
  assert.throws(() => volumePolicy.validateRepositoryPath('C:\\Users\\DELL\\.gemini\\repo', { driveProbe: mockDrives }), /excluded_project_path/);
});

test('config-loader reports clear diagnostics for missing and malformed repos.json', () => {
  const base = makeSafeDir('test-cfg');
  try {
    const missing = loadRepoConfig({ candidates: [path.join(base, 'does-not-exist.json')], env: process.env });
    assert.equal(missing.configStatus, 'DEFAULT_DYNAMIC_LOCAL_DRIVES');
    assert.ok(missing.configWarning);
    assert.equal(missing.discovery.dynamicLocalDrives, true);
    assert.equal(missing.discovery.allowRemovableDrives, false);

    const badFile = path.join(base, 'bad-repos.json');
    fs.writeFileSync(badFile, '{ not valid json');
    const malformed = loadRepoConfig({ candidates: [badFile], env: process.env });
    assert.equal(malformed.configStatus, 'MALFORMED_CONFIG_FALLBACK');
    assert.match(malformed.configWarning, /Malformed repos\.json/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('dynamic direct-path lookup/select works without repos.json and discovery supports find, bounds, cancellation, and stale-cache pruning', async () => {
  const base = makeSafeDir('test-dyn');
  const repoA = path.join(base, 'AlphaProject');
  const repoB = path.join(base, 'BetaService');
  const indexPath = path.join(base, 'repo-index.json');
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });

  const driveRoot = path.win32.parse(path.resolve(base)).root;
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(repoA, 'feat/alpha');
    initGitRepo(repoB, 'feat/beta');

    // 1. Direct lookup & select without any repos.json
    const cfg = loadRepoConfig({ candidates: [path.join(base, 'missing.json')], env: process.env });
    const selection = createProjectSelection({
      repoConfig: cfg,
      discovery,
      refresh: () => {},
      driveProbe: mockDrives
    });

    const looked = await selection.handle({ action: 'lookup', path: repoA });
    assert.equal(looked.status, 'OK', `lookup failed: ${JSON.stringify(looked)}`);
    assert.equal(looked.executionAuthorized, false);
    assert.equal(looked.project.name, 'AlphaProject');
    assert.equal(looked.project.branch, 'feat/alpha');
    assert.equal(looked.project.clean, true);
    assert.equal(looked.project.readAccess, 'AVAILABLE');
    assert.equal(looked.project.editAuthorization, 'RANK_2_REQUIRED_PER_REPO_BRANCH');
    assert.equal(looked.project.testAuthorization, 'FRESH_EXACT_APPROVAL_REQUIRED');

    // 2. Bounded scan & find across explicit root
    const scanCfg = { enabled: true, dynamicLocalDrives: false, roots: [base], exclusions: [], maxDepth: 3 };
    const found = discovery.findRepositories('Beta', scanCfg, { driveProbe: mockDrives, indexPath });
    assert.equal(found.status, 'OK');
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].name, 'BetaService');
    const foundByParentPath = discovery.findRepositories(path.basename(base), scanCfg, { driveProbe: mockDrives });
    assert.equal(foundByParentPath.matches.length, 2, 'search should match parent-folder path segments as well as repository names');

    // 3. Cancellation via AbortController
    const ac = new AbortController();
    ac.abort();
    const aborted = discovery.scanRepositories(scanCfg, { signal: ac.signal, driveProbe: mockDrives, indexPath: null });
    assert.equal(aborted.cancelled, true);
    assert.equal(aborted.visited, 0);

    // 4. Cache write + moved/deleted repo pruning (never trust stale cache!)
    discovery.writeCachedRepos(indexPath, {
      a: { path: repoA },
      b: { path: repoB }
    });
    fs.rmSync(repoB, { recursive: true, force: true });
    const revalidated = discovery.readValidCachedRepos(indexPath, { driveProbe: mockDrives });
    assert.equal(revalidated.pruned, 1, 'deleted/moved repo must be pruned from cache');
    assert.equal(Object.keys(revalidated.repos).length, 1);
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('repository folder browser stays inside configured roots and filters sensitive folders and symlinks', () => {
  const base = makeSafeDir('test-browse');
  const repo = path.join(base, 'Workspace', 'BrowserRepo');
  const ordinary = path.join(base, 'Workspace', 'Notes');
  const sensitive = path.join(base, 'Workspace', '.ssh');
  const secrets = path.join(base, 'Workspace', 'secrets');
  const scanCfg = { enabled: true, dynamicLocalDrives: false, roots: [base], exclusions: [], maxDepth: 4 };
  const driveRoot = path.win32.parse(path.resolve(base)).root;
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(ordinary, { recursive: true });
    fs.mkdirSync(sensitive, { recursive: true });
    fs.mkdirSync(secrets, { recursive: true });
    initGitRepo(repo, 'feat/browser');

    const roots = discovery.browseDirectories(undefined, scanCfg, { driveProbe: mockDrives });
    assert.equal(roots.status, 'OK');
    assert.equal(roots.entries.length, 1);
    assert.equal(roots.entries[0].path.toLowerCase(), fs.realpathSync.native(base).toLowerCase());
    assert.equal(roots.executionAuthorized, false);

    const first = discovery.browseDirectories(base, scanCfg, { driveProbe: mockDrives });
    assert.equal(first.status, 'OK');
    assert.ok(first.entries.some(entry => entry.name === 'Workspace'));
    assert.ok(!first.entries.some(entry => entry.name === '.ssh' || entry.name === 'secrets'));

    const workspace = discovery.browseDirectories(path.join(base, 'Workspace'), scanCfg, { driveProbe: mockDrives });
    assert.equal(workspace.status, 'OK');
    assert.ok(workspace.entries.some(entry => entry.name === 'BrowserRepo' && entry.isGitRepository));
    assert.ok(workspace.entries.some(entry => entry.name === 'Notes' && !entry.isGitRepository));
    assert.ok(!workspace.entries.some(entry => entry.name === '.ssh' || entry.name === 'secrets'));

    const repoContents = discovery.browseDirectories(repo, scanCfg, { driveProbe: mockDrives });
    assert.equal(repoContents.status, 'OK');
    assert.ok(repoContents.entries.some(entry => entry.name === 'src'));

    const traversal = discovery.browseDirectories(path.dirname(base), scanCfg, { driveProbe: mockDrives });
    assert.equal(traversal.status, 'BLOCKED', 'paths outside configured roots must be rejected');

    const sensitivePath = discovery.browseDirectories(sensitive, scanCfg, { driveProbe: mockDrives });
    assert.equal(sensitivePath.status, 'BLOCKED', 'sensitive folders must not be browsable directly');

    const linkPath = path.join(base, 'Workspace', 'LinkedNotes');
    try {
      fs.symlinkSync(ordinary, linkPath, 'junction');
      const withLink = discovery.browseDirectories(path.join(base, 'Workspace'), scanCfg, { driveProbe: mockDrives });
      assert.ok(!withLink.entries.some(entry => entry.name === 'LinkedNotes'), 'junctions must not be listed');
      assert.equal(discovery.browseDirectories(linkPath, scanCfg, { driveProbe: mockDrives }).status, 'BLOCKED');
    } catch (err) {
      if (!['EPERM', 'EACCES', 'UNKNOWN'].includes(err?.code)) throw err;
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('per-repository Rank 2 isolation with ordinary branch-switch reuse: grant on Repo A cannot authorize Repo B, but a branch switch on Repo A reuses the grant', async () => {
  const base = makeSafeDir('test-iso');
  const repoA = path.join(base, 'RepoA');
  const repoB = path.join(base, 'RepoB');
  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });

  try {
    initGitRepo(repoA, 'feat/branch-1');
    initGitRepo(repoB, 'feat/branch-b');

    let approvals = 0;
    let allowNext = true;
    const seenLabels = [];
    const dispatcher = createDevRankDispatcher({
      repoConfig: { repositories: { repoa: { path: repoA }, repob: { path: repoB } } },
      workspaceMode: false, // Exact canonical repository + branch scoping
      resolveRequester: () => 'd'.repeat(64),
      approve: async (details) => {
        approvals += 1;
        seenLabels.push(details?.workspaceLabel || null);
        return allowNext ? { status: 'ALLOW_RANK' } : { status: 'DENY' };
      },
      approveTest: async () => ({ status: 'DENIED' }),
      invoke: (name) => ({ status: 'OK', tool: name })
    });

    // 1. Approve Rank 2 on RepoA @ feat/branch-1 (1 approval)
    const editA1 = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'repoa', path: 'src/index.cjs', oldText: '1', newText: '2'
    });
    assert.equal(editA1.status, 'OK');
    assert.equal(approvals, 1);
    assert.equal(seenLabels[0], `Repository repoa (${repoA}) @ feat/branch-1`);

    // 2. Second edit on SAME RepoA @ feat/branch-1 reuses grant (still 1 approval)
    const editA2 = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'repoa', path: 'src/index.cjs', oldText: '2', newText: '3'
    });
    assert.equal(editA2.status, 'OK');
    assert.equal(approvals, 1);

    // 3. Edit on DIFFERENT RepoB MUST NOT reuse RepoA's grant (triggers fresh approval; deny fails closed)
    allowNext = false;
    const editB = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'repob', path: 'src/index.cjs', oldText: '1', newText: '2'
    });
    assert.equal(editB.status, 'BLOCKED');
    assert.equal(approvals, 2, 'RepoB must require its own approval');
    assert.equal(seenLabels[1], `Repository repob (${repoB}) @ feat/branch-b`);

    // 4. Switch RepoA to a DIFFERENT branch: the workspace grant is repository-scoped,
    // so ordinary branch switching REUSES the grant (no new approval). Live branch/HEAD
    // are still revalidated per operation by lookup()/targetAllowed().
    const co = spawnSync('git', ['checkout', '-b', 'feat/branch-2'], { cwd: repoA, encoding: 'utf8', windowsHide: true, shell: false });
    assert.equal(co.status, 0, co.stderr);
    const editAOtherBranch = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'repoa', path: 'src/index.cjs', oldText: '1', newText: '4'
    });
    assert.equal(editAOtherBranch.status, 'OK');
    assert.equal(approvals, 2, 'branch switch on the same repository reuses the workspace grant');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('probeWindowsDrives does not poison cache on transient empty probe result', () => {
  volumePolicy.clearDriveCache();
  try {
    const good = [{ root: 'C:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    const first = volumePolicy.probeWindowsDrives({ now: 1000, execProbe: () => good });
    assert.equal(first.length, 1);
    assert.equal(first[0].root, 'C:\\');

    // Expire cache (>60s later) and simulate transient empty probe failure
    const afterTransient = volumePolicy.probeWindowsDrives({ now: 100000, execProbe: () => [] });
    assert.equal(afterTransient.length, 1, 'transient empty probe must not poison cache');
    assert.equal(afterTransient[0].root, 'C:\\');

    // Next call after transient failure retries and picks up updated drives
    const updated = [
      { root: 'C:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true },
      { root: 'E:\\', driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }
    ];
    const recovered = volumePolicy.probeWindowsDrives({ now: 100001, execProbe: () => updated });
    assert.equal(recovered.length, 2);
  } finally {
    volumePolicy.clearDriveCache();
  }
});

test('real Windows NTFS junction to a valid repository is rejected by volumePolicy', { skip: process.platform !== 'win32' }, () => {
  const base = makeSafeDir('test-junc');
  const targetRepo = path.join(base, 'RealTargetRepo');
  const junctionDir = path.join(base, 'JunctionToRepo');
  fs.mkdirSync(targetRepo, { recursive: true });
  const driveRoot = path.win32.parse(path.resolve(base)).root;
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  try {
    initGitRepo(targetRepo, 'feat/junc');
    fs.symlinkSync(targetRepo, junctionDir, 'junction');
    assert.equal(fs.lstatSync(junctionDir).isSymbolicLink(), true, 'NTFS junction must be detected as reparse point / symlink');

    // Direct junction path must be rejected
    assert.throws(
      () => volumePolicy.validateRepositoryPath(junctionDir, { driveProbe: mockDrives }),
      /unsafe_project_directory/
    );

    // Path inside junction must also be rejected via ancestor check
    assert.throws(
      () => volumePolicy.validateRepositoryPath(path.join(junctionDir, 'src'), { driveProbe: mockDrives }),
      /unsafe_project_directory/
    );

    // Meanwhile the real target repository itself remains valid
    const valid = volumePolicy.validateRepositoryPath(targetRepo, { driveProbe: mockDrives });
    assert.equal(valid.toLowerCase(), fs.realpathSync.native(targetRepo).toLowerCase());
  } finally {
    try { fs.rmdirSync(junctionDir); } catch {}
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('isolated stdio server routes maple_dev_repos find and refresh:true cleanly while keeping 50 tools', () => {
  const base = makeSafeDir('test-stdio');
  const localAppData = path.join(base, 'LocalAppData');
  const reposRoot = path.join(base, 'Workspaces');
  const targetRepo = path.join(reposRoot, 'StdioTargetRepo');
  fs.mkdirSync(path.join(localAppData, 'Maple'), { recursive: true });
  fs.mkdirSync(targetRepo, { recursive: true });

  const serverPath = path.resolve(__dirname, '..', 'src', 'server.cjs');

  try {
    initGitRepo(targetRepo, 'feat/stdio');
    fs.writeFileSync(path.join(localAppData, 'Maple', 'repos.json'), JSON.stringify({
      schema: 'maple.dev.repos/0.2',
      repositories: {},
      discovery: {
        enabled: true,
        dynamicLocalDrives: false,
        roots: [reposRoot],
        maxDepth: 2
      }
    }));

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'maple-test', version: '1.0.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { action: 'find', query: 'StdioTarget' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: { refresh: true } } }
    ];

    const res = spawnSync(process.execPath, [serverPath], {
      cwd: base,
      env: {
        ...process.env,
        LOCALAPPDATA: localAppData,
        MAPLE_LONG_TASKS: '1',
        MAPLE_DURABLE_JOBS: '1',
        MAPLE_OWNER_TRANSPORT_GRANT: '0',
        MAPLE_FEEDBACK_ENABLED: '1',
        MAPLE_FEEDBACK_READ_ENABLED: '1'
      },
      input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });

    assert.equal(res.status, 0, `server.cjs failed: status=${res.status} err=${res.error?.message || ''} stderr=${res.stderr}`);
    const messages = res.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const byId = new Map(messages.map(m => [m.id, m]));

    assert.ok(byId.get(1)?.result?.serverInfo, 'initialize must succeed');
    assert.equal(byId.get(2)?.result?.tools?.length, 50, 'gateway must expose all 50 tools');

    const findRes = byId.get(3);
    assert.equal(findRes?.result?.isError, false, `find error: ${JSON.stringify(findRes)}`);
    const findPayload = JSON.parse(findRes.result.content[0].text);
    assert.equal(findPayload.status, 'OK');
    assert.equal(findPayload.matches.length, 1);
    assert.equal(findPayload.matches[0].name, 'StdioTargetRepo');

    const refreshRes = byId.get(4);
    assert.equal(refreshRes?.result?.isError, false, `refresh error: ${JSON.stringify(refreshRes)}`);
    const refreshPayload = JSON.parse(refreshRes.result.content[0].text);
    assert.equal(refreshPayload.status, 'OK');
    assert.equal(refreshPayload.discovery.fromCache, false);
    assert.ok(refreshPayload.repos.some(r => r.path.toLowerCase() === fs.realpathSync.native(targetRepo).toLowerCase()));
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
