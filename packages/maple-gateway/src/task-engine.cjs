'use strict';
// Shared Durable Task Engine for Maple Phase 4.2A.
//
// Establishes the durable, crash-safe task lifecycle shared by Maple Chat and
// future ChatGPT delegation WITHOUT executing arbitrary tools directly or
// bypassing Maple's centralized authorization engine / job scheduler.
const crypto = require('node:crypto');
const { TASK_SCHEMA, sanitizeValue } = require('./task-store.cjs');

const TASK_STATES = Object.freeze({
  CREATED: 'CREATED',
  PLANNING: 'PLANNING',
  RUNNING: 'RUNNING',
  EXECUTING_STEP: 'EXECUTING_STEP',
  WAITING_INPUT: 'WAITING_INPUT',
  WAITING_APPROVAL: 'WAITING_APPROVAL',
  VERIFYING: 'VERIFYING',
  RECOVERING: 'RECOVERING',
  PAUSED: 'PAUSED',
  CANCEL_REQUESTED: 'CANCEL_REQUESTED',
  COMPLETED: 'COMPLETED',
  PARTIAL: 'PARTIAL',
  BLOCKED: 'BLOCKED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  UNKNOWN: 'UNKNOWN'
});

const TERMINAL_STATES = new Set([
  TASK_STATES.COMPLETED,
  TASK_STATES.PARTIAL,
  TASK_STATES.BLOCKED,
  TASK_STATES.FAILED,
  TASK_STATES.CANCELLED
]);

const RESUMABLE_STATES = new Set([
  TASK_STATES.PAUSED
]);

const ACTIVE_EXECUTION_STATES = new Set([
  TASK_STATES.PLANNING,
  TASK_STATES.RUNNING,
  TASK_STATES.EXECUTING_STEP,
  TASK_STATES.VERIFYING,
  TASK_STATES.RECOVERING
]);

const JOB_INSPECTION_STATES = Object.freeze({
  STOPPED_VERIFIED: 'STOPPED_VERIFIED',
  RUNNING: 'RUNNING',
  COMPLETED_TERMINAL: 'COMPLETED_TERMINAL',
  UNAVAILABLE: 'UNAVAILABLE',
  CORRUPTED: 'CORRUPTED'
});

const ALLOWED_TRANSITIONS = Object.freeze({
  [TASK_STATES.CREATED]: new Set([TASK_STATES.PLANNING, TASK_STATES.RUNNING, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.CANCELLED, TASK_STATES.FAILED, TASK_STATES.BLOCKED]),
  [TASK_STATES.PLANNING]: new Set([TASK_STATES.RUNNING, TASK_STATES.WAITING_INPUT, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.BLOCKED, TASK_STATES.FAILED, TASK_STATES.CANCELLED]),
  [TASK_STATES.RUNNING]: new Set([TASK_STATES.EXECUTING_STEP, TASK_STATES.WAITING_INPUT, TASK_STATES.WAITING_APPROVAL, TASK_STATES.VERIFYING, TASK_STATES.RECOVERING, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.COMPLETED, TASK_STATES.PARTIAL, TASK_STATES.BLOCKED, TASK_STATES.FAILED, TASK_STATES.CANCELLED]),
  [TASK_STATES.EXECUTING_STEP]: new Set([TASK_STATES.RUNNING, TASK_STATES.VERIFYING, TASK_STATES.RECOVERING, TASK_STATES.WAITING_APPROVAL, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.UNKNOWN, TASK_STATES.COMPLETED, TASK_STATES.PARTIAL, TASK_STATES.BLOCKED, TASK_STATES.FAILED]),
  [TASK_STATES.WAITING_INPUT]: new Set([TASK_STATES.RUNNING, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.CANCELLED, TASK_STATES.FAILED, TASK_STATES.BLOCKED]),
  [TASK_STATES.WAITING_APPROVAL]: new Set([TASK_STATES.RUNNING, TASK_STATES.EXECUTING_STEP, TASK_STATES.BLOCKED, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.CANCELLED, TASK_STATES.FAILED]),
  [TASK_STATES.VERIFYING]: new Set([TASK_STATES.COMPLETED, TASK_STATES.PARTIAL, TASK_STATES.RECOVERING, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.FAILED, TASK_STATES.CANCELLED]),
  [TASK_STATES.RECOVERING]: new Set([TASK_STATES.RUNNING, TASK_STATES.WAITING_INPUT, TASK_STATES.PAUSED, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.UNKNOWN, TASK_STATES.PARTIAL, TASK_STATES.BLOCKED, TASK_STATES.FAILED, TASK_STATES.CANCELLED]),
  [TASK_STATES.PAUSED]: new Set([TASK_STATES.RUNNING, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.CANCELLED, TASK_STATES.FAILED]),
  [TASK_STATES.CANCEL_REQUESTED]: new Set([TASK_STATES.CANCELLED, TASK_STATES.UNKNOWN, TASK_STATES.COMPLETED, TASK_STATES.PARTIAL, TASK_STATES.FAILED, TASK_STATES.BLOCKED]),
  [TASK_STATES.UNKNOWN]: new Set([TASK_STATES.RECOVERING, TASK_STATES.CANCEL_REQUESTED, TASK_STATES.CANCELLED, TASK_STATES.FAILED]),
  [TASK_STATES.COMPLETED]: new Set(),
  [TASK_STATES.PARTIAL]: new Set(),
  [TASK_STATES.BLOCKED]: new Set(),
  [TASK_STATES.FAILED]: new Set(),
  [TASK_STATES.CANCELLED]: new Set()
});

const DEFAULT_BUDGETS = Object.freeze({
  maxSteps: 10,
  maxStepDurationMs: 180_000,
  maxTotalDurationMs: 1_800_000,
  paidBudgetUsd: 0
});

const VALID_SOURCES = new Set(['control_center_chat', 'mcp_delegation', 'internal_test']);
const REQUEST_KEY_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

function computeSpecHash({ goal, source, budgets, plan, providerId = null, allowFallback = true, allowedTools = null }) {
  const spec = { schema: TASK_SCHEMA, goal, source, budgets, plan: plan || [] };
  // Preserve pre-bridge idempotency hashes for existing default tasks.
  if (providerId) spec.providerId = providerId;
  if (allowFallback === false) spec.allowFallback = false;
  if (Array.isArray(allowedTools)) spec.allowedTools = allowedTools;
  return crypto.createHash('sha256').update(stableJson(spec), 'utf8').digest('hex');
}

