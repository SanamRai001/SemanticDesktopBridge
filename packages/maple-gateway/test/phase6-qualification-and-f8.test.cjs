'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createMemoryStore } = require('../src/memory-store.cjs');
const { createSkillfulCatalogStore } = require('../src/modules/skillful/catalog-store.cjs');
const { createHybridSearch } = require('../src/modules/skillful/hybrid-search.cjs');
const { createPluginsHub } = require('../src/modules/skillful/plugins-hub.cjs');
const { createSkillfulToolDispatcher } = require('../src/modules/skillful/skillful-mcp-tools.cjs');
const { createTerminalAgent } = require('../src/modules/agents/terminal-agent.cjs');
const { createBrowserAgent } = require('../src/modules/agents/browser-agent.cjs');
const { createDesktopAgent } = require('../src/modules/agents/desktop-agent.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');
const { createPersonalWorkspaceStore } = require('../src/modules/workspace/personal-workspace.cjs');
const { createWorkflowScheduler } = require('../src/modules/workspace/workflow-scheduler.cjs');
const { createDeviceRegistry } = require('../src/modules/connectivity/device-registry.cjs');
const { createCapabilityPackageManager } = require('../src/modules/f8/capability-packages.cjs');
const { createEvolutionCapabilities } = require('../src/modules/f8/evolution-capabilities.cjs');
const { createAdapterRegistry } = require('../src/adapter-registry.cjs');
const { runQualificationChecks } = require('../src/qualification-runner.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers
    };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = data ? JSON.parse(data) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw: data });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('Phase 6 Acceptance Qualification Runner evaluates all 8 Master Brief Gates (A-H) and live checklist', () => {
  const adapterRegistry = createAdapterRegistry();
  const report = runQualificationChecks({ adapterRegistry });

  assert.equal(report.summary.failed, 0);
  assert.equal(report.gates.length, 6);
  assert.equal(report.acceptanceGates.length, 8);
  assert.equal(report.acceptanceSummary.failed, 0);
  assert.deepEqual(report.acceptanceGates.map(g => g.code), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  assert.ok(report.acceptanceGates[0].detail.includes('5-tab Control Center shell'));
  assert.ok(Array.isArray(report.liveVerificationChecklist) && report.liveVerificationChecklist.length >= 4);
});

test('Phase 6 Acceptance Qualification Runner fails closed on failing or empty coreTestResults', () => {
  const adapterRegistry = createAdapterRegistry();

  // 1. Failing suite forces overall === 'FAIL'
  const failedReport = runQualificationChecks({
    adapterRegistry,
    coreTestResults: [
      { name: 'maple-gateway-test-serial', passed: true, detail: 'ok' },
      { name: 'maple-control-center-test', passed: false, detail: 'exit=1' }
    ]
  });
  assert.equal(failedReport.overall, 'FAIL');
  assert.equal(failedReport.gates.length, 7);
  const failedCoreGate = failedReport.gates.find(g => g.id === 'core-test-suites');
  assert.ok(failedCoreGate);
  assert.equal(failedCoreGate.status, 'FAIL');
  assert.equal(failedReport.summary.failed, 1);

  // 2. Empty coreTestResults array also fails closed
  const emptyReport = runQualificationChecks({
    adapterRegistry,
    coreTestResults: []
  });
  assert.equal(emptyReport.overall, 'FAIL');
  const emptyCoreGate = emptyReport.gates.find(g => g.id === 'core-test-suites');
  assert.ok(emptyCoreGate);
  assert.equal(emptyCoreGate.status, 'FAIL');

  // 3. All passing coreTestResults passes core-test-suites gate
  const passingReport = runQualificationChecks({
    adapterRegistry,
    coreTestResults: [
      { name: 'maple-gateway-test-serial', passed: true, detail: 'ok' },
      { name: 'maple-gateway-durable-job', passed: true, detail: 'ok' },
      { name: 'maple-control-center-test', passed: true, detail: 'ok' }
    ]
  });
  assert.notEqual(passingReport.overall, 'FAIL');
  const passCoreGate = passingReport.gates.find(g => g.id === 'core-test-suites');
  assert.ok(passCoreGate);
  assert.equal(passCoreGate.status, 'PASS');
  assert.equal(passingReport.summary.failed, 0);
});

test('Phase 6 F8 Capability Packages: secret-scrubbed export, permission-diff preview, and audited starter pack import', () => {
  const dir = mkTmpDir('maple-p6-pkg-');
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const auditLogger = createAuditLogger({ coordinationDir: dir });
  const memoryStore = createMemoryStore({ coordinationDir: dir });
  const catalogStore = createSkillfulCatalogStore({ coordinationDir: dir });
  const pluginsHub = createPluginsHub({ coordinationDir: dir, receiptStore, auditLogger });
  const personalWorkspaceStore = createPersonalWorkspaceStore({ coordinationDir: dir, memoryStore, receiptStore });
  const workflowScheduler = createWorkflowScheduler({ coordinationDir: dir, personalWorkspaceStore, receiptStore });

  const pkgMgr = createCapabilityPackageManager({
    coordinationDir: dir,
    catalogStore,
    pluginsHub,
    workflowScheduler,
    receiptStore,
    auditLogger
  });

  // Seed a plugin containing a sensitive secret value to verify export NEVER leaks it
  pluginsHub.upsertPlugin({
    slug: 'demo-secret-plugin',
    name: 'Demo API Tool',
    kind: 'custom-tools',
    secrets: { DEMO_API_KEY: 'sk-super-secret-value-999999' },
    tools: [{ name: 'ping', description: 'Safe ping', kind: 'cli', command: 'echo', args: ['ok'] }]
  });

  const exported = pkgMgr.exportPackage({ name: 'Secret Check Bundle' });
  assert.equal(exported.package.containsSecrets, false);
  const serialized = JSON.stringify(exported.package);
  assert.equal(serialized.includes('sk-super-secret-value-999999'), false);
  assert.equal(exported.package.plugins.length, 1);
  assert.equal(exported.package.plugins[0].enabled, false);
  assert.ok(exported.package.plugins[0].requiredSecrets.includes('DEMO_API_KEY'));

  // Preview starter pack detects elevated tool permissions before import
  const preview = pkgMgr.previewPackage('daily-dev-companion');
  assert.equal(preview.valid, true);
  assert.equal(preview.counts.skills, 1);
  assert.equal(preview.counts.subagents, 1);
  assert.equal(preview.counts.workflows, 1);
  assert.ok(preview.warnings.some(w => w.includes('elevated tools')));

  // Import starter pack populates catalog + workflows and records Action Receipt
  const imported = pkgMgr.importPackage('daily-dev-companion');
  assert.equal(imported.summary.skillsImported, 1);
  assert.equal(imported.summary.subagentsImported, 1);
  assert.equal(imported.summary.workflowsImported, 1);
  assert.ok(imported.receiptId);
  assert.equal(pkgMgr.listPackages().installed.length, 1);
  assert.ok(catalogStore.listSkills().some(s => s.slug === 'guarded-pr-review'));
  assert.ok(workflowScheduler.listWorkflows().some(w => w.name === 'Morning Engineering Briefing'));
});

test('Phase 6 Control API HTTP round-trip: F8 Packages, Guarded Voice Dispatch & Qualification Gates A-H', async () => {
  const dir = mkTmpDir('maple-p6-api-');
  const workspaceDir = mkTmpDir('maple-p6-work-');
  const policyStore = createPolicyStore({ coordinationDir: dir });
  const grantStore = createGrantStore({ coordinationDir: dir });
  const tokenStore = createHubTokenStore({ coordinationDir: dir });
  const auditLogger = createAuditLogger({ coordinationDir: dir });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const memoryStore = createMemoryStore({ coordinationDir: dir });
  const catalogStore = createSkillfulCatalogStore({ coordinationDir: dir });
  const hybridSearch = createHybridSearch({ catalogStore });
  const pluginsHub = createPluginsHub({ coordinationDir: dir, receiptStore, auditLogger });
  const skillfulTools = createSkillfulToolDispatcher({ catalogStore, hybridSearch, pluginsHub });
  const terminalAgent = createTerminalAgent({ workspaceRoot: workspaceDir, authzEngine, receiptStore, auditLogger });
  const browserAgent = createBrowserAgent({ authzEngine, receiptStore, auditLogger });
  const desktopAgent = createDesktopAgent({ authzEngine, receiptStore, auditLogger });
  const agentOrchestrator = createAgentOrchestrator({ terminalAgent, browserAgent, desktopAgent, receiptStore, auditLogger });
  const personalWorkspaceStore = createPersonalWorkspaceStore({ coordinationDir: dir, memoryStore, receiptStore });
  const workflowScheduler = createWorkflowScheduler({ coordinationDir: dir, personalWorkspaceStore, skillfulTools, agentOrchestrator, receiptStore });
  const deviceRegistry = createDeviceRegistry({ coordinationDir: dir, receiptStore, auditLogger });
  const capabilityPackageManager = createCapabilityPackageManager({ coordinationDir: dir, catalogStore, pluginsHub, workflowScheduler, receiptStore, auditLogger });
  const evolutionCapabilities = createEvolutionCapabilities({ personalWorkspaceStore, agentOrchestrator, deviceRegistry, receiptStore, auditLogger });
  const adapterRegistry = createAdapterRegistry({ policyStore, receiptStore, memoryStore });

  const server = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    receiptStore,
    memoryStore,
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    personalWorkspaceStore,
    workflowScheduler,
    deviceRegistry,
    capabilityPackageManager,
    evolutionCapabilities,
    adapterRegistry,
    allowDevPreviewSession: true,
    host: '127.0.0.1',
    port: 0
  });

  const addr = await server.listen();
  try {
    const login = await httpJson(addr.port, 'POST', '/api/v1/auth/preview-session', { body: {} });
    assert.equal(login.status, 200);
    const headers = {
      Authorization: `Bearer ${login.json.sessionToken}`,
      'X-Maple-Csrf': login.json.csrfToken,
      Origin: `http://127.0.0.1:${addr.port}`
    };

    // 1. Qualification endpoint returns all 8 Acceptance Gates A-H
    const qualRes = await httpJson(addr.port, 'POST', '/api/v1/qualification/run', { headers, body: {} });
    assert.equal(qualRes.status, 200);
    assert.equal(qualRes.json.qualification.acceptanceGates.length, 8);
    assert.equal(qualRes.json.qualification.acceptanceSummary.failed, 0);

    // 2. Packages list, starter preview & import
    const listPkg = await httpJson(addr.port, 'GET', '/api/v1/f8/packages', { headers });
    assert.equal(listPkg.status, 200);
    assert.equal(listPkg.json.starterPacks.length, 3);

    const impRes = await httpJson(addr.port, 'POST', '/api/v1/f8/packages/import', {
      headers,
      body: { starterId: 'personal-productivity-starter' }
    });
    assert.equal(impRes.status, 201);
    assert.equal(impRes.json.summary.skillsImported, 1);

    // 3. Evolution status & Guarded Voice Dispatch
    const evoRes = await httpJson(addr.port, 'GET', '/api/v1/f8/evolution', { headers });
    assert.equal(evoRes.status, 200);
    assert.ok(evoRes.json.evolution.desktopProfiles.length >= 5);

    // Parse safe voice command -> reject unconfirmed execution -> confirm and execute
    const parsedTask = await httpJson(addr.port, 'POST', '/api/v1/f8/voice/parse', {
      headers,
      body: { transcript: 'Add task test Maple on Windows laptop' }
    });
    assert.equal(parsedTask.status, 200);
    assert.equal(parsedTask.json.intent.kind, 'workspace.add_task');

    const unconfirmed = await httpJson(addr.port, 'POST', '/api/v1/f8/voice/execute', {
      headers,
      body: { intent: parsedTask.json.intent, confirmed: false }
    });
    assert.equal(unconfirmed.status, 400);

    const execTask = await httpJson(addr.port, 'POST', '/api/v1/f8/voice/execute', {
      headers,
      body: { intent: parsedTask.json.intent, confirmed: true }
    });
    assert.equal(execTask.status, 200);
    assert.equal(execTask.json.status, 'COMPLETED');

    // Mutating voice command queues an approval card instead of silent execution
    const parsedMut = await httpJson(addr.port, 'POST', '/api/v1/f8/voice/parse', {
      headers,
      body: { transcript: 'Deploy production build in terminal' }
    });
    assert.equal(parsedMut.status, 200);
    assert.equal(parsedMut.json.intent.requiresApprovalCard, true);

    const execMut = await httpJson(addr.port, 'POST', '/api/v1/f8/voice/execute', {
      headers,
      body: { intent: parsedMut.json.intent, confirmed: true }
    });
    assert.equal(execMut.status, 202);
    assert.equal(execMut.json.status, 'WAITING_APPROVAL');
    assert.ok(execMut.json.approval.approvalId);

    // Approving the queued voice approval via owner API auto-executes the frozen specialist plan
    const ownerApprove = await httpJson(addr.port, 'POST', `/api/v1/approvals/${execMut.json.approval.approvalId}/resolve`, {
      headers,
      body: { decision: 'approved', note: 'Verified voice command' }
    });
    assert.equal(ownerApprove.status, 200);
    assert.equal(ownerApprove.json.approval.status, 'approved');
    assert.ok(ownerApprove.json.executionResult && typeof ownerApprove.json.executionResult.status === 'string');
    assert.ok(typeof ownerApprove.json.approval.executionStatus === 'string');
  } finally {
    await server.close();
  }
});

