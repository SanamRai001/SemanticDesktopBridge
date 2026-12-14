'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createTaskStore } = require('../src/task-store.cjs');
const { TASK_STATES, JOB_INSPECTION_STATES, getActiveExecutionMs, createTaskEngine } = require('../src/task-engine.cjs');
const { createProviderCredentialStore } = require('../src/provider-credential-store.cjs');
const { createProviderAdapterRegistry, PROVIDER_DEFINITIONS } = require('../src/ai-provider-contract.cjs');
const { createProviderRouter } = require('../src/provider-router.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createParallelJobScheduler } = require('../src/parallel-job-scheduler.cjs');
const { createDurableJobCommand } = require('../src/durable-job-command.cjs');
const { createJobDiscovery } = require('../src/durable-job-discovery.cjs');
const durableCommon = require('../src/durable-job-common.cjs');
const { validStart } = require('../src/long-task-command.cjs');
const volumePolicy = require('../src/volume-policy.cjs');
const {
  PLAN_SCHEMA,
  DECISION_SCHEMA,
  VERIFY_SCHEMA,
  MAX_RESPONSE_CHARS,
  extractStrictJson,
  validatePlanResponse,
  validateDecisionResponse,
  validateVerifyResponse,
  deriveStepJobRequestKey,
  hashJobRequestKey
} = require('../src/agent-protocol.cjs');
const { createAgentLoop } = require('../src/agent-loop.cjs');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeMockDpapi() {
  const key = crypto.randomBytes(32);
  return {
    kind: 'mock_dpapi',
    protect(buf) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
    },
    unprotect(buf) {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(buf.length - 16);
      const enc = buf.subarray(12, buf.length - 16);
      const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(enc), d.final()]);
    }
  };
}

function createMockLocalProviderStack(coordDir, responses, { clockRef, includePaidOpenRouter = false } = {}) {
  const providerStore = createProviderCredentialStore({
    storePath: path.join(coordDir, 'ai-providers.json'),
    masterKeyPath: path.join(coordDir, 'ai-providers.masterkey.dpapi'),
    coordinationDir: coordDir,
    dpapi: makeMockDpapi()
  });
  providerStore.addProvider({
    kind: 'ollama',
    name: 'Local Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    defaultModel: 'llama3.2',
    enabled: true,
    priority: 1
  });
  if (includePaidOpenRouter) {
    const orProv = providerStore.addProvider({
      kind: 'openrouter',
      name: 'OpenRouter Cloud',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'openai/gpt-4o-mini',
      enabled: true,
      priority: 10
    });
    providerStore.addCredential(orProv.provider.providerId, { apiKey: 'sk-or-v1-fake-test-key-0123456789abcdef', label: 'k1' });
  }

  let callIndex = 0;
  let paidCalls = 0;
  const registry = createProviderAdapterRegistry();
  registry.registerAdapter({
    kind: 'ollama',
    displayName: 'Ollama',
    deployment: 'local',
    requiresApiKey: false,
    capabilities: PROVIDER_DEFINITIONS.ollama.capabilities,
    validateEndpoint: () => ({ ok: true, normalizedUrl: 'http://127.0.0.1:11434' }),
    async listModels() { return { ok: true, models: [{ id: 'llama3.2', isFree: true }] }; },
    async testConnection() { return { ok: true, status: 'connected' }; },
    async completeTurn({ signal }) {
      const idx = callIndex++;
      const entry = typeof responses === 'function' ? responses(idx, { signal }) : responses[idx];
      if (typeof entry === 'function') return entry({ signal });
      return entry || { ok: false, errorCode: 'connection_refused', assistantText: '', toolCalls: [] };
    }
  });
  registry.registerAdapter({
    kind: 'openrouter',
    displayName: 'OpenRouter',
    deployment: 'cloud',
    requiresApiKey: true,
    capabilities: PROVIDER_DEFINITIONS.openrouter.capabilities,
    validateEndpoint: () => ({ ok: true, normalizedUrl: 'https://openrouter.ai/api/v1' }),
    async listModels() { return { ok: true, models: [] }; },
    async testConnection() { return { ok: true, status: 'connected' }; },
    async completeTurn() {
      paidCalls += 1;
      return { ok: true, assistantText: '{}', toolCalls: [], costUsd: 0.01 };
    }
  });

  const router = createProviderRouter({
    providerStore,
    adapterRegistry: registry,
    now: () => (clockRef ? clockRef.now : Date.now())
  });
  return { providerStore, router, getCallCount: () => callIndex, getPaidCalls: () => paidCalls };
}

