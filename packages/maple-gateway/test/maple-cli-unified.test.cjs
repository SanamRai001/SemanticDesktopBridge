'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runCli, EXIT } = require('../scripts/maple-cli.cjs');
const { createConfigStore } = require('../src/config-store.cjs');
const { createOutboundMcpManager } = require('../src/outbound-mcp-manager.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { createTaskEngine, TASK_STATES } = require('../src/task-engine.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');
const { writeAtomicProtectedFile } = require('../src/hub-tokens.cjs');

function makeIo() {
  let out = '';
  let err = '';
  return {
    stdout: { write: chunk => { out += String(chunk); } },
    stderr: { write: chunk => { err += String(chunk); } },
    stdin: { isTTY: false },
    getOut: () => out,
    getErr: () => err
  };
}

test('unified maple CLI controls runtime, permissions, clients, outbound MCP, tasks, and audit end-to-end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-cli-'));
  const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
  const auditLogger = createAuditLogger({ logPath: path.join(dir, 'audit.jsonl') });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const configStore = createConfigStore({ coordinationDir: dir });
  const outboundMcpManager = createOutboundMcpManager({ configStore, authzEngine, auditLogger });
  const taskStore = createTaskStore({ coordinationDir: dir });
  const taskEngine = createTaskEngine({ taskStore, auditLogger });

  const bootstrapFile = path.join(dir, 'maple-control-bootstrap.token');
  const apiServer = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    configStore,
    outboundMcpManager,
    taskEngine,
    onBootstrapTokenRotated: tok => writeAtomicProtectedFile(bootstrapFile, tok + '\n'),
    port: 0
  });

  // Create an UNKNOWN task to test CLI reconciliation
  const ownerCtx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
  const { task } = taskEngine.createTask({ goal: 'Interrupted CLI test task', requestKey: 'cli_req_1' }, ownerCtx);
  taskEngine.transitionTask(task.taskId, { toStatus: TASK_STATES.RUNNING }, ownerCtx);
  taskEngine.transitionTask(task.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 's1' }, ownerCtx);
  taskEngine.recoverOnStartup();

  const addr = await apiServer.listen();
  writeAtomicProtectedFile(bootstrapFile, apiServer.getBootstrapToken() + '\n');
  const baseArgs = ['--url', addr.url, '--bootstrap-file', bootstrapFile, '--json'];

  async function execCli(cmdArgs) {
    const io = makeIo();
    const code = await runCli([...cmdArgs, ...baseArgs], io);
    return { code, out: io.getOut(), err: io.getErr() };
  }

  try {
    // 1. status & doctor
    const st = await execCli(['status']);
    assert.equal(st.code, EXIT.OK, st.err);
    assert.ok(JSON.parse(st.out).runtime.hub.pid > 0);

    const doc = await execCli(['doctor']);
    assert.equal(doc.code, EXIT.OK, doc.err);
    assert.equal(JSON.parse(doc.out).ok, true);

    // 2. Non-TTY mutating command without --confirm exits with CONFIRM_OR_POLICY (3)
    const blockedMut = await execCli(['clients', 'provision', 'cli-agent']);
    assert.equal(blockedMut.code, EXIT.CONFIRM_OR_POLICY);

    // 3. Provision client with --confirm
    const prov = await execCli(['clients', 'provision', 'cli-agent', '--name', 'CLI Agent', '--confirm']);
    assert.equal(prov.code, EXIT.OK, prov.err);
    const provData = JSON.parse(prov.out);
    assert.equal(provData.client.clientId, 'cli-agent');
    assert.ok(provData.oneTimeToken);

    // 4. Permissions: add block, list blocks, remove block
    const addBlk = await execCli(['permissions', 'blocks', 'add', '--kind', 'domain', '--pattern', 'evil.example', '--confirm']);
    assert.equal(addBlk.code, EXIT.OK, addBlk.err);
    const blkId = JSON.parse(addBlk.out).block.id;

    const listBlk = await execCli(['permissions', 'blocks', 'list']);
    assert.equal(listBlk.code, EXIT.OK, listBlk.err);
    assert.equal(JSON.parse(listBlk.out).blocks.length, 1);

    const rmBlk = await execCli(['permissions', 'blocks', 'remove', blkId, '--confirm']);
    assert.equal(rmBlk.code, EXIT.OK, rmBlk.err);

    // 5. Outbound MCP config CRUD via CLI
    const addMcp = await execCli(['mcp', 'outbound', 'add', '--id', 'demo', '--name', 'Demo MCP', '--transport', 'http', '--endpoint', 'https://mcp.example.test/mcp', '--confirm']);
    assert.equal(addMcp.code, EXIT.OK, addMcp.err);

    const listMcp = await execCli(['mcp', 'outbound', 'list']);
    assert.equal(listMcp.code, EXIT.OK, listMcp.err);
    assert.equal(JSON.parse(listMcp.out).servers[0].serverId, 'demo');

    // 6. Task UNKNOWN reconciliation via CLI
    const recTask = await execCli(['tasks', 'reconcile', task.taskId, '--resolution', 'paused', '--note', 'Safe to resume', '--confirm']);
    assert.equal(recTask.code, EXIT.OK, recTask.err);
    assert.equal(JSON.parse(recTask.out).task.status, 'PAUSED');

    // 7. Bootstrap token hot-rotation via CLI + subsequent command uses rotated token file
    const rot = await execCli(['auth', 'rotate-bootstrap', '--confirm']);
    assert.equal(rot.code, EXIT.OK, rot.err);
    assert.equal(JSON.parse(rot.out).ok, true);

    const audit = await execCli(['audit', 'list', '--limit', '20']);
    assert.equal(audit.code, EXIT.OK, audit.err);
    assert.ok(Array.isArray(JSON.parse(audit.out).events));
  } finally {
    outboundMcpManager.shutdown();
    await apiServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