test('Phase 6 F8 AI-Assisted Guarded Voice Parsing: provider allowlist validation + deterministic offline fallback', async () => {
  // 1. Provider returns a valid allowlisted JSON intent
  const mockProviderOk = {
    selectCandidates: () => ({ available: true, candidates: [{ providerId: 'ollama-local' }] }),
    executeCompletion: async () => ({
      ok: true,
      providerId: 'ollama-local',
      outputText: JSON.stringify({
        kind: 'workspace.add_task',
        title: 'Prepare quarterly review deck',
        priority: 'p1'
      })
    })
  };
  const evoOk = createEvolutionCapabilities({ providerRouter: mockProviderOk });
  const resOk = await evoOk.parseVoiceCommandSmart({ transcript: 'Could you please remind me to prepare quarterly review deck' });
  assert.equal(resOk.parserMode, 'provider');
  assert.equal(resOk.providerId, 'ollama-local');
  assert.equal(resOk.intent.kind, 'workspace.add_task');
  assert.equal(resOk.intent.params.title, 'Prepare quarterly review deck');
  assert.equal(resOk.intent.params.priority, 'p1');

  // 2. Provider returns disallowed/hallucinated intent kind -> safely rejected & falls back to local deterministic rules
  const mockProviderBad = {
    selectCandidates: () => ({ available: true, candidates: [{ providerId: 'bad-llm' }] }),
    executeCompletion: async () => ({
      ok: true,
      providerId: 'bad-llm',
      outputText: JSON.stringify({ kind: 'system.format_disk', drive: 'C:' })
    })
  };
  const evoBad = createEvolutionCapabilities({ providerRouter: mockProviderBad });
  const resFallback = await evoBad.parseVoiceCommandSmart({ transcript: 'Show daily summary' });
  assert.equal(resFallback.parserMode, 'local-rules');
  assert.equal(resFallback.intent.kind, 'workspace.daily_summary');

  // 3. Provider throws offline error -> seamlessly falls back to local deterministic rules
  const mockProviderOffline = {
    selectCandidates: () => ({ available: true, candidates: [{ providerId: 'offline-llm' }] }),
    executeCompletion: async () => { throw new Error('ECONNREFUSED'); }
  };
  const evoOffline = createEvolutionCapabilities({ providerRouter: mockProviderOffline });
  const resOffline = await evoOffline.parseVoiceCommandSmart({ transcript: 'Check terminal status' });
  assert.equal(resOffline.parserMode, 'local-rules');
  assert.equal(resOffline.intent.kind, 'specialist.read');
  assert.equal(resOffline.intent.params.agentId, 'terminal');
  assert.equal(resOffline.intent.params.action, 'status');
});
