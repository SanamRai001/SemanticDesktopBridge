#!/usr/bin/env node
'use strict';
// Multi-client MCP config generator and standalone stdio smoke verifier.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const serverPath = path.resolve(__dirname, '..', 'src', 'server.cjs').replaceAll('\\', '/');

const BASE_ENV = {
  MAPLE_LONG_TASKS: '1',
  MAPLE_DURABLE_JOBS: '1',
  MAPLE_OWNER_TRANSPORT_GRANT: '1'
};

function configFor(client) {
  switch (client) {
    case 'claude-code':
      return [
        'claude mcp add --transport stdio maple \\',
        '  --env MAPLE_LONG_TASKS=1 \\',
        '  --env MAPLE_DURABLE_JOBS=1 \\',
        '  --env MAPLE_OWNER_TRANSPORT_GRANT=1 \\',
        `  -- node "${serverPath}"`
      ].join('\n');
    case 'claude-desktop':
    case 'gemini-cli':
    case 'chatgpt-desktop':
      return JSON.stringify({
        mcpServers: {
          maple: {
            command: 'node',
            args: [serverPath],
            env: BASE_ENV
          }
        }
      }, null, 2);
    default:
      throw new Error(`unsupported_client:${client} (use claude-code|claude-desktop|gemini-cli|chatgpt-desktop)`);
  }
}

function runSmoke() {
  const tmpAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-smoke-'));
  try {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'maple-smoke-client', version: '1.0.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'maple_rank_session', arguments: { action: 'status' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'maple_dev_repos', arguments: {} } }
    ];
    const started = Date.now();
    const res = spawnSync(process.execPath, [serverPath], {
      cwd: tmpAppData,
      env: {
        ...process.env,
        LOCALAPPDATA: tmpAppData,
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
    if (res.status !== 0 || res.error) {
      return { ready: false, exitCode: res.status, error: res.error?.message || res.stderr.slice(0, 300) };
    }
    const messages = res.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l));
    const byId = new Map(messages.map(m => [m.id, m]));
    const toolCount = byId.get(2)?.result?.tools?.length ?? 0;
    const statusJson = JSON.parse(byId.get(3)?.result?.content?.[0]?.text || '{}');
    const rankJson = JSON.parse(byId.get(4)?.result?.content?.[0]?.text || '{}');
    const reposJson = JSON.parse(byId.get(5)?.result?.content?.[0]?.text || '{}');
    const auditFile = path.join(tmpAppData, 'Maple', 'audit', 'events.jsonl');
    const auditLines = fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).length : 0;

    return {
      ready: toolCount === 50 && statusJson.status === 'AVAILABLE' && rankJson.status === 'OBSERVED' && auditLines === 3,
      serverPath,
      elapsedMs: Date.now() - started,
      toolCount,
      gatewayStatus: statusJson.status,
      rankStatus: rankJson.status,
      reposStatus: reposJson.status,
      auditEventsRecorded: auditLines
    };
  } finally {
    fs.rmSync(tmpAppData, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (process.argv.includes('--smoke')) {
    const result = runSmoke();
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ready ? 0 : 1);
  }
  const idx = process.argv.indexOf('--client');
  if (idx >= 0 && process.argv[idx + 1]) {
    try {
      console.log(configFor(process.argv[idx + 1]));
      process.exit(0);
    } catch (err) {
      console.error(err.message);
      process.exit(2);
    }
  }
  console.error('Usage:\n  node setup-client.cjs --smoke\n  node setup-client.cjs --client <claude-code|claude-desktop|gemini-cli|chatgpt-desktop>');
  process.exit(2);
}

module.exports = { configFor, runSmoke };
