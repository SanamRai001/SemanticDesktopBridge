'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { normalizeRank2Launch } = require('../src/rank2-cli-routing.cjs');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { createRankWideBroker } = require('../src/rank-wide-broker.cjs');
const { createRankPolicy, RANK } = require('../src/permission-ranks.cjs');
const { stagePin } = require('../src/git-stage-scope.cjs');
const { createRank3ControlGrant } = require('../src/rank3-control-grant.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');

test('permission tiers keep opt-in Rank 2 Git commit/review-push guarded and block protected branches', async () => {
  const policy = createRankPolicy();
  for (const action of ['git.commit', 'git.push_review']) {
    const featDecision = policy.evaluate({
      action,
      resource: { kind: 'repository', id: 'demo', branch: 'feat/demo' },
      path: null
    }, null);
    assert.equal(featDecision.status, 'ASK_RANK', action);
    assert.equal(featDecision.requiredRank, RANK.DEVELOP, action);

    const protectedDecision = policy.evaluate({
      action,
      resource: { kind: 'repository', id: 'demo', branch: 'main' },
      path: null
    }, null);
    assert.equal(protectedDecision.status, 'DENY', `${action} on main`);
  }
  for (const criticalAction of ['git.force_push', 'repository.delete']) {
    assert.throws(() => createRankWideBroker({
      approve: async () => ({ status: 'ALLOW_RANK' }),
      authorizeTarget: () => true,
      eligibleActions: [criticalAction]
    }), /trusted_host_callbacks_required/, criticalAction);
  }
});

test('rank-wide brokers require an explicit action set and never implicitly inherit unrequested actions', async () => {
  const dependencies = {
    approve: async () => ({ status: 'ALLOW_RANK' }),
    authorizeTarget: () => true
  };
  assert.throws(() => createRankWideBroker(dependencies), /trusted_host_callbacks_required/);

  const broker = createRankWideBroker({ ...dependencies, eligibleActions: ['source.edit'] });
  try {
    const requests = [
      { action: 'git.commit', resource: { kind: 'repository', id: 'demo', branch: 'feat/demo' } },
      { action: 'git.push_review', resource: { kind: 'repository', id: 'demo', branch: 'feat/demo' } },
      { action: 'process.start_owned', resource: { kind: 'owned_process', id: 'proc1' } },
      { action: 'desktop.toggle_checkbox', resource: { kind: 'desktop_window', id: 'window1' } }
    ];
    for (const request of requests) {
      const result = await broker.check({ ...request, path: null });
      assert.equal(result.status, 'DENY', request.action);
    }
  } finally {
    broker.shutdown();
  }
});