test('Phase 4.2B-1 Protocol: strict JSON extraction, size/prototype/field/tool validation, and rejection of spoofed identity', () => {
  // Oversized rejected
  assert.equal(extractStrictJson('{' + 'a'.repeat(MAX_RESPONSE_CHARS + 10) + '}').error, 'response_size_exceeded');
  // Prose outside fence rejected
  assert.equal(extractStrictJson('Sure! ```json\n{"a":1}\n```').ok, false);
  // Multiple fences rejected
  assert.equal(extractStrictJson('```json\n{"a":1}\n```\n```json\n{"b":2}\n```').ok, false);
  // Prototype pollution rejected
  assert.equal(extractStrictJson('{"__proto__":{"polluted":true}}').error, 'forbidden_prototype_key');
  // Single fenced JSON accepted
  assert.equal(extractStrictJson('```json\n{"ok":true}\n```').ok, true);

  // Valid plan accepted
  const goodPlan = JSON.stringify({
    schema: PLAN_SCHEMA,
    intentSummary: 'Check Maple gateway status',
    needsInput: false,
    steps: [{
      stepId: 's1',
      title: 'Inspect status',
      tool: 'maple_status',
      args: {},
      expectedOutcome: 'Gateway returns AVAILABLE'
    }],
    completionCriteria: ['Gateway status observed']
  });
  const pOk = validatePlanResponse(goodPlan, { maxSteps: 10 });
  assert.equal(pOk.ok, true);
  assert.equal(pOk.plan.steps.length, 1);

  // Spoofed ownerClientId / unexpected field rejected
  const spoofPlan = JSON.stringify({
    schema: PLAN_SCHEMA,
    intentSummary: 'Spoof',
    ownerClientId: 'admin',
    steps: [{ stepId: 's1', title: 't', tool: 'maple_status', args: {}, expectedOutcome: 'ok' }],
    completionCriteria: ['ok']
  });
  assert.match(validatePlanResponse(spoofPlan).error, /unexpected_field:ownerClientId/);

  // Unregistered tool rejected
  const badToolPlan = JSON.stringify({
    schema: PLAN_SCHEMA,
    intentSummary: 'Run arbitrary shell',
    steps: [{ stepId: 's1', title: 't', tool: 'exec_shell_bypass', args: {}, expectedOutcome: 'ok' }],
    completionCriteria: ['ok']
  });
  assert.match(validatePlanResponse(badToolPlan).error, /unregistered_tool/);

  // Exceeding maxSteps rejected
  const tooMany = JSON.stringify({
    schema: PLAN_SCHEMA,
    intentSummary: 'Too many',
    steps: [
      { stepId: 's1', title: 't1', tool: 'maple_status', args: {}, expectedOutcome: 'ok' },
      { stepId: 's2', title: 't2', tool: 'maple_status', args: {}, expectedOutcome: 'ok' }
    ],
    completionCriteria: ['ok']
  });
  assert.match(validatePlanResponse(tooMany, { maxSteps: 1 }).error, /invalid_step_count/);

  // Decision & verify validation
  assert.equal(validateDecisionResponse(JSON.stringify({ schema: DECISION_SCHEMA, action: 'verify', reason: 'done' })).ok, true);
  assert.equal(validateVerifyResponse(JSON.stringify({ schema: VERIFY_SCHEMA, verdict: 'verified', summary: 'All good', evidence: ['s1:AVAILABLE'] })).ok, true);
});

