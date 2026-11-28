'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { stageRelease } = require('../scripts/stage-release.cjs');

const pkgRoot = path.resolve(__dirname, '..');
const srcRoot = path.join(pkgRoot, 'src');

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function runGatewayRpc(serverPath, requests, extraEnv = {}) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-gw-test-'));
  try {
    const env = {
      ...process.env,
      LOCALAPPDATA: appData,
      MAPLE_LONG_TASKS: '1',
      MAPLE_DURABLE_JOBS: '1',
      MAPLE_OWNER_TRANSPORT_GRANT: '0',
      MAPLE_FEEDBACK_ENABLED: '1',
      MAPLE_FEEDBACK_READ_ENABLED: '1',
      ...extraEnv
    };
    const input = requests.map(r => JSON.stringify(r)).join('\n') + '\n';
    const res = spawnSync(process.execPath, [serverPath], {
      cwd: appData,
      env,
      input,
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });
    return res;
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
}

test('zero hardcoded personal or worktree paths in maple-gateway/src', () => {
  const forbidden = [
    /E:[\\/]+Projects/i,
    /D:[\\/]+Projects/i,
    /C:[\\/]+Users[\\/]+DELL/i,
    /C:[\\/]+Maple/i,
    /SemanticDesktopBridge-w1/i
  ];
  const violations = [];
  for (const file of listFiles(srcRoot)) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(srcRoot, file)} matches ${pattern}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('all .cjs files in maple-gateway/src pass node --check', () => {
  const cjsFiles = listFiles(srcRoot).filter(f => f.endsWith('.cjs'));
  assert.ok(cjsFiles.length >= 90, `expected >=90 cjs files, found ${cjsFiles.length}`);
  for (const file of cjsFiles) {
    const res = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, `syntax error in ${path.relative(srcRoot, file)}: ${res.stderr}`);
  }
});

test('standalone stdio MCP handshake exposes exact 50 tools and handles maple_status from isolated temp dir', () => {
  const res = runGatewayRpc(path.join(srcRoot, 'server.cjs'), [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'maple-portable-test', version: '1.0.0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_rank_session', arguments: { action: 'status' } } }
  ]);

  assert.equal(res.status, 0, `gateway exited ${res.status}, stderr: ${res.stderr}`);
  assert.doesNotMatch(res.stderr, /(?:^|\r?\n)(?:Error|TypeError|SyntaxError|ReferenceError|RangeError):/, `unexpected error in stderr: ${res.stderr}`);

  const lines = res.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l));
  assert.equal(lines.length, 4);
  const byId = new Map(lines.map(m => [m.id, m]));

  // 1. initialize
  assert.ok(byId.get(1)?.result?.serverInfo?.name);

  // 2. tools/list — exact 50 tools & key schemas
  const tools = byId.get(2).result.tools;
  assert.equal(tools.length, 50, `expected 50 tools, got ${tools.length}`);
  const names = new Set(tools.map(t => t.name));
  for (const required of [
    'maple_status', 'maple_repo_status', 'maple_dev_repos', 'maple_dev_git',
    'maple_host_command', 'maple_host_output', 'maple_host_job', 'maple_managed_process',
    'maple_browser', 'maple_desktop', 'maple_rank_session', 'maple_feedback',
    'maple_dc_status', 'maple_dc_submit', 'maple_dc_poll'
  ]) {
    assert.ok(names.has(required), `missing expected tool: ${required}`);
  }
  const hostJob = tools.find(t => t.name === 'maple_host_job');
  assert.equal(hostJob.inputSchema.properties.context.type, 'object');
  assert.equal(hostJob.inputSchema.properties.context.properties.stdinText.maxLength, 4096);

  // 3. maple_status
  assert.equal(byId.get(3).result.isError, false);
  const statusPayload = JSON.parse(byId.get(3).result.content[0].text);
  assert.equal(statusPayload.status, 'AVAILABLE');

  // 4. maple_rank_session status
  const rankPayload = JSON.parse(byId.get(4).result.content[0].text);
  assert.equal(rankPayload.status, 'OBSERVED');
});

test('stage-release.cjs builds a self-contained artifact from Git source without patch chains', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-stage-test-'));
  const outDir = path.join(tmpBase, 'maple-gateway-v0.2.0');
  try {
    const receipt = stageRelease({ outDir, verifyStartup: true });
    assert.equal(receipt.status, 'STAGED');
    assert.equal(receipt.toolCount, 50);
    assert.ok(receipt.fileCount >= 95);
    assert.ok(fs.existsSync(path.join(outDir, 'release-manifest.json')));

    const res = runGatewayRpc(path.join(outDir, 'server.cjs'), [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    ]);
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.result.tools.length, 50);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
