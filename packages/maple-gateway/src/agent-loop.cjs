'use strict';
// Sequential, bounded, crash-safe Agent Loop for Maple Phase 4.2B-1.
//
// Governing invariants:
// - Executes every tool EXCLUSIVELY through gatewayRuntime.dispatchAgentTool() (zero bypass).
// - Calls AI providers EXCLUSIVELY through providerRouter.executeCompletion() (no manual selection or paid override).
// - Persists pendingJobRequestHash BEFORE dispatching durable jobs (crash-safe correlation).
// - Enforces active-execution duration budgets (excluding waiting/paused/downtime) and step/replan/cycle caps.
// - Never retries uncertain Rank 2/3 side effects; never marks COMPLETED without observed verification evidence.
// - Single-runner per taskId via in-memory activeRuns Map; cancellation aborts and awaits verified settlement.
const crypto = require('node:crypto');
const {
  TASK_STATES,
  TERMINAL_STATES,
  getActiveExecutionMs
} = require('./task-engine.cjs');
const { sanitizeValue } = require('./task-store.cjs');
const { DEFAULT_REGISTERED_TOOL_NAMES } = require('./authz-catalog.cjs');
const {
  PLAN_SCHEMA,
  DECISION_SCHEMA,
  VERIFY_SCHEMA,
  validatePlanResponse,
  validateDecisionResponse,
  validateVerifyResponse,
  deriveStepJobRequestKey,
  hashJobRequestKey,
  summarizeToolCatalog,
  buildPlannerMessages,
  buildDecisionMessages,
  buildVerifierMessages,
  buildRepairMessages
} = require('./agent-protocol.cjs');

const MAX_PLAN_REPAIRS = 1;
const MAX_REPLANS = 2;
const DEFAULT_JOB_POLL_MS = 100;
const APPROVAL_UNAVAILABLE_REASONS = new Set([
  'dialog_timeout',
  'owner_approval_timed_out',
  'dialog_process_failed',
  'dialog_unavailable',
  'owner_approval_unavailable_or_expired',
  'local_approval_unavailable',
  'fresh_local_approval_required'
]);
const PROVIDER_POLICY_BLOCK_CODES = new Set([
  'paid_usage_disabled',
  'paid_budget_exhausted',
  'paid_fallback_not_authorized',
  'no_eligible_provider'
]);

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

function actionSignature(tool, args) {
  return crypto.createHash('sha256').update(`${tool}\0${stableJson(args || {})}`, 'utf8').digest('hex');
}

function parseToolReply(reply) {
  if (!reply || typeof reply !== 'object') {
    return { category: 'UNCERTAIN', status: 'UNKNOWN', reason: 'empty_tool_reply', payload: null };
  }
  if (reply.error) {
    return {
      category: 'FAILED',
      status: 'RPC_ERROR',
      reason: String(reply.error.message || 'rpc_error').slice(0, 120),
      payload: null
    };
  }
  const isError = reply.result?.isError === true;
  const text = reply.result?.content?.[0]?.text;
  if (typeof text !== 'string' || !text.trim()) {
    return { category: 'UNCERTAIN', status: 'UNKNOWN', reason: 'missing_tool_output', payload: null };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return {
      category: 'UNCERTAIN',
      status: 'UNKNOWN',
      reason: 'non_json_tool_output',
      payload: { textPreview: sanitizeValue(text.slice(0, 500)) }
    };
  }
  if (!payload || typeof payload !== 'object') {
    return { category: 'UNCERTAIN', status: 'UNKNOWN', reason: 'invalid_tool_payload', payload: null };
  }

  const rawStatus = typeof payload.status === 'string' ? payload.status : null;
  const reason = typeof payload.reason === 'string'
    ? payload.reason.slice(0, 120)
    : (typeof payload.error === 'string' ? payload.error.slice(0, 120) : null);
  const hasCleanupUnknown = payload.cleanupUnknown === true || payload.data?.cleanupUnknown === true;

  if (
    hasCleanupUnknown ||
    rawStatus === 'UNKNOWN' ||
    rawStatus === 'DISPATCHED_UNVERIFIED' ||
    rawStatus === 'PARTIAL' ||
    rawStatus === 'PARTIAL_FAILURE'
  ) {
    return {
      category: 'UNCERTAIN',
      status: rawStatus === 'DISPATCHED_UNVERIFIED' ? 'DISPATCHED_UNVERIFIED' : 'UNKNOWN',
      reason: reason || (hasCleanupUnknown ? 'cleanup_unknown_requires_reconciliation' : 'tool_outcome_unverified'),
      payload
    };
  }
  if (rawStatus === 'DENIED') {
    return { category: 'DENIED', status: rawStatus, reason: reason || 'owner_declined', payload };
  }
  if (rawStatus === 'BLOCKED') {
    if (reason && APPROVAL_UNAVAILABLE_REASONS.has(reason)) {
      return { category: 'APPROVAL_UNAVAILABLE', status: rawStatus, reason, payload };
    }
    return { category: 'BLOCKED', status: rawStatus, reason: reason || 'tool_blocked', payload };
  }
  if (rawStatus === 'CANCELLED') {
    return { category: 'CANCELLED', status: rawStatus, reason, payload };
  }
  if (rawStatus === 'TIMED_OUT') {
    return { category: 'TIMEOUT', status: rawStatus, reason: reason || 'tool_timed_out', payload };
  }
  if (rawStatus === 'STALE_OBSERVATION' || rawStatus === 'VERIFICATION_FAILED') {
    return { category: 'FAILED', status: rawStatus, reason: reason || rawStatus.toLowerCase(), payload };
  }
  if (rawStatus === 'FAILED') {
    return { category: 'FAILED', status: rawStatus, reason: reason || 'tool_failed', payload };
  }
  if (['OK', 'VERIFIED', 'SUCCEEDED', 'COMPLETED', 'OBSERVED', 'AVAILABLE', 'ACTIVE', 'REVOKED'].includes(rawStatus) && !isError) {
    return { category: 'SUCCEEDED', status: rawStatus, reason, payload };
  }
  if (['STARTING', 'RUNNING', 'STOPPING', 'QUEUED'].includes(rawStatus)) {
    return { category: 'IN_PROGRESS', status: rawStatus, reason, payload };
  }
  if (isError) {
    return { category: 'FAILED', status: rawStatus || 'ERROR', reason: reason || 'tool_error', payload };
  }
  return { category: 'UNCERTAIN', status: rawStatus || 'UNKNOWN', reason: reason || 'unclassified_tool_status', payload };
}

