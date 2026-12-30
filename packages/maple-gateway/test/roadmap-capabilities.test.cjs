'use strict';
// End-to-end verification suite for Maple's 5-workstream roadmap:
// 1. Opt-in Rank 2 Git Commit & Non-Force Review Push + Protected Branch Hard-Block
// 2. Action Receipts (fail-closed UNKNOWN reconciliation + deep secret scrubbing)
// 3. Atomic JSON Owner Preferences & Versioned Markdown Skills
// 4. Desktop UIA Safe Keys, Dry-Run Plan, Bounded Capture & Signed-In Browser Key-Only Redaction
// 5. Outbound MCP Tool Classification, Zero-Secret Client Configs & Qualification Scorecard
// 6. Live Control API Roadmap Endpoints
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { RISK_RANK, OWNER_GRANTABLE_CAPABILITIES, normalizeToolCall } = require('../src/authz-catalog.cjs');
const { PROFILE_DEFINITIONS, resolveProfileCapabilities } = require('../src/authz-profiles.cjs');
const { isProtectedBranch, createGrantStore } = require('../src/grant-store.cjs');
const { invoke } = require('../src/operations.cjs');
const { runAuthorized } = require('../src/rank-execution-context.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createMemoryStore } = require('../src/memory-store.cjs');
const { SAFE_KEYS, createDesktopSession } = require('../src/desktop-session.cjs');
const { createWinAppBackend } = require('../src/winapp-desktop-backend.cjs');
const { sanitizeBrowserStepForReceipt } = require('../src/existing-browser-channel.cjs');
const { SUPPORTED_FORMATS, generateClientConfig } = require('../src/client-config-generator.cjs');
const { createAdapterRegistry } = require('../src/adapter-registry.cjs');
const { runQualificationChecks } = require('../src/qualification-runner.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');

function makeTempDir(prefix = 'maple-roadmap-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, { method = 'GET', reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers
        }
      },
      res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = data ? JSON.parse(data) : null; } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw: data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Rank 2 Git Commit & Review Push classification, opt-in profile, and protected branch hard-block', () => {
  assert.ok(OWNER_GRANTABLE_CAPABILITIES.includes('git.commit'));
  assert.ok(OWNER_GRANTABLE_CAPABILITIES.includes('git.push_review'));

  const commitCall = normalizeToolCall('maple_dev_git_commit', {
    repo: 'demo',
    paths: ['src/app.js'],
    message: 'feat: verify commit',
    expectedBranch: 'feat/demo',
    expectedHead: 'b'.repeat(40)
  });
  assert.equal(commitCall.ok, true);
  assert.equal(commitCall.riskRank, RISK_RANK.CONTROLLED);
  assert.equal(commitCall.reusableGrantAllowed, true);
  assert.equal(commitCall.capability, 'git.commit');

  const pushCall = normalizeToolCall('maple_dev_git_push_review', {
    repo: 'demo',
    expectedBranch: 'feat/demo',
    expectedHead: 'b'.repeat(40),
    reviewBranch: 'review/demo'
  });
  assert.equal(pushCall.ok, true);
  assert.equal(pushCall.riskRank, RISK_RANK.CONTROLLED);
  assert.equal(pushCall.reusableGrantAllowed, true);
  assert.equal(pushCall.capability, 'git.push_review');

  const devProfile = PROFILE_DEFINITIONS.development;
  assert.ok(devProfile);
  assert.deepEqual(devProfile.optionalCapabilities, ['git.commit', 'git.push_review']);

  const defaultDev = resolveProfileCapabilities('development', []);
  assert.equal(defaultDev.ok, true);
  assert.ok(!defaultDev.capabilities.includes('git.commit'));
  assert.ok(!defaultDev.capabilities.includes('git.push_review'));

  const optInDev = resolveProfileCapabilities('development', ['git.commit', 'git.push_review']);
  assert.equal(optInDev.ok, true);
  assert.ok(optInDev.capabilities.includes('git.commit'));
  assert.ok(optInDev.capabilities.includes('git.push_review'));

  for (const branch of ['main', 'master', 'production', 'release', 'release/v1.0', 'RELEASE/2026']) {
    assert.equal(isProtectedBranch(branch), true, `Expected ${branch} to be protected`);
  }
  for (const branch of ['feat/roadmap', 'review/pr-42', 'fix/bug']) {
    assert.equal(isProtectedBranch(branch), false, `Expected ${branch} to be non-protected`);
  }
});

