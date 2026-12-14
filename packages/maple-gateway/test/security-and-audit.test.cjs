'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { createAuditLogger, summarizeArgs } = require('../src/audit-log.cjs');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { runSmoke, configFor } = require('../scripts/setup-client.cjs');

test('audit logger redacts secrets/content and records JSONL events without throwing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-audit-test-'));
  try {
    const logger = createAuditLogger({ dir });
    logger.observeRequest({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: {
        name: 'maple_dev_create_file',
        arguments: {
          repo: 'maple',
          path: 'src/demo.cjs',
          content: 'SUPER_SECRET_BODY',
          apiKey: 'sk-123456',
          stdinText: 'private-stdin'
        }
      }
    });
    logger.observeReply({
      jsonrpc: '2.0',
      id: 42,
      result: {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ status: 'OK' }) }]
      }
    });

    const raw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim();
    assert.ok(!raw.includes('SUPER_SECRET_BODY'));
    assert.ok(!raw.includes('sk-123456'));
    assert.ok(!raw.includes('private-stdin'));
    const entry = JSON.parse(raw);
    assert.equal(entry.schema, 'maple.audit-event/1');
    assert.equal(entry.tool, 'maple_dev_create_file');
    assert.equal(entry.status, 'OK');
    assert.equal(entry.args.content, '<redacted>');
    assert.equal(entry.args.apiKey, '<redacted>');
    assert.equal(entry.args.stdinText, '<redacted>');
    assert.equal(entry.args.path, 'src/demo.cjs');

    const redacted = summarizeArgs({ token: 'abc', env: { SECRET: '1' }, action: 'status' });
    assert.equal(redacted.token, '<redacted>');
    assert.equal(redacted.env, '<redacted>');
    assert.equal(redacted.action, 'status');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('workspace Rank 2 grant covers tests/builds while edits/stage reuse it and commit/push stay blocked; owner denial fails closed after revocation', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-rank2-boundary-'));
  try {
    const git = (args) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    git(['init', '-b', 'feat/rank2-boundary-test']);
    git(['config', 'user.email', 'audit@maple.local']);
    git(['config', 'user.name', 'Maple Audit']);
    fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"demo","scripts":{"test":"node --test"}}\n');
    fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(repoDir, 'test', 'safe.test.cjs'), 'const test = require("node:test"); test("ok", () => {});\n');
    fs.writeFileSync(path.join(repoDir, 'test', 'other.test.cjs'), 'const test = require("node:test"); test("other", () => {});\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);
    const head = git(['rev-parse', 'HEAD']);

    let rankApprovals = 0;
    let testApprovals = 0;
    const testPrompts = [];
    let nextTestDecision = { status: 'DENIED' };
    const invoked = [];

    const { invoke: realInvoke } = require('../src/operations.cjs');
    const dispatcher = createDevRankDispatcher({
      repoConfig: { repositories: { demo: { path: repoDir } } },
      resolveRequester: () => 'a'.repeat(64),
      approve: async () => {
        rankApprovals += 1;
        return { status: 'ALLOW_RANK' };
      },
      approveTest: async (prompt) => {
        testApprovals += 1;
        testPrompts.push(prompt);
        return typeof nextTestDecision === 'function' ? nextTestDecision(prompt) : nextTestDecision;
      },
      invoke: (name, args) => {
        if (name === 'maple_dev_git_commit' || name === 'maple_dev_git_push_review') {
          return realInvoke(name, args);
        }
        invoked.push({ name, args });
        return { status: 'OK', tool: name };
      }
    });

    // 1. Obtain reusable Rank 2 grant via source.edit (1 rank approval)
    const edit1 = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'demo', path: 'src/app.cjs', oldText: '1', newText: '2'
    });
    assert.equal(edit1.status, 'OK');
    assert.equal(rankApprovals, 1);

    // 2. Second edit + git.stage reuse Rank 2 grant (still 1 rank approval, 0 test approvals)
    const stage1 = await dispatcher.dispatch('maple_dev_git_stage', {
      repo: 'demo', paths: ['src/app.cjs'], expectedBranch: 'feat/rank2-boundary-test', expectedHead: head
    });
    assert.equal(stage1.status, 'OK');
    assert.equal(rankApprovals, 1);
    assert.equal(testApprovals, 0);

    // 3. The live workspace grant covers tests: no fresh approval, no per-run prompt.
    nextTestDecision = { status: 'DENIED' };
    const allowedTest = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(allowedTest.status, 'OK');
    assert.equal(testApprovals, 0, 'tests reuse the workspace grant; owner denial is not consulted');
    assert.equal(invoked.filter(i => i.name === 'maple_dev_check').length, 1);

    // Revoke the grant: the exact-approval fallback returns and owner denial fails closed.
    dispatcher.revokeAll();
    nextTestDecision = { status: 'DENIED' };
    const deniedTest = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(deniedTest.status, 'DENIED');
    assert.equal(deniedTest.reason, 'owner_declined');
    assert.equal(testApprovals, 1);
    assert.equal(invoked.filter(i => i.name === 'maple_dev_check').length, 1);
    // Verify the exact-approval prompt displays the precise command and no-sandbox warning.
    assert.match(testPrompts.at(-1), /Command: node --test test\/safe\.test\.cjs/);
    assert.match(testPrompts.at(-1), /Working directory: /);
    assert.match(testPrompts.at(-1), /Repository: demo /);
    assert.match(testPrompts.at(-1), /NOT an OS sandbox/);

    // 4. Timeout and unavailable approval UI both fail closed
    nextTestDecision = { status: 'BLOCKED', reason: 'owner_approval_timed_out' };
    const timedOut = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(timedOut.status, 'BLOCKED');
    assert.equal(timedOut.reason, 'owner_approval_timed_out');

    nextTestDecision = () => { throw new Error('dialog_crashed'); };
    const unavailable = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(unavailable.status, 'BLOCKED');
    assert.equal(unavailable.reason, 'test_approval_unavailable');

    // 5. Fresh approval allows exact command once (EXACT_ONE_RUN)
    nextTestDecision = { status: 'APPROVED' };
    const okRun1 = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(okRun1.status, 'OK');
    assert.equal(okRun1.authorizationMode, 'EXACT_ONE_RUN');
    const approvalsAfterFirstRun = testApprovals;

    // 6. Repeated run of SAME command requires fresh approval (not cached)
    nextTestDecision = { status: 'APPROVED' };
    const okRun2 = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/safe.test.cjs'
    });
    assert.equal(okRun2.status, 'OK');
    assert.equal(testApprovals, approvalsAfterFirstRun + 1);

    // 7. Approval for safe.test.cjs CANNOT authorize a different command (other.test.cjs or npm_script)
    nextTestDecision = { status: 'DENIED' };
    const otherDenied = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'node_test', path: 'test/other.test.cjs'
    });
    assert.equal(otherDenied.status, 'DENIED');

    const npmDenied = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo', operation: 'npm_script', cwd: '.', script: 'test'
    });
    assert.equal(npmDenied.status, 'DENIED');
    assert.match(testPrompts.at(-1), /Command: npm run test/);

    // 8. Commit and push remain strictly blocked
    const commitRes = await dispatcher.dispatch('maple_dev_git_commit', {
      repo: 'demo', message: 'test', paths: ['src/app.cjs'], expectedBranch: 'feat/rank2-boundary-test', expectedHead: head
    });
    assert.equal(commitRes.status, 'BLOCKED');
    const pushRes = await dispatcher.dispatch('maple_dev_git_push_review', {
      repo: 'demo', branch: 'review/test', expectedHead: head
    });
    assert.equal(pushRes.status, 'BLOCKED');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('startup stderr banner uses dynamic package.json version instead of hardcoded v0.2.6', () => {
  const pkgVersion = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8')).version;
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-banner-test-'));
  try {
    const res = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'src', 'server.cjs')], {
      cwd: appData,
      env: { ...process.env, LOCALAPPDATA: appData, MAPLE_LONG_TASKS: '1', MAPLE_DURABLE_JOBS: '1', MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, new RegExp(`\\[Maple Dev\\] Gateway v${pkgVersion.replace(/\./g, '\\.')} ready`));
    assert.doesNotMatch(res.stderr, /v0\.2\.6/);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('setup-client.cjs generates valid configs and passes standalone multi-client smoke check', () => {
  const claudeCmd = configFor('claude-code');
  assert.match(claudeCmd, /claude mcp add --transport stdio maple/);
  const geminiJson = JSON.parse(configFor('gemini-cli'));
  assert.equal(geminiJson.mcpServers.maple.command, 'node');
  assert.match(geminiJson.mcpServers.maple.args[0], /packages\/maple-gateway\/src\/server\.cjs$/);

  const smoke = runSmoke();
  assert.equal(smoke.ready, true, `smoke failed: ${JSON.stringify(smoke)}`);
  assert.equal(smoke.toolCount, 50);
  assert.ok(smoke.auditEventsRecorded >= 3);
});