function validateTransition(fromState, toState) {
  if (TERMINAL_STATES.has(fromState)) {
    return { ok: false, reason: 'terminal_state_immutable' };
  }
  const allowed = ALLOWED_TRANSITIONS[fromState];
  if (!allowed || !allowed.has(toState)) {
    return { ok: false, reason: `invalid_state_transition:${fromState}->${toState}` };
  }
  return { ok: true, reason: null };
}

function normalizeBudgets(raw = {}) {
  const b = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const maxSteps = b.maxSteps !== undefined ? Number(b.maxSteps) : DEFAULT_BUDGETS.maxSteps;
  const maxStepDurationMs = b.maxStepDurationMs !== undefined ? Number(b.maxStepDurationMs) : DEFAULT_BUDGETS.maxStepDurationMs;
  const maxTotalDurationMs = b.maxTotalDurationMs !== undefined ? Number(b.maxTotalDurationMs) : DEFAULT_BUDGETS.maxTotalDurationMs;
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 100) throw new Error('invalid_budget_max_steps');
  if (!Number.isInteger(maxStepDurationMs) || maxStepDurationMs < 1000 || maxStepDurationMs > 3_600_000) throw new Error('invalid_budget_step_duration');
  if (!Number.isInteger(maxTotalDurationMs) || maxTotalDurationMs < maxStepDurationMs || maxTotalDurationMs > 86_400_000) throw new Error('invalid_budget_total_duration');
  return {
    maxSteps,
    usedSteps: 0,
    maxStepDurationMs,
    maxTotalDurationMs,
    activeExecutionMs: 0,
    activeSpanStartedAt: null,
    paidBudgetUsd: 0
  };
}

function getActiveExecutionMs(task, ts = Date.now()) {
  if (!task || !task.budgets) return 0;
  const base = Number.isFinite(task.budgets.activeExecutionMs) ? Math.max(0, task.budgets.activeExecutionMs) : 0;
  if (ACTIVE_EXECUTION_STATES.has(task.status) && Number.isFinite(task.budgets.activeSpanStartedAt)) {
    return base + Math.max(0, ts - task.budgets.activeSpanStartedAt);
  }
  return base;
}

function updateActiveTiming(cur, toStatus, ts) {
  const curBudgets = cur.budgets || {};
  let activeExecutionMs = Number.isFinite(curBudgets.activeExecutionMs) ? Math.max(0, curBudgets.activeExecutionMs) : 0;
  let activeSpanStartedAt = Number.isFinite(curBudgets.activeSpanStartedAt) ? curBudgets.activeSpanStartedAt : null;

  const wasActive = ACTIVE_EXECUTION_STATES.has(cur.status);
  const willBeActive = ACTIVE_EXECUTION_STATES.has(toStatus);

  if (wasActive && !willBeActive) {
    if (activeSpanStartedAt !== null) {
      activeExecutionMs += Math.max(0, ts - activeSpanStartedAt);
    }
    activeSpanStartedAt = null;
  } else if (!wasActive && willBeActive) {
    activeSpanStartedAt = ts;
  } else if (wasActive && willBeActive && activeSpanStartedAt === null) {
    activeSpanStartedAt = ts;
  } else if (!wasActive && !willBeActive) {
    activeSpanStartedAt = null;
  }

  return {
    ...curBudgets,
    activeExecutionMs,
    activeSpanStartedAt
  };
}

function requireAuthContext(context) {
  if (!context || typeof context !== 'object' || typeof context.ownerClientId !== 'string' || !context.ownerClientId.trim()) {
    throw new Error('authenticated_owner_context_required');
  }
  const ownerClientId = context.ownerClientId.trim();
  const source = context.source && VALID_SOURCES.has(context.source) ? context.source : 'control_center_chat';
  const requesterClientId = typeof context.requesterClientId === 'string' && context.requesterClientId.trim()
    ? context.requesterClientId.trim() : null;
  const requesterGeneration = Number.isSafeInteger(context.requesterGeneration) && context.requesterGeneration > 0
    ? context.requesterGeneration : null;
  if (source === 'mcp_delegation' && (!requesterClientId || !requesterGeneration)) {
    throw new Error('authenticated_mcp_requester_required');
  }
  if (source === 'mcp_delegation' && ownerClientId !== `mcp:${requesterClientId}:${requesterGeneration}`) {
    throw new Error('mcp_task_owner_binding_mismatch');
  }
  const providerId = typeof context.providerId === 'string' && context.providerId.trim()
    ? context.providerId.trim() : null;
  const allowFallback = context.allowFallback === false ? false : true;
  const allowedTools = Array.isArray(context.allowedTools)
    ? [...new Set(context.allowedTools.filter(x => typeof x === 'string').map(x => x.trim()).filter(Boolean))].slice(0, 50)
    : null;
  return { ownerClientId, source, requesterClientId, requesterGeneration, providerId, allowFallback, allowedTools };
}