test('Rank 2 CLI routing normalizes canonical node --test and rejects arbitrary node -e', () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-r2-cli-'));
  try {
    fs.mkdirSync(path.join(repoDir, '.git'));
    fs.mkdirSync(path.join(repoDir, 'test'));
    fs.writeFileSync(path.join(repoDir, 'test', 'sample.test.cjs'), '// ok\n');

    const ok = normalizeRank2Launch({
      action: 'start',
      program: process.execPath,
      args: ['--test', 'test/sample.test.cjs'],
      cwd: repoDir,
      timeoutMs: 10000,
      requestKey: 'a'.repeat(32),
      approvalMode: 'rank2'
    });
    assert.equal(ok.status, 'OK');
    assert.equal(ok.args.action, 'start_dev');
    assert.equal(ok.args.check.operation, 'node_test');
    assert.equal(ok.args.check.path, 'test/sample.test.cjs');

    const bad = normalizeRank2Launch({
      action: 'start',
      program: process.execPath,
      args: ['-e', 'console.log(1)'],
      cwd: repoDir,
      timeoutMs: 10000,
      requestKey: 'b'.repeat(32),
      approvalMode: 'rank2'
    });
    assert.equal(bad.status, 'BLOCKED');
    assert.equal(bad.reason, 'rank2_cli_not_equivalent_to_typed_check');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Rank 2 git.stage reuses standing grant for explicit source files while blocking secrets and commit', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-r2-stage-'));
  try {
    const git = (args) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(['init', '-b', 'feat/stage-test']);
    git(['config', 'user.email', 'test@maple.local']);
    git(['config', 'user.name', 'Maple Test']);
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'index.cjs'), 'module.exports = 1;\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);
    const head = git(['rev-parse', 'HEAD']);

    let approvals = 0;
    const dispatcher = createDevRankDispatcher({
      repoConfig: { repositories: { demo: { path: repoDir } } },
      resolveRequester: () => 'c'.repeat(64),
      approve: async () => { approvals += 1; return { status: 'ALLOW_RANK' }; },
      invoke: (name) => ({ status: 'OK', tool: name })
    });

    // Edit file under Rank 2 (1 approval)
    const edit = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'demo', path: 'src/index.cjs', oldText: '1', newText: '2'
    });
    assert.equal(edit.status, 'OK');
    assert.equal(approvals, 1);

    // Stage file under SAME Rank 2 grant (zero additional approvals!)
    const stage = await dispatcher.dispatch('maple_dev_git_stage', {
      repo: 'demo', paths: ['src/index.cjs'], expectedBranch: 'feat/stage-test', expectedHead: head
    });
    assert.equal(stage.status, 'OK');
    assert.equal(approvals, 1);

    // Sensitive file rejected by stagePin
    fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET=1\n');
    assert.equal(stagePin(repoDir, { repo: 'demo', paths: ['.env'], expectedBranch: 'feat/stage-test', expectedHead: head }), null);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('gateway exposes R2 approvalMode=rank2, R3 start_project, and projectServiceRank in status', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-perm-gw-'));
  try {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_command_permissions', arguments: { action: 'status' } } }
    ];
    const res = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'src', 'server.cjs')], {
      cwd: appData,
      env: { ...process.env, LOCALAPPDATA: appData, MAPLE_LONG_TASKS: '1', MAPLE_DURABLE_JOBS: '1', MAPLE_OWNER_TRANSPORT_GRANT: '0', MAPLE_FEEDBACK_ENABLED: '1', MAPLE_FEEDBACK_READ_ENABLED: '1' },
      input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, res.stderr);
    const byId = new Map(res.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l)).map(m => [m.id, m]));

    const tools = byId.get(1).result.tools;
    assert.equal(tools.length, 50);
    const hostJob = tools.find(t => t.name === 'maple_host_job');
    assert.ok(hostJob.inputSchema.properties.approvalMode.enum.includes('rank2'));
    const managed = tools.find(t => t.name === 'maple_managed_process');
    assert.ok(managed.inputSchema.properties.action.enum.includes('start_project'));

    const perm = JSON.parse(byId.get(2).result.content[0].text);
    assert.ok(perm.projectServiceRank, 'expected projectServiceRank in maple_command_permissions status');
    assert.equal(perm.nocaControlGrant, null);
    assert.equal(perm.nocaActionReady, false);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('R5: maple_command_permissions status and revoke_all expose nocaControlGrant and nocaActionReady while keeping desktopScope and browserScope unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-perm-r5-'));
  let runtime = null;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json'), coordinationDir: dir });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
    tokenStore.provisionClient({ clientId: 'chatgpt-tunnel', name: 'ChatGPT Tunnel' });
    tokenStore.provisionClient({ clientId: 'other-client', name: 'Other Client' });

    const rank3ControlGrant = createRank3ControlGrant();
    runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      rank3ControlGrant,
    });

    const callPermissions = async (action, ctx) => {
      const reply = await runtime.handleMessage(
        {
          jsonrpc: '2.0',
          id: `perm-${action}-${Date.now()}-${Math.random()}`,
          method: 'tools/call',
          params: { name: 'maple_command_permissions', arguments: { action } },
        },
        ctx,
      );
      return JSON.parse(reply.result.content[0].text);
    };

    const httpMatchingCtx = { transport: 'http', clientId: 'chatgpt-tunnel', sessionId: 's1', authenticated: true };
    const httpMismatchCtx = { transport: 'http', clientId: 'other-client', sessionId: 's2', authenticated: true };
    const stdioCtx = { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };

    // 1. Inactive -> null / false, desktopScope & browserScope present
    const inactive = await callPermissions('status', httpMatchingCtx);
    assert.equal(inactive.status, 'ACTIVE');
    assert.ok(inactive.desktopScope && typeof inactive.desktopScope === 'object');
    assert.ok(inactive.browserScope && typeof inactive.browserScope === 'object');
    const baselineDesktop = structuredClone(inactive.desktopScope);
    const baselineBrowser = structuredClone(inactive.browserScope);
    assert.equal(inactive.nocaControlGrant, null);
    assert.equal(inactive.nocaActionReady, false);

    // 2. Active grant -> nocaControlGrant (r3g_*) + nocaActionReady=true for matching HTTP & stdio, false for mismatched HTTP
    const issued = rank3ControlGrant.grantControl({
      clientId: 'chatgpt-tunnel',
      apps: ['browser', 'firefox'],
      ttlMs: 5 * 60 * 1000,
      allowMediaControl: true,
    });
    assert.ok(issued.grantId.startsWith('r3g_'));

    const activeMatch = await callPermissions('status', httpMatchingCtx);
    assert.deepEqual(activeMatch.desktopScope, baselineDesktop);
    assert.deepEqual(activeMatch.browserScope, baselineBrowser);
    assert.equal(activeMatch.nocaActionReady, true);
    assert.equal(activeMatch.nocaControlGrant.active, true);
    assert.equal(activeMatch.nocaControlGrant.grantId, issued.grantId);
    assert.equal(activeMatch.nocaControlGrant.clientId, 'chatgpt-tunnel');
    assert.deepEqual(activeMatch.nocaControlGrant.apps, ['browser', 'firefox']);
    assert.equal(activeMatch.nocaControlGrant.allowMediaControl, true);

    const activeMismatch = await callPermissions('status', httpMismatchCtx);
    assert.equal(activeMismatch.nocaControlGrant.grantId, issued.grantId);
    assert.equal(activeMismatch.nocaActionReady, false);

    const activeStdio = await callPermissions('status', stdioCtx);
    assert.equal(activeStdio.nocaControlGrant.grantId, issued.grantId);
    assert.equal(activeStdio.nocaActionReady, true);

    // 3. revoke_all leaves rank3ControlGrant intact and reports live state
    const revoked = await callPermissions('revoke_all', stdioCtx);
    assert.equal(revoked.status, 'REVOKED');
    assert.ok(revoked.desktopScope && typeof revoked.desktopScope === 'object');
    assert.ok(revoked.browserScope && typeof revoked.browserScope === 'object');
    assert.ok(rank3ControlGrant.getControlGrant(), 'revoke_all must leave rank3ControlGrant untouched');
    assert.equal(revoked.nocaControlGrant.grantId, issued.grantId);
    assert.equal(revoked.nocaActionReady, true);

    // 4. After revoking rank3ControlGrant -> null / false
    rank3ControlGrant.revokeControl();
    const postRevoke = await callPermissions('status', httpMatchingCtx);
    assert.equal(postRevoke.nocaControlGrant, null);
    assert.equal(postRevoke.nocaActionReady, false);
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
