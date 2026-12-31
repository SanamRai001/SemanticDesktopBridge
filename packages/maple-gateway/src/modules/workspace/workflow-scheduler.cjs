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
const { getLocalTimezone, validateTimezone, parseCronExpression, nextCronRunAt } = require('./cron-parser.cjs');

const WORKFLOW_SCHEMA = 'maple.scheduled-workflows/1';
const VALID_SCHEDULE_TYPES = new Set(['manual', 'interval', 'daily', 'cron']);
const VALID_TARGET_TYPES = new Set(['daily_summary', 'skill', 'specialist_agent', 'plugin_tool', 'outbound_mcp_tool']);
const VALID_MISSED_RUN_POLICIES = new Set(['skip', 'run_once']);
const DAILY_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// Fail-closed read-only check for unattended outbound_mcp_tool invocations.
const READ_ONLY_TOOL_PREFIX_RE = /^(?:list|get|search|read|fetch|find|query|view|show|lookup|check|describe|status|sync_read)(?:[_\-.]|$|[A-Z])/;
const MUTATING_TOOL_TOKEN_RE = /(?:^|[_\-.]|(?<=[a-z]))(?:send|delete|remove|trash|create|insert|update|modify|edit|patch|cancel|reply|forward|archive|draft|write|post|put|move|label|mark|unmark|invite|decline|accept|rsvp|clear|purge|revoke|drop|exec|run)(?:[_\-.]|$|[A-Z])/i;

function isReadOnlyOutboundToolName(toolName) {
  const clean = String(toolName || '').trim();
  if (!clean) return false;
  if (MUTATING_TOOL_TOKEN_RE.test(clean)) return false;
  return READ_ONLY_TOOL_PREFIX_RE.test(clean);
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultWorkflowRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'workflows');
}

function computeNextRunAt(wf, nowMs) {
  if (!wf.enabled || wf.scheduleType === 'manual') return null;
  if (wf.scheduleType === 'cron') {
    if (!wf.cronExpr) return null;
    try {
      return nextCronRunAt(wf.cronExpr, {
        fromMs: nowMs,
        timezone: wf.timezone || getLocalTimezone()
      });
    } catch {
      return null;
    }
  }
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

function extractProjectionItems(output, kind) {
  if (!output) return [];
  const raw = output.result ?? output;
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    if (kind === 'calendar' && Array.isArray(raw.events)) return raw.events;
    if (kind === 'email' && Array.isArray(raw.messages)) return raw.messages;
    if (kind === 'email' && Array.isArray(raw.emails)) return raw.emails;
    if (kind === 'email' && Array.isArray(raw.highlights)) return raw.highlights;
    if (Array.isArray(raw.items)) return raw.items;
    if (Array.isArray(raw.content)) {
      for (const block of raw.content) {
        if (block && block.type === 'text' && typeof block.text === 'string') {
          try {
            const parsed = JSON.parse(block.text);
            const nested = extractProjectionItems(parsed, kind);
            if (nested.length > 0) return nested;
          } catch {}
        }
      }
    }
  }
  return [];
}

