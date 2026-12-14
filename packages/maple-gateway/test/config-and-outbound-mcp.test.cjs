'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createConfigStore } = require('../src/config-store.cjs');
const { createOutboundMcpManager } = require('../src/outbound-mcp-manager.cjs');
const { createAdapterRegistry } = require('../src/adapter-registry.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { createTaskEngine, TASK_STATES } = require('../src/task-engine.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeMockStdioMcpServer(dir) {
  const scriptPath = path.join(dir, 'mock-mcp-server.cjs');
  fs.writeFileSync(scriptPath, `
    'use strict';
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const msg = JSON.parse(trimmed);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2024-11-05', serverInfo: { name: 'mock-echo-mcp', version: '1.0.0' }, capabilities: { tools: {} } }
        }) + '\\n');
      } else if (msg.method === 'tools/list') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            tools: [
              { name: 'echo', description: 'Echoes input', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }
            ]
          }
        }) + '\\n');
      } else if (msg.method === 'tools/call') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: 'echo:' + String(msg.params?.arguments?.text || '') }] }
        }) + '\\n');
      }
    });
  `, 'utf8');
  return scriptPath;
}

test('config-store CRUD validates URLs, env var names, and never exposes plaintext secrets', () => {
  const dir = makeTempDir('maple-cfg-');
  try {
    const store = createConfigStore({ coordinationDir: dir });
    const initial = store.getConfig();
    assert.equal(initial.schema, 'maple.config/1');
    assert.equal(initial.runtime.hubPort, 47821);

    // Embedded credentials in URL must be rejected
    assert.throws(() => store.upsertOutboundServer({
      name: 'Bad HTTP',
      transport: 'http',
      endpointUrl: 'https://user:pass@example.com/mcp'
    }), /url_embedded_credentials_forbidden/);

    // Invalid env var name must be rejected
    assert.throws(() => store.upsertOutboundServer({
      name: 'Bad Env',
      transport: 'stdio',
      command: 'node',
      envVarNames: ['NOT-VALID=123']
    }), /invalid_env_var_names/);

    const saved = store.upsertOutboundServer({
      serverId: 'echo-srv',
      name: 'Echo Server',
      transport: 'stdio',
      command: process.execPath,
      args: ['server.cjs'],
      envVarNames: ['CUSTOM_VAR'],
      secretRef: 'env:CUSTOM_VAR'
    });
    assert.equal(saved.serverId, 'echo-srv');
    assert.equal(store.listOutboundServers().length, 1);

    const secrets = store.listSecretsMetadata();
    assert.equal(secrets.length, 1);
    assert.equal(secrets[0].namespace, 'mcp-outbound');
    assert.equal(secrets[0].maskedPreview, 'ref-configured');

    const tunnels = store.updateTunnels({
      primary: 'cloudflare',
      cloudflare: { enabled: true, tunnelName: 'home', publicUrl: 'https://maple.example.com' }
    });
    assert.equal(tunnels.cloudflare.enabled, true);
    assert.equal(tunnels.cloudflare.publicUrl, 'https://maple.example.com');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('outbound-mcp-manager connects real stdio MCP server, namespaces tools, and enforces central policy', async () => {
  const dir = makeTempDir('maple-mcp-');
  const scriptPath = writeMockStdioMcpServer(dir);
  const configStore = createConfigStore({ coordinationDir: dir });
  const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
  const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const manager = createOutboundMcpManager({ configStore, authzEngine, auditLogger });

  try {
    configStore.upsertOutboundServer({
      serverId: 'echo',
      name: 'Mock Echo',
      transport: 'stdio',
      command: process.execPath,
      args: [scriptPath],
      enabled: true
    });

    const connected = await manager.connectServer('echo');
    assert.equal(connected.status, 'connected');
    assert.equal(connected.toolCount, 1);
    assert.equal(connected.tools[0].namespacedName, 'mcp.echo.echo');

    // Without owner confirmation, central policy requires approval (not auto-executed)
    const needsApproval = await manager.callTool('echo', 'echo', { text: 'hi' }, { ownerConfirmed: false });
    assert.equal(needsApproval.ok, false);
    assert.equal(needsApproval.status, 'APPROVAL_REQUIRED');

    // With explicit owner confirmation, call executes cleanly
    const executed = await manager.callTool('echo', 'echo', { text: 'hello' }, { ownerConfirmed: true });
    assert.equal(executed.ok, true);
    assert.equal(executed.result.content[0].text, 'echo:hello');

    // Blocking the namespaced tool via policyStore denies even with ownerConfirmed: true
    policyStore.addBlockedResource({ kind: 'tool', pattern: 'mcp.echo.echo', reason: 'test_block' });
    const denied = await manager.callTool('echo', 'echo', { text: 'blocked' }, { ownerConfirmed: true });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 'DENIED');

    // Adapter registry reflects connected outbound MCP server
    const adapters = createAdapterRegistry({ policyStore, outboundMcpManager: manager });
    const mcpAdapter = adapters.getAdapter('outbound-mcp');
    assert.equal(mcpAdapter.status, 'ready');
    assert.equal(mcpAdapter.metrics.connected, 1);
    assert.equal(mcpAdapter.metrics.tools, 1);
  } finally {
    manager.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('task-engine reconcileUnknownTask explicitly resolves UNKNOWN tasks without silent retry', () => {
  const dir = makeTempDir('maple-tsk-');
  try {
    const taskStore = createTaskStore({ coordinationDir: dir });
    const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });
    const engine = createTaskEngine({ taskStore, auditLogger });
    const ctx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

    const { task } = engine.createTask({ goal: 'Test crash reconciliation', requestKey: 'req_1' }, ctx);
    engine.transitionTask(task.taskId, { toStatus: TASK_STATES.RUNNING }, ctx);
    engine.transitionTask(task.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_1' }, ctx);

    // Non-UNKNOWN task cannot be reconciled
    assert.throws(() => engine.reconcileUnknownTask(task.taskId, { resolution: 'cancelled' }, ctx), /task_not_unknown/);

    // Simulate startup crash recovery -> UNKNOWN
    const rec = engine.recoverOnStartup();
    assert.equal(rec.reconciledCount, 1);
    assert.equal(engine.getTask(task.taskId, ctx).status, TASK_STATES.UNKNOWN);

    // Owner explicitly reconciles UNKNOWN -> CANCELLED with note
    const resolved = engine.reconcileUnknownTask(task.taskId, { resolution: 'cancelled', note: 'Verified clean on disk' }, ctx);
    assert.equal(resolved.status, TASK_STATES.CANCELLED);
    assert.equal(resolved.activeStepId, null);
    assert.equal(resolved.lastReason, 'owner_reconciled_cancelled');

    const { events } = engine.getEvents(task.taskId, ctx);
    const reconcileEv = events.find(e => e.type === 'reconciled');
    assert.ok(reconcileEv);
    assert.equal(reconcileEv.payload.note, 'Verified clean on disk');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('control-api hot-rotates bootstrap token without leaking plaintext in HTTP response', async () => {
  const dir = makeTempDir('maple-rot-');
  const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
  const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  let rotatedFileContent = null;

  const apiServer = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    onBootstrapTokenRotated: tok => { rotatedFileContent = tok; },
    port: 0
  });

  try {
    const addr = await apiServer.listen();
    const initialToken = apiServer.getBootstrapToken();

    // Login with initial token
    const login1 = await fetch(`${addr.url}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bootstrapToken: initialToken })
    });
    assert.equal(login1.status, 200);
    const cookie = login1.headers.get('set-cookie').split(';')[0];
    const { csrfToken } = await login1.json();

    // Rotate bootstrap token
    const rotRes = await fetch(`${addr.url}/api/v1/auth/rotate-bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Maple-Csrf': csrfToken },
      body: JSON.stringify({ revokeSessions: false })
    });
    assert.equal(rotRes.status, 200);
    const rotBody = await rotRes.json();
    assert.equal(rotBody.ok, true);
    assert.equal(rotBody.bootstrapToken, undefined);
    assert.ok(typeof rotatedFileContent === 'string' && rotatedFileContent.startsWith('mctl_'));
    assert.notEqual(rotatedFileContent, initialToken);

    // Old token is rejected
    const oldLogin = await fetch(`${addr.url}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bootstrapToken: initialToken })
    });
    assert.equal(oldLogin.status, 401);

    // New rotated token works
    const newLogin = await fetch(`${addr.url}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bootstrapToken: rotatedFileContent })
    });
    assert.equal(newLogin.status, 200);
  } finally {
    await apiServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