function createAgentLoop({
  taskEngine,
  providerRouter,
  dispatchAgentTool = null,
  inspectDurableJob = null,
  findDurableJobByRequestHash = null,
  gatewayRuntime = null,
  auditLogger = null,
  receiptStore = null,
  memoryStore = null,
  jobPollIntervalMs = DEFAULT_JOB_POLL_MS,
  cancelPollIntervalMs = 100,
  now = () => Date.now()
} = {}) {
  if (!taskEngine || typeof taskEngine.getTask !== 'function' || typeof taskEngine.transitionTask !== 'function') {
    throw new TypeError('task_engine_required');
  }
  if (!providerRouter || typeof providerRouter.executeCompletion !== 'function') {
    throw new TypeError('provider_router_required');
  }
  const effectiveDispatch = typeof dispatchAgentTool === 'function'
    ? dispatchAgentTool
    : (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function' ? gatewayRuntime.dispatchAgentTool : null);
  if (!effectiveDispatch) {
    throw new TypeError('agent_tool_dispatcher_required');
  }
  const effectiveInspectJob = typeof inspectDurableJob === 'function'
    ? inspectDurableJob
    : (gatewayRuntime && typeof gatewayRuntime.inspectDurableJob === 'function' ? gatewayRuntime.inspectDurableJob : null);
  const effectiveFindJobByHash = typeof findDurableJobByRequestHash === 'function'
    ? findDurableJobByRequestHash
    : (gatewayRuntime && typeof gatewayRuntime.findDurableJobByRequestHash === 'function' ? gatewayRuntime.findDurableJobByRequestHash : null);

  let shuttingDown = false;
  const activeRuns = new Map(); // taskId -> { runId, abortController, promise }
  const defaultToolSet = new Set(DEFAULT_REGISTERED_TOOL_NAMES);

  function sleep(ms, signal = null) {
    return new Promise(resolve => {
      if (signal?.aborted) return resolve();
      const t = setTimeout(resolve, ms);
      t.unref?.();
      if (signal) {
        signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
      }
    });
  }

  function isCancelledOrTerminal(taskId, ownerCtx) {
    try {
      const t = taskEngine.getTask(taskId, ownerCtx);
      return TERMINAL_STATES.has(t.status) || t.status === TASK_STATES.CANCEL_REQUESTED || t.status === TASK_STATES.UNKNOWN;
    } catch {
      return true;
    }
  }

  function remainingActiveBudgetMs(task) {
    const used = getActiveExecutionMs(task, now());
    return Math.max(0, (task.budgets?.maxTotalDurationMs || 1_800_000) - used);
  }

  async function callProviderWithCancel(taskId, phase, messages, { maxTokens = 1024, timeoutMs, maxDurationMs, runAbortController, providerId = null, allowFallback = true }) {
    const turnController = new AbortController();
    const onRunAbort = () => turnController.abort();
    if (runAbortController.signal.aborted) {
      turnController.abort();
    } else {
      runAbortController.signal.addEventListener('abort', onRunAbort, { once: true });
    }

    let settled = false;
    let completionPromise = null;
    const unregisterHook = taskEngine.registerCancelHook(taskId, async () => {
      turnController.abort();
      if (completionPromise && !settled) {
        try { await completionPromise; } catch {}
      }
      return { stopped: true };
    });

    try {
      completionPromise = providerRouter.executeCompletion({
        ...(providerId ? { providerId } : {}),
        allowFallback,
        messages,
        maxTokens,
        timeoutMs: Math.max(500, Math.min(timeoutMs, maxDurationMs)),
        maxDurationMs: Math.max(500, maxDurationMs),
        signal: turnController.signal
      });
      const res = await completionPromise;
      settled = true;
      return {
        res,
        traceEntry: {
          phase,
          ok: Boolean(res?.ok),
          providerId: res?.providerId || null,
          providerKind: res?.providerKind || null,
          model: res?.model || null,
          latencyMs: res?.latencyMs ?? null,
          inputTokens: res?.usage?.inputTokens ?? null,
          outputTokens: res?.usage?.outputTokens ?? null,
          chargedUsd: res?.chargedUsd ?? 0,
          errorCode: res?.errorCode || null
        }
      };
    } finally {
      settled = true;
      unregisterHook();
      runAbortController.signal.removeEventListener('abort', onRunAbort);
    }
  }

  async function invokeValidatedProviderTurn({
    taskId,
    ownerCtx,
    phase,
    messages,
    expectedSchema,
    validator,
    maxRepairs = MAX_PLAN_REPAIRS,
    runAbortController
  }) {
    let curMessages = messages;
    let lastTrace = null;

    for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
      const task = taskEngine.getTask(taskId, ownerCtx);
      const remMs = remainingActiveBudgetMs(task);
      if (remMs <= 0) {
        return { ok: false, kind: 'budget', errorCode: 'task_duration_budget_exceeded', traceEntry: lastTrace };
      }
      const stepTimeout = Math.min(task.budgets.maxStepDurationMs, remMs);
      const { res, traceEntry } = await callProviderWithCancel(taskId, phase, curMessages, {
        maxTokens: 1024,
        timeoutMs: stepTimeout,
        maxDurationMs: remMs,
        runAbortController,
        providerId: task.providerId || null,
        allowFallback: task.allowFallback !== false
      });
      lastTrace = traceEntry;

      if (!res || !res.ok) {
        const code = res?.errorCode || 'provider_error';
        if (code === 'request_cancelled' || runAbortController.signal.aborted) {
          return { ok: false, kind: 'cancelled', errorCode: 'request_cancelled', traceEntry };
        }
        const costPolicyBlocked = PROVIDER_POLICY_BLOCK_CODES.has(code) ||
          (Array.isArray(res?.blockedReasons) && res.blockedReasons.some(r => /paid_usage_disabled|paid_budget_exhausted|paid_fallback_not_authorized/.test(String(r))));
        return {
          ok: false,
          kind: costPolicyBlocked ? 'provider_blocked' : 'provider_error',
          errorCode: code,
          traceEntry
        };
      }

      const validated = validator(res.assistantText);
      if (validated.ok) {
        return { ok: true, value: validated, traceEntry };
      }

      if (attempt < maxRepairs) {
        curMessages = buildRepairMessages(curMessages, validated.error, expectedSchema);
        continue;
      }
      return {
        ok: false,
        kind: 'invalid_output',
        errorCode: `malformed_model_output:${validated.error}`,
        traceEntry
      };
    }

    return { ok: false, kind: 'invalid_output', errorCode: 'malformed_model_output', traceEntry: lastTrace };
  }

  async function fetchLiveToolCatalog(taskId, ownerCtx) {
    const task = taskEngine.getTask(taskId, ownerCtx);
    try {
      const reply = await effectiveDispatch({
        taskId,
        ownerClientId: ownerCtx.ownerClientId,
        requesterClientId: ownerCtx.requesterClientId || null,
        requesterGeneration: ownerCtx.requesterGeneration || null,
        method: 'tools/list',
        params: {}
      });
      const tools = Array.isArray(reply?.result?.tools) ? reply.result.tools : [];
      const summary = summarizeToolCatalog(tools);
      const scopedSummary = Array.isArray(task.allowedTools)
        ? summary.filter(t => task.allowedTools.includes(t.name))
        : summary;
      const allowed = new Set(scopedSummary.map(t => t.name));
      return {
        toolSummary: scopedSummary,
        allowedTools: Array.isArray(task.allowedTools) ? allowed : (allowed.size > 0 ? allowed : defaultToolSet)
      };
    } catch {
      return {
        toolSummary: [],
        allowedTools: Array.isArray(task.allowedTools) ? new Set(task.allowedTools) : defaultToolSet
      };
    }
  }

  async function executeStep({ taskId, ownerCtx, step, attemptNumber, runAbortController }) {
    const task = taskEngine.getTask(taskId, ownerCtx);
    const remMs = remainingActiveBudgetMs(task);
    if (remMs <= 0) {
      return { category: 'BUDGET_EXCEEDED', reason: 'task_duration_budget_exceeded' };
    }
    const stepBudgetMs = Math.min(task.budgets.maxStepDurationMs, remMs);

    const isDurableJobStart = step.canonicalTool === 'maple_host_job' &&
      (step.args?.action === 'start' || step.args?.action === 'start_dev');
    let stepRequestKey = null;
    let pendingJobRequestHash = null;
    let effectiveArgs = step.args || {};

    if (isDurableJobStart) {
      stepRequestKey = deriveStepJobRequestKey({ taskId, stepId: step.stepId, attempt: attemptNumber });
      pendingJobRequestHash = hashJobRequestKey(stepRequestKey);
      effectiveArgs = { ...effectiveArgs, requestKey: stepRequestKey };
    }

    // Track in-flight state for authoritative cancellation hook.
    let activeJobId = null;
    let toolSettled = false;
    let toolPromise = null;
    let stepTimedOut = false;
    const stepAbort = new AbortController();

    const unregisterHook = taskEngine.registerCancelHook(taskId, async ({ reason, timeoutMs: hookTimeoutMs }) => {
      stepAbort.abort();
      // If a durable job was launched (or discoverable via pendingJobRequestHash), propagate cancel & verify stop.
      if (!activeJobId && pendingJobRequestHash && effectiveFindJobByHash) {
        const found = effectiveFindJobByHash(pendingJobRequestHash);
        if (found?.found && found.jobId) {
          activeJobId = found.jobId;
        }
      }
      if (activeJobId) {
        try {
          await effectiveDispatch({
            taskId,
            ownerClientId: ownerCtx.ownerClientId,
            requesterClientId: ownerCtx.requesterClientId || null,
            requesterGeneration: ownerCtx.requesterGeneration || null,
            method: 'tools/call',
            params: { name: 'maple_host_job', arguments: { action: 'cancel', jobId: activeJobId } }
          });
        } catch {}
        // Align cancel observation window with configured cancellation timeout & worker stop grace period.
        const effectiveBudgetMs = Math.max(100, (Number(hookTimeoutMs) || 5000) - 250);
        const pollDeadline = now() + effectiveBudgetMs;
        let lastState = 'UNAVAILABLE';
        while (!shuttingDown) {
          if (effectiveInspectJob) {
            let info = null;
            try { info = effectiveInspectJob(activeJobId); } catch { info = null; }
            if (info?.state === 'STOPPED_VERIFIED' || info?.stopped === true) {
              return { status: 'TREE_STOP_VERIFIED', stopped: true };
            }
            lastState = info?.state || 'UNAVAILABLE';
          } else {
            return { stopped: false, reason: 'durable_job_status_unavailable' };
          }
          const remaining = pollDeadline - now();
          if (remaining <= 0) break;
          await sleep(Math.min(cancelPollIntervalMs, remaining));
        }
        return {
          stopped: false,
          reason: lastState === 'UNAVAILABLE' || lastState === 'CORRUPTED'
            ? 'durable_job_status_unavailable'
            : 'durable_job_stop_unverified'
        };
      }
      if (toolPromise && !toolSettled) {
        try { await toolPromise; } catch {}
      }
      return toolSettled
        ? { stopped: true }
        : { stopped: false, reason: reason || 'step_still_inflight' };
    });

    // Atomically persist EXECUTING_STEP + activeStepId + pendingJobRequestHash BEFORE dispatching any tool!
    try {
      taskEngine.transitionTask(taskId, {
        toStatus: TASK_STATES.EXECUTING_STEP,
        activeStepId: step.stepId,
        ...(pendingJobRequestHash ? { pendingJobRequestHash } : {}),
        reason: `step:${step.tool}`
      }, ownerCtx);
    } catch (err) {
      unregisterHook();
      return { category: 'TRANSITION_FAILED', reason: err?.message || 'step_transition_failed' };
    }

    let stepTimer = null;
    try {
      toolPromise = effectiveDispatch({
        taskId,
        ownerClientId: ownerCtx.ownerClientId,
        requesterClientId: ownerCtx.requesterClientId || null,
        requesterGeneration: ownerCtx.requesterGeneration || null,
        method: 'tools/call',
        params: { name: step.tool, arguments: effectiveArgs }
      });

      const timeoutPromise = new Promise(resolve => {
        stepTimer = setTimeout(() => {
          stepTimedOut = true;
          resolve({ __stepTimeout: true });
        }, Math.max(50, stepBudgetMs));
        stepTimer.unref?.();
      });

      const raced = await Promise.race([toolPromise, timeoutPromise]);
      if (stepTimer) { clearTimeout(stepTimer); stepTimer = null; }

      if (raced && raced.__stepTimeout) {
        return {
          category: 'TIMEOUT',
          status: 'TIMED_OUT',
          reason: step.riskRank >= 2 ? 'step_timeout_unverified' : 'step_timeout',
          payload: null,
          pendingJobRequestHash
        };
      }

      toolSettled = true;
      let obs = parseToolReply(raced);

      // Durable job correlation & immediate reference persistence BEFORE entering polling loop.
      if (isDurableJobStart) {
        let jobId = typeof obs.payload?.jobId === 'string' ? obs.payload.jobId : null;
        if (!jobId && pendingJobRequestHash && effectiveFindJobByHash) {
          const found = effectiveFindJobByHash(pendingJobRequestHash);
          if (found?.found && found.jobId) jobId = found.jobId;
        }
        if (jobId) {
          activeJobId = jobId;
          if (typeof taskEngine.linkJobRef === 'function') {
            try {
              taskEngine.linkJobRef(taskId, { jobId, stepId: step.stepId }, ownerCtx);
            } catch {
              return {
                category: 'UNCERTAIN',
                status: 'UNKNOWN',
                reason: 'job_ref_persistence_failed',
                jobId,
                pendingJobRequestHash,
                payload: obs.payload
              };
            }
          }
          const pollDeadline = now() + Math.max(50, stepBudgetMs);
          while (obs.category === 'IN_PROGRESS' && !stepAbort.signal.aborted && !runAbortController.signal.aborted && !shuttingDown) {
            if (now() >= pollDeadline) {
              return {
                category: 'TIMEOUT',
                status: 'TIMED_OUT',
                reason: 'step_timeout_unverified',
                jobId,
                pendingJobRequestHash,
                payload: obs.payload
              };
            }
            await sleep(jobPollIntervalMs, stepAbort.signal);
            if (stepAbort.signal.aborted || runAbortController.signal.aborted || shuttingDown) break;
            const pollReply = await effectiveDispatch({
              taskId,
              ownerClientId: ownerCtx.ownerClientId,
              requesterClientId: ownerCtx.requesterClientId || null,
              requesterGeneration: ownerCtx.requesterGeneration || null,
              method: 'tools/call',
              params: { name: 'maple_host_job', arguments: { action: 'status', jobId } }
            });
            obs = parseToolReply(pollReply);
          }
          obs.jobId = jobId;
        }
      }

      return { ...obs, pendingJobRequestHash };
    } catch (err) {
      toolSettled = true;
      return {
        category: step.riskRank >= 2 ? 'UNCERTAIN' : 'FAILED',
        status: 'UNKNOWN',
        reason: String(err?.message || 'tool_dispatch_exception').slice(0, 120),
        payload: null,
        pendingJobRequestHash
      };
    } finally {
      if (stepTimer) clearTimeout(stepTimer);
      unregisterHook();
    }
  }

  async function runTask(taskId, ownerCtx, runAbortController) {
    let task;
    try {
      task = taskEngine.getTask(taskId, ownerCtx);
    } catch {
      return null;
    }

    // Do not run terminal, cancelled, unknown, waiting, or paused tasks.
    if (
      TERMINAL_STATES.has(task.status) ||
      task.status === TASK_STATES.CANCEL_REQUESTED ||
      task.status === TASK_STATES.UNKNOWN ||
      task.status === TASK_STATES.WAITING_INPUT ||
      task.status === TASK_STATES.WAITING_APPROVAL ||
      task.status === TASK_STATES.PAUSED
    ) {
      return task;
    }

    // Atomically claim CREATED -> PLANNING. If cancellation or another transition won, stop with 0 LLM/tool calls.
    if (task.status === TASK_STATES.CREATED) {
      try {
        task = taskEngine.transitionTask(taskId, { toStatus: TASK_STATES.PLANNING, reason: 'agent_planning_started' }, ownerCtx);
      } catch {
        return taskEngine.getTask(taskId, ownerCtx);
      }
    }

    const { toolSummary, allowedTools } = await fetchLiveToolCatalog(taskId, ownerCtx);
    if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
      return taskEngine.getTask(taskId, ownerCtx);
    }

    // Gather owner inputs from event history if resuming after WAITING_INPUT.
    const ownerInputs = [];
    try {
      const evs = taskEngine.getEvents(taskId, ownerCtx, { afterSeq: 0, limit: 200 }).events;
      for (const ev of evs) {
        if (ev.type === 'message' && ev.payload?.role === 'owner' && typeof ev.payload.text === 'string') {
          ownerInputs.push(ev.payload.text);
        }
      }
    } catch {}

    let planSteps = Array.isArray(task.plan) && task.plan.length > 0 ? [...task.plan] : [];
    let completionCriteria = [];
    let currentStepIdx = task.checkpoint && Number.isInteger(task.checkpoint.stepIndex) ? task.checkpoint.stepIndex : 0;

    // Phase A: Planning (when in PLANNING or when RUNNING without a persisted plan).
    if (task.status === TASK_STATES.PLANNING || planSteps.length === 0) {
      const remainingSteps = Math.max(1, task.budgets.maxSteps - task.budgets.usedSteps);
      let memoryContext = null;
      if (memoryStore && typeof memoryStore.buildAgentContext === 'function') {
        try { memoryContext = memoryStore.buildAgentContext({ goal: task.goal }); } catch {}
      }
      const planMessages = buildPlannerMessages({
        goal: task.goal,
        maxSteps: remainingSteps,
        toolSummary,
        ownerInputs,
        memoryContext
      });
      const planRes = await invokeValidatedProviderTurn({
        taskId,
        ownerCtx,
        phase: 'planning',
        messages: planMessages,
        expectedSchema: PLAN_SCHEMA,
        validator: txt => validatePlanResponse(txt, { maxSteps: remainingSteps, allowedTools }),
        maxRepairs: MAX_PLAN_REPAIRS,
        runAbortController
      });

      if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
        return taskEngine.getTask(taskId, ownerCtx);
      }
      if (!planRes.ok) {
        const toStatus = planRes.kind === 'provider_blocked' ? TASK_STATES.BLOCKED : TASK_STATES.FAILED;
        const reason = planRes.kind === 'provider_blocked' || planRes.kind === 'provider_error'
          ? `provider_${planRes.errorCode}`
          : planRes.errorCode;
        return taskEngine.transitionTask(taskId, {
          toStatus,
          reason,
          providerTraceEntry: planRes.traceEntry
        }, ownerCtx);
      }

      const validatedPlan = planRes.value.plan;
      if (validatedPlan.needsInput) {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.WAITING_INPUT,
          pendingQuestion: validatedPlan.question,
          reason: 'planner_requested_owner_input',
          providerTraceEntry: planRes.traceEntry
        }, ownerCtx);
      }

      planSteps = [...validatedPlan.steps];
      completionCriteria = [...validatedPlan.completionCriteria];
      currentStepIdx = 0;

      // Always persist the validated plan & provider trace atomically (whether in PLANNING or resumed RUNNING).
      try {
        task = taskEngine.recordPlan(taskId, {
          plan: planSteps,
          providerTraceEntry: planRes.traceEntry,
          reason: 'plan_validated'
        }, ownerCtx);
      } catch {
        return taskEngine.getTask(taskId, ownerCtx);
      }
    }

    // Phase B & C & D: Sequential Executor -> Observer -> Decision Loop
    const observations = [];
    const seenActions = new Set();
    let replanCount = 0;
    let verifiedStepCount = 0;
    let decisionTurns = 0;
    const maxDecisionTurns = task.budgets.maxSteps * 2 + 2;

    while (currentStepIdx < planSteps.length) {
      if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
        return taskEngine.getTask(taskId, ownerCtx);
      }

      task = taskEngine.getTask(taskId, ownerCtx);
      if (remainingActiveBudgetMs(task) <= 0) {
        return taskEngine.transitionTask(taskId, {
          toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
          reason: 'task_duration_budget_exceeded'
        }, ownerCtx);
      }
      if (task.budgets.usedSteps >= task.budgets.maxSteps) {
        return taskEngine.transitionTask(taskId, {
          toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
          reason: 'step_budget_exceeded'
        }, ownerCtx);
      }

      const step = planSteps[currentStepIdx];
      const sig = actionSignature(step.tool, step.args);
      if (seenActions.has(sig)) {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.FAILED,
          reason: 'loop_detected_repeated_action'
        }, ownerCtx);
      }
      seenActions.add(sig);

      const obs = await executeStep({
        taskId,
        ownerCtx,
        step,
        attemptNumber: task.budgets.usedSteps + 1,
        runAbortController
      });

      if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
        return taskEngine.getTask(taskId, ownerCtx);
      }

      if (obs.category === 'BUDGET_EXCEEDED') {
        return taskEngine.transitionTask(taskId, {
          toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
          reason: obs.reason
        }, ownerCtx);
      }
      if (obs.category === 'TRANSITION_FAILED') {
        return taskEngine.getTask(taskId, ownerCtx);
      }

      const compactObs = sanitizeValue({
        stepId: step.stepId,
        tool: step.tool,
        category: obs.category,
        status: obs.status,
        reason: obs.reason || null,
        jobId: obs.jobId || null,
        payload: obs.payload
      });
      observations.push(compactObs);

      if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
        try {
          const verificationObj = obs.payload?.data?.verification || obs.payload?.verification || null;
          const postcondition = verificationObj && typeof verificationObj === 'object'
            ? {
                verified: Boolean(verificationObj.verified),
                summary: String(verificationObj.summary || '')
              }
            : null;
          const outcomeMap = {
            SUCCEEDED: (postcondition && postcondition.verified === false) || (step.tool === 'maple_noca_act' && obs.status === 'COMPLETED')
              ? 'OK'
              : 'OBSERVED_EXPECTED',
            DENIED: 'DENIED',
            BLOCKED: 'BLOCKED',
            APPROVAL_UNAVAILABLE: 'BLOCKED',
            FAILED: obs.status === 'VERIFICATION_FAILED' ? 'OBSERVED_DIFFERENT' : 'FAILED',
            TIMEOUT: step.riskRank >= 2 ? 'UNKNOWN' : 'FAILED',
            UNCERTAIN: 'UNKNOWN',
            CANCELLED: 'CANCELLED'
          };
          const safeArgsSummary = typeof step.tool === 'string' && /^(?:maple_noca_|maple_freefall_)/.test(step.tool)
            ? null
            : (step.args || null);
          const verificationFailedDispatched = obs.status === 'VERIFICATION_FAILED' && (
            Number(obs.payload?.data?.completed || 0) > 0
            || Boolean(obs.payload?.data?.successorStateId)
          );
          const sideEffectCommitted = obs.category === 'UNCERTAIN'
            ? 'UNKNOWN'
            : (verificationFailedDispatched ? 'YES' : undefined);
          receiptStore.recordReceipt({
            clientId: ownerCtx.requesterClientId || ownerCtx.ownerClientId || 'owner-control-center',
            taskId,
            stepId: step.stepId,
            tool: step.tool,
            capability: step.capability || null,
            riskRank: step.riskRank ?? 1,
            outcome: outcomeMap[obs.category] || 'UNKNOWN',
            sideEffectCommitted,
            postcondition,
            reason: obs.reason || null,
            summary: `${step.title}: ${obs.status || obs.category}`,
            argsSummary: safeArgsSummary,
            evidence: { jobId: obs.jobId || null, status: obs.status || null },
            retrySafe: step.riskRank < 2
          });
        } catch {}
      }

      // Deterministic safety gates BEFORE consulting LLM:
      // 1. Uncertain or timed-out Rank 2/3 side effect -> immediate UNKNOWN (NEVER blind-retry!).
      if ((obs.category === 'UNCERTAIN' || obs.category === 'TIMEOUT') && step.riskRank >= 2) {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.UNKNOWN,
          activeStepId: step.stepId,
          ...(obs.jobId ? { linkedJobRef: obs.jobId } : {}),
          reason: obs.category === 'TIMEOUT' ? 'step_timeout_unverified' : 'uncertain_side_effect_requires_reconciliation'
        }, ownerCtx);
      }

      // 2. Headless / unavailable approval -> clean pre-execution BLOCKED (zero side effect, zero retry).
      if (obs.category === 'APPROVAL_UNAVAILABLE') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.BLOCKED,
          ...(obs.jobId ? { linkedJobRef: obs.jobId } : {}),
          pendingJobRequestHash: null,
          reason: obs.reason || 'owner_approval_unavailable'
        }, ownerCtx);
      }

      // 3. Policy or owner DENIED / BLOCKED -> never retry same action; finish BLOCKED.
      if (obs.category === 'DENIED' || obs.category === 'BLOCKED') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.BLOCKED,
          ...(obs.jobId ? { linkedJobRef: obs.jobId } : {}),
          pendingJobRequestHash: null,
          reason: obs.reason || 'authorization_denied'
        }, ownerCtx);
      }

      // 4. Clean success -> advance checkpoint & move to next step (no extra LLM call needed for linear success!).
      if (obs.category === 'SUCCEEDED') {
        verifiedStepCount += 1;
        taskEngine.recordCheckpoint(taskId, {
          stepIndex: currentStepIdx + 1,
          stepId: step.stepId,
          summary: `${step.tool}: ${obs.status}`,
          verifiedFacts: [`${step.stepId}:${step.tool}:${obs.status}`]
        }, ownerCtx);
        task = taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.RUNNING,
          ...(obs.jobId ? { linkedJobRef: obs.jobId } : {}),
          pendingJobRequestHash: null,
          reason: `step_succeeded:${step.stepId}`
        }, ownerCtx);
        currentStepIdx += 1;
        continue;
      }

      // 5. Clean Rank 1 failure / timeout -> bounded Decision turn (continue / replan / stop).
      task = taskEngine.transitionTask(taskId, {
        toStatus: TASK_STATES.RECOVERING,
        ...(obs.jobId ? { linkedJobRef: obs.jobId } : {}),
        pendingJobRequestHash: null,
        reason: obs.reason || 'step_failed'
      }, ownerCtx);

      decisionTurns += 1;
      if (decisionTurns > maxDecisionTurns) {
        return taskEngine.transitionTask(taskId, {
          toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
          reason: 'decision_iteration_limit_exceeded'
        }, ownerCtx);
      }

      const remainingSteps = Math.max(0, task.budgets.maxSteps - task.budgets.usedSteps);
      const decMessages = buildDecisionMessages({
        goal: task.goal,
        remainingSteps,
        completedSteps: observations.slice(0, -1),
        lastStep: step,
        lastObservation: compactObs,
        toolSummary
      });
      const decRes = await invokeValidatedProviderTurn({
        taskId,
        ownerCtx,
        phase: 'decision',
        messages: decMessages,
        expectedSchema: DECISION_SCHEMA,
        validator: txt => validateDecisionResponse(txt, { remainingSteps, allowedTools }),
        maxRepairs: MAX_PLAN_REPAIRS,
        runAbortController
      });

      if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
        return taskEngine.getTask(taskId, ownerCtx);
      }
      if (!decRes.ok) {
        const toStatus = decRes.kind === 'provider_blocked'
          ? TASK_STATES.BLOCKED
          : (verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED);
        return taskEngine.transitionTask(taskId, {
          toStatus,
          reason: `provider_${decRes.errorCode}`,
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
      }

      const decision = decRes.value.decision;
      if (decision.action === 'replan') {
        replanCount += 1;
        if (replanCount > MAX_REPLANS) {
          return taskEngine.transitionTask(taskId, {
            toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
            reason: 'replan_limit_exceeded',
            providerTraceEntry: decRes.traceEntry
          }, ownerCtx);
        }
        planSteps = [...decision.revisedSteps];
        currentStepIdx = 0;
        task = taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.RUNNING,
          plan: planSteps,
          reason: 'replanned',
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
        continue;
      }
      if (decision.action === 'ask_input') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.WAITING_INPUT,
          pendingQuestion: decision.question,
          reason: decision.reason,
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
      }
      if (decision.action === 'stop_blocked') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.BLOCKED,
          reason: decision.reason,
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
      }
      if (decision.action === 'stop_partial') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.PARTIAL,
          reason: decision.reason,
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
      }
      if (decision.action === 'fail') {
        return taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.FAILED,
          reason: decision.reason,
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
      }
      if (decision.action === 'verify') {
        task = taskEngine.transitionTask(taskId, {
          toStatus: TASK_STATES.RUNNING,
          reason: 'decision_verify',
          providerTraceEntry: decRes.traceEntry
        }, ownerCtx);
        break;
      }
      // action === 'continue': advance to next step
      task = taskEngine.transitionTask(taskId, {
        toStatus: TASK_STATES.RUNNING,
        reason: decision.reason,
        providerTraceEntry: decRes.traceEntry
      }, ownerCtx);
      currentStepIdx += 1;
    }

    // Phase E: Mandatory Final Verification before COMPLETED
    if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
      return taskEngine.getTask(taskId, ownerCtx);
    }

    task = taskEngine.transitionTask(taskId, {
      toStatus: TASK_STATES.VERIFYING,
      reason: 'final_verification_started'
    }, ownerCtx);

    const verifyMessages = buildVerifierMessages({
      goal: task.goal,
      completionCriteria: completionCriteria.length > 0 ? completionCriteria : [task.goal],
      observations
    });
    const verRes = await invokeValidatedProviderTurn({
      taskId,
      ownerCtx,
      phase: 'verifying',
      messages: verifyMessages,
      expectedSchema: VERIFY_SCHEMA,
      validator: txt => validateVerifyResponse(txt),
      maxRepairs: MAX_PLAN_REPAIRS,
      runAbortController
    });

    if (runAbortController.signal.aborted || isCancelledOrTerminal(taskId, ownerCtx)) {
      return taskEngine.getTask(taskId, ownerCtx);
    }
    if (!verRes.ok) {
      return taskEngine.transitionTask(taskId, {
        toStatus: verifiedStepCount > 0 ? TASK_STATES.PARTIAL : TASK_STATES.FAILED,
        verification: { status: 'unverified', evidence: observations.map(o => `${o.stepId}:${o.status}`) },
        reason: `verification_${verRes.errorCode}`,
        providerTraceEntry: verRes.traceEntry
      }, ownerCtx);
    }

    const ver = verRes.value.verification;
    // Code-level truthfulness guard: NEVER allow COMPLETED without at least one observed succeeded step.
    if (ver.verdict === 'verified' && verifiedStepCount > 0) {
      return taskEngine.transitionTask(taskId, {
        toStatus: TASK_STATES.COMPLETED,
        verification: { status: 'verified', summary: ver.summary, evidence: ver.evidence },
        reason: 'verified_complete',
        providerTraceEntry: verRes.traceEntry
      }, ownerCtx);
    }
    if (ver.verdict === 'failed') {
      return taskEngine.transitionTask(taskId, {
        toStatus: TASK_STATES.FAILED,
        verification: { status: 'failed', summary: ver.summary, evidence: ver.evidence, missingEvidence: ver.missingEvidence },
        reason: 'verification_failed',
        providerTraceEntry: verRes.traceEntry
      }, ownerCtx);
    }
    return taskEngine.transitionTask(taskId, {
      toStatus: TASK_STATES.PARTIAL,
      verification: { status: ver.verdict === 'verified' ? 'unverified' : ver.verdict, summary: ver.summary, evidence: ver.evidence, missingEvidence: ver.missingEvidence },
      reason: ver.verdict === 'verified' ? 'insufficient_observed_evidence' : `verification_${ver.verdict}`,
      providerTraceEntry: verRes.traceEntry
    }, ownerCtx);
  }

  function enqueue(taskId, trustedOwnerContext) {
    if (shuttingDown) {
      throw new Error('agent_loop_shutting_down');
    }
    if (activeRuns.has(taskId)) {
      return activeRuns.get(taskId).promise;
    }
    const runId = `run_${crypto.randomBytes(6).toString('hex')}`;
    const abortController = new AbortController();
    const promise = (async () => {
      try {
        return await runTask(taskId, trustedOwnerContext, abortController);
      } catch (err) {
        if (auditLogger && typeof auditLogger.recordAuthzDecision === 'function') {
          try {
            auditLogger.recordAuthzDecision({
              clientId: trustedOwnerContext?.ownerClientId || 'unknown',
              clientGeneration: 1,
              transport: 'agent-loop',
              sessionId: taskId,
              tool: 'agent_loop_run',
              capability: 'agent.task',
              riskRank: 1,
              autonomyMode: null,
              decision: 'ERROR',
              approvalMode: 'AGENT_LOOP',
              reason: String(err?.message || 'agent_loop_error').slice(0, 120)
            });
          } catch {}
        }
        return null;
      } finally {
        const cur = activeRuns.get(taskId);
        if (cur && cur.runId === runId) {
          activeRuns.delete(taskId);
        }
      }
    })();

    activeRuns.set(taskId, { runId, abortController, promise });
    return promise;
  }

  function shutdown() {
    shuttingDown = true;
    for (const entry of activeRuns.values()) {
      try { entry.abortController.abort(); } catch {}
    }
    activeRuns.clear();
  }

  return Object.freeze({
    enqueue,
    isRunning: taskId => activeRuns.has(taskId),
    isAccepting: () => !shuttingDown,
    getActiveRunCount: () => activeRuns.size,
    shutdown
  });
}

module.exports = {
  MAX_PLAN_REPAIRS,
  MAX_REPLANS,
  parseToolReply,
  createAgentLoop
};