function createWorkflowScheduler({
  coordinationDir = null,
  rootDir = null,
  personalWorkspaceStore = null,
  skillfulTools = null,
  agentOrchestrator = null,
  outboundMcpManager = null,
  pluginsHub = null,
  projectionStore = null,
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

  function listUpcomingWorkflows(limit = 5) {
    const max = Math.max(1, Math.min(20, Number(limit) || 5));
    return readRaw().workflows
      .filter(w => w.enabled && w.scheduleType !== 'manual')
      .map(w => ({
        id: w.id,
        name: w.name,
        scheduleType: w.scheduleType,
        cronExpr: w.cronExpr || null,
        timezone: w.timezone || null,
        dailyTime: w.dailyTime || null,
        intervalMinutes: w.intervalMinutes || null,
        targetType: w.targetType,
        nextRunAt: w.nextRunAt || null,
        lastRunAt: w.lastRunAt || null,
        lastStatus: w.lastStatus || null,
        lastOutputPreview: w.lastOutputPreview || null
      }))
      .sort((a, b) => {
        const at = a.nextRunAt ? Date.parse(a.nextRunAt) : Number.POSITIVE_INFINITY;
        const bt = b.nextRunAt ? Date.parse(b.nextRunAt) : Number.POSITIVE_INFINITY;
        return at - bt;
      })
      .slice(0, max);
  }

  function recoverInterruptedRuns() {
    const ts = now();
    const iso = new Date(ts).toISOString();
    return withWorkflowLock(() => {
      const state = readRaw();
      let recovered = 0;
      let dirty = false;
      for (const wf of state.workflows) {
        if (wf.inFlightRunId) {
          const entry = {
            runId: wf.inFlightRunId,
            trigger: 'recovery',
            status: 'INTERRUPTED',
            startedAt: wf.inFlightStartedAt || iso,
            finishedAt: iso,
            receiptId: null,
            error: 'interrupted_by_restart',
            preview: 'Previous run was interrupted before completion.'
          };
          wf.inFlightRunId = null;
          wf.inFlightStartedAt = null;
          wf.lastStatus = 'INTERRUPTED';
          wf.lastRunAt = iso;
          wf.lastOutputPreview = entry.preview;
          wf.runHistory = [entry, ...(Array.isArray(wf.runHistory) ? wf.runHistory : [])].slice(0, 20);
          wf.updatedAt = iso;
          recovered += 1;
          dirty = true;
        }
        if (wf.enabled && wf.scheduleType !== 'manual') {
          const nextMs = wf.nextRunAt ? Date.parse(wf.nextRunAt) : NaN;
          const missed = !Number.isFinite(nextMs) || nextMs < ts;
          if (missed && wf.missedRunPolicy !== 'run_once') {
            wf.nextRunAt = computeNextRunAt(wf, ts);
            wf.updatedAt = iso;
            dirty = true;
          }
        }
      }
      if (dirty) {
        writeLocked(state);
      }
      return { recovered, checkedAt: iso };
    });
  }

  function upsertWorkflow({
    id,
    name,
    description = '',
    enabled = true,
    scheduleType = 'manual',
    intervalMinutes = 60,
    dailyTime = '09:00',
    cronExpr = null,
    timezone = null,
    missedRunPolicy = 'skip',
    targetType = 'daily_summary',
    payload = {}
  } = {}) {
    const cleanName = scrubSecrets(String(name || '').trim()).slice(0, 120);
    if (!cleanName) throw new Error('workflow_name_required');
    if (!VALID_SCHEDULE_TYPES.has(scheduleType)) throw new Error('invalid_schedule_type');
    if (!VALID_TARGET_TYPES.has(targetType)) throw new Error('invalid_workflow_target_type');
    if (!VALID_MISSED_RUN_POLICIES.has(missedRunPolicy)) throw new Error('invalid_missed_run_policy');
    if (scheduleType === 'daily' && !DAILY_TIME_RE.test(String(dailyTime || ''))) {
      throw new Error('invalid_daily_time');
    }
    let normalizedCron = null;
    let resolvedTimezone = null;
    if (scheduleType === 'cron') {
      const parsedCron = parseCronExpression(cronExpr);
      normalizedCron = parsedCron.expression;
      resolvedTimezone = validateTimezone(timezone);
    } else if (timezone) {
      resolvedTimezone = validateTimezone(timezone);
    }

    if (targetType === 'outbound_mcp_tool') {
      const serverId = typeof payload?.serverId === 'string' ? payload.serverId.trim() : '';
      const toolName = typeof payload?.toolName === 'string' ? payload.toolName.trim() : '';
      if (!serverId) throw new Error('outbound_server_id_required');
      if (!toolName) throw new Error('outbound_tool_name_required');
    }

    return withWorkflowLock(() => {
      const state = readRaw();
      const ts = now();
      const iso = new Date(ts).toISOString();
      const idx = id ? state.workflows.findIndex(w => w.id === id) : -1;
      const prev = idx >= 0 ? state.workflows[idx] : null;
      const safePayload = isPlainObject(payload) ? { ...payload } : {};
      if (targetType === 'outbound_mcp_tool') {
        safePayload.readOnlyOnly = true;
      }
      const record = {
        id: prev ? prev.id : `wf_${crypto.randomBytes(5).toString('hex')}`,
        name: cleanName,
        description: scrubSecrets(String(description || '').trim()).slice(0, 320),
        enabled: Boolean(enabled),
        scheduleType,
        intervalMinutes: scheduleType === 'interval' ? Math.max(5, Math.min(10080, Number(intervalMinutes) || 60)) : null,
        dailyTime: scheduleType === 'daily' ? String(dailyTime) : null,
        cronExpr: normalizedCron,
        timezone: resolvedTimezone,
        missedRunPolicy,
        targetType,
        payload: safePayload,
        inFlightRunId: prev?.inFlightRunId || null,
        inFlightStartedAt: prev?.inFlightStartedAt || null,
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

  async function runWorkflow(id, { trigger = 'manual', authorize = null, ownerConfirmed = false } = {}) {
    const startedMs = now();
    const startedIso = new Date(startedMs).toISOString();
    const runId = `wfr_${crypto.randomBytes(4).toString('hex')}`;

    // Mark in-flight under WORKFLOW_STORE lock, then release BEFORE executing any external target.
    const wf = withWorkflowLock(() => {
      const state = readRaw();
      const target = state.workflows.find(w => w.id === id);
      if (!target) throw new Error('workflow_not_found');
      target.inFlightRunId = runId;
      target.inFlightStartedAt = startedIso;
      target.updatedAt = startedIso;
      writeLocked(state);
      return { ...target, payload: isPlainObject(target.payload) ? { ...target.payload } : {} };
    });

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
      } else if (wf.targetType === 'outbound_mcp_tool') {
        const serverId = String(wf.payload?.serverId || '').trim();
        const toolName = String(wf.payload?.toolName || '').trim();
        const args = isPlainObject(wf.payload?.args) ? wf.payload.args : {};
        const isUnattended = trigger === 'scheduled' || !ownerConfirmed;
        if (!serverId || !toolName) throw new Error('outbound_target_incomplete');

        // Fail closed: unattended runs cannot execute mutating outbound MCP tools regardless of readOnlyOnly flag.
        if (isUnattended && !isReadOnlyOutboundToolName(toolName)) {
          status = 'APPROVAL_REQUIRED';
          errorReason = 'APPROVAL_REQUIRED';
          output = {
            ok: false,
            status: 'APPROVAL_REQUIRED',
            reason: 'unattended_mutation_blocked',
            tool: `mcp.${serverId}.${toolName}`
          };
          if (projectionStore && typeof projectionStore.recordSyncStatus === 'function') {
            projectionStore.recordSyncStatus({
              syncStatus: 'approval_required',
              lastError: `APPROVAL_REQUIRED: ${toolName}`
            });
          }
        } else if (!outboundMcpManager || typeof outboundMcpManager.callTool !== 'function') {
          throw new Error('outbound_mcp_manager_unavailable');
        } else {
          const res = await outboundMcpManager.callTool(serverId, toolName, args, {
            ownerConfirmed: trigger !== 'scheduled' && ownerConfirmed === true
          });
          output = res;
          if (!res?.ok) {
            status = res?.status === 'APPROVAL_REQUIRED'
              ? 'APPROVAL_REQUIRED'
              : (res?.status === 'DENIED' ? 'BLOCKED' : 'FAILED');
            errorReason = res?.reason || status;
            if (projectionStore && typeof projectionStore.recordSyncStatus === 'function') {
              projectionStore.recordSyncStatus({
                syncStatus: status === 'APPROVAL_REQUIRED' ? 'approval_required' : 'error',
                lastError: errorReason
              });
            }
          } else if (projectionStore) {
            const explicitKind = wf.payload?.projectionKind;
            const inferredKind = explicitKind === 'calendar' || explicitKind === 'email'
              ? explicitKind
              : (/calendar|event/i.test(`${serverId} ${toolName}`)
                ? 'calendar'
                : (/gmail|mail|email|inbox|message/i.test(`${serverId} ${toolName}`) ? 'email' : null));
            if (inferredKind === 'calendar') {
              projectionStore.updateCalendarProjection({
                events: extractProjectionItems(res, 'calendar'),
                sourceServer: serverId
              });
            } else if (inferredKind === 'email') {
              projectionStore.updateEmailProjection({
                highlights: extractProjectionItems(res, 'email'),
                sourceServer: serverId
              });
            }
          }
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
        if (!skillfulTools) {
          if (wf.targetType === 'plugin_tool' && pluginsHub && typeof pluginsHub.callPluginTool === 'function') {
            const toolName = String(wf.payload?.toolName || '');
            const toolArgs = isPlainObject(wf.payload?.args) ? wf.payload.args : {};
            const match = /^plugin_([a-z0-9][a-z0-9-]*)__(.+)$/.exec(toolName);
            if (!match) throw new Error('workflow_tool_name_required');
            const res = await pluginsHub.callPluginTool({ slug: match[1], toolName: match[2], args: toolArgs });
            output = res;
            receiptId = res?.receiptId || null;
            if (res?.status && ['FAILED', 'BLOCKED', 'TIMED_OUT', 'APPROVAL_REQUIRED'].includes(String(res.status).toUpperCase())) {
              status = String(res.status).toUpperCase();
            }
          } else {
            throw new Error('skillful_tools_unavailable');
          }
        } else {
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
      runId,
      trigger,
      status,
      startedAt: startedIso,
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
      cur.inFlightRunId = null;
      cur.inFlightStartedAt = null;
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
    listUpcomingWorkflows,
    recoverInterruptedRuns,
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
  isReadOnlyOutboundToolName,
  computeNextRunAt,
  createWorkflowScheduler
};