test('Phase 4.2B-1 Runtime & Loop: happy-path verified completion, spoofed internal transport rejection, policy block, and headless approval', async () => {
  const dir = makeSafeDir('p42b-runtime');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(coordDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  let runtime;
  let providerStore;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });

    let approveCalls = 0;
    let bindAgentDispatcher = null;
    runtime = createGatewayRuntime({
      tokenStore,
      grantStore,
      policyStore,
      driveProbe: mockDrives,
      onInternalDispatcher: fn => { bindAgentDispatcher = fn; },
      approveDialog: async () => {
        approveCalls += 1;
        return { status: 'BLOCKED', reason: 'dialog_process_failed' };
      }
    });

    // Finding #1: public runtime MUST NOT expose dispatchAgentTool!
    assert.equal(runtime.dispatchAgentTool, undefined);
    assert.equal(typeof bindAgentDispatcher, 'function');

    // 1. Spoofed internal transport WITHOUT module-private Symbol MUST be rejected!
    const spoofReply = await runtime.handleMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'maple_status', arguments: {} } },
      { transport: 'control-center-agent', clientId: 'owner-control-center', sessionId: 'tsk_deadbeefdeadbeef1234', authenticated: true }
    );
    assert.equal(spoofReply.result.isError, true);
    const spoofBody = JSON.parse(spoofReply.result.content[0].text);
    assert.equal(spoofBody.status, 'BLOCKED');
    assert.equal(spoofBody.reason, 'invalid_internal_agent_capability');

    // 2. Happy path with 1 bounded plan repair -> executes real maple_status -> verifies -> COMPLETED
    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({ taskStore, auditLogger: runtime.auditLogger });
    const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
    const dispatchAgentTool = bindAgentDispatcher(taskEngine);

    // Finding #1: Fabricated taskId and mismatched owner MUST fail closed!
    assert.throws(
      () => dispatchAgentTool({ taskId: 'tsk_0000000000000000', ownerClientId: 'owner-control-center', method: 'tools/call', params: { name: 'maple_status', arguments: {} } }),
      /task_not_found/
    );
    const otherTask = taskEngine.createTask({ goal: 'ChatGPT private task' }, { ownerClientId: 'mcp:chatgpt:1', source: 'mcp_delegation', requesterClientId: 'chatgpt', requesterGeneration: 1 }).task;
    assert.throws(
      () => dispatchAgentTool({ taskId: otherTask.taskId, ownerClientId: 'owner-control-center', method: 'tools/call', params: { name: 'maple_status', arguments: {} } }),
      /task_access_denied/
    );

    const stack = createMockLocalProviderStack(coordDir, [
      // Attempt 0: malformed response -> triggers 1 bounded repair
      { ok: true, assistantText: 'not valid json at all', toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 } },
      // Attempt 1 (repair): valid plan
      {
        ok: true,
        assistantText: '```json\n' + JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'Check Maple gateway health',
          needsInput: false,
          steps: [{
            stepId: 's1',
            title: 'Check gateway status',
            tool: 'maple_status',
            args: {},
            expectedOutcome: 'Gateway reports AVAILABLE'
          }],
          completionCriteria: ['Gateway reports AVAILABLE']
        }) + '\n```',
        toolCalls: [],
        usage: { inputTokens: 20, outputTokens: 40 }
      },
      // Final verification turn
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: VERIFY_SCHEMA,
          verdict: 'verified',
          summary: 'maple_status returned AVAILABLE',
          evidence: ['s1:maple_status:AVAILABLE'],
          missingEvidence: []
        }),
        toolCalls: [],
        usage: { inputTokens: 30, outputTokens: 25 }
      }
    ]);
    providerStore = stack.providerStore;

    const loop = createAgentLoop({
      taskEngine,
      providerRouter: stack.router,
      dispatchAgentTool,
      inspectDurableJob: runtime.inspectDurableJob,
      findDurableJobByRequestHash: runtime.findDurableJobByRequestHash,
      auditLogger: runtime.auditLogger
    });
    const created = taskEngine.createTask({ goal: 'Verify Maple status' }, owner).task;
    const finished = await loop.enqueue(created.taskId, owner);
    assert.equal(finished.status, TASK_STATES.COMPLETED);
    assert.equal(finished.verification.status, 'verified');
    assert.equal(finished.checkpoint.stepIndex, 1);
    assert.ok(finished.providerTrace.length >= 2);
    assert.equal(loop.getActiveRunCount(), 0);

    const subDir = name => { const p = path.join(dir, name); fs.mkdirSync(p, { recursive: true }); return p; };
    // 3. Central policy denial blocks agent tool execution (zero bypass)
    policyStore.setFeatureState('filesystem', 'disabled');
    const stackPolicy = createMockLocalProviderStack(subDir('pol'), [
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'List repos',
          needsInput: false,
          steps: [{ stepId: 's1', title: 'List repos', tool: 'maple_dev_repos', args: {}, expectedOutcome: 'Repos listed' }],
          completionCriteria: ['Repos listed']
        }),
        toolCalls: []
      }
    ]);
    const loopPolicy = createAgentLoop({ taskEngine, providerRouter: stackPolicy.router, dispatchAgentTool });
    const tPol = taskEngine.createTask({ goal: 'List repos under disabled filesystem' }, owner).task;
    const polRes = await loopPolicy.enqueue(tPol.taskId, owner);
    assert.equal(polRes.status, TASK_STATES.BLOCKED);
    stackPolicy.providerStore.close();

    // 4. Headless approval unavailable -> clean BLOCKED, zero blind retry
    const stackHeadless = createMockLocalProviderStack(subDir('headless'), [
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'Run host command',
          needsInput: false,
          steps: [{
            stepId: 's1',
            title: 'Run host command',
            tool: 'maple_host_command',
            args: { action: 'run', command: 'whoami' },
            expectedOutcome: 'Command runs'
          }],
          completionCriteria: ['Command output observed']
        }),
        toolCalls: []
      }
    ]);
    const loopHeadless = createAgentLoop({ taskEngine, providerRouter: stackHeadless.router, dispatchAgentTool });
    const tHeadless = taskEngine.createTask({ goal: 'Run host command headless' }, owner).task;
    const headlessRes = await loopHeadless.enqueue(tHeadless.taskId, owner);
    assert.equal(headlessRes.status, TASK_STATES.BLOCKED);
    assert.equal(approveCalls, 1, 'headless approval failure must not blind-retry');
    stackHeadless.providerStore.close();
  } finally {
    if (providerStore) providerStore.close();
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2B-1 Crash-Safe Correlation, 5-State Cancellation Truth, and Active-Execution Duration Accounting', async () => {
  const dir = makeSafeDir('p42b-corr');
  const coordDir = path.join(dir, 'coord');
  const jobsRoot = path.join(dir, 'jobs');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(jobsRoot, { recursive: true });

  try {
    let clock = 1_700_200_000_000;
    const scheduler = createParallelJobScheduler({
      root: jobsRoot,
      common: durableCommon,
      createManager: createDurableJobCommand,
      createDiscovery: createJobDiscovery,
      validStart,
      approve: async () => ({ status: 'DENIED' })
    });

    // Helper to seed a valid durable job record in either global root or a parallel lane
    function seedJob({ laneResources = null, jobId, requestKey = null, status = 'RUNNING', cleanup = 'NOT_ATTESTED' }) {
      let targetRoot = jobsRoot;
      if (laneResources) {
        const laneId = crypto.createHash('sha256').update(JSON.stringify(laneResources)).digest('hex');
        targetRoot = path.join(jobsRoot, 'parallel-lanes-v1', laneId);
        fs.mkdirSync(targetRoot, { recursive: true });
        fs.writeFileSync(path.join(targetRoot, 'lane.json'), JSON.stringify({ schema: 'maple.parallel-lane/1', resources: laneResources }), 'utf8');
      }
      const jDir = path.join(targetRoot, jobId);
      fs.mkdirSync(jDir, { recursive: true });
      const rec = {
        schema: durableCommon.SCHEMA,
        jobId,
        created: clock,
        timeoutMs: 60_000,
        status,
        reason: null,
        exitCode: status === 'SUCCEEDED' ? 0 : null,
        endedAt: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'UNKNOWN'].includes(status) ? clock + 100 : 0,
        stdoutBytes: 0,
        stderrBytes: 0,
        stdoutStored: 0,
        stderrStored: 0,
        cleanup,
        logLimit: durableCommon.MAX_OUTPUT,
        specHash: 'a'.repeat(64),
        requestHash: requestKey ? hashJobRequestKey(requestKey) : null
      };
      durableCommon.writeAtomic(path.join(jDir, 'state.json'), rec);
      return rec;
    }

    const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
    const taskStore = createTaskStore({ coordinationDir: coordDir, now: () => clock });
    const engine = createTaskEngine({
      taskStore,
      inspectJobStatus: jobId => scheduler.inspectJob(jobId),
      findJobByRequestHash: reqHash => scheduler.findJobByRequestHash(reqHash),
      now: () => clock
    });

    // 1. Crash between durable-job creation (in a parallel lane!) and parent linkedJobRefs persistence
    const tCrash = engine.createTask({ goal: 'Crash mid durable job launch' }, owner).task;
    const reqKey = deriveStepJobRequestKey({ taskId: tCrash.taskId, stepId: 's_job', attempt: 1 });
    const reqHash = hashJobRequestKey(reqKey);
    const laneJobId = '1'.repeat(64);
    seedJob({
      laneResources: [`workspace:${'b'.repeat(64)}`],
      jobId: laneJobId,
      requestKey: reqKey,
      status: 'RUNNING'
    });
    engine.transitionTask(tCrash.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tCrash.taskId, {
      toStatus: TASK_STATES.EXECUTING_STEP,
      activeStepId: 's_job',
      pendingJobRequestHash: reqHash
    }, owner);

    // 2. Idle cancellation truth with linkedJobRefs (no active in-memory hook!)
    // (a) Missing/unavailable job -> UNKNOWN (never CANCELLED)
    const tMissing = engine.createTask({ goal: 'Missing job', linkedJobRefs: ['2'.repeat(64)] }, owner).task;
    engine.transitionTask(tMissing.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    const cMissing = await engine.cancelTask(tMissing.taskId, { reason: 'stop' }, owner);
    assert.equal(cMissing.status, TASK_STATES.UNKNOWN);
    assert.equal(cMissing.lastReason, 'linked_job_status_unavailable');

    // (b) Completed job (SUCCEEDED) but unreconciled -> UNKNOWN (never falsely CANCELLED!)
    const doneJobId = '3'.repeat(64);
    seedJob({ jobId: doneJobId, status: 'SUCCEEDED', cleanup: 'NOT_ATTESTED' });
    const tCompleted = engine.createTask({ goal: 'Completed unreconciled job', linkedJobRefs: [doneJobId] }, owner).task;
    engine.transitionTask(tCompleted.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    const cCompleted = await engine.cancelTask(tCompleted.taskId, { reason: 'stop' }, owner);
    assert.equal(cCompleted.status, TASK_STATES.UNKNOWN);
    assert.equal(cCompleted.lastReason, 'linked_job_completed_unreconciled');

    // (c) Verified stopped job -> CANCELLED
    const stoppedJobId = '4'.repeat(64);
    seedJob({ jobId: stoppedJobId, status: 'CANCELLED', cleanup: 'TREE_STOP_VERIFIED' });
    const tStopped = engine.createTask({ goal: 'Stopped job', linkedJobRefs: [stoppedJobId] }, owner).task;
    engine.transitionTask(tStopped.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    const cStopped = await engine.cancelTask(tStopped.taskId, { reason: 'stop' }, owner);
    assert.equal(cStopped.status, TASK_STATES.CANCELLED);

    // 3. Stranded CREATED task + Waiting/Paused/Downtime duration accounting
    const tStranded = engine.createTask({ goal: 'Stranded before enqueue' }, owner).task;

    const tTiming = engine.createTask({
      goal: 'Active duration accounting',
      budgets: { maxSteps: 5, maxStepDurationMs: 10_000, maxTotalDurationMs: 15_000 }
    }, owner).task;
    engine.transitionTask(tTiming.taskId, { toStatus: TASK_STATES.PLANNING }, owner);
    clock += 2_000; // 2s active
    engine.transitionTask(tTiming.taskId, { toStatus: TASK_STATES.WAITING_INPUT, pendingQuestion: 'Confirm?' }, owner);
    clock += 100_000; // 100s waiting for user input -> MUST NOT count!
    engine.submitInput(tTiming.taskId, { input: 'Confirmed' }, owner);
    clock += 3_000; // +3s active = 5s total active
    engine.transitionTask(tTiming.taskId, { toStatus: TASK_STATES.PAUSED }, owner);
    clock += 200_000; // 200s paused -> MUST NOT count!
    const tTimingNow = engine.getTask(tTiming.taskId, owner);
    assert.equal(getActiveExecutionMs(tTimingNow, clock), 5_000);

    // Simulate 10 minutes of gateway downtime before restart!
    clock += 600_000;
    const restartedStore = createTaskStore({ coordinationDir: coordDir, now: () => clock });
    const restartedEngine = createTaskEngine({
      taskStore: restartedStore,
      inspectJobStatus: jobId => scheduler.inspectJob(jobId),
      findJobByRequestHash: rHash => scheduler.findJobByRequestHash(rHash),
      now: () => clock
    });
    restartedEngine.recoverOnStartup();

    // Crash task discovered parallel-lane job via pendingJobRequestHash and linked it!
    const afterCrash = restartedEngine.getTask(tCrash.taskId, owner);
    assert.equal(afterCrash.status, TASK_STATES.UNKNOWN);
    assert.equal(afterCrash.linkedJobRefs.includes(laneJobId), true);
    assert.equal(afterCrash.pendingJobRequestHash, reqHash, 'pendingJobRequestHash preserved while unresolved');

    // Stranded CREATED task became PAUSED (resumable, never lost)
    const afterStranded = restartedEngine.getTask(tStranded.taskId, owner);
    assert.equal(afterStranded.status, TASK_STATES.PAUSED);
    assert.equal(afterStranded.lastReason, 'gateway_restarted_before_start');

    // Timing task did NOT charge 10 minutes of downtime!
    const afterTiming = restartedEngine.getTask(tTiming.taskId, owner);
    assert.equal(getActiveExecutionMs(afterTiming, clock), 5_000);
    await scheduler.shutdown();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2B-1 Cost Policy, Uncertain Side Effect (Zero Retry), Cycle Detection, Concurrency & Cancel Races', async () => {
  const dir = makeSafeDir('p42b-guards');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(coordDir, { recursive: true });
  const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

  const taskStore = createTaskStore({ coordinationDir: coordDir });
  const taskEngine = createTaskEngine({ taskStore });

  let toolDispatches = 0;
  let nextToolReply = () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'OK' }) }], isError: false } });
  const fakeRuntime = {
    async dispatchAgentTool({ method, params }) {
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'maple_status', description: 'Status' }, { name: 'maple_dev_replace_text', description: 'Edit' }] } };
      }
      toolDispatches += 1;
      return nextToolReply(params);
    }
  };

  const subDir = name => { const p = path.join(dir, name); fs.mkdirSync(p, { recursive: true }); return p; };
  try {
    // 1. Local provider fails while OpenRouter key exists with $0 default budget -> BLOCKED, 0 paid calls
    const stackCost = createMockLocalProviderStack(subDir('cost'), [
      { ok: false, errorCode: 'connection_refused', assistantText: '', toolCalls: [] }
    ], { includePaidOpenRouter: true });
    const loopCost = createAgentLoop({ taskEngine, providerRouter: stackCost.router, gatewayRuntime: fakeRuntime });
    const tCost = taskEngine.createTask({ goal: 'Test zero paid fallback' }, owner).task;
    const costRes = await loopCost.enqueue(tCost.taskId, owner);
    assert.equal(costRes.status, TASK_STATES.BLOCKED);
    assert.equal(stackCost.getPaidCalls(), 0);
    stackCost.providerStore.close();

    // 2. Uncertain Rank 2/3 side effect -> immediate UNKNOWN, strictly 1 dispatch (zero blind retry)
    toolDispatches = 0;
    nextToolReply = () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'disk_flush_uncertain' }) }], isError: true } });
    const stackUncertain = createMockLocalProviderStack(subDir('unc'), [
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'Edit file',
          needsInput: false,
          steps: [{
            stepId: 's_edit',
            title: 'Replace text',
            tool: 'maple_dev_replace_text',
            args: { repo: 'maple', path: 'README.md', oldText: 'a', newText: 'b' },
            expectedOutcome: 'File edited'
          }],
          completionCriteria: ['Edit verified']
        }),
        toolCalls: []
      }
    ]);
    const loopUncertain = createAgentLoop({ taskEngine, providerRouter: stackUncertain.router, gatewayRuntime: fakeRuntime });
    const tUnc = taskEngine.createTask({ goal: 'Edit README' }, owner).task;
    const uncRes = await loopUncertain.enqueue(tUnc.taskId, owner);
    assert.equal(uncRes.status, TASK_STATES.UNKNOWN);
    assert.equal(uncRes.lastReason, 'uncertain_side_effect_requires_reconciliation');
    assert.equal(uncRes.activeStepId, 's_edit');
    assert.equal(toolDispatches, 1);
    stackUncertain.providerStore.close();

    // 3. Repeated identical tool call -> loop_detected_repeated_action
    toolDispatches = 0;
    nextToolReply = () => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'OK' }) }], isError: false } });
    const stackLoop = createMockLocalProviderStack(subDir('cyc'), [
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'Repeat status',
          needsInput: false,
          steps: [
            { stepId: 's1', title: 'Status 1', tool: 'maple_status', args: {}, expectedOutcome: 'ok' },
            { stepId: 's2', title: 'Status 2', tool: 'maple_status', args: {}, expectedOutcome: 'ok' }
          ],
          completionCriteria: ['ok']
        }),
        toolCalls: []
      }
    ]);
    const loopCycle = createAgentLoop({ taskEngine, providerRouter: stackLoop.router, gatewayRuntime: fakeRuntime });
    const tCycle = taskEngine.createTask({ goal: 'Repeat same call' }, owner).task;
    const cycRes = await loopCycle.enqueue(tCycle.taskId, owner);
    assert.equal(cycRes.status, TASK_STATES.FAILED);
    assert.equal(cycRes.lastReason, 'loop_detected_repeated_action');
    assert.equal(toolDispatches, 1);
    stackLoop.providerStore.close();

    // 4. Concurrent enqueue deduplication + cancellation during deferred LLM turn
    const turnStarted = deferred();
    const turnGate = deferred();
    const stackRace = createMockLocalProviderStack(subDir('race'), [
      ({ signal }) => new Promise(resolve => {
        turnStarted.resolve();
        if (signal?.aborted) return resolve({ ok: false, errorCode: 'request_cancelled', assistantText: '', toolCalls: [] });
        signal?.addEventListener('abort', () => resolve({ ok: false, errorCode: 'request_cancelled', assistantText: '', toolCalls: [] }), { once: true });
        turnGate.promise.then(resolve);
      })
    ]);
    const loopRace = createAgentLoop({ taskEngine, providerRouter: stackRace.router, gatewayRuntime: fakeRuntime });
    const tRace = taskEngine.createTask({ goal: 'Concurrent enqueue and cancel' }, owner).task;
    const [p1, p2] = [loopRace.enqueue(tRace.taskId, owner), loopRace.enqueue(tRace.taskId, owner)];
    assert.equal(p1, p2, 'duplicate enqueue must return identical runner promise');
    assert.equal(loopRace.getActiveRunCount(), 1);
    // Wait deterministically until LLM turn is in flight, then cancel -> aborts signal & resolves to CANCELLED
    await turnStarted.promise;
    const cancelled = await taskEngine.cancelTask(tRace.taskId, { reason: 'user_cancelled_mid_plan' }, owner);
    await p1;
    assert.equal(cancelled.status, TASK_STATES.CANCELLED);
    assert.equal(stackRace.getCallCount(), 1);
    assert.equal(loopRace.getActiveRunCount(), 0);
    stackRace.providerStore.close();

    // 5. Cancellation winning before enqueue -> zero LLM calls, zero tool calls
    const stackPreCancel = createMockLocalProviderStack(subDir('pre'), []);
    const loopPreCancel = createAgentLoop({ taskEngine, providerRouter: stackPreCancel.router, gatewayRuntime: fakeRuntime });
    const tPre = taskEngine.createTask({ goal: 'Cancelled before enqueue' }, owner).task;
    await taskEngine.cancelTask(tPre.taskId, { reason: 'pre_cancel' }, owner);
    const preRes = await loopPreCancel.enqueue(tPre.taskId, owner);
    assert.equal(preRes.status, TASK_STATES.CANCELLED);
    assert.equal(stackPreCancel.getCallCount(), 0);
    stackPreCancel.providerStore.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2B Corrective Fixes: durable plan persistence on resume/input, immediate linkedJobRef, cancel-hook grace polling, and durableJobsRoot override', async () => {
  const dir = makeSafeDir('p42b-fixes');
  const coordDir = path.join(dir, 'coord');
  const customJobsDir = path.join(dir, 'custom-jobs');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(customJobsDir, { recursive: true });
  const subDir = name => { const p = path.join(dir, name); fs.mkdirSync(p, { recursive: true }); return p; };
  const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

  let runtime;
  try {
    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({ taskStore });

    // Finding #2a: WAITING_INPUT -> submitInput -> RUNNING -> planning MUST persist plan + providerTrace on disk!
    const fakeDispatchOk = async ({ method }) => {
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'maple_status', description: 'Status' }] } };
      }
      return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'AVAILABLE' }) }], isError: false } };
    };
    const stackInput = createMockLocalProviderStack(subDir('p-input'), [
      // Turn 0: ask owner for input
      { ok: true, assistantText: JSON.stringify({ schema: PLAN_SCHEMA, intentSummary: 'Need scope', needsInput: true, question: 'Which environment?', steps: [], completionCriteria: [] }), toolCalls: [] },
      // Turn 1 (after submitInput, status === RUNNING with plan: []): returns plan
      { ok: true, assistantText: JSON.stringify({ schema: PLAN_SCHEMA, intentSummary: 'Check status', needsInput: false, steps: [{ stepId: 's1', title: 'Status', tool: 'maple_status', args: {}, expectedOutcome: 'AVAILABLE' }], completionCriteria: ['AVAILABLE'] }), toolCalls: [] },
      // Turn 2: verify
      { ok: true, assistantText: JSON.stringify({ schema: VERIFY_SCHEMA, verdict: 'verified', summary: 'Verified', evidence: ['s1:AVAILABLE'] }), toolCalls: [] }
    ]);
    const loopInput = createAgentLoop({ taskEngine, providerRouter: stackInput.router, dispatchAgentTool: fakeDispatchOk });
    const tInput = taskEngine.createTask({ goal: 'Ask then plan' }, owner).task;
    const waiting = await loopInput.enqueue(tInput.taskId, owner);
    assert.equal(waiting.status, TASK_STATES.WAITING_INPUT);
    assert.equal(waiting.plan.length, 0);

    taskEngine.submitInput(tInput.taskId, { input: 'production-readonly' }, owner);
    const completedAfterInput = await loopInput.enqueue(tInput.taskId, owner);
    assert.equal(completedAfterInput.status, TASK_STATES.COMPLETED);
    // Persisted on disk!
    const persistedAfterInput = taskStore.getTask(tInput.taskId);
    assert.equal(persistedAfterInput.plan.length, 1);
    assert.equal(persistedAfterInput.plan[0].stepId, 's1');
    assert.ok(persistedAfterInput.providerTrace.length >= 3);
    stackInput.providerStore.close();

    // Finding #2b: CREATED -> PAUSED -> resumeTask -> RUNNING -> planning persists plan on disk
    const stackPause = createMockLocalProviderStack(subDir('p-pause'), [
      { ok: true, assistantText: JSON.stringify({ schema: PLAN_SCHEMA, intentSummary: 'Check status', needsInput: false, steps: [{ stepId: 's_res', title: 'Status', tool: 'maple_status', args: {}, expectedOutcome: 'AVAILABLE' }], completionCriteria: ['AVAILABLE'] }), toolCalls: [] },
      { ok: true, assistantText: JSON.stringify({ schema: VERIFY_SCHEMA, verdict: 'verified', summary: 'Verified', evidence: ['s_res:AVAILABLE'] }), toolCalls: [] }
    ]);
    const loopPause = createAgentLoop({ taskEngine, providerRouter: stackPause.router, dispatchAgentTool: fakeDispatchOk });
    const tPause = taskEngine.createTask({ goal: 'Paused before plan' }, owner).task;
    taskEngine.transitionTask(tPause.taskId, { toStatus: TASK_STATES.PAUSED, reason: 'gateway_restarted_before_start' }, owner);
    taskEngine.resumeTask(tPause.taskId, owner);
    const donePause = await loopPause.enqueue(tPause.taskId, owner);
    assert.equal(donePause.status, TASK_STATES.COMPLETED);
    assert.equal(taskStore.getTask(tPause.taskId).plan[0].stepId, 's_res');
    stackPause.providerStore.close();

    // Finding #3 & #5: Immediate linkedJobRef BEFORE polling finishes + cancel-hook polling window honoring timeoutMs
    const liveJobId = '9'.repeat(64);
    const pollGate = deferred();
    let jobPollCount = 0;
    let inspectCalls = 0;
    let linkSeenDuringPoll = false;
    const fakeJobDispatch = async ({ method, params }) => {
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'maple_host_job', description: 'Job' }] } };
      }
      if (params.arguments.action === 'start') {
        return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'RUNNING', jobId: liveJobId }) }], isError: false } };
      }
      if (params.arguments.action === 'status') {
        jobPollCount += 1;
        // On the VERY FIRST poll, linkedJobRef MUST already be persisted on disk!
        const liveTask = taskStore.getTask(tJob.taskId);
        if (liveTask.linkedJobRefs.includes(liveJobId)) {
          linkSeenDuringPoll = true;
        }
        pollGate.resolve();
        return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'RUNNING', jobId: liveJobId }) }], isError: false } };
      }
      return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'STOPPING', jobId: liveJobId }) }], isError: false } };
    };
    const stackJob = createMockLocalProviderStack(subDir('p-job'), [
      {
        ok: true,
        assistantText: JSON.stringify({
          schema: PLAN_SCHEMA,
          intentSummary: 'Run durable job',
          needsInput: false,
          steps: [{
            stepId: 's_job1',
            title: 'Start job',
            tool: 'maple_host_job',
            args: { action: 'start', program: 'C:\\Windows\\System32\\cmd.exe', args: ['/c', 'echo hi'], cwd: 'C:\\Windows', timeoutMs: 30000 },
            expectedOutcome: 'Job finishes'
          }],
          completionCriteria: ['Job finishes']
        }),
        toolCalls: []
      }
    ]);
    const loopJob = createAgentLoop({
      taskEngine,
      providerRouter: stackJob.router,
      dispatchAgentTool: fakeJobDispatch,
      inspectDurableJob: () => {
        inspectCalls += 1;
        // Confirm stopped on the 4th inspect call (proving polling continues across multiple intervals within timeoutMs)
        return inspectCalls >= 4
          ? { state: 'STOPPED_VERIFIED', stopped: true, rawStatus: 'CANCELLED', cleanup: 'TREE_STOP_VERIFIED' }
          : { state: 'RUNNING', stopped: false, rawStatus: 'STOPPING', cleanup: 'NOT_ATTESTED' };
      },
      jobPollIntervalMs: 15,
      cancelPollIntervalMs: 15
    });
    const tJob = taskEngine.createTask({ goal: 'Run and cancel durable job' }, owner).task;
    const pJob = loopJob.enqueue(tJob.taskId, owner);
    await pollGate.promise;
    assert.equal(linkSeenDuringPoll, true, 'linkedJobRef MUST be persisted on disk while job is still polling');
    assert.ok(taskStore.getTask(tJob.taskId).pendingJobRequestHash, 'pendingJobRequestHash must remain set until reconciled');
    const cancelledJobTask = await taskEngine.cancelTask(tJob.taskId, { reason: 'stop_durable_job', timeoutMs: 2000 }, owner);
    await pJob;
    assert.equal(cancelledJobTask.status, TASK_STATES.CANCELLED);
    assert.ok(inspectCalls >= 4);
    stackJob.providerStore.close();

    // Finding #6: createGatewayRuntime({ durableJobsRoot }) inspects custom root cleanly
    const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
    const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    const customJobId = '7'.repeat(64);
    const customJobDir = path.join(customJobsDir, customJobId);
    fs.mkdirSync(customJobDir, { recursive: true });
    durableCommon.writeAtomic(path.join(customJobDir, 'state.json'), {
      schema: durableCommon.SCHEMA,
      jobId: customJobId,
      created: Date.now(),
      timeoutMs: 30_000,
      status: 'CANCELLED',
      reason: null,
      exitCode: null,
      endedAt: Date.now(),
      stdoutBytes: 0,
      stderrBytes: 0,
      stdoutStored: 0,
      stderrStored: 0,
      cleanup: 'TREE_STOP_VERIFIED',
      logLimit: durableCommon.MAX_OUTPUT,
      specHash: 'a'.repeat(64),
      requestHash: null
    });
    runtime = createGatewayRuntime({
      tokenStore: createHubTokenStore({ storePath: path.join(subDir('rt'), 'hub-clients.json'), coordinationDir: subDir('rt') }),
      grantStore: createGrantStore({ storePath: path.join(subDir('rt'), 'grants.json'), coordinationDir: subDir('rt') }),
      policyStore: createPolicyStore({ storePath: path.join(subDir('rt'), 'policy-store.json'), coordinationDir: subDir('rt'), driveProbe: mockDrives }),
      driveProbe: mockDrives,
      durableJobsRoot: customJobsDir
    });
    const inspected = runtime.inspectDurableJob(customJobId);
    assert.equal(inspected.state, JOB_INSPECTION_STATES.STOPPED_VERIFIED);
    assert.equal(inspected.stopped, true);
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2B-2 End-to-End: Control API + Agent Loop + SSE + Input Resume + Idempotency + Owner Isolation', async () => {
  const dir = makeSafeDir('p42b2-e2e');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(coordDir, { recursive: true });
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null }) {
    return new Promise((resolve, reject) => {
      const payload = body !== null ? JSON.stringify(body) : null;
      const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers };
      if (payload !== null) {
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  function extractCookie(setCookie, name) {
    const arr = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
    for (const h of arr) {
      const m = h.match(new RegExp(`^${name}=([^;]+)`));
      if (m) return m[1];
    }
    return null;
  }

  let runtime;
  let controlApi;
  let agentLoop;
  let providerStore;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json') });

    let bindAgentDispatcher = null;
    runtime = createGatewayRuntime({
      tokenStore,
      grantStore,
      policyStore,
      driveProbe: mockDrives,
      durableJobsRoot: path.join(dir, 'jobs'),
      onInternalDispatcher: fn => { bindAgentDispatcher = fn; }
    });

    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({
      taskStore,
      auditLogger: runtime.auditLogger,
      inspectJobStatus: runtime.inspectDurableJob,
      findJobByRequestHash: runtime.findDurableJobByRequestHash
    });

    const stack = createMockLocalProviderStack(coordDir, [
      // Initial create -> ask for input
      { ok: true, assistantText: JSON.stringify({ schema: PLAN_SCHEMA, intentSummary: 'Clarify', needsInput: true, question: 'Proceed with status check?', steps: [], completionCriteria: [] }), toolCalls: [] },
      // After POST /input -> plan real maple_status
      { ok: true, assistantText: JSON.stringify({ schema: PLAN_SCHEMA, intentSummary: 'Check Maple status', needsInput: false, steps: [{ stepId: 's1', title: 'Check status', tool: 'maple_status', args: {}, expectedOutcome: 'Gateway AVAILABLE' }], completionCriteria: ['Gateway AVAILABLE'] }), toolCalls: [] },
      // Final verification
      { ok: true, assistantText: JSON.stringify({ schema: VERIFY_SCHEMA, verdict: 'verified', summary: 'Gateway AVAILABLE', evidence: ['s1:maple_status:AVAILABLE'] }), toolCalls: [] }
    ]);
    providerStore = stack.providerStore;

    agentLoop = createAgentLoop({
      taskEngine,
      providerRouter: stack.router,
      dispatchAgentTool: bindAgentDispatcher(taskEngine),
      inspectDurableJob: runtime.inspectDurableJob,
      findDurableJobByRequestHash: runtime.findDurableJobByRequestHash,
      auditLogger: runtime.auditLogger
    });

    controlApi = createControlApiServer({
      policyStore,
      grantStore,
      tokenStore,
      authzEngine: runtime.authzEngine,
      auditLogger: runtime.auditLogger,
      oauthStore,
      providerStore,
      taskEngine,
      agentLoop,
      host: '127.0.0.1',
      port: 0
    });
    const addr = await controlApi.listen();

    // Authenticate Control Center owner session
    const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    const sid = extractCookie(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf = JSON.parse(login.body).csrfToken;
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': csrf };

    // POST /api/v1/tasks returns 201 immediately while agentLoop plans asynchronously -> WAITING_INPUT
    const c1 = await httpReq(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/tasks',
      headers: authHeaders,
      body: { goal: 'Verify local Maple gateway health', requestKey: 'e2e-req-1' }
    });
    assert.equal(c1.statusCode, 201);
    const taskId = JSON.parse(c1.body).task.taskId;

    // Wait for WAITING_INPUT
    const waitForStatus = async (targetStatus) => {
      for (let i = 0; i < 60; i += 1) {
        const g = await httpReq(addr.port, { method: 'GET', urlPath: `/api/v1/tasks/${taskId}`, headers: authHeaders });
        const t = JSON.parse(g.body).task;
        if (t.status === targetStatus) return t;
        await new Promise(r => setTimeout(r, 40));
      }
      throw new Error(`timeout_waiting_for_${targetStatus}`);
    };
    const waitingTask = await waitForStatus(TASK_STATES.WAITING_INPUT);
    assert.equal(waitingTask.pendingQuestion, 'Proceed with status check?');

    // Duplicate POST with same requestKey returns 200 (created: false) and does NOT trigger another execution
    const cDup = await httpReq(addr.port, {
      method: 'POST',
      urlPath: '/api/v1/tasks',
      headers: authHeaders,
      body: { goal: 'Verify local Maple gateway health', requestKey: 'e2e-req-1' }
    });
    assert.equal(cDup.statusCode, 200);
    assert.equal(JSON.parse(cDup.body).created, false);

    // Submit owner input -> agentLoop resumes, persists plan, runs real maple_status, verifies -> COMPLETED!
    const inp = await httpReq(addr.port, {
      method: 'POST',
      urlPath: `/api/v1/tasks/${taskId}/input`,
      headers: authHeaders,
      body: { input: 'Yes, proceed' }
    });
    assert.equal(inp.statusCode, 200);

    const completedTask = await waitForStatus(TASK_STATES.COMPLETED);
    assert.equal(completedTask.verification.status, 'verified');
    assert.equal(completedTask.plan.length, 1);
    assert.equal(completedTask.checkpoint.stepIndex, 1);

    // Cross-owner task remains inaccessible (403)
    const foreign = taskEngine.createTask({ goal: 'Foreign client task' }, { ownerClientId: 'mcp:chatgpt:1', source: 'mcp_delegation', requesterClientId: 'chatgpt', requesterGeneration: 1 }).task;
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: `/api/v1/tasks/${foreign.taskId}`, headers: authHeaders })).statusCode, 403);
  } finally {
    if (agentLoop) agentLoop.shutdown();
    if (providerStore) providerStore.close();
    if (controlApi) await controlApi.close();
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
