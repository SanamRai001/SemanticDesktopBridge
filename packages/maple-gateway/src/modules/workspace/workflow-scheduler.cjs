'use strict';
// Phase 4 — Scheduled Workflows & Automation Engine (F7).
// Reuses Maple's existing AgentOrchestrator, SkillfulToolDispatcher, PersonalWorkspaceStore,
// ReceiptStore, and LOCK_RANK.WORKFLOW_STORE — never bypasses centralized authorization.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const WORKFLOW_SCHEMA = 'maple.scheduled-workflows/1';
const VALID_SCHEDULE_TYPES = new Set(['manual', 'interval', 'daily']);
const VALID_TARGET_TYPES = new Set(['daily_summary', 'skill', 'specialist_agent', 'plugin_tool']);
const DAILY_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultWorkflowRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'workflows');
}

function computeNextRunAt(wf, nowMs) {
  if (!wf.enabled || wf.scheduleType === 'manual') return null;
  if (wf.scheduleType === 'interval') {
    const mins = Math.max(5, Math.min(10080, Number(wf.intervalMinutes) || 60));
    const base = wf.lastRunAt ? Date.parse(wf.lastRunAt) : nowMs;
    const nextMs = (Number.isFinite(base) ? base : nowMs) + mins * 60_000;
    return new Date(Math.max(nextMs, nowMs + 60_000)).toISOString();
  }
  if (wf.scheduleType === 'daily' && DAILY_TIME_RE.test(wf.dailyTime || '')) {
    const [, hh, mm] = wf.dailyTime.match(DAILY_TIME_RE);
    const d = new Date(nowMs);
    d.setHours(Number(hh), Number(mm), 0, 0);
    if (d.getTime() <= nowMs) {
      d.setDate(d.getDate() + 1);
    }
    return d.toISOString();
  }
  return null;
}

