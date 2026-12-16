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
const { createProviderCredentialStore } = require('../src/provider-credential-store.cjs');
const { createLiveProviderAdapterRegistry } = require('../src/ai-provider-adapters.cjs');
const { createProviderRouter } = require('../src/provider-router.cjs');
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

test('Phase 4 My Maple Personal Workspace: CRUD, Markdown notes, habit streaks, daily summary, search & offline sync merge', () => {
  const dir = mkTmpDir('maple-p4-ws-');
  const memoryStore = createMemoryStore({ coordinationDir: dir });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const fixedNow = Date.parse('2026-12-15T10:00:00.000Z');
  const ws = createPersonalWorkspaceStore({
    coordinationDir: dir,
    memoryStore,
    receiptStore,
    now: () => fixedNow
  });

  // Today plan + tasks + projects + goals + notes + learning + habits + reminders + reviews
  ws.updateToday({
    intention: 'Ship Maple Phase 4 cleanly',
    priorities: [{ text: 'Verify offline sync', done: false }],
    focusNote: 'Keep UI calm and uncluttered.'
  });
  const t1 = ws.upsertTask({ title: 'Review architecture notes', priority: 'p1', dueDate: '2026-12-16' });
  assert.equal(t1.task.priority, 'p1');
  const p1 = ws.upsertProject({ name: 'Maple Personal OS', summary: 'Local-first personal assistant' });
  const g1 = ws.upsertGoal({ title: 'Complete Phase 4', progressPct: 80, targetDate: '2026-12-20' });
  const n1 = ws.upsertNote({
    title: 'Phase 4 Design Notes',
    folder: 'architecture',
    projectId: p1.project.id,
    body: 'Personal Workspace stays usable offline and writes Markdown notes atomically.'
  });
  // Verify Markdown file was written on disk
  const mdPath = path.join(ws.baseDir, 'notes', `${n1.note.slug}.md`);
  assert.equal(fs.existsSync(mdPath), true);
  assert.ok(fs.readFileSync(mdPath, 'utf8').includes('Personal Workspace stays usable offline'));

  ws.upsertLearningPlan({ topic: 'Rust async internals', nextMilestone: 'Build mini executor' });
  const h1 = ws.upsertHabit({ name: 'Morning walk', cadence: 'daily' });
  const chk = ws.toggleHabitCheckin(h1.habit.id, '2026-12-15');
  assert.equal(chk.checkedIn, true);
  assert.equal(chk.habit.streak, 1);

  ws.upsertReminder({ title: 'Team standup', dueAt: '2026-12-15T17:00', category: 'work' });
  const rev = ws.saveReview({ period: 'daily', wins: 'Finished workspace backend', nextFocus: 'Phase 5 Android' });
  assert.equal(rev.review.period, 'daily');

  // Stemmed search across notes/tasks/goals
  const hits = ws.searchWorkspace('architecting');
  assert.ok(hits.length >= 1);

  // Daily Summary synthesis
  const summary = ws.generateDailySummary();
  assert.equal(summary.counts.openTasks, 1);
  assert.equal(summary.counts.habitsCheckedToday, 1);
  assert.equal(summary.counts.activeGoals, 1);
  assert.ok(summary.bullets.some(b => b.includes('Ship Maple Phase 4 cleanly')));

  // Offline sync merge preserves both local disk items and new offline browser items
  const syncRes = ws.syncFromOfflineSnapshot({
    tasks: [
      {
        id: 'ptask_offline_1',
        title: 'Captured while Gateway stopped',
        status: 'todo',
        priority: 'p2',
        dueDate: null,
        projectId: null,
        goalId: null,
        tags: ['offline'],
        notes: '',
        createdAt: '2026-12-15T10:05:00.000Z',
        updatedAt: '2026-12-15T10:05:00.000Z'
      }
    ]
  });
  assert.equal(syncRes.synced, true);
  assert.equal(syncRes.snapshot.tasks.length, 2);
  assert.ok(syncRes.snapshot.tasks.some(t => t.id === 'ptask_offline_1'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('Phase 4 Scheduled Workflows, Transparent Fallback Preview & Control API Integration', async () => {
  const dir = mkTmpDir('maple-p4-api-');
  const policyStore = createPolicyStore({ coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'tokens.json') });
  const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const memoryStore = createMemoryStore({ coordinationDir: dir });
  const providerStore = createProviderCredentialStore({ coordinationDir: dir });
  const providerRegistry = createLiveProviderAdapterRegistry();
  const providerRouter = createProviderRouter({ providerStore, adapterRegistry: providerRegistry });

  // Add one local free Ollama provider and one paid OpenAI provider (paid disabled by default)
  providerStore.addProvider({ kind: 'ollama', name: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434', priority: 10, enabled: true });
  providerStore.addProvider({ kind: 'openai', name: 'OpenAI Cloud', baseUrl: 'https://api.openai.com/v1', priority: 20, enabled: true });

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
  const personalWorkspaceStore = createPersonalWorkspaceStore({
    coordinationDir: dir,
    memoryStore,
    receiptStore
  });
  const workflowScheduler = createWorkflowScheduler({
    coordinationDir: dir,
    personalWorkspaceStore,
    skillfulTools,
    agentOrchestrator,
    receiptStore
  });

  const server = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    providerStore,
    providerRegistry,
    providerRouter,
    receiptStore,
    memoryStore,
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    personalWorkspaceStore,
    workflowScheduler,
    allowDevPreviewSession: false,
    host: '127.0.0.1',
    port: 0
  });

  const addr = await server.listen();
  try {
    // 1. Preview session is strictly disabled by default in production Hub
    const prevStat = await httpJson(addr.port, 'GET', '/api/v1/auth/preview-status');
    assert.equal(prevStat.status, 200);
    assert.equal(prevStat.json.devPreviewAvailable, false);
    const prevDenied = await httpJson(addr.port, 'POST', '/api/v1/auth/preview-session', { body: {} });
    assert.equal(prevDenied.status, 403);

    // 2. Owner login via bootstrap token
    const login = await httpJson(addr.port, 'POST', '/api/v1/auth/session', {
      body: { bootstrapToken: server.getBootstrapToken() }
    });
    assert.equal(login.status, 200);
    const cookie = String(login.headers['set-cookie'][0]).split(';')[0];
    const ownerHeaders = {
      Cookie: cookie,
      'X-Maple-Csrf': login.json.csrfToken,
      Origin: `http://127.0.0.1:${addr.port}`
    };

    // 3. Create task in My Maple over Control API & generate summary
    const addTask = await httpJson(addr.port, 'POST', '/api/v1/workspace/tasks', {
      headers: ownerHeaders,
      body: { title: 'Prepare Phase 5 plan', priority: 'p1' }
    });
    assert.equal(addTask.status, 201);

    const snap = await httpJson(addr.port, 'GET', '/api/v1/workspace/snapshot', { headers: ownerHeaders });
    assert.equal(snap.status, 200);
    assert.equal(snap.json.workspace.tasks.length, 1);

    // 4. Create & run Scheduled Workflow (daily_summary + specialist_agent)
    const wfCreate = await httpJson(addr.port, 'POST', '/api/v1/workflows', {
      headers: ownerHeaders,
      body: { name: 'Morning Briefing', scheduleType: 'daily', dailyTime: '08:30', targetType: 'daily_summary' }
    });
    assert.equal(wfCreate.status, 201);
    const wfId = wfCreate.json.workflow.id;

    const wfRun = await httpJson(addr.port, 'POST', `/api/v1/workflows/${wfId}/run`, {
      headers: ownerHeaders,
      body: {}
    });
    assert.equal(wfRun.status, 200);
    assert.equal(wfRun.json.status, 'COMPLETED');
    assert.ok(wfRun.json.run.receiptId);

    const specWf = await httpJson(addr.port, 'POST', '/api/v1/workflows', {
      headers: ownerHeaders,
      body: {
        name: 'Terminal Health Check',
        scheduleType: 'manual',
        targetType: 'specialist_agent',
        payload: { agentId: 'terminal', action: 'status' }
      }
    });
    assert.equal(specWf.status, 201);
    const specRun = await httpJson(addr.port, 'POST', `/api/v1/workflows/${specWf.json.workflow.id}/run`, {
      headers: ownerHeaders,
      body: {}
    });
    assert.equal(specRun.status, 200);
    assert.equal(specRun.json.status, 'COMPLETED');

    // 5. Transparent Provider Fallback Preview respects $0 paid default
    const fb = await httpJson(addr.port, 'GET', '/api/v1/providers/fallback-preview', { headers: ownerHeaders });
    assert.equal(fb.status, 200);
    assert.equal(fb.json.available, true);
    assert.ok(fb.json.candidates.length >= 1);
    assert.ok(fb.json.candidates.every(c => c.isLocal));
    assert.ok(!fb.json.candidates.some(c => c.kind === 'openai'));
    assert.ok(fb.json.blockedReasons.some(r => String(r).includes('paid')));

    // 6. Background workflow auto-ticker lifecycle & status on GET /api/v1/workflows
    const startedTicker = workflowScheduler.startBackgroundTicker({ intervalMs: 60000 });
    assert.equal(startedTicker.running, true);
    const listWfRes = await httpJson(addr.port, 'GET', '/api/v1/workflows', { headers: ownerHeaders });
    assert.equal(listWfRes.status, 200);
    assert.equal(listWfRes.json.ticker.running, true);
    assert.equal(listWfRes.json.ticker.intervalMs, 60000);
    const stoppedTicker = workflowScheduler.stopBackgroundTicker();
    assert.equal(stoppedTicker.running, false);
  } finally {
    workflowScheduler.stopBackgroundTicker();
    agentOrchestrator.shutdown();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