function createTaskEngine({
  taskStore,
  auditLogger = null,
  inspectJobStatus = null,
  findJobByRequestHash = null,
  defaultCancelTimeoutMs = 5000,
  now = () => Date.now()
} = {}) {
  if (!taskStore || typeof taskStore.createTaskAtomic !== 'function') {
    throw new TypeError('task_store_required');
  }

  let shuttingDown = false;
  const cancelHooks = new Map(); // taskId -> Set<fn>
  const inflightCancels = new Map(); // taskId -> Promise<Task>
  const subscribers = new Map(); // ownerClientId -> Set<listener>

  function assertOpen() {
    if (shuttingDown) throw new Error('task_engine_shutting_down');
  }

  function emitToOwner(ownerClientId, events) {
    if (!Array.isArray(events) || events.length === 0) return;
    const set = subscribers.get(ownerClientId);
    if (!set || set.size === 0) return;
    for (const ev of events) {
      for (const listener of [...set]) {
        try { listener(ev); } catch {}
      }
    }
  }

  function recordAudit({ ownerClientId, action, decision, reason = null, taskId = null }) {
    if (!auditLogger || typeof auditLogger.recordAuthzDecision !== 'function') return;
    try {
      auditLogger.recordAuthzDecision({
        clientId: ownerClientId,
        clientGeneration: 1,
        transport: 'task-engine',
        sessionId: null,
        tool: action,
        capability: 'agent.task',
        riskRank: 1,
        autonomyMode: null,
        decision,
        approvalMode: 'TASK_ENGINE',
        reason,
        targetSummary: taskId ? { taskId } : null
      });
    } catch {}
  }

  function assertOwnership(task, ownerClientId) {
    if (!task) throw new Error('task_not_found');
    if (task.ownerClientId !== ownerClientId) {
      throw new Error('task_access_denied');
    }
  }

  function createTask({ goal, requestKey = null, budgets = null, plan = [], linkedJobRefs = [] } = {}, context) {
    assertOpen();
    const { ownerClientId, source, requesterClientId, requesterGeneration, providerId, allowFallback, allowedTools } = requireAuthContext(context);
    if (typeof goal !== 'string' || !goal.trim() || goal.trim().length > 2000) {
      throw new Error('invalid_task_goal');
    }
    const cleanGoal = goal.trim();
    let cleanKey = null;
    if (requestKey !== null && requestKey !== undefined && requestKey !== '') {
      if (typeof requestKey !== 'string' || !REQUEST_KEY_RE.test(requestKey.trim())) {
        throw new Error('invalid_request_key');
      }
      cleanKey = requestKey.trim();
    }
    if (!Array.isArray(plan) || plan.length > 50) throw new Error('invalid_task_plan');
    if (!Array.isArray(linkedJobRefs) || linkedJobRefs.length > 32) throw new Error('invalid_linked_job_refs');

    const normalizedBudgets = normalizeBudgets(budgets || {});
    const cleanPlan = sanitizeValue(plan);
    const specHash = computeSpecHash({ goal: cleanGoal, source, budgets: normalizedBudgets, plan: cleanPlan, providerId, allowFallback, allowedTools });
    const ts = now();
    const taskId = `tsk_${crypto.randomBytes(10).toString('hex')}`;

    const taskRecord = {
      schema: TASK_SCHEMA,
      taskId,
      requestKey: cleanKey,
      specHash,
      ownerClientId,
      source,
      requesterClientId,
      requesterGeneration,
      providerId,
      allowFallback,
      allowedTools: allowedTools ? sanitizeValue(allowedTools) : null,
      goal: cleanGoal,
      status: TASK_STATES.CREATED,
      activeStepId: null,
      plan: cleanPlan,
      checkpoint: null,
      pendingQuestion: null,
      pendingApprovalId: null,
      pendingApprovalExpiresAt: null,
      linkedJobRefs: sanitizeValue(linkedJobRefs),
      pendingJobRequestHash: null,
      budgets: normalizedBudgets,
      providerTrace: [],
      verification: { status: 'pending', evidence: null },
      lastReason: null,
      cancelRequestedAt: null,
      createdAt: ts,
      updatedAt: ts,
      lastEventSeq: 0,
      version: 1
    };

    const res = taskStore.createTaskAtomic({
      taskRecord,
      initialEvents: [{ type: 'created', payload: { goal: cleanGoal, source, status: TASK_STATES.CREATED } }]
    });

    if (res.created) {
      emitToOwner(ownerClientId, res.events);
      recordAudit({ ownerClientId, action: 'task_create', decision: 'ALLOW', reason: source, taskId: res.task.taskId });
    }
    return Object.freeze({ created: res.created, task: res.task });
  }

  function getTask(taskId, context) {
    const { ownerClientId } = requireAuthContext(context);
    const task = taskStore.getTask(taskId);
    assertOwnership(task, ownerClientId);
    return task;
  }

  function listTasks(context, { limit = 50, offset = 0, status = null } = {}) {
    const { ownerClientId } = requireAuthContext(context);
    const scanned = taskStore.scanAllTasks();
    let owned = scanned.tasks.filter(t => t.ownerClientId === ownerClientId);
    if (status) {
      owned = owned.filter(t => t.status === status);
    }
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 200));
    const page = owned.slice(safeOffset, safeOffset + safeLimit);
    return Object.freeze({
      tasks: Object.freeze(page),
      total: owned.length,
      offset: safeOffset,
      limit: safeLimit,
      corruptedCount: scanned.corrupted.length
    });
  }

  function getEvents(taskId, context, { afterSeq = 0, limit = 500 } = {}) {
    const { ownerClientId } = requireAuthContext(context);
    const task = taskStore.getTask(taskId);
    assertOwnership(task, ownerClientId);
    const safeAfter = Math.max(0, Number.isInteger(afterSeq) ? afterSeq : (Number.parseInt(String(afterSeq), 10) || 0));
    return taskStore.getEvents(taskId, { afterSeq: safeAfter, limit });
  }

  function transitionTask(taskId, {
    toStatus,
    reason = null,
    activeStepId = undefined,
    plan = undefined,
    pendingQuestion = undefined,
    pendingApprovalId = undefined,
    pendingApprovalExpiresAt = undefined,
    linkedJobRef = undefined,
    pendingJobRequestHash = undefined,
    providerTraceEntry = undefined,
    verification = undefined,
    eventType = 'status',
    eventPayload = null
  } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      const check = validateTransition(cur.status, toStatus);
      if (!check.ok) throw new Error(check.reason);

      // Block entering EXECUTING_STEP if step budget is exhausted.
      if (toStatus === TASK_STATES.EXECUTING_STEP && cur.budgets.usedSteps >= cur.budgets.maxSteps) {
        throw new Error('step_budget_exceeded');
      }

      const ts = now();
      const updatedBudgets = updateActiveTiming(cur, toStatus, ts);
      const next = {
        ...cur,
        status: toStatus,
        budgets: updatedBudgets,
        lastReason: reason !== null ? String(reason).slice(0, 120) : cur.lastReason
      };
      if (activeStepId !== undefined) next.activeStepId = activeStepId;
      if (toStatus !== TASK_STATES.EXECUTING_STEP && activeStepId === undefined && toStatus !== TASK_STATES.UNKNOWN && toStatus !== TASK_STATES.CANCEL_REQUESTED) {
        next.activeStepId = null;
      }
      if (plan !== undefined) {
        if (!Array.isArray(plan) || plan.length > 50) throw new Error('invalid_task_plan');
        next.plan = sanitizeValue(plan);
      }
      if (pendingQuestion !== undefined) next.pendingQuestion = pendingQuestion ? sanitizeValue(pendingQuestion) : null;
      if (pendingApprovalId !== undefined) next.pendingApprovalId = pendingApprovalId ? String(pendingApprovalId).slice(0, 128) : null;
      if (pendingApprovalExpiresAt !== undefined) next.pendingApprovalExpiresAt = Number.isFinite(pendingApprovalExpiresAt) ? pendingApprovalExpiresAt : null;
      if (linkedJobRef !== undefined && linkedJobRef) {
        const refs = Array.isArray(cur.linkedJobRefs) ? [...cur.linkedJobRefs] : [];
        if (!refs.includes(linkedJobRef) && refs.length < 32) refs.push(String(linkedJobRef));
        next.linkedJobRefs = refs;
      }
      if (pendingJobRequestHash !== undefined) {
        if (pendingJobRequestHash === null) {
          next.pendingJobRequestHash = null;
        } else if (typeof pendingJobRequestHash === 'string' && /^[a-f0-9]{64}$/.test(pendingJobRequestHash)) {
          next.pendingJobRequestHash = pendingJobRequestHash;
        } else {
          throw new Error('invalid_pending_job_request_hash');
        }
      }
      if (providerTraceEntry !== undefined && providerTraceEntry && typeof providerTraceEntry === 'object') {
        const trace = Array.isArray(cur.providerTrace) ? [...cur.providerTrace] : [];
        if (trace.length < 50) {
          trace.push(sanitizeValue({ ...providerTraceEntry, ts }));
        }
        next.providerTrace = trace;
      }
      if (verification !== undefined) next.verification = sanitizeValue(verification);
      if (toStatus === TASK_STATES.EXECUTING_STEP) {
        next.budgets = { ...next.budgets, usedSteps: cur.budgets.usedSteps + 1 };
      }

      const events = [{
        type: eventType,
        payload: {
          from: cur.status,
          to: toStatus,
          reason: next.lastReason,
          activeStepId: next.activeStepId,
          ...(eventPayload && typeof eventPayload === 'object' ? eventPayload : {})
        }
      }];
      return { nextTask: next, events };
    });

    emitToOwner(ownerClientId, res.events);
    recordAudit({ ownerClientId, action: 'task_transition', decision: 'ALLOW', reason: `${toStatus}`, taskId });
    return res.task;
  }

  function recordPlan(taskId, { plan, providerTraceEntry = null, reason = 'plan_validated' } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    if (!Array.isArray(plan) || plan.length < 1 || plan.length > 50) {
      throw new Error('invalid_task_plan');
    }
    const cleanPlan = sanitizeValue(plan);
    const cleanReason = String(reason || 'plan_validated').slice(0, 120);
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) throw new Error('terminal_state_immutable');
      if (cur.status !== TASK_STATES.PLANNING && cur.status !== TASK_STATES.RUNNING) {
        throw new Error(`invalid_state_for_plan_persist:${cur.status}`);
      }
      const ts = now();
      const nextStatus = cur.status === TASK_STATES.PLANNING ? TASK_STATES.RUNNING : cur.status;
      const trace = Array.isArray(cur.providerTrace) ? [...cur.providerTrace] : [];
      if (providerTraceEntry && typeof providerTraceEntry === 'object' && trace.length < 50) {
        trace.push(sanitizeValue({ ...providerTraceEntry, ts }));
      }
      const next = {
        ...cur,
        status: nextStatus,
        plan: cleanPlan,
        budgets: updateActiveTiming(cur, nextStatus, ts),
        providerTrace: trace,
        lastReason: cleanReason
      };
      const events = [{
        type: 'plan',
        payload: { from: cur.status, to: nextStatus, stepCount: cleanPlan.length, reason: cleanReason }
      }];
      return { nextTask: next, events };
    });
    emitToOwner(ownerClientId, res.events);
    recordAudit({ ownerClientId, action: 'task_record_plan', decision: 'ALLOW', reason: cleanReason, taskId });
    return res.task;
  }

  function linkJobRef(taskId, { jobId, stepId = null } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    if (typeof jobId !== 'string' || !jobId.trim() || jobId.length > 128) {
      throw new Error('invalid_job_ref');
    }
    const cleanJobId = jobId.trim();
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) throw new Error('terminal_state_immutable');
      const refs = Array.isArray(cur.linkedJobRefs) ? [...cur.linkedJobRefs] : [];
      if (refs.includes(cleanJobId)) {
        return { nextTask: null, events: [] };
      }
      if (refs.length >= 32) {
        throw new Error('linked_job_refs_limit_exceeded');
      }
      refs.push(cleanJobId);
      return {
        nextTask: {
          ...cur,
          linkedJobRefs: refs
        },
        events: [{
          type: 'job_linked',
          payload: { jobId: cleanJobId, stepId: stepId || cur.activeStepId || null }
        }]
      };
    });
    emitToOwner(ownerClientId, res.events);
    return res.task;
  }

  function recordCheckpoint(taskId, { stepIndex, stepId = null, summary = null, verifiedFacts = [] } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    if (!Number.isInteger(stepIndex) || stepIndex < 0) throw new Error('invalid_checkpoint_step_index');

    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) throw new Error('terminal_state_immutable');
      const cp = {
        stepIndex,
        stepId: stepId ? String(stepId).slice(0, 64) : null,
        summary: summary ? sanitizeValue(String(summary).slice(0, 500)) : null,
        verifiedFacts: sanitizeValue(Array.isArray(verifiedFacts) ? verifiedFacts.slice(0, 32) : []),
        updatedAt: now()
      };
      return {
        nextTask: { ...cur, checkpoint: cp },
        events: [{ type: 'checkpoint', payload: cp }]
      };
    });
    emitToOwner(ownerClientId, res.events);
    return res.task;
  }

  function submitInput(taskId, { input } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    if (typeof input !== 'string' || !input.trim() || input.trim().length > 4000) {
      throw new Error('invalid_task_input');
    }
    const cleanInput = sanitizeValue(input.trim());
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) throw new Error('terminal_state_immutable');
      if (cur.status !== TASK_STATES.WAITING_INPUT) {
        throw new Error('task_not_waiting_for_input');
      }
      return {
        nextTask: {
          ...cur,
          status: TASK_STATES.RUNNING,
          budgets: updateActiveTiming(cur, TASK_STATES.RUNNING, now()),
          pendingQuestion: null,
          lastReason: 'owner_input_received'
        },
        events: [
          { type: 'message', payload: { role: 'owner', text: cleanInput } },
          { type: 'status', payload: { from: TASK_STATES.WAITING_INPUT, to: TASK_STATES.RUNNING, reason: 'owner_input_received' } }
        ]
      };
    });
    emitToOwner(ownerClientId, res.events);
    recordAudit({ ownerClientId, action: 'task_submit_input', decision: 'ALLOW', taskId });
    return res.task;
  }

  function registerCancelHook(taskId, fn) {
    if (typeof fn !== 'function') return () => {};
    if (!cancelHooks.has(taskId)) cancelHooks.set(taskId, new Set());
    cancelHooks.get(taskId).add(fn);
    return () => {
      const s = cancelHooks.get(taskId);
      if (s) {
        s.delete(fn);
        if (s.size === 0) cancelHooks.delete(taskId);
      }
    };
  }

  const VERIFIED_STOP_STATUSES = new Set(['STOPPED', 'CANCELLED', 'TREE_STOP_VERIFIED']);
  const RUNNING_JOB_STATUSES = new Set(['STARTING', 'RUNNING', 'STOPPING']);
  const COMPLETED_JOB_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'TIMED_OUT']);

  function isVerifiedStopReceipt(receipt) {
    if (!receipt || typeof receipt !== 'object') return false;
    if (receipt.stopped === true) return true;
    if (receipt.state === JOB_INSPECTION_STATES.STOPPED_VERIFIED) return true;
    if (typeof receipt.status === 'string' && VERIFIED_STOP_STATUSES.has(receipt.status)) return true;
    return false;
  }

  function classifyJobInspection(info) {
    if (!info || typeof info !== 'object') return JOB_INSPECTION_STATES.UNAVAILABLE;
    if (typeof info.state === 'string' && Object.values(JOB_INSPECTION_STATES).includes(info.state)) {
      return info.state;
    }
    if (info.stopped === true || (typeof info.status === 'string' && VERIFIED_STOP_STATUSES.has(info.status))) {
      return JOB_INSPECTION_STATES.STOPPED_VERIFIED;
    }
    if (typeof info.status === 'string' && RUNNING_JOB_STATUSES.has(info.status)) {
      return JOB_INSPECTION_STATES.RUNNING;
    }
    if (typeof info.status === 'string' && COMPLETED_JOB_STATUSES.has(info.status)) {
      return JOB_INSPECTION_STATES.COMPLETED_TERMINAL;
    }
    if (info.status === 'UNKNOWN') {
      return JOB_INSPECTION_STATES.CORRUPTED;
    }
    return JOB_INSPECTION_STATES.UNAVAILABLE;
  }

  function resolvePendingCorrelation(task) {
    const baseRefs = Array.isArray(task.linkedJobRefs) ? [...task.linkedJobRefs] : [];
    const pendingHash = typeof task.pendingJobRequestHash === 'string' && task.pendingJobRequestHash ? task.pendingJobRequestHash : null;
    if (!pendingHash) {
      return { refs: baseRefs, discoveredJobId: null, unresolvedPending: false, lookupReason: null };
    }
    if (typeof findJobByRequestHash !== 'function') {
      return { refs: baseRefs, discoveredJobId: null, unresolvedPending: true, lookupReason: 'pending_job_correlation_unavailable' };
    }
    try {
      const found = findJobByRequestHash(pendingHash);
      if (found && found.found === true && typeof found.jobId === 'string' && found.jobId) {
        if (!baseRefs.includes(found.jobId) && baseRefs.length < 32) {
          baseRefs.push(found.jobId);
        }
        return { refs: baseRefs, discoveredJobId: found.jobId, unresolvedPending: false, lookupReason: null };
      }
      if (found && found.found === false && found.state === 'NOT_FOUND') {
        return { refs: baseRefs, discoveredJobId: null, unresolvedPending: true, lookupReason: 'pending_job_not_found' };
      }
      return { refs: baseRefs, discoveredJobId: null, unresolvedPending: true, lookupReason: 'pending_job_correlation_unverified' };
    } catch {
      return { refs: baseRefs, discoveredJobId: null, unresolvedPending: true, lookupReason: 'pending_job_correlation_unverified' };
    }
  }

  function evaluateLinkedJobs(jobRefs, { unresolvedPending = false, pendingReason = null } = {}) {
    if (unresolvedPending) {
      return { allStopped: false, reason: pendingReason || 'pending_job_correlation_unverified' };
    }
    if (!Array.isArray(jobRefs) || jobRefs.length === 0) {
      return { allStopped: true, reason: null };
    }
    if (typeof inspectJobStatus !== 'function') {
      return { allStopped: false, reason: 'linked_job_status_unavailable' };
    }
    for (const ref of jobRefs) {
      let info;
      try {
        info = inspectJobStatus(ref);
      } catch {
        return { allStopped: false, reason: 'linked_job_status_unavailable' };
      }
      const state = classifyJobInspection(info);
      if (state === JOB_INSPECTION_STATES.STOPPED_VERIFIED) continue;
      if (state === JOB_INSPECTION_STATES.RUNNING) return { allStopped: false, reason: 'linked_job_still_running' };
      if (state === JOB_INSPECTION_STATES.COMPLETED_TERMINAL) return { allStopped: false, reason: 'linked_job_completed_unreconciled' };
      if (state === JOB_INSPECTION_STATES.CORRUPTED) return { allStopped: false, reason: 'linked_job_state_unverified' };
      return { allStopped: false, reason: 'linked_job_status_unavailable' };
    }
    return { allStopped: true, reason: null };
  }

  async function invokeCancelHookWithTimeout(fn, payload, timeoutMs) {
    let timer = null;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => fn(payload)),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error('cancel_hook_timeout');
            err.code = 'cancel_hook_timeout';
            reject(err);
          }, Math.max(10, Number(timeoutMs) || defaultCancelTimeoutMs));
          timer.unref?.();
        })
      ]);
      if (isVerifiedStopReceipt(result)) {
        return { verified: true, reason: null };
      }
      const reason = (result && typeof result === 'object' && typeof result.reason === 'string' && result.reason.trim())
        ? result.reason.trim().slice(0, 80)
        : (result && typeof result === 'object' && result.stopped === false ? 'operation_ignored_cancellation' : 'cancel_termination_unverified');
      return { verified: false, reason };
    } catch (err) {
      return {
        verified: false,
        reason: err?.code === 'cancel_hook_timeout' ? 'cancel_hook_timeout' : 'cancel_hook_failed'
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function cancelTask(taskId, { reason = 'owner_cancelled', timeoutMs = defaultCancelTimeoutMs } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    const cleanReason = String(reason || 'owner_cancelled').slice(0, 120);

    // If a cancellation is already in flight for this task, verify ownership and join it.
    if (inflightCancels.has(taskId)) {
      const existingTask = taskStore.getTask(taskId);
      assertOwnership(existingTask, ownerClientId);
      return inflightCancels.get(taskId);
    }

    const activeHooksSnapshot = cancelHooks.has(taskId) ? [...cancelHooks.get(taskId)] : [];

    // Phase 1: Atomically record cancellation intent.
    // - If NO active operation AND no unverified linked/pending durable jobs exist: transition directly to CANCELLED.
    // - Otherwise: transition to CANCEL_REQUESTED and verify termination authoritatively.
    let hadActiveWork = false;
    let activeStepId = null;
    let unverifiedLinkedReason = null;
    const phase1 = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) {
        throw new Error('terminal_state_immutable');
      }
      if (cur.status === TASK_STATES.CANCEL_REQUESTED) {
        hadActiveWork = true;
        activeStepId = cur.activeStepId;
        return { nextTask: null, events: [] };
      }
      const ts = now();
      const hasLinkedOrPending = (Array.isArray(cur.linkedJobRefs) && cur.linkedJobRefs.length > 0) || Boolean(cur.pendingJobRequestHash);
      let effectiveRefs = Array.isArray(cur.linkedJobRefs) ? [...cur.linkedJobRefs] : [];
      let linkedCheck = { allStopped: true, reason: null };
      if (hasLinkedOrPending && cur.status !== TASK_STATES.EXECUTING_STEP && activeHooksSnapshot.length === 0) {
        const corr = resolvePendingCorrelation(cur);
        effectiveRefs = corr.refs;
        linkedCheck = evaluateLinkedJobs(effectiveRefs, {
          unresolvedPending: corr.unresolvedPending,
          pendingReason: corr.lookupReason
        });
        if (!linkedCheck.allStopped) {
          unverifiedLinkedReason = linkedCheck.reason;
        }
      }
      hadActiveWork = cur.status === TASK_STATES.EXECUTING_STEP || activeHooksSnapshot.length > 0 || !linkedCheck.allStopped;
      activeStepId = cur.activeStepId;

      if (!hadActiveWork) {
        const next = {
          ...cur,
          status: TASK_STATES.CANCELLED,
          budgets: updateActiveTiming(cur, TASK_STATES.CANCELLED, ts),
          activeStepId: null,
          pendingQuestion: null,
          pendingApprovalId: null,
          pendingApprovalExpiresAt: null,
          linkedJobRefs: effectiveRefs,
          cancelRequestedAt: cur.cancelRequestedAt || ts,
          lastReason: cleanReason
        };
        return {
          nextTask: next,
          events: [
            { type: 'cancel_requested', payload: { reason: cleanReason, hadActiveOperation: false, linkedJobRefs: effectiveRefs } },
            { type: 'cancelled', payload: { from: cur.status, to: TASK_STATES.CANCELLED, reason: cleanReason, terminationVerified: true, hadActiveOperation: false } }
          ]
        };
      }

      const next = {
        ...cur,
        status: TASK_STATES.CANCEL_REQUESTED,
        budgets: updateActiveTiming(cur, TASK_STATES.CANCEL_REQUESTED, ts),
        pendingQuestion: null,
        pendingApprovalId: null,
        pendingApprovalExpiresAt: null,
        linkedJobRefs: effectiveRefs,
        cancelRequestedAt: cur.cancelRequestedAt || ts,
        lastReason: cleanReason
      };
      return {
        nextTask: next,
        events: [
          { type: 'cancel_requested', payload: { from: cur.status, to: TASK_STATES.CANCEL_REQUESTED, reason: cleanReason, hadActiveOperation: true, activeStepId: cur.activeStepId, linkedJobRefs: effectiveRefs } }
        ]
      };
    });

    emitToOwner(ownerClientId, phase1.events);

    if (!hadActiveWork) {
      recordAudit({ ownerClientId, action: 'task_cancel', decision: 'ALLOW', reason: cleanReason, taskId });
      return phase1.task;
    }

    // Phase 2: Invoke hooks and await authoritative termination verification.
    const runCancellation = (async () => {
      let allVerified = false;
      let failureReason = unverifiedLinkedReason || 'no_cancellation_hook_for_active_step';

      if (activeHooksSnapshot.length > 0) {
        const results = await Promise.all(
          activeHooksSnapshot.map(fn => invokeCancelHookWithTimeout(fn, { taskId, reason: cleanReason, activeStepId, timeoutMs }, timeoutMs))
        );
        const firstUnverified = results.find(r => !r.verified);
        if (!firstUnverified) {
          allVerified = true;
          failureReason = null;
        } else {
          allVerified = false;
          failureReason = firstUnverified.reason;
        }
      }

      cancelHooks.delete(taskId);

      // Phase 3: Atomically reconcile final state (race-safe against concurrent completion!).
      const phase3 = taskStore.mutateTaskAtomic(taskId, cur => {
        // If the operation conclusively finished first while cancellation was pending,
        // preserve the truthful terminal outcome instead of overwriting it.
        if (TERMINAL_STATES.has(cur.status)) {
          return { nextTask: null, events: [] };
        }
        if (cur.status !== TASK_STATES.CANCEL_REQUESTED) {
          return { nextTask: null, events: [] };
        }
        if (allVerified) {
          return {
            nextTask: {
              ...cur,
              status: TASK_STATES.CANCELLED,
              budgets: updateActiveTiming(cur, TASK_STATES.CANCELLED, now()),
              activeStepId: null,
              lastReason: cleanReason
            },
            events: [{
              type: 'cancelled',
              payload: { from: TASK_STATES.CANCEL_REQUESTED, to: TASK_STATES.CANCELLED, reason: cleanReason, terminationVerified: true, hadActiveOperation: true }
            }]
          };
        }
        return {
          nextTask: {
            ...cur,
            status: TASK_STATES.UNKNOWN,
            budgets: updateActiveTiming(cur, TASK_STATES.UNKNOWN, now()),
            lastReason: failureReason
          },
          events: [{
            type: 'recovery',
            payload: {
              from: TASK_STATES.CANCEL_REQUESTED,
              to: TASK_STATES.UNKNOWN,
              reason: failureReason,
              interruptedStepId: cur.activeStepId,
              terminationVerified: false
            }
          }]
        };
      });

      emitToOwner(ownerClientId, phase3.events);
      recordAudit({
        ownerClientId,
        action: 'task_cancel',
        decision: phase3.task.status === TASK_STATES.CANCELLED ? 'ALLOW' : 'UNKNOWN',
        reason: phase3.task.lastReason || cleanReason,
        taskId
      });
      return phase3.task;
    })();

    inflightCancels.set(taskId, runCancellation);
    try {
      return await runCancellation;
    } finally {
      inflightCancels.delete(taskId);
    }
  }

  function resumeTask(taskId, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (TERMINAL_STATES.has(cur.status)) throw new Error('terminal_state_immutable');
      if (cur.status === TASK_STATES.UNKNOWN) {
        throw new Error('unknown_task_requires_explicit_recovery');
      }
      if (!RESUMABLE_STATES.has(cur.status)) {
        throw new Error(`task_not_resumable_from_${cur.status}`);
      }
      return {
        nextTask: {
          ...cur,
          status: TASK_STATES.RUNNING,
          budgets: updateActiveTiming(cur, TASK_STATES.RUNNING, now()),
          lastReason: 'owner_resumed'
        },
        events: [{
          type: 'status',
          payload: { from: cur.status, to: TASK_STATES.RUNNING, reason: 'owner_resumed', checkpoint: cur.checkpoint }
        }]
      };
    });
    emitToOwner(ownerClientId, res.events);
    recordAudit({ ownerClientId, action: 'task_resume', decision: 'ALLOW', taskId });
    return res.task;
  }

  function reconcileUnknownTask(taskId, { resolution, note = null } = {}, context) {
    assertOpen();
    const { ownerClientId } = requireAuthContext(context);
    const resolutionMap = {
      completed: TASK_STATES.COMPLETED,
      failed: TASK_STATES.FAILED,
      cancelled: TASK_STATES.CANCELLED,
      paused: TASK_STATES.PAUSED
    };
    const normRes = typeof resolution === 'string' ? resolution.trim().toLowerCase() : '';
    const targetStatus = resolutionMap[normRes];
    if (!targetStatus) {
      throw new Error('invalid_reconcile_resolution');
    }
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
    const reason = `owner_reconciled_${normRes}`;
    const res = taskStore.mutateTaskAtomic(taskId, cur => {
      assertOwnership(cur, ownerClientId);
      if (cur.status !== TASK_STATES.UNKNOWN) {
        throw new Error(`task_not_unknown_from_${cur.status}`);
      }
      return {
        nextTask: {
          ...cur,
          status: targetStatus,
          budgets: updateActiveTiming(cur, targetStatus, now()),
          activeStepId: null,
          pendingJobRequestHash: null,
          lastReason: reason
        },
        events: [{
          type: 'reconciled',
          payload: {
            from: TASK_STATES.UNKNOWN,
            to: targetStatus,
            resolution: normRes,
            note: cleanNote,
            previousStepId: cur.activeStepId,
            linkedJobRefs: cur.linkedJobRefs
          }
        }]
      };
    });
    emitToOwner(ownerClientId, res.events);
    recordAudit({
      ownerClientId,
      action: 'task_reconcile_unknown',
      decision: 'ALLOW',
      reason,
      taskId
    });
    return res.task;
  }

  /**
   * Startup crash reconciliation.
   * - EXECUTING_STEP -> UNKNOWN (step_dispatch_interrupted; preserves activeStepId; NEVER auto-retries)
   * - PLANNING / RUNNING / VERIFYING / RECOVERING -> PAUSED (gateway_restarted; preserves last checkpoint)
   * - WAITING_INPUT -> preserved
   * - WAITING_APPROVAL -> preserved if unexpired; BLOCKED (approval_expired_on_restart) if expired
   * - Terminal / PAUSED / UNKNOWN -> unchanged
   * - Corrupted records -> reported explicitly without deleting/regenerating
   */
  function recoverOnStartup() {
    const scanned = taskStore.scanAllTasks();
    const reconciled = [];
    const ts = now();

    const freezeActiveTimingAtPreCrash = (cur, nextStatus) => {
      const preCrashTs = Number.isFinite(cur.updatedAt) ? cur.updatedAt : ts;
      return updateActiveTiming(cur, nextStatus, preCrashTs);
    };

    for (const task of scanned.tasks) {
      if (TERMINAL_STATES.has(task.status) || task.status === TASK_STATES.PAUSED || task.status === TASK_STATES.UNKNOWN) {
        continue;
      }
      if (task.status === TASK_STATES.CREATED) {
        const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
          nextTask: {
            ...cur,
            status: TASK_STATES.PAUSED,
            budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.PAUSED),
            lastReason: 'gateway_restarted_before_start'
          },
          events: [{
            type: 'recovery',
            payload: { from: TASK_STATES.CREATED, to: TASK_STATES.PAUSED, reason: 'gateway_restarted_before_start' }
          }]
        }));
        reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason: 'gateway_restarted_before_start' });
        continue;
      }
      if (task.status === TASK_STATES.WAITING_INPUT) {
        continue;
      }
      if (task.status === TASK_STATES.WAITING_APPROVAL) {
        if (task.pendingApprovalExpiresAt !== null && ts >= task.pendingApprovalExpiresAt) {
          const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
            nextTask: {
              ...cur,
              status: TASK_STATES.BLOCKED,
              budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.BLOCKED),
              pendingApprovalId: null,
              pendingApprovalExpiresAt: null,
              lastReason: 'approval_expired_on_restart'
            },
            events: [{
              type: 'recovery',
              payload: { from: TASK_STATES.WAITING_APPROVAL, to: TASK_STATES.BLOCKED, reason: 'approval_expired_on_restart' }
            }]
          }));
          reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason: 'approval_expired_on_restart' });
        }
        continue;
      }
      if (task.status === TASK_STATES.CANCEL_REQUESTED) {
        // Never assume cancellation succeeded across a restart without authoritative verification.
        const corr = resolvePendingCorrelation(task);
        const evalRes = (!task.activeStepId && corr.refs.length > 0 && !corr.unresolvedPending)
          ? evaluateLinkedJobs(corr.refs, { unresolvedPending: corr.unresolvedPending, pendingReason: corr.lookupReason })
          : { allStopped: false, reason: corr.unresolvedPending ? corr.lookupReason : 'cancel_interrupted_on_restart' };

        if (evalRes.allStopped) {
          const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
            nextTask: {
              ...cur,
              status: TASK_STATES.CANCELLED,
              budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.CANCELLED),
              activeStepId: null,
              linkedJobRefs: corr.refs,
              pendingJobRequestHash: null,
              lastReason: 'cancel_verified_on_restart'
            },
            events: [{
              type: 'cancelled',
              payload: { from: TASK_STATES.CANCEL_REQUESTED, to: TASK_STATES.CANCELLED, reason: 'cancel_verified_on_restart', terminationVerified: true, linkedJobRefs: corr.refs }
            }]
          }));
          reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason: 'cancel_verified_on_restart' });
        } else {
          const detailReason = evalRes.reason || 'cancel_interrupted_on_restart';
          const reason = detailReason === 'linked_job_completed_unreconciled'
            ? 'linked_job_completed_unreconciled'
            : 'cancel_interrupted_on_restart';
          const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
            nextTask: {
              ...cur,
              status: TASK_STATES.UNKNOWN,
              budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.UNKNOWN),
              linkedJobRefs: corr.refs,
              lastReason: reason
            },
            events: [{
              type: 'recovery',
              payload: {
                from: TASK_STATES.CANCEL_REQUESTED,
                to: TASK_STATES.UNKNOWN,
                reason,
                detailReason,
                interruptedStepId: cur.activeStepId,
                linkedJobRefs: corr.refs,
                discoveredJobId: corr.discoveredJobId,
                cancelRequestedAt: cur.cancelRequestedAt
              }
            }]
          }));
          reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason, detailReason, interruptedStepId: task.activeStepId });
        }
        continue;
      }
      if (task.status === TASK_STATES.EXECUTING_STEP) {
        const corr = resolvePendingCorrelation(task);
        const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
          nextTask: {
            ...cur,
            status: TASK_STATES.UNKNOWN,
            budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.UNKNOWN),
            linkedJobRefs: corr.refs,
            lastReason: 'step_dispatch_interrupted'
          },
          events: [{
            type: 'recovery',
            payload: {
              from: TASK_STATES.EXECUTING_STEP,
              to: TASK_STATES.UNKNOWN,
              reason: 'step_dispatch_interrupted',
              interruptedStepId: cur.activeStepId,
              linkedJobRefs: corr.refs,
              discoveredJobId: corr.discoveredJobId
            }
          }]
        }));
        reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason: 'step_dispatch_interrupted', interruptedStepId: task.activeStepId, discoveredJobId: corr.discoveredJobId });
        continue;
      }
      if ([TASK_STATES.PLANNING, TASK_STATES.RUNNING, TASK_STATES.VERIFYING, TASK_STATES.RECOVERING].includes(task.status)) {
        const r = taskStore.mutateTaskAtomic(task.taskId, cur => ({
          nextTask: {
            ...cur,
            status: TASK_STATES.PAUSED,
            budgets: freezeActiveTimingAtPreCrash(cur, TASK_STATES.PAUSED),
            lastReason: 'gateway_restarted'
          },
          events: [{
            type: 'recovery',
            payload: { from: cur.status, to: TASK_STATES.PAUSED, reason: 'gateway_restarted', checkpoint: cur.checkpoint }
          }]
        }));
        reconciled.push({ taskId: task.taskId, from: task.status, to: r.task.status, reason: 'gateway_restarted' });
      }
    }

    return Object.freeze({
      scannedCount: scanned.tasks.length,
      reconciledCount: reconciled.length,
      reconciled: Object.freeze(reconciled),
      corruptedCount: scanned.corrupted.length,
      corrupted: scanned.corrupted
    });
  }

  function subscribe(context, listener) {
    const { ownerClientId } = requireAuthContext(context);
    if (typeof listener !== 'function') throw new TypeError('listener_function_required');
    if (!subscribers.has(ownerClientId)) subscribers.set(ownerClientId, new Set());
    subscribers.get(ownerClientId).add(listener);
    return () => {
      const s = subscribers.get(ownerClientId);
      if (s) {
        s.delete(listener);
        if (s.size === 0) subscribers.delete(ownerClientId);
      }
    };
  }

  function shutdown() {
    shuttingDown = true;
    for (const [taskId, hooks] of cancelHooks) {
      for (const fn of [...hooks]) {
        try { fn({ taskId, reason: 'gateway_shutting_down' }); } catch {}
      }
    }
    cancelHooks.clear();
    subscribers.clear();
  }

  return Object.freeze({
    createTask,
    getTask,
    listTasks,
    getEvents,
    transitionTask,
    recordPlan,
    linkJobRef,
    recordCheckpoint,
    submitInput,
    registerCancelHook,
    cancelTask,
    resumeTask,
    reconcileUnknownTask,
    recoverOnStartup,
    subscribe,
    shutdown
  });
}

module.exports = {
  TASK_STATES,
  TERMINAL_STATES,
  RESUMABLE_STATES,
  ACTIVE_EXECUTION_STATES,
  JOB_INSPECTION_STATES,
  ALLOWED_TRANSITIONS,
  DEFAULT_BUDGETS,
  validateTransition,
  computeSpecHash,
  getActiveExecutionMs,
  createTaskEngine
};