function createWorkflowScheduler({
  coordinationDir = null,
  rootDir = null,
  personalWorkspaceStore = null,
  skillfulTools = null,
  agentOrchestrator = null,
  receiptStore = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'workflows') : defaultWorkflowRoot());
  const storePath = path.join(baseDir, 'workflows.json');
  const lockPath = path.join(baseDir, 'workflows.lock');
  const recoverLockPath = path.join(baseDir, 'workflows.recover.lock');

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withWorkflowLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.WORKFLOW_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'workflow_store_lock_timeout'
    }, fn);
  }

  function readRaw() {
    if (!fs.existsSync(storePath)) {
      return { schema: WORKFLOW_SCHEMA, storeVersion: 0, updatedAt: null, workflows: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== WORKFLOW_SCHEMA || !Array.isArray(parsed.workflows)) {
      throw new Error('malformed_workflows_store');
    }
    return parsed;
  }

  function writeLocked(state) {
    const next = {
      schema: WORKFLOW_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      workflows: state.workflows.slice(0, 100)
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function listWorkflows() {
    return readRaw().workflows;
  }

  function upsertWorkflow({
    id,
    name,
    description = '',
    enabled = true,
    scheduleType = 'manual',
    intervalMinutes = 60,
    dailyTime = '09:00',
    targetType = 'daily_summary',
    payload = {}
  } = {}) {
    const cleanName = scrubSecrets(String(name || '').trim()).slice(0, 120);
    if (!cleanName) throw new Error('workflow_name_required');
    if (!VALID_SCHEDULE_TYPES.has(scheduleType)) throw new Error('invalid_schedule_type');
    if (!VALID_TARGET_TYPES.has(targetType)) throw new Error('invalid_workflow_target_type');
    if (scheduleType === 'daily' && !DAILY_TIME_RE.test(String(dailyTime || ''))) {
      throw new Error('invalid_daily_time');
    }

    return withWorkflowLock(() => {
      const state = readRaw();
      const ts = now();
      const iso = new Date(ts).toISOString();
      const idx = id ? state.workflows.findIndex(w => w.id === id) : -1;
      const prev = idx >= 0 ? state.workflows[idx] : null;
      const record = {
        id: prev ? prev.id : `wf_${crypto.randomBytes(5).toString('hex')}`,
        name: cleanName,
        description: scrubSecrets(String(description || '').trim()).slice(0, 320),
        enabled: Boolean(enabled),
        scheduleType,
        intervalMinutes: scheduleType === 'interval' ? Math.max(5, Math.min(10080, Number(intervalMinutes) || 60)) : null,
        dailyTime: scheduleType === 'daily' ? String(dailyTime) : null,
        targetType,
        payload: isPlainObject(payload) ? payload : {},
        lastRunAt: prev?.lastRunAt || null,
        lastStatus: prev?.lastStatus || null,
        lastOutputPreview: prev?.lastOutputPreview || null,
        lastReceiptId: prev?.lastReceiptId || null,
        nextRunAt: null,
        runHistory: Array.isArray(prev?.runHistory) ? prev.runHistory.slice(0, 20) : [],
        createdAt: prev?.createdAt || iso,
        updatedAt: iso
      };
      record.nextRunAt = computeNextRunAt(record, ts);
      if (idx >= 0) state.workflows[idx] = record;
      else state.workflows.unshift(record);
      const saved = writeLocked(state);
      return { workflow: record, storeVersion: saved.storeVersion };
    });
  }

  function deleteWorkflow(id) {
    return withWorkflowLock(() => {
      const state = readRaw();
      const before = state.workflows.length;
      state.workflows = state.workflows.filter(w => w.id !== id);
      if (state.workflows.length === before) return { deleted: false };
      const saved = writeLocked(state);
      return { deleted: true, storeVersion: saved.storeVersion };
    });
  }

  async function runWorkflow(id, { trigger = 'manual', authorize = null } = {}) {
    const state = readRaw();
    const wf = state.workflows.find(w => w.id === id);
    if (!wf) throw new Error('workflow_not_found');

    const startedMs = now();
    let status = 'COMPLETED';
    let output = null;
    let errorReason = null;
    let receiptId = null;

    try {
      if (wf.targetType === 'daily_summary') {
        if (!personalWorkspaceStore) throw new Error('personal_workspace_unavailable');
        const summary = personalWorkspaceStore.generateDailySummary();
        output = summary;
        if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
          const rec = receiptStore.recordReceipt({
            clientId: 'maple-workflow-scheduler',
            tool: 'maple_workflow_daily_summary',
            action: wf.name,
            riskRank: 0,
            outcome: 'COMPLETED',
            summary: summary.headline
          });
          receiptId = rec?.receiptId || null;
        }
      } else if (wf.targetType === 'specialist_agent') {
        if (!agentOrchestrator) throw new Error('agent_orchestrator_unavailable');
        const agentId = String(wf.payload?.agentId || 'terminal');
        const action = String(wf.payload?.action || 'status');
        const args = isPlainObject(wf.payload?.args) ? wf.payload.args : {};
        const res = await agentOrchestrator.dispatch({
          agentId,
          action,
          args,
          clientId: 'maple-workflow-scheduler',
          authorize
        });
        status = res.status || 'COMPLETED';
        output = res;
        receiptId = res.receiptId || null;
        if (status === 'BLOCKED' || status === 'FAILED') {
          errorReason = res.reason || 'specialist_step_not_completed';
        }
      } else if (wf.targetType === 'plugin_tool' || wf.targetType === 'skill') {
        if (!skillfulTools) throw new Error('skillful_tools_unavailable');
        const toolName = wf.targetType === 'skill'
          ? 'maple_skillful_get_skill'
          : String(wf.payload?.toolName || '');
        const toolArgs = wf.targetType === 'skill'
          ? { slug: String(wf.payload?.slug || '') }
          : (isPlainObject(wf.payload?.args) ? wf.payload.args : {});
        if (!toolName) throw new Error('workflow_tool_name_required');
        const res = typeof skillfulTools.dispatch === 'function'
          ? await skillfulTools.dispatch(toolName, toolArgs, { clientId: 'maple-workflow-scheduler' })
          : await skillfulTools.invokeTool(toolName, toolArgs, { clientId: 'maple-workflow-scheduler' });
        output = res;
        receiptId = res?.receiptId || null;
        if (res?.status && ['FAILED', 'BLOCKED', 'TIMED_OUT'].includes(String(res.status).toUpperCase())) {
          status = String(res.status).toUpperCase();
        }
      }
    } catch (err) {
      status = 'FAILED';
      errorReason = scrubSecrets(err?.message || 'workflow_execution_failed');
    }

    const finishedIso = new Date(now()).toISOString();
    const preview = scrubSecrets(
      typeof output?.headline === 'string'
        ? output.headline
        : (errorReason || JSON.stringify(output || {}).slice(0, 220))
    ).slice(0, 260);

    const runEntry = {
      runId: `wfr_${crypto.randomBytes(4).toString('hex')}`,
      trigger,
      status,
      startedAt: new Date(startedMs).toISOString(),
      finishedAt: finishedIso,
      receiptId,
      error: errorReason,
      preview
    };

    const updated = withWorkflowLock(() => {
      const latest = readRaw();
      const idx = latest.workflows.findIndex(w => w.id === id);
      if (idx < 0) return null;
      const cur = latest.workflows[idx];
      cur.lastRunAt = finishedIso;
      cur.lastStatus = status;
      cur.lastOutputPreview = preview;
      cur.lastReceiptId = receiptId;
      cur.nextRunAt = computeNextRunAt(cur, now());
      cur.runHistory = [runEntry, ...(cur.runHistory || [])].slice(0, 20);
      cur.updatedAt = finishedIso;
      writeLocked(latest);
      return cur;
    });

    return {
      ok: status === 'COMPLETED' || status === 'OK',
      status,
      run: runEntry,
      output,
      workflow: updated
    };
  }

  let tickerHandle = null;
  let tickerIntervalMs = 60_000;
  let tickerInFlight = false;
  let lastTickAt = null;
  let lastTickExecuted = 0;

  async function tickDueWorkflows({ authorize = null } = {}) {
    if (tickerInFlight) {
      return { checkedAt: new Date(now()).toISOString(), executed: 0, skipped: true, results: [] };
    }
    tickerInFlight = true;
    try {
      const ts = now();
      const due = readRaw().workflows.filter(w =>
        w.enabled &&
        w.scheduleType !== 'manual' &&
        w.nextRunAt &&
        Date.parse(w.nextRunAt) <= ts
      );
      const results = [];
      for (const wf of due) {
        const res = await runWorkflow(wf.id, { trigger: 'scheduled', authorize });
        results.push({ workflowId: wf.id, name: wf.name, status: res.status, runId: res.run.runId });
      }
      lastTickAt = new Date(ts).toISOString();
      lastTickExecuted = results.length;
      return { checkedAt: lastTickAt, executed: results.length, results };
    } finally {
      tickerInFlight = false;
    }
  }

  function startBackgroundTicker({ intervalMs = 60_000 } = {}) {
    if (tickerHandle) return getTickerStatus();
    tickerIntervalMs = Math.max(1000, Math.min(3_600_000, Number(intervalMs) || 60_000));
    tickerHandle = setInterval(() => {
      void tickDueWorkflows().catch(() => {});
    }, tickerIntervalMs);
    if (typeof tickerHandle.unref === 'function') tickerHandle.unref();
    return getTickerStatus();
  }

  function stopBackgroundTicker() {
    if (tickerHandle) {
      clearInterval(tickerHandle);
      tickerHandle = null;
    }
    return getTickerStatus();
  }

  function getTickerStatus() {
    return {
      running: Boolean(tickerHandle),
      intervalMs: tickerIntervalMs,
      lastTickAt,
      lastTickExecuted
    };
  }

  return {
    baseDir,
    listWorkflows,
    upsertWorkflow,
    deleteWorkflow,
    runWorkflow,
    tickDueWorkflows,
    startBackgroundTicker,
    stopBackgroundTicker,
    getTickerStatus
  };
}

module.exports = {
  WORKFLOW_SCHEMA,
  computeNextRunAt,
  createWorkflowScheduler
};
