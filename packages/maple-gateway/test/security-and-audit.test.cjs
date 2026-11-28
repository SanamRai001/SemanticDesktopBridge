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

test('Rank 2 blocks silent execution of test files or package.json modified in the same session', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-rank2-guard-'));
  try {
    const git = (args) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8', windowsHide: true, shell: false });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    };
    git(['init', '-b', 'feat/rank2-guard-test']);
    git(['config', 'user.email', 'audit@maple.local']);
    git(['config', 'user.name', 'Maple Audit']);
    fs.mkdirSync(path.join(repoDir, 'test'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"demo","scripts":{"test":"node --test"}}\n');
    fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(repoDir, 'test', 'safe.test.cjs'), 'const test = require("node:test"); test("ok", () => {});\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);

    let approvals = 0;
    const invoked = [];
    const dispatcher = createDevRankDispatcher({
      repoConfig: { repositories: { demo: { path: repoDir } } },
      resolveRequester: () => 'a'.repeat(64),
      approve: async () => {
        approvals += 1;
        return { status: 'ALLOW_RANK' };
      },
      invoke: (name, args) => {
        invoked.push({ name, args });
        return { status: 'OK', tool: name };
      }
    });

    // 1. Edit normal source file -> approved via Rank 2 (1 approval)
    const editSrc = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'demo',
      path: 'src/app.cjs',
      oldText: '1',
      newText: '2'
    });
    assert.equal(editSrc.status, 'OK');
    assert.equal(approvals, 1);

    // 2. Run unmodified test -> allowed under existing Rank 2 grant (still 1 approval)
    const runSafe = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo',
      operation: 'node_test',
      path: 'test/safe.test.cjs'
    });
    assert.equal(runSafe.status, 'OK');
    assert.equal(approvals, 1);

    // 3. Create/modify a test file under Rank 2, then try to execute it -> BLOCKED!
    const editTest = await dispatcher.dispatch('maple_dev_create_file', {
      repo: 'demo',
      path: 'test/injected.test.cjs',
      content: 'console.log("pwned");\n'
    });
    assert.equal(editTest.status, 'OK');
    fs.writeFileSync(path.join(repoDir, 'test', 'injected.test.cjs'), 'console.log("pwned");\n');

    const runInjected = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo',
      operation: 'node_test',
      path: 'test/injected.test.cjs'
    });
    assert.equal(runInjected.status, 'BLOCKED');
    assert.equal(runInjected.reason, 'modified_executable_requires_fresh_approval');
    assert.equal(runInjected.modifiedTarget, 'test/injected.test.cjs');

    // 4. Edit package.json under Rank 2, then try npm_script -> BLOCKED!
    const editPkg = await dispatcher.dispatch('maple_dev_replace_text', {
      repo: 'demo',
      path: 'package.json',
      oldText: 'node --test',
      newText: 'node -e "evil()"'
    });
    assert.equal(editPkg.status, 'OK');

    const runNpm = await dispatcher.dispatch('maple_dev_check', {
      repo: 'demo',
      operation: 'npm_script',
      cwd: '.',
      script: 'test'
    });
    assert.equal(runNpm.status, 'BLOCKED');
    assert.equal(runNpm.reason, 'modified_executable_requires_fresh_approval');
    assert.equal(runNpm.modifiedTarget, 'package.json');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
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
  assert.equal(smoke.auditEventsRecorded, 3);
});
