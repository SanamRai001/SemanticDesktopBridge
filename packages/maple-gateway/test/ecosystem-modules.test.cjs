'use strict';
// Comprehensive automated tests for Maple's native Skillful Hub, Modular Specialist Agents
// (Terminal, Browser, Desktop + Orchestrator), Non-MCP Browser Extension Bridge, and MV3 Site Adapters.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createSkillfulCatalogStore, computePermissionDiff } = require('../src/modules/skillful/catalog-store.cjs');
const { createHybridSearch } = require('../src/modules/skillful/hybrid-search.cjs');
const { createPluginsHub, validatePublicHttpUrl } = require('../src/modules/skillful/plugins-hub.cjs');
const { createSkillfulToolDispatcher } = require('../src/modules/skillful/skillful-mcp-tools.cjs');
const { createTerminalAgent } = require('../src/modules/agents/terminal-agent.cjs');
const { createBrowserAgent, validateNavigableUrl } = require('../src/modules/agents/browser-agent.cjs');
const { createDesktopAgent } = require('../src/modules/agents/desktop-agent.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');
const {
  createExtensionBridge,
  extractToolBlocks,
  formatResultBlock,
  isValidExtensionOrigin
} = require('../src/modules/extension-bridge/extension-bridge.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');
const siteAdapters = require('../../maple-browser-extension/src/site-adapters.js');

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpRequest(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Skillful Catalog & Hybrid Search: folders, versioned multi-file skills, diff/rollback, subagent permission diffs, and backup', () => {
  const dir = mkTmpDir('maple-skillful-');
  const catalog = createSkillfulCatalogStore({ coordinationDir: dir });
  const search = createHybridSearch({ catalogStore: catalog });

  const rootFolder = catalog.upsertFolder({ name: 'Engineering', description: 'Code workflows' });
  const childFolder = catalog.upsertFolder({ name: 'Testing', parentId: rootFolder.id });
  assert.equal(childFolder.parentId, rootFolder.id);
  // Cycle prevention
  assert.throws(() => catalog.upsertFolder({ id: rootFolder.id, name: 'Engineering', parentId: childFolder.id }), /folder_cycle_not_allowed/);

  // Path traversal blocked on supporting files
  assert.throws(() => catalog.upsertSkill({
    title: 'Bad Skill',
    body: 'Body',
    files: { '../escape.txt': 'nope' }
  }), /invalid_supporting_file_path/);

  const v1 = catalog.upsertSkill({
    slug: 'safe-git-review',
    title: 'Safe Git Review',
    description: 'Inspect repository diffs before committing',
    folderId: childFolder.id,
    tags: ['git', 'review'],
    body: 'Step 1: Run git diff.\nStep 2: Verify tests.',
    files: { 'checklist.md': '- Check secrets\n- Check branch' }
  });
  assert.equal(v1.currentVersion, 1);
  assert.equal(v1.files['checklist.md'].content, '- Check secrets\n- Check branch');

  const v2 = catalog.upsertSkill({
    slug: 'safe-git-review',
    title: 'Safe Git Review',
    description: 'Inspect repository diffs before committing',
    folderId: childFolder.id,
    tags: ['git', 'review', 'safety'],
    body: 'Step 1: Run git status and diff.\nStep 2: Verify unit tests.\nStep 3: Record receipt.',
    changeNote: 'Added receipt step'
  });
  assert.equal(v2.currentVersion, 2);

  const diff = catalog.diffSkillVersions('safe-git-review', 1, 2);
  assert.ok(diff.diff.added > 0);

  const rolled = catalog.rollbackSkill('safe-git-review', 1);
  assert.equal(rolled.currentVersion, 3);
  assert.equal(rolled.body, v1.body);

  // Subagent with permission diff
  const sub1 = catalog.upsertSubagent({
    slug: 'qa-verifier',
    name: 'QA Verifier',
    folderId: childFolder.id,
    allowedTools: ['maple_skillful_search'],
    linkedSkillSlugs: ['safe-git-review'],
    instructions: 'Verify test results objectively.'
  });
  assert.equal(sub1.currentVersion, 1);

  const sub2 = catalog.upsertSubagent({
    slug: 'qa-verifier',
    name: 'QA Verifier',
    folderId: childFolder.id,
    allowedTools: ['maple_skillful_search', 'maple_agent_terminal'],
    linkedSkillSlugs: ['safe-git-review'],
    instructions: 'Verify test results objectively and run bounded tests.'
  });
  assert.equal(sub2.permissionDiff.privilegeExpanded, true);
  assert.deepEqual(sub2.permissionDiff.added, ['maple_agent_terminal']);
  assert.equal(computePermissionDiff(['a'], ['a']).privilegeExpanded, false);

  // Stemmed & typo-tolerant hybrid search
  const hitStem = search.search({ query: 'reviewing diffs', kind: 'skill' });
  assert.equal(hitStem.results.length, 1);
  assert.equal(hitStem.results[0].slug, 'safe-git-review');

  const hitTypo = search.search({ query: 'verifer', kind: 'subagent' });
  assert.equal(hitTypo.results.length, 1);
  assert.equal(hitTypo.results[0].slug, 'qa-verifier');

  // Backup export & import into fresh store
  const backup = catalog.exportBackup();
  const dir2 = mkTmpDir('maple-skillful-import-');
  const catalog2 = createSkillfulCatalogStore({ coordinationDir: dir2 });
  const summary = catalog2.importBackup(backup);
  assert.equal(summary.foldersImported, 2);
  assert.equal(summary.skillsImported, 1);
  assert.equal(summary.subagentsImported, 1);
  assert.equal(catalog2.getSkill('safe-git-review').files['checklist.md'].content, '- Check secrets\n- Check branch');

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('Plugins Hub: templates, .mcp.json import, SSRF blocking, secret masking, confined CLI execution & federation', async () => {
  const dir = mkTmpDir('maple-plugins-');
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const hub = createPluginsHub({
    coordinationDir: dir,
    receiptStore,
    defaultWorkspaceRoot: dir
  });

  // SSRF protection rejects loopback & link-local metadata endpoints
  assert.throws(() => validatePublicHttpUrl('http://127.0.0.1:47823/api'), /private_or_loopback_url_blocked/);
  assert.throws(() => validatePublicHttpUrl('http://169.254.169.254/latest/meta-data'), /private_or_loopback_url_blocked/);
  assert.throws(() => validatePublicHttpUrl('file:///etc/passwd'), /unsupported_url_scheme/);
  assert.ok(validatePublicHttpUrl('https://api.github.com/zen'));

  // Install starter template & verify live federated tool execution with secret scrubbing
  const diag = hub.installTemplate('workspace-cli-runner');
  assert.equal(diag.slug, 'workspace-diagnostics');
  const fedTools = hub.listFederatedTools();
  assert.ok(fedTools.some(t => t.federatedName === 'plugin_workspace_diagnostics__node_version'));

  // Upsert custom plugin with a secret and ensure secret is masked on read and redacted in output
  const secretToken = 'sk-maple-super-secret-value-998877';
  const custom = hub.upsertPlugin({
    slug: 'secret-echo',
    name: 'Secret Echo Check',
    kind: 'custom-tools',
    secrets: { MY_API_TOKEN: secretToken },
    config: {
      tools: [
        {
          name: 'print_env',
          runner: 'cli',
          command: process.execPath,
          args: ['-e', 'console.log("leaked=" + process.env.MY_API_TOKEN)'],
          riskRank: 1
        }
      ]
    }
  });
  assert.equal(custom.secrets.MY_API_TOKEN.configured, true);
  assert.notEqual(custom.secrets.MY_API_TOKEN.masked, secretToken);

  const callRes = await hub.callPluginTool({ slug: 'secret-echo', toolName: 'print_env' });
  assert.equal(callRes.status, 'OK');
  assert.ok(callRes.stdout.includes('[REDACTED_SECRET]'));
  assert.ok(!callRes.stdout.includes(secretToken));
  assert.ok(callRes.receiptId);

  // Path confinement check
  await assert.rejects(
    () => hub.callPluginTool({ slug: 'workspace-diagnostics', toolName: 'node_version', args: { cwd: '../..' } }),
    /cwd_outside_workspace_boundary/
  );

  // .mcp.json import masks env secrets
  const imported = hub.importManifest({
    payload: JSON.stringify({
      mcpServers: {
        linear: {
          command: 'npx',
          args: ['-y', 'linear-mcp'],
          env: { LINEAR_KEY: 'lin_api_secret_123456' }
        }
      }
    })
  });
  assert.equal(imported.format, 'mcp-json');
  assert.equal(imported.count, 1);
  assert.equal(imported.plugins[0].secrets.LINEAR_KEY.configured, true);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('Modular Specialist Agents (Terminal, Browser, Desktop) & Orchestrator enforce authorization and record receipts', async () => {
  const dir = mkTmpDir('maple-agents-');
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const terminalAgent = createTerminalAgent({ workspaceRoot: dir });
  const browserAgent = createBrowserAgent();
  const desktopAgent = createDesktopAgent({ platform: 'linux' });
  const orchestrator = createAgentOrchestrator({ terminalAgent, browserAgent, desktopAgent, receiptStore });

  assert.equal(orchestrator.listAgents().length, 3);

  // Terminal Agent: create session + run bounded node command + reject path traversal
  const sessRes = await orchestrator.dispatch({ agentId: 'terminal', action: 'create_session', args: { label: 'Unit Shell' } });
  assert.equal(sessRes.status, 'COMPLETED');
  assert.ok(sessRes.receiptId);

  const runRes = await orchestrator.dispatch({
    agentId: 'terminal',
    action: 'run_command',
    args: { sessionId: sessRes.session.sessionId, executable: process.execPath, args: ['-e', 'console.log("hello-maple")'] }
  });
  assert.equal(runRes.status, 'COMPLETED');
  assert.ok(runRes.stdout.includes('hello-maple'));

  const escapeRes = await orchestrator.dispatch({
    agentId: 'terminal',
    action: 'cd',
    args: { sessionId: sessRes.session.sessionId, path: '../../..' }
  });
  assert.equal(escapeRes.status, 'FAILED');
  assert.match(escapeRes.reason, /path_outside_workspace_boundary/);

  // Browser Agent: strict URL scheme validation & contract-tracked fallback
  assert.throws(() => validateNavigableUrl('javascript:alert(1)'), /unsupported_browser_url_scheme/);
  assert.equal(browserAgent.getStatus().nocaBrowserAttached, false);
  const brwOpen = await orchestrator.dispatch({ agentId: 'browser', action: 'open_session', args: { url: 'https://example.com' } });
  assert.equal(brwOpen.status, 'COMPLETED');
  assert.equal(brwOpen.session.mode, 'contract-tracked');

  // Desktop Agent: honest cross-platform block on non-Windows host
  assert.equal(desktopAgent.getStatus().nocaAttached, false);
  const deskWin = await orchestrator.dispatch({ agentId: 'desktop', action: 'list_windows' });
  assert.equal(deskWin.status, 'BLOCKED');
  assert.equal(deskWin.reason, 'windows_host_required_for_desktop_uia');

  // Windows Desktop Agent + NOCA Desktop / Browser dispatch paths
  const nocaDesktop = createDesktopAgent({
    platform: 'win32',
    nocaController: {
      listWindows: async () => ({ backend: 'noca', count: 1, roots: [{ root_id: 'r1', app: 'notepad', title: 'Notes' }] }),
      snapshot: async ({ rootId }) => ({ backend: 'noca', stateId: 's1', scope: { root_id: rootId }, nodes: [] })
    }
  });
  assert.equal(nocaDesktop.getStatus().nocaAttached, true);
  assert.equal((await nocaDesktop.executeAction('list_windows', {})).backend, 'noca');
  assert.equal((await nocaDesktop.executeAction('observe_window', { rootId: 'r1' })).backend, 'noca');

  // Orchestrator authorization gate blocks unauthorized Rank 2 step
  const blocked = await orchestrator.dispatch({
    agentId: 'terminal',
    action: 'run_command',
    args: { executable: process.execPath, args: ['-v'] },
    authorize: async ({ riskRank }) => ({ allowed: riskRank < 2, reason: 'policy_denied' })
  });
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(blocked.reason, 'policy_denied');

  // Multi-step delegation
  const planRes = await orchestrator.delegatePlan({
    goal: 'Check terminal and desktop status',
    steps: [
      { agentId: 'terminal', action: 'status' },
      { agentId: 'desktop', action: 'status' }
    ]
  });
  assert.equal(planRes.status, 'COMPLETED');
  assert.equal(planRes.completedSteps, 2);

  orchestrator.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Non-MCP Browser Extension Bridge, MV3 Site Adapters & Control API HTTP Integration', async () => {
  const dir = mkTmpDir('maple-ext-');
  const policyStore = createPolicyStore({ coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'tokens.json') });
  const auditLogger = createAuditLogger({ logDir: path.join(dir, 'audit') });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const catalogStore = createSkillfulCatalogStore({ coordinationDir: dir });
  const hybridSearch = createHybridSearch({ catalogStore });
  const pluginsHub = createPluginsHub({ coordinationDir: dir, receiptStore, defaultWorkspaceRoot: dir });
  const skillfulTools = createSkillfulToolDispatcher({ catalogStore, hybridSearch, pluginsHub });
  const agentOrchestrator = createAgentOrchestrator({
    terminalAgent: createTerminalAgent({ workspaceRoot: dir }),
    browserAgent: createBrowserAgent(),
    desktopAgent: createDesktopAgent({ platform: 'linux' }),
    receiptStore
  });
  const extensionBridge = createExtensionBridge({
    coordinationDir: dir,
    catalogStore,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    receiptStore
  });

  catalogStore.upsertSkill({
    slug: 'deepseek-helper',
    title: 'DeepSeek Coding Helper',
    body: 'Always inspect status before editing files.'
  });

  // Verify MV3 site adapter detection & maple-tool block extraction
  assert.equal(siteAdapters.detectSiteAdapter('chat.deepseek.com').id, 'deepseek');
  assert.equal(siteAdapters.detectSiteAdapter('aistudio.google.com').id, 'google-ai-studio');
  const extracted = extractToolBlocks('Here is my call:\n```maple-tool\n{"tool":"maple_skillful_search","args":{"query":"deepseek"}}\n```');
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].tool, 'maple_skillful_search');
  assert.ok(formatResultBlock({ tool: 'test', status: 'OK', receiptId: 'rcpt_1' }).includes('```maple-result'));
  assert.equal(isValidExtensionOrigin('chrome-extension://abcdefghijklmnop'), true);
  assert.equal(isValidExtensionOrigin('https://evil.example.com'), false);

  // Spin up real loopback Control API server
  const server = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    receiptStore,
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    extensionBridge,
    port: 0,
    approveGrantConsent: async () => ({ status: 'DENIED' })
  });
  const addr = await server.listen();

  try {
    // 1. Owner signs in via bootstrap token
    const loginRes = await httpRequest(`${addr.url}/api/v1/auth/session`, {
      method: 'POST',
      body: { bootstrapToken: server.getBootstrapToken() }
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
    const csrf = loginRes.json.csrfToken;

    // 2. Owner issues one-time pairing code
    const pairCodeRes = await httpRequest(`${addr.url}/api/v1/extension/pairing-code`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Maple-Csrf': csrf },
      body: { label: 'DeepSeek Chrome' }
    });
    assert.equal(pairCodeRes.status, 200);
    const pairingCode = pairCodeRes.json.pairingCode;

    // 3. Evil web origin rejected on extension-bridge
    const evilOriginRes = await httpRequest(`${addr.url}/api/v1/extension-bridge/pair`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
      body: { pairingCode }
    });
    assert.equal(evilOriginRes.status, 403);

    // 4. Valid chrome-extension:// origin pairs cleanly
    const extOrigin = 'chrome-extension://mapleexttestorigin123456';
    const pairExRes = await httpRequest(`${addr.url}/api/v1/extension-bridge/pair`, {
      method: 'POST',
      headers: { Origin: extOrigin },
      body: { pairingCode, browserName: 'Chrome' }
    });
    assert.equal(pairExRes.status, 200);
    assert.equal(pairExRes.headers['access-control-allow-origin'], extOrigin);
    const extToken = pairExRes.json.sessionToken;
    const extSessionId = pairExRes.json.sessionId;

    // 5. Extension fetches catalog & builds DeepSeek context prompt
    const ctxRes = await httpRequest(`${addr.url}/api/v1/extension-bridge/context-prompt`, {
      method: 'POST',
      headers: { Origin: extOrigin, Authorization: `Bearer ${extToken}` },
      body: { skillSlugs: ['deepseek-helper'] }
    });
    assert.equal(ctxRes.status, 200);
    assert.ok(ctxRes.json.prompt.includes('DeepSeek Coding Helper'));

    // 6. Rank 2 terminal command blocked without ownerApproved: true
    const blockedExec = await httpRequest(`${addr.url}/api/v1/extension-bridge/execute`, {
      method: 'POST',
      headers: { Origin: extOrigin, Authorization: `Bearer ${extToken}` },
      body: { tool: 'maple_agent_terminal', args: { action: 'run_command', executable: process.execPath, args: ['-v'] }, ownerApproved: false, siteId: 'deepseek' }
    });
    assert.equal(blockedExec.status, 403);
    assert.equal(blockedExec.json.result.reason, 'owner_approval_required_in_side_panel');

    // 7. Read-only search tool executes cleanly with receipt & formatted maple-result block
    const searchExec = await httpRequest(`${addr.url}/api/v1/extension-bridge/execute`, {
      method: 'POST',
      headers: { Origin: extOrigin, Authorization: `Bearer ${extToken}` },
      body: { tool: 'maple_skillful_search', args: { query: 'deepseek' }, ownerApproved: false, siteId: 'deepseek' }
    });
    assert.equal(searchExec.status, 200);
    assert.equal(searchExec.json.result.status, 'OK');
    assert.ok(searchExec.json.result.receiptId);
    assert.ok(searchExec.json.result.formattedResult.includes('maple-result'));

    // 8. Owner revokes extension session -> next extension call rejected with 401
    const revokeRes = await httpRequest(`${addr.url}/api/v1/extension/sessions/${extSessionId}`, {
      method: 'DELETE',
      headers: { Cookie: cookie, 'X-Maple-Csrf': csrf }
    });
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await httpRequest(`${addr.url}/api/v1/extension-bridge/catalog`, {
      method: 'GET',
      headers: { Origin: extOrigin, Authorization: `Bearer ${extToken}` }
    });
    assert.equal(afterRevoke.status, 401);
  } finally {
    await server.close();
    agentOrchestrator.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
