'use strict';
// Modular Control API routes for Maple's roadmap capabilities:
// - Client config generator (/api/v1/clients/config-formats, /api/v1/clients/:id/config)
// - Release qualification (/api/v1/qualification/status, /api/v1/qualification/run)
// - Action receipts & reconciliation (/api/v1/receipts*)
// - Atomic JSON owner preferences & versioned Markdown skills (/api/v1/memory/*)
// - Guarded Git diff review, stage, commit, review/* push (/api/v1/git/*)
// - Durable jobs & managed services (/api/v1/jobs*, /api/v1/services*)
// - Desktop UIA & Managed/Signed-In Browser surfaces (/api/v1/desktop/*, /api/v1/browser/*)
const { SUPPORTED_FORMATS, generateClientConfig } = require('../client-config-generator.cjs');
const { runQualificationChecks } = require('../qualification-runner.cjs');
const { runAuthorized } = require('../rank-execution-context.cjs');
const { isProtectedBranch } = require('../grant-store.cjs');

let cachedQualification = null;

function createRoadmapRouteHandler({
  sendJson,
  readJsonBody,
  tokenStore,
  auditLogger,
  adapterRegistry,
  receiptStore = null,
  memoryStore = null,
  taskEngine = null,
  gatewayRuntime = null,
  hubUrl = 'http://127.0.0.1:47821/mcp'
}) {
  function recordOwnerReceipt(entry) {
    if (!receiptStore || typeof receiptStore.recordReceipt !== 'function') return null;
    try {
      return receiptStore.recordReceipt({
        clientId: 'owner-control-center',
        ...entry
      });
    } catch {
      return null;
    }
  }

  return async function handleRoadmapRoutes(req, res, { method, p, urlObj }) {
    // 1. Client Config Formats & Zero-Secret Config Generator
    if (p === '/api/v1/clients/config-formats') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      sendJson(res, 200, { ok: true, formats: SUPPORTED_FORMATS });
      return true;
    }

    const clientConfigMatch = p.match(/^\/api\/v1\/clients\/([^/]+)\/config$/);
    if (clientConfigMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      const clientId = decodeURIComponent(clientConfigMatch[1]);
      const format = urlObj.searchParams.get('format') || 'claude-desktop';
      const customHubUrl = urlObj.searchParams.get('hubUrl') || hubUrl;
      const clients = tokenStore.listClients();
      const found = clients.find(c => c.clientId === clientId);
      if (!found) {
        sendJson(res, 404, { error: 'client_not_found' });
        return true;
      }
      try {
        const config = generateClientConfig({
          format,
          clientId: found.clientId,
          clientName: found.name,
          hubUrl: customHubUrl
        });
        sendJson(res, 200, { ok: true, config });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'config_generation_failed' });
      }
      return true;
    }

    // 2. Release Qualification Scorecard
    if (p === '/api/v1/qualification/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!cachedQualification) {
        cachedQualification = runQualificationChecks({ adapterRegistry });
      }
      sendJson(res, 200, { ok: true, qualification: cachedQualification });
      return true;
    }

    if (p === '/api/v1/qualification/run') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      cachedQualification = runQualificationChecks({ adapterRegistry });
      sendJson(res, 200, { ok: true, qualification: cachedQualification });
      return true;
    }

    // 3. Action Receipts & Owner Reconciliation
    if (p === '/api/v1/receipts') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!receiptStore) {
        sendJson(res, 200, { ok: true, receipts: [], summary: { total: 0, needsReconciliation: 0, byOutcome: {} } });
        return true;
      }
      const limit = Number.parseInt(urlObj.searchParams.get('limit') || '100', 10) || 100;
      const clientId = urlObj.searchParams.get('clientId') || null;
      const taskId = urlObj.searchParams.get('taskId') || null;
      const outcome = urlObj.searchParams.get('outcome') || null;
      const needsOnly = urlObj.searchParams.get('needsReconciliation') === 'true';
      const receipts = receiptStore.listReceipts({
        limit,
        clientId,
        taskId,
        outcome,
        needsReconciliationOnly: needsOnly
      });
      const summary = receiptStore.getSummary();
      sendJson(res, 200, { ok: true, receipts, summary });
      return true;
    }

    const receiptReconcileMatch = p.match(/^\/api\/v1\/receipts\/(rcp_[a-f0-9]+)\/reconcile$/);
    if (receiptReconcileMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!receiptStore) {
        sendJson(res, 503, { error: 'receipt_store_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      try {
        const updated = receiptStore.reconcileReceipt(receiptReconcileMatch[1], {
          resolution: body.value?.resolution,
          note: body.value?.note || ''
        });
        if (!updated) {
          sendJson(res, 404, { error: 'receipt_not_found' });
          return true;
        }
        sendJson(res, 200, { ok: true, receipt: updated });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'reconcile_failed' });
      }
      return true;
    }

    const receiptItemMatch = p.match(/^\/api\/v1\/receipts\/(rcp_[a-f0-9]+)$/);
    if (receiptItemMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      const item = receiptStore ? receiptStore.getReceipt(receiptItemMatch[1]) : null;
      if (!item) {
        sendJson(res, 404, { error: 'receipt_not_found' });
        return true;
      }
      sendJson(res, 200, { ok: true, receipt: item });
      return true;
    }

    // 4. Owner Preferences (Lock-Ordered Atomic JSON)
    if (p === '/api/v1/memory/preferences') {
      if (!memoryStore) {
        sendJson(res, 503, { error: 'memory_store_unavailable' });
        return true;
      }
      if (method === 'GET') {
        const includeSuperseded = urlObj.searchParams.get('includeSuperseded') === 'true';
        const scope = urlObj.searchParams.get('scope') || null;
        const preferences = memoryStore.listPreferences({ includeSuperseded, scope });
        sendJson(res, 200, { ok: true, preferences });
        return true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return true;
        }
        try {
          const preference = memoryStore.setPreference(body.value || {});
          sendJson(res, 201, { ok: true, preference });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_preference' });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    const prefDeleteMatch = p.match(/^\/api\/v1\/memory\/preferences\/([^/]+)$/);
    if (prefDeleteMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
        return true;
      }
      if (!memoryStore) {
        sendJson(res, 503, { error: 'memory_store_unavailable' });
        return true;
      }
      const resForget = memoryStore.forgetPreference(decodeURIComponent(prefDeleteMatch[1]));
      if (!resForget.removed) {
        sendJson(res, 404, { error: 'preference_not_found' });
        return true;
      }
      sendJson(res, 200, { ok: true, ...resForget });
      return true;
    }

    // 5. Saved Versioned Markdown Skills
    if (p === '/api/v1/memory/skills') {
      if (!memoryStore) {
        sendJson(res, 503, { error: 'memory_store_unavailable' });
        return true;
      }
      if (method === 'GET') {
        const skills = memoryStore.listSkills();
        sendJson(res, 200, { ok: true, skills });
        return true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.ok) {
          sendJson(res, body.status, { error: body.error });
          return true;
        }
        try {
          const skill = memoryStore.saveSkill(body.value || {});
          sendJson(res, 201, { ok: true, skill });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_skill' });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    if (p === '/api/v1/memory/skills/from-task') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!memoryStore || !taskEngine) {
        sendJson(res, 503, { error: 'memory_or_task_engine_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      const taskId = body.value?.taskId;
      if (typeof taskId !== 'string' || !taskId.trim()) {
        sendJson(res, 400, { error: 'task_id_required' });
        return true;
      }
      try {
        const task = taskEngine.getTask(taskId.trim(), { ownerClientId: 'owner-control-center' });
        const draft = memoryStore.draftSkillFromTask(task, {
          slug: body.value?.slug,
          title: body.value?.title
        });
        const saveNow = body.value?.save !== false;
        const skill = saveNow ? memoryStore.saveSkill(draft) : draft;
        sendJson(res, 201, { ok: true, saved: saveNow, skill });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'skill_draft_failed' });
      }
      return true;
    }

    const skillHistoryMatch = p.match(/^\/api\/v1\/memory\/skills\/([^/]+)\/history$/);
    if (skillHistoryMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!memoryStore) {
        sendJson(res, 503, { error: 'memory_store_unavailable' });
        return true;
      }
      try {
        const history = memoryStore.getSkillHistory(decodeURIComponent(skillHistoryMatch[1]));
        sendJson(res, 200, { ok: true, history });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'skill_history_failed' });
      }
      return true;
    }

    const skillItemMatch = p.match(/^\/api\/v1\/memory\/skills\/([^/]+)$/);
    if (skillItemMatch) {
      if (!memoryStore) {
        sendJson(res, 503, { error: 'memory_store_unavailable' });
        return true;
      }
      const slug = decodeURIComponent(skillItemMatch[1]);
      if (method === 'GET') {
        const skill = memoryStore.getSkill(slug);
        if (!skill) {
          sendJson(res, 404, { error: 'skill_not_found' });
          return true;
        }
        sendJson(res, 200, { ok: true, skill });
        return true;
      }
      if (method === 'DELETE') {
        const resDel = memoryStore.deleteSkill(slug);
        if (!resDel.removed) {
          sendJson(res, 404, { error: 'skill_not_found' });
          return true;
        }
        sendJson(res, 200, { ok: true, ...resDel });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, DELETE' });
      return true;
    }

    // 6. Guarded Git Diff Review, Stage, Commit & Review/* Push
    if (p === '/api/v1/git/status' || p === '/api/v1/git/diff') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!gatewayRuntime || typeof gatewayRuntime.invoke !== 'function') {
        sendJson(res, 503, { error: 'git_runtime_unavailable' });
        return true;
      }
      const repo = urlObj.searchParams.get('repo') || '';
      if (!repo) {
        sendJson(res, 400, { error: 'repo_required' });
        return true;
      }
      const staged = urlObj.searchParams.get('staged') === 'true';
      const filePath = urlObj.searchParams.get('path') || '';
      const operation = p === '/api/v1/git/status' ? 'status' : (staged ? 'staged_diff' : 'diff');
      const gitArgs = filePath ? { repo, operation, path: filePath } : { repo, operation };
      try {
        const result = gatewayRuntime.invoke('maple_dev_git', gitArgs);
        const status = result?.status === 'OK' ? 200 : 400;
        sendJson(res, status, {
          ok: result?.status === 'OK',
          protectedBranch: result?.branch ? isProtectedBranch(result.branch) : null,
          result
        });
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'git_query_failed' });
      }
      return true;
    }

    if (p === '/api/v1/git/stage' || p === '/api/v1/git/commit' || p === '/api/v1/git/push-review') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!gatewayRuntime || typeof gatewayRuntime.invoke !== 'function') {
        sendJson(res, 503, { error: 'git_runtime_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      const v = body.value || {};
      if (v.expectedBranch && isProtectedBranch(v.expectedBranch)) {
        sendJson(res, 409, { ok: false, error: 'protected_branch_blocked' });
        return true;
      }
      const map = {
        '/api/v1/git/stage': { tool: 'maple_dev_git_stage', cap: 'git.stage', kind: 'stage' },
        '/api/v1/git/commit': { tool: 'maple_dev_git_commit', cap: 'git.commit', kind: 'commit' },
        '/api/v1/git/push-review': { tool: 'maple_dev_git_push_review', cap: 'git.push_review', kind: 'push' }
      }[p];
      try {
        const result = runAuthorized(map.kind, () => gatewayRuntime.invoke(map.tool, v));
        const ok = result?.status === 'OK';
        const rec = recordOwnerReceipt({
          tool: map.tool,
          capability: map.cap,
          riskRank: 2,
          outcome: ok ? 'OBSERVED_EXPECTED' : (result?.status === 'BLOCKED' ? 'BLOCKED' : 'FAILED'),
          reason: result?.reason || null,
          summary: `${map.cap} on ${v.repo || 'repo'} (${v.expectedBranch || 'branch'})`,
          argsSummary: v,
          evidence: { head: result?.afterHead || result?.head || null, branch: result?.branch || v.expectedBranch || null },
          retrySafe: false
        });
        if (auditLogger?.recordAuthzDecision) {
          try {
            auditLogger.recordAuthzDecision({
              clientId: 'owner-control-center',
              clientGeneration: 1,
              transport: 'control-api',
              tool: map.tool,
              capability: map.cap,
              riskRank: 2,
              decision: ok ? 'ALLOW' : 'BLOCKED',
              approvalMode: 'OWNER_CONTROL_CENTER',
              reason: result?.reason || 'owner_control_api_git'
            });
          } catch {}
        }
        sendJson(res, ok ? 200 : 400, { ok, result, receipt: rec });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'git_operation_failed' });
      }
      return true;
    }

    // 7. Durable Jobs & Paged Logs
    if (p === '/api/v1/jobs') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!gatewayRuntime || typeof gatewayRuntime.jobRoute !== 'function') {
        sendJson(res, 200, { ok: true, available: false, jobs: [], reason: 'durable_jobs_unavailable' });
        return true;
      }
      const limit = Number.parseInt(urlObj.searchParams.get('limit') || '25', 10) || 25;
      try {
        const raw = await gatewayRuntime.jobRoute({ action: 'list', limit });
        sendJson(res, 200, { ok: true, available: true, result: raw, jobs: raw?.jobs || raw?.items || [] });
      } catch (err) {
        sendJson(res, 200, { ok: true, available: false, jobs: [], reason: err?.message || 'job_list_failed' });
      }
      return true;
    }

    const jobActionMatch = p.match(/^\/api\/v1\/jobs\/([^/]+)\/(status|output|cancel)$/);
    if (jobActionMatch) {
      if (!gatewayRuntime || typeof gatewayRuntime.jobRoute !== 'function') {
        sendJson(res, 503, { error: 'durable_jobs_unavailable' });
        return true;
      }
      const jobId = decodeURIComponent(jobActionMatch[1]);
      const action = jobActionMatch[2];
      if ((action === 'cancel' && method !== 'POST') || (action !== 'cancel' && method !== 'GET')) {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return true;
      }
      const args = { action, jobId };
      if (action === 'output') {
        const offset = Number.parseInt(urlObj.searchParams.get('offset') || '0', 10);
        const maxBytes = Number.parseInt(urlObj.searchParams.get('maxBytes') || '16384', 10);
        if (Number.isInteger(offset) && offset >= 0) args.offset = offset;
        if (Number.isInteger(maxBytes) && maxBytes >= 64) args.maxBytes = Math.min(maxBytes, 65536);
      }
      try {
        const result = await gatewayRuntime.jobRoute(args);
        sendJson(res, 200, { ok: !['BLOCKED', 'UNKNOWN'].includes(result?.status), result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'job_action_failed' });
      }
      return true;
    }

    // 8. Managed Services / Processes
    if (p === '/api/v1/services') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!gatewayRuntime?.managedProcesses) {
        sendJson(res, 200, { ok: true, available: false, services: [], reason: 'managed_services_unavailable' });
        return true;
      }
      try {
        const raw = await gatewayRuntime.managedProcesses.handle({ action: 'list' });
        sendJson(res, 200, { ok: true, available: true, result: raw, services: raw?.processes || raw?.services || [] });
      } catch (err) {
        sendJson(res, 200, { ok: true, available: false, services: [], reason: err?.message || 'services_list_failed' });
      }
      return true;
    }

    if (p === '/api/v1/services/output') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!gatewayRuntime?.managedProcesses) {
        sendJson(res, 503, { error: 'managed_services_unavailable' });
        return true;
      }
      const processId = urlObj.searchParams.get('processId') || '';
      const offset = Number.parseInt(urlObj.searchParams.get('offset') || '0', 10) || 0;
      const maxBytes = Number.parseInt(urlObj.searchParams.get('maxBytes') || '16384', 10) || 16384;
      try {
        const result = await gatewayRuntime.managedProcesses.handle({ action: 'output', processId, offset, maxBytes });
        sendJson(res, 200, { ok: result?.status === 'OK', result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'service_output_failed' });
      }
      return true;
    }

    if (p === '/api/v1/services/stop') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!gatewayRuntime?.managedProcesses) {
        sendJson(res, 503, { error: 'managed_services_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      try {
        const result = await gatewayRuntime.managedProcesses.handle({ action: 'stop', processId: body.value?.processId });
        sendJson(res, 200, { ok: !['BLOCKED', 'UNKNOWN'].includes(result?.status), result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'service_stop_failed' });
      }
      return true;
    }

    // 9. Desktop UIA Surface
    if (p === '/api/v1/desktop/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      const status = gatewayRuntime?.desktopSession?.permissionStatus?.() || { active: false, scope: 'SELECTED_WINDOW' };
      sendJson(res, 200, {
        ok: true,
        platform: process.platform,
        windowsSupported: process.platform === 'win32',
        status
      });
      return true;
    }

    if (p === '/api/v1/desktop/action') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!gatewayRuntime?.desktopSession) {
        sendJson(res, 503, { error: 'desktop_session_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      try {
        const result = await gatewayRuntime.desktopSession.handle(body.value || {});
        const ok = ['OK', 'OBSERVED_EXPECTED', 'OBSERVED_DIFFERENT', 'DISPATCHED_UNVERIFIED'].includes(result?.status);
        recordOwnerReceipt({
          tool: 'maple_desktop',
          capability: `desktop.${body.value?.action || 'action'}`,
          riskRank: ['list', 'list_windows', 'inspect', 'verify', 'plan', 'release', 'close'].includes(body.value?.action) ? 1 : 3,
          outcome: result?.status === 'OK' || result?.status === 'OBSERVED_EXPECTED' ? 'OBSERVED_EXPECTED' : (result?.status || 'UNKNOWN'),
          reason: result?.reason || null,
          summary: `Desktop ${body.value?.action || 'action'}: ${result?.status}`,
          argsSummary: { action: body.value?.action, key: body.value?.key || null },
          retrySafe: false
        });
        sendJson(res, ok ? 200 : 400, { ok, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'desktop_action_failed' });
      }
      return true;
    }

    // 10. Browser (Managed Playwright + Signed-In Existing Browser) Surface
    if (p === '/api/v1/browser/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      const existing = gatewayRuntime?.existingBrowser?.status?.() || { active: false, pairedScopeVerified: false };
      let managed = null;
      if (gatewayRuntime?.browserRoute) {
        try {
          const r = await gatewayRuntime.browserRoute({ action: 'status' });
          const text = r?.content?.[0]?.text;
          managed = text ? JSON.parse(text) : r;
        } catch {}
      }
      sendJson(res, 200, { ok: true, managed, existing });
      return true;
    }

    if (p === '/api/v1/browser/action') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!gatewayRuntime?.browserRoute) {
        sendJson(res, 503, { error: 'browser_runtime_unavailable' });
        return true;
      }
      const body = await readJsonBody(req);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.error });
        return true;
      }
      try {
        const raw = await gatewayRuntime.browserRoute(body.value || {});
        let parsed = raw;
        if (raw?.content?.[0]?.text) {
          try { parsed = JSON.parse(raw.content[0].text); } catch {}
        }
        const ok = raw?.isError !== true && !['BLOCKED', 'DENIED', 'UNKNOWN'].includes(parsed?.status);
        recordOwnerReceipt({
          tool: 'maple_browser',
          capability: `browser.${body.value?.action || 'action'}`,
          riskRank: ['status', 'existing_status', 'close', 'existing_revoke'].includes(body.value?.action) ? 1 : 2,
          outcome: ok ? 'OBSERVED_EXPECTED' : (parsed?.status || 'BLOCKED'),
          reason: parsed?.reason || null,
          summary: `Browser ${body.value?.action || 'action'}: ${parsed?.status || (ok ? 'OK' : 'ERROR')}`,
          argsSummary: body.value?.action === 'existing_step' ? (parsed?.redactedStep || { op: body.value?.existingStep?.op }) : { action: body.value?.action, url: body.value?.url || null },
          retrySafe: false
        });
        sendJson(res, ok ? 200 : 400, { ok, result: parsed });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'browser_action_failed' });
      }
      return true;
    }

    return false;
  };
}

module.exports = {
  createRoadmapRouteHandler
};
