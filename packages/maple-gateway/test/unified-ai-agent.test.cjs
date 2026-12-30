'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const {
  createMapleCodingAgent,
  GEMINI_MODEL,
  DEFAULT_GEMINI_MODEL
} = require('../src/modules/ai-agent/maple-coding-agent.cjs');
const { createConfigStore } = require('../src/config-store.cjs');
const { createPersonalWorkspaceStore } = require('../src/modules/workspace/personal-workspace.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');
const { createTerminalAgent } = require('../src/modules/agents/terminal-agent.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createExtensionBridge } = require('../src/modules/extension-bridge/extension-bridge.cjs');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ai-agent-test-'));
  const repoDir = path.join(dir, 'sample-repo');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(coordDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'hello.js'), 'const greeting = "hello world";\nconsole.log(greeting);\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, '.env'), 'SECRET_KEY=super_secret_value_123\n', 'utf8');
  return { dir, repoDir, coordDir };
}

test('UnifiedToolHub exposes all Maple domains, reads/edits safely, blocks secrets, and writes receipts', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  try {
    const personalWorkspace = createPersonalWorkspaceStore({ coordinationDir: coordDir });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const terminalAgent = createTerminalAgent({ workspaceRoot: repoDir });
    const agentOrchestrator = createAgentOrchestrator({ terminalAgent, receiptStore });

    const hub = createUnifiedToolHub({
      workspaceRoot: repoDir,
      agentOrchestrator,
      personalWorkspaceStore: personalWorkspace,
      receiptStore
    });

    const allTools = hub.listTools({ scope: 'all' });
    assert.ok(allTools.length >= 25, `Expected >=25 unified tools, got ${allTools.length}`);
    const domains = new Set(allTools.map(t => t.domain));
    for (const d of ['coding', 'terminal', 'browser', 'desktop', 'personal', 'skills', 'automation']) {
      assert.ok(domains.has(d), `Missing domain ${d}`);
    }

    // 1. Read file inside workspace
    const readRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'hello.js' },
      requester: 'test-suite'
    });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.status, 'VERIFIED');
    assert.match(readRes.data.content, /hello world/);
    assert.ok(readRes.receiptId, 'Expected Action Receipt ID');

    // 2. Block sensitive file (.env) and path traversal
    const envRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: '.env' },
      requester: 'test-suite'
    });
    assert.equal(envRes.ok, false);
    assert.equal(envRes.status, 'BLOCKED');

    const traversalRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: '../outside.txt' },
      requester: 'test-suite'
    });
    assert.equal(traversalRes.ok, false);
    assert.equal(traversalRes.status, 'BLOCKED');

    // 3. Edit file and verify unified diff + disk persistence
    const editRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: { path: 'hello.js', oldText: 'hello world', newText: 'hello maple' },
      requester: 'test-suite'
    });
    assert.equal(editRes.ok, true);
    assert.match(editRes.data.diff, /-.*hello world/);
    assert.match(editRes.data.diff, /\+.*hello maple/);
    assert.match(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /hello maple/);

    // 4. Personal workspace tools (read & write)
    const addTaskRes = await hub.executeTool({
      name: 'maple_personal_upsert_task',
      args: { title: 'Ship unified Maple agent', priority: 'p1' },
      requester: 'test-suite'
    });
    assert.equal(addTaskRes.ok, true);
    assert.equal(addTaskRes.data.task.title, 'Ship unified Maple agent');

    const todayRes = await hub.executeTool({
      name: 'maple_personal_get_today',
      args: {},
      requester: 'test-suite'
    });
    assert.equal(todayRes.ok, true);
    assert.ok(todayRes.data.tasks.some(t => t.title === 'Ship unified Maple agent'));

    // 5. Safe bounded terminal run (node -e)
    const termRes = await hub.executeTool({
      name: 'maple_terminal_run',
      args: { executable: 'node', args: ['-e', 'console.log(2 + 2)'] },
      requester: 'test-suite'
    });
    assert.equal(termRes.ok, true);
    assert.equal(termRes.data.exitCode, 0);
    assert.match(termRes.data.stdout, /4/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MapleCodingAgent auto-runs reads, pauses for inline approval on writes, and resumes cleanly on approve', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  try {
    const personalWorkspace = createPersonalWorkspaceStore({ coordinationDir: coordDir });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: repoDir,
      personalWorkspaceStore: personalWorkspace,
      receiptStore
    });

    // Mock Gemini Interactions API (uses interaction.steps per @google/genai Interactions API)
    let geminiCallCount = 0;
    const mockGeminiClient = {
      interactions: {
        create: async () => {
          geminiCallCount += 1;
          if (geminiCallCount === 1) {
            return {
              steps: [{
                type: 'function_call',
                id: 'call_read_1',
                name: 'maple_code_read_file',
                arguments: { path: 'hello.js' }
              }]
            };
          }
          if (geminiCallCount === 2) {
            return {
              steps: [{
                type: 'function_call',
                id: 'call_edit_1',
                name: 'maple_code_edit_file',
                arguments: { path: 'hello.js', oldText: 'hello world', newText: 'hello agent' }
              }]
            };
          }
          return {
            output_text: 'Updated hello.js to greet hello agent based on the verified tool result.',
            steps: [{ type: 'text', text: 'Updated hello.js to greet hello agent based on the verified tool result.' }]
          };
        }
      }
    };

    const agent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      workspaceRoot: repoDir,
      geminiClientFactory: () => mockGeminiClient
    });

    const session = await agent.sendMessage({
      text: 'Read hello.js and change hello world to hello agent',
      engineMode: 'gemini',
      scope: 'coding'
    });

    assert.equal(session.status, 'awaiting_approval');
    assert.ok(session.pendingApproval, 'Expected pendingApproval on Rank 2 edit');
    assert.equal(session.pendingApproval.tool, 'maple_code_edit_file');
    assert.ok(session.messages.some(m => m.role === 'tool' && m.tool === 'maple_code_read_file' && m.status === 'VERIFIED'));
    assert.match(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /hello world/);

    // Approve the pending edit
    const resumed = await agent.resolveApproval({
      sessionId: session.sessionId,
      approvalId: session.pendingApproval.approvalId,
      decision: 'approve'
    });

    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.pendingApproval, null);
    assert.match(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /hello agent/);
    const finalMsg = [...resumed.messages].reverse().find(m => m.role === 'assistant');
    assert.ok(finalMsg && /hello agent/i.test(finalMsg.text));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MapleCodingAgent denial blocks write execution and leaves files untouched', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  try {
    const hub = createUnifiedToolHub({ workspaceRoot: repoDir });
    let call = 0;
    const mockGeminiClient = {
      interactions: {
        create: async () => {
          call += 1;
          if (call === 1) {
            return {
              steps: [{
                type: 'function_call',
                id: 'call_edit_deny',
                name: 'maple_code_edit_file',
                arguments: { path: 'hello.js', oldText: 'hello world', newText: 'should_not_write' }
              }]
            };
          }
          return {
            output_text: 'Understood — I skipped editing hello.js because you denied the action.',
            steps: []
          };
        }
      }
    };

    const agent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      workspaceRoot: repoDir,
      geminiClientFactory: () => mockGeminiClient
    });

    const paused = await agent.sendMessage({ text: 'Edit hello.js', engineMode: 'gemini', scope: 'coding' });
    assert.equal(paused.status, 'awaiting_approval');

    const denied = await agent.resolveApproval({
      sessionId: paused.sessionId,
      approvalId: paused.pendingApproval.approvalId,
      decision: 'deny'
    });

    assert.equal(denied.status, 'completed');
    assert.equal(denied.pendingApproval, null);
    assert.match(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /hello world/);
    assert.doesNotMatch(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /should_not_write/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MapleCodingAgent falls back cleanly to local providerRouter when Gemini is not configured', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const personalWorkspace = createPersonalWorkspaceStore({ coordinationDir: coordDir });
    personalWorkspace.upsertTask({ title: 'Review PR #42', priority: 'p1' });
    const hub = createUnifiedToolHub({ workspaceRoot: repoDir, personalWorkspaceStore: personalWorkspace });

    let localTurn = 0;
    const mockProviderRouter = {
      executeCompletion: async () => {
        localTurn += 1;
        if (localTurn === 1) {
          return {
            ok: true,
            providerKind: 'ollama',
            model: 'qwen2.5-coder',
            assistantText: JSON.stringify({ action: 'tool_call', tool: 'maple_personal_get_today', args: {} })
          };
        }
        return {
          ok: true,
          providerKind: 'ollama',
          model: 'qwen2.5-coder',
          assistantText: JSON.stringify({ action: 'final', answer: 'You have 1 open task in My Maple: Review PR #42.' })
        };
      }
    };

    const agent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      providerRouter: mockProviderRouter,
      workspaceRoot: repoDir
    });

    const session = await agent.sendMessage({
      text: 'What tasks do I have today?',
      engineMode: 'auto',
      scope: 'personal'
    });

    assert.equal(session.status, 'completed');
    assert.match(session.activeEngine, /^local:/);
    assert.ok(session.messages.some(m => m.role === 'tool' && m.tool === 'maple_personal_get_today' && m.status === 'VERIFIED'));
    const finalMsg = [...session.messages].reverse().find(m => m.role === 'assistant');
    assert.ok(finalMsg && finalMsg.text.includes('Review PR #42'));
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ExtensionBridge exposes and guards unified Maple tools for external web AI chats', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  try {
    const personalWorkspace = createPersonalWorkspaceStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({ workspaceRoot: repoDir, personalWorkspaceStore: personalWorkspace });
    const bridge = createExtensionBridge({
      coordinationDir: coordDir,
      personalWorkspace,
      unifiedToolHub: hub
    });

    const promptCtx = bridge.buildContextPrompt();
    assert.match(promptCtx.prompt, /maple_code_read_file/);
    assert.match(promptCtx.prompt, /maple_personal_get_today/);

    const fakeSession = { sessionId: 'ext_test_01' };

    // Read tool allowed
    const readOut = await bridge.executeToolRequest({
      session: fakeSession,
      tool: 'maple_personal_get_today',
      args: {},
      siteId: 'chatgpt',
      ownerApproved: false
    });
    assert.equal(readOut.ok, true);
    assert.equal(readOut.status, 'VERIFIED');
    assert.match(readOut.formattedResult, /maple-result/);

    // Write tool blocked without ownerApproved
    const writeBlocked = await bridge.executeToolRequest({
      session: fakeSession,
      tool: 'maple_code_edit_file',
      args: { path: 'hello.js', find: 'hello', replace: 'hi' },
      siteId: 'chatgpt',
      ownerApproved: false
    });
    assert.equal(writeBlocked.status, 'BLOCKED');
    assert.equal(writeBlocked.reason, 'owner_approval_required_in_side_panel');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Mobile Unified Agent API (/api/v1/mobile/agent/*) and maple-cli (tools + agent) share the same engine and approval gate', async () => {
  const { createControlApiServer } = require('../src/control-api.cjs');
  const { createDeviceRegistry } = require('../src/modules/connectivity/device-registry.cjs');
  const { runCli, EXIT } = require('../scripts/maple-cli.cjs');
  const { dir, repoDir, coordDir } = makeTempEnv();
  const bootstrapFile = path.join(coordDir, 'maple-control-bootstrap.token');
  let server = null;

  try {
    const personalWorkspace = createPersonalWorkspaceStore({ coordinationDir: coordDir });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const deviceRegistry = createDeviceRegistry({ coordinationDir: coordDir, receiptStore });
    const hub = createUnifiedToolHub({
      workspaceRoot: repoDir,
      personalWorkspaceStore: personalWorkspace,
      receiptStore
    });

    let callNum = 0;
    const mockGeminiClient = {
      interactions: {
        create: async () => {
          callNum += 1;
          if (callNum % 2 === 1) {
            return {
              steps: [{
                type: 'function_call',
                id: `call_edit_${callNum}`,
                name: 'maple_code_edit_file',
                arguments: { path: 'hello.js', oldText: 'hello world', newText: 'hello unified' }
              }]
            };
          }
          return {
            output_text: 'Completed edit after owner approval.',
            steps: [{ type: 'text', text: 'Completed edit after owner approval.' }]
          };
        }
      }
    };

    const codingAgent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      workspaceRoot: repoDir,
      geminiClientFactory: () => mockGeminiClient
    });

    server = createControlApiServer({
      port: 0,
      coordinationDir: coordDir,
      bootstrapTokenPath: bootstrapFile,
      policyStore: { getSnapshot: () => ({ version: 1, autonomy: { globalDefault: 'strict' } }) },
      grantStore: { listGrants: () => [] },
      tokenStore: { listClients: () => [] },
      authzEngine: { evaluateCentralPolicy: () => ({ decision: 'ALLOW' }) },
      auditLogger: { readEvents: () => [], record: () => {} },
      approveGrantConsent: async () => ({ approved: true }),
      deviceRegistry,
      personalWorkspaceStore: personalWorkspace,
      receiptStore,
      unifiedToolHub: hub,
      codingAgent
    });
    const addr = await server.listen();
    fs.writeFileSync(bootstrapFile, server.getBootstrapToken(), 'utf8');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Mobile Bearer Auth & Agent Parity
    const unauthRes = await fetch(`${baseUrl}/api/v1/mobile/agent/status`);
    assert.equal(unauthRes.status, 401);

    const codeObj = deviceRegistry.createPairingCode({ label: 'Pixel Test', platform: 'android', transport: 'local-wifi' });
    const paired = deviceRegistry.pairDevice({ code: codeObj.code, deviceName: 'Pixel Test' });
    const headers = {
      Authorization: `Bearer ${paired.deviceToken}`,
      'Content-Type': 'application/json'
    };

    const stRes = await fetch(`${baseUrl}/api/v1/mobile/agent/status`, { headers });
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.ok, true);
    assert.ok(stJson.toolCount >= 25);

    const askRes = await fetch(`${baseUrl}/api/v1/mobile/agent/ask`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Edit hello.js', engineMode: 'gemini', scope: 'coding' })
    });
    assert.equal(askRes.status, 200);
    const askJson = await askRes.json();
    assert.equal(askJson.session.status, 'awaiting_approval');
    assert.ok(askJson.session.pendingApproval);

    const aprRes = await fetch(
      `${baseUrl}/api/v1/mobile/agent/sessions/${askJson.session.sessionId}/approvals/${askJson.session.pendingApproval.approvalId}`,
      { method: 'POST', headers, body: JSON.stringify({ decision: 'approved' }) }
    );
    assert.equal(aprRes.status, 200);
    const aprJson = await aprRes.json();
    assert.equal(aprJson.session.status, 'completed');
    assert.match(fs.readFileSync(path.join(repoDir, 'hello.js'), 'utf8'), /hello unified/);

    // 2. maple-cli tools & agent parity
    const runCaptured = async (argv) => {
      let stdout = '';
      let stderr = '';
      const code = await runCli(
        [...argv, '--url', baseUrl, '--bootstrap-file', bootstrapFile, '--json'],
        {
          stdout: { write: s => { stdout += s; } },
          stderr: { write: s => { stderr += s; } },
          stdin: process.stdin
        }
      );
      return { code, stdout, stderr };
    };

    const listOut = await runCaptured(['tools', 'list', '--domain', 'coding']);
    assert.equal(listOut.code, EXIT.OK, listOut.stderr);
    const listParsed = JSON.parse(listOut.stdout);
    assert.ok(listParsed.tools.some(t => t.name === 'maple_code_read_file'));

    const readOut = await runCaptured(['tools', 'run', 'maple_code_read_file', '--args', '{"path":"hello.js"}']);
    assert.equal(readOut.code, EXIT.OK, readOut.stderr);
    const readParsed = JSON.parse(readOut.stdout);
    assert.match(readParsed.result.data.content, /hello unified/);

    const agentStatusOut = await runCaptured(['agent', 'status']);
    assert.equal(agentStatusOut.code, EXIT.OK, agentStatusOut.stderr);
    assert.equal(JSON.parse(agentStatusOut.stdout).ok, true);

    const sessionsOut = await runCaptured(['agent', 'sessions']);
    assert.equal(sessionsOut.code, EXIT.OK, sessionsOut.stderr);
    assert.ok(JSON.parse(sessionsOut.stdout).sessions.length >= 1);
  } finally {
    if (server && typeof server.close === 'function') await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MapleCodingAgent resolves Gemini model via explicit override -> MAPLE_GEMINI_MODEL -> configStore -> DEFAULT_GEMINI_MODEL', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv();
  const prevEnvModel = process.env.MAPLE_GEMINI_MODEL;
  delete process.env.MAPLE_GEMINI_MODEL;
  try {
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.equal(GEMINI_MODEL, DEFAULT_GEMINI_MODEL);

    const hub = createUnifiedToolHub({ workspaceRoot: repoDir });
    const configStore = createConfigStore({ coordinationDir: coordDir });
    assert.equal(configStore.getAi().geminiModel, null);

    const seenModels = [];
    const mockGeminiClient = {
      interactions: {
        create: async req => {
          seenModels.push(req.model);
          return { output_text: 'ok', steps: [] };
        }
      }
    };

    // 1. Default fallback
    const defaultAgent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      configStore,
      workspaceRoot: repoDir,
      geminiClientFactory: () => mockGeminiClient
    });
    assert.equal(defaultAgent.getEngineStatus().geminiModel, DEFAULT_GEMINI_MODEL);

    // 2. configStore.updateAi({ geminiModel })
    const updatedAi = configStore.updateAi({ geminiModel: 'gemini-custom-config' });
    assert.equal(updatedAi.geminiModel, 'gemini-custom-config');
    assert.equal(defaultAgent.getEngineStatus().geminiModel, 'gemini-custom-config');

    const cfgSession = await defaultAgent.sendMessage({ text: 'Check model from config', engineMode: 'gemini' });
    assert.equal(cfgSession.status, 'completed');
    assert.equal(cfgSession.activeEngine, 'gemini:gemini-custom-config');
    assert.equal(seenModels.at(-1), 'gemini-custom-config');

    // 3. MAPLE_GEMINI_MODEL overrides configStore
    process.env.MAPLE_GEMINI_MODEL = 'gemini-custom-env';
    assert.equal(defaultAgent.getEngineStatus().geminiModel, 'gemini-custom-env');
    const envSession = await defaultAgent.sendMessage({ text: 'Check model from env', engineMode: 'gemini' });
    assert.equal(envSession.activeEngine, 'gemini:gemini-custom-env');
    assert.equal(seenModels.at(-1), 'gemini-custom-env');

    // 4. Explicit constructor option overrides env and configStore
    const explicitAgent = createMapleCodingAgent({
      coordinationDir: coordDir,
      unifiedToolHub: hub,
      configStore,
      geminiModel: 'gemini-explicit-override',
      workspaceRoot: repoDir,
      geminiClientFactory: () => mockGeminiClient
    });
    assert.equal(explicitAgent.getEngineStatus().geminiModel, 'gemini-explicit-override');
    const expSession = await explicitAgent.sendMessage({ text: 'Check explicit model', engineMode: 'gemini' });
    assert.equal(expSession.activeEngine, 'gemini:gemini-explicit-override');
    assert.equal(seenModels.at(-1), 'gemini-explicit-override');
  } finally {
    if (prevEnvModel === undefined) delete process.env.MAPLE_GEMINI_MODEL;
    else process.env.MAPLE_GEMINI_MODEL = prevEnvModel;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