test('Real temp Git repo guarded commit succeeds on feature branch and blocks on main/release/*', () => {
  const dir = makeTempDir('maple-git-repo-');
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'maple-test@example.local'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Maple Test'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'README.md'), '# Initial\n');
    execFileSync('git', ['add', 'README.md'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
    const mainHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const resolvedOpts = { resolvedRepo: { id: 'tmp', root: dir, info: { path: dir } } };

    // Protected branch main must be hard-blocked even inside runAuthorized('commit')
    fs.writeFileSync(path.join(dir, 'README.md'), '# Edited on main\n');
    const blockedMain = runAuthorized('commit', () => invoke('maple_dev_git_commit', {
      repo: 'tmp',
      paths: ['README.md'],
      message: 'should block',
      expectedBranch: 'main',
      expectedHead: mainHead
    }, resolvedOpts));
    assert.equal(blockedMain.status, 'BLOCKED');

    // Switch to non-protected feature branch and commit
    execFileSync('git', ['checkout', '-b', 'feat/guarded-commit'], { cwd: dir });
    const featHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const okCommit = runAuthorized('commit', () => invoke('maple_dev_git_commit', {
      repo: 'tmp',
      paths: ['README.md'],
      message: 'feat: guarded rank 2 commit',
      expectedBranch: 'feat/guarded-commit',
      expectedHead: featHead
    }, resolvedOpts));
    assert.equal(okCommit.status, 'OK');
    assert.ok(okCommit.afterHead && okCommit.afterHead !== featHead);

    // Switch to release/v1.0 and ensure blocked
    execFileSync('git', ['checkout', '-b', 'release/v1.0'], { cwd: dir });
    const relHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(dir, 'README.md'), '# Release edit\n');
    const blockedRel = runAuthorized('commit', () => invoke('maple_dev_git_commit', {
      repo: 'tmp',
      paths: ['README.md'],
      message: 'should block on release/*',
      expectedBranch: 'release/v1.0',
      expectedHead: relHead
    }, resolvedOpts));
    assert.equal(blockedRel.status, 'BLOCKED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Action Receipts enforce fail-closed UNKNOWN reconciliation and deep secret scrubbing', () => {
  const dir = makeTempDir('maple-rcp-');
  try {
    const store = createReceiptStore({ coordinationDir: dir });
    const rec = store.recordReceipt({
      clientId: 'test-client',
      tool: 'maple_dev_git_commit',
      capability: 'git.commit',
      riskRank: 2,
      outcome: 'UNKNOWN',
      reason: 'process_interrupted',
      summary: 'Commit interrupted with Bearer sk-secret-token-99999',
      argsSummary: { apiKey: 'sk-secret-token-99999', password: 'my-password-123', path: 'src/index.js' }
    });
    assert.ok(rec.receiptId.startsWith('rcp_'));
    assert.equal(rec.retryPolicy, 'RECONCILE_FIRST');
    assert.equal(rec.needsReconciliation, true);
    const serialized = JSON.stringify(rec);
    assert.ok(!serialized.includes('sk-secret-token-99999'));
    assert.ok(!serialized.includes('my-password-123'));

    const summaryBefore = store.getSummary();
    assert.equal(summaryBefore.total, 1);
    assert.equal(summaryBefore.needsReconciliation, 1);

    const reconciled = store.reconcileReceipt(rec.receiptId, {
      resolution: 'CONFIRMED_NOT_APPLIED',
      note: 'Checked git status; clean.'
    });
    assert.ok(reconciled);
    assert.equal(reconciled.needsReconciliation, false);
    assert.equal(reconciled.retryPolicy, 'SAFE_TO_RETRY');
    assert.equal(reconciled.reconciliation.resolution, 'CONFIRMED_NOT_APPLIED');

    const summaryAfter = store.getSummary();
    assert.equal(summaryAfter.needsReconciliation, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Atomic JSON Owner Preferences & Versioned Markdown Skills store with revision history', () => {
  const dir = makeTempDir('maple-mem-');
  try {
    const store = createMemoryStore({ coordinationDir: dir });
    const pref1 = store.setPreference({ key: 'commit_style', value: 'conventional', scope: 'global' });
    assert.equal(pref1.key, 'commit_style');
    const pref2 = store.setPreference({ key: 'commit_style', value: 'concise conventional', scope: 'global' });
    const activePrefs = store.listPreferences();
    assert.equal(activePrefs.length, 1);
    assert.equal(activePrefs[0].id, pref2.id);

    const s1 = store.saveSkill({ slug: 'qa-check', title: 'QA Check', tags: ['qa', 'test'], body: '1. Run tests' });
    assert.equal(s1.version, 1);
    const s2 = store.saveSkill({ slug: 'qa-check', title: 'QA Check v2', tags: ['qa', 'test'], body: '1. Run tests\n2. Check lint' });
    assert.equal(s2.version, 2);

    const history = store.getSkillHistory('qa-check');
    assert.equal(history.currentVersion, 2);
    assert.equal(history.revisions.length, 1);
    assert.equal(history.revisions[0].version, 1);

    const ctx = store.buildAgentContext({ goal: 'Run qa-check workflow' });
    assert.ok(ctx.includes('commit_style'));
    assert.ok(ctx.includes('qa-check'));

    const draft = store.draftSkillFromTask({
      taskId: 'tsk_demo',
      goal: 'Verify release',
      status: 'COMPLETED',
      plan: [{ tool: 'maple_dev_test', summary: 'Run tests' }]
    });
    assert.ok(draft.body.includes('maple_dev_test'));

    const forgot = store.forgetPreference(pref2.id);
    assert.equal(forgot.removed, true);
    assert.equal(store.listPreferences().length, 0);

    const del = store.deleteSkill('qa-check');
    assert.equal(del.removed, true);
    assert.equal(store.listSkills().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Desktop UIA safe key allowlist, dry-run plan, and Signed-In Browser key-only secret redaction', async () => {
  assert.ok(SAFE_KEYS.includes('Enter'));
  assert.ok(SAFE_KEYS.includes('Ctrl+S'));
  assert.ok(!SAFE_KEYS.includes('Alt+F4'));
  assert.ok(!SAFE_KEYS.includes('Win+R'));

  const fakeWin = {
    app: 'notepad.exe',
    pid: 4242,
    hwnd: '123456',
    startTicks: '133500000000000000',
    title: 'Notes - Notepad'
  };
  const mockBackend = {
    list: async () => [fakeWin],
    inspect: async () => ({ complete: true, elements: [] }),
    resolve: async () => ({ hasMore: false, matchCount: 0, matches: [] }),
    toggle: async () => ({ status: 'OBSERVED_EXPECTED' }),
    focusWindow: async () => ({ ok: true }),
    pressKey: async () => ({ ok: true })
  };
  const session = createDesktopSession({
    backend: mockBackend,
    approve: async () => ({ status: 'APPROVED' })
  });
  const listed = await session.handle({ action: 'list_windows' });
  assert.equal(listed.status, 'OK');
  assert.equal(listed.windows.length, 1);
  const selected = await session.handle({ action: 'select_operate', windowRef: listed.windows[0].windowRef });
  assert.equal(selected.status, 'OK');

  const plan = await session.handle({
    action: 'plan',
    steps: [
      { action: 'focus' },
      { action: 'press_key', key: 'Alt+F4' }
    ]
  });
  assert.equal(plan.status, 'OK');
  assert.equal(plan.dryRun, true);
  assert.equal(plan.valid, false);
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].valid, true);
  assert.equal(plan.steps[1].valid, false);
  assert.equal(plan.steps[1].reason, 'unsafe_key_blocked');

  const redacted = sanitizeBrowserStepForReceipt({
    op: 'dom_fill',
    tabRef: 'c'.repeat(32),
    selector: 'input[type="password"]',
    value: 'TopSecretPass!42'
  });
  assert.equal(redacted.value, undefined);
  assert.equal(redacted.valueRedacted, true);
  assert.equal(redacted.sensitiveSelector, true);
  assert.ok(!JSON.stringify(redacted).includes('TopSecretPass!42'));
});

test('Outbound MCP tool classification, Zero-Secret Client Configs, Adapter Honesty & Qualification Scorecard', () => {
  const mcpNorm = normalizeToolCall('mcp.github.create_issue', { title: 'Test' });
  assert.equal(mcpNorm.ok, true);
  assert.equal(mcpNorm.capability, 'mcp.outbound.call');
  assert.equal(mcpNorm.riskRank, RISK_RANK.CONTROLLED);

  assert.ok(SUPPORTED_FORMATS.length >= 6);
  for (const fmt of SUPPORTED_FORMATS) {
    const cfg = generateClientConfig({
      format: fmt.id,
      clientId: 'claude-local',
      clientName: 'Claude Local',
      hubUrl: 'http://127.0.0.1:47821/mcp'
    });
    assert.equal(cfg.containsSecret, false);
    assert.ok(cfg.configText.length > 0);
    assert.ok(!cfg.configText.includes('mctl_'));
  }

  const reg = createAdapterRegistry();
  const summary = reg.getSummary();
  assert.ok(summary.deferred >= 1);
  const byId = Object.fromEntries(summary.adapters.map(a => [a.id, a]));
  assert.equal(byId['media-playback'].status, 'ready');
  assert.deepEqual(byId['media-playback'].capabilities, ['media.control', 'media.probe', 'media.ffmpeg']);
  assert.equal(byId['creative-apps'].status, 'ready');
  assert.deepEqual(byId['creative-apps'].capabilities, ['creative.capcut_drafts', 'media.ffmpeg']);
  const deferredIds = summary.adapters.filter(a => a.status === 'deferred').map(a => a.id);
  assert.ok(!deferredIds.includes('media-playback'));
  assert.ok(!deferredIds.includes('creative-apps'));
  assert.ok(deferredIds.includes('android-voice'));

  const qual = runQualificationChecks({ adapterRegistry: reg });
  assert.equal(qual.summary.failed, 0);
  assert.ok(['PASS', 'WARN'].includes(qual.overall));
});

test('Live Control API serves client configs, qualification, receipts, preferences, and versioned skills', async () => {
  const dir = makeTempDir('maple-api-');
  const policyStore = createPolicyStore({ coordinationDir: dir });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-tokens.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ coordinationDir: dir });
  const auditLogger = createAuditLogger({ coordinationDir: dir });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const memoryStore = createMemoryStore({ coordinationDir: dir });
  const adapterRegistry = createAdapterRegistry({ receiptStore, memoryStore });
  tokenStore.provisionClient({ clientId: 'roadmap-client', name: 'Roadmap Test Client' });

  const controlApi = createControlApiServer({
    coordinationDir: dir,
    policyStore,
    tokenStore,
    grantStore,
    authzEngine,
    auditLogger,
    receiptStore,
    memoryStore,
    adapterRegistry,
    host: '127.0.0.1',
    port: 0
  });

  const info = await controlApi.listen();
  const port = info.port;

  try {
    const bootstrapToken = controlApi.getBootstrapToken();
    const login = await httpJson(port, {
      method: 'POST',
      reqPath: '/api/v1/auth/session',
      body: { bootstrapToken }
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers['set-cookie'] || [])[0].split(';')[0];
    const authHeaders = { Cookie: cookie, 'X-Maple-Csrf': login.body.csrfToken };

    // 1. Client config generator
    const cfgRes = await httpJson(port, {
      reqPath: '/api/v1/clients/roadmap-client/config?format=claude-code',
      headers: authHeaders
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.config.containsSecret, false);

    // 2. Qualification run
    const qualRes = await httpJson(port, {
      method: 'POST',
      reqPath: '/api/v1/qualification/run',
      headers: authHeaders,
      body: {}
    });
    assert.equal(qualRes.status, 200);
    assert.equal(qualRes.body.qualification.summary.failed, 0);

    // 3. Receipts list & reconcile
    const rec = receiptStore.recordReceipt({
      clientId: 'claude-code',
      tool: 'maple_browser',
      outcome: 'UNKNOWN',
      summary: 'Interrupted step'
    });
    const listRcp = await httpJson(port, {
      reqPath: '/api/v1/receipts?needsReconciliation=true',
      headers: authHeaders
    });
    assert.equal(listRcp.status, 200);
    assert.equal(listRcp.body.receipts.length, 1);

    const recRes = await httpJson(port, {
      method: 'POST',
      reqPath: `/api/v1/receipts/${rec.receiptId}/reconcile`,
      headers: authHeaders,
      body: { resolution: 'CONFIRMED_NOT_APPLIED', note: 'Verified clean' }
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.body.receipt.needsReconciliation, false);

    // 4. Preferences & Versioned Markdown Skills
    const prefRes = await httpJson(port, {
      method: 'POST',
      reqPath: '/api/v1/memory/preferences',
      headers: authHeaders,
      body: { key: 'theme_pref', value: 'warm-alabaster', scope: 'global' }
    });
    assert.equal(prefRes.status, 201);

    const skill1 = await httpJson(port, {
      method: 'POST',
      reqPath: '/api/v1/memory/skills',
      headers: authHeaders,
      body: { slug: 'deploy-check', title: 'Deploy Check', body: '1. Check tests' }
    });
    assert.equal(skill1.status, 201);
    const skill2 = await httpJson(port, {
      method: 'POST',
      reqPath: '/api/v1/memory/skills',
      headers: authHeaders,
      body: { slug: 'deploy-check', title: 'Deploy Check v2', body: '1. Check tests\n2. Check qualify' }
    });
    assert.equal(skill2.status, 201);
    assert.equal(skill2.body.skill.version, 2);

    const histRes = await httpJson(port, {
      reqPath: '/api/v1/memory/skills/deploy-check/history',
      headers: authHeaders
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.history.revisions.length, 1);
  } finally {
    await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
