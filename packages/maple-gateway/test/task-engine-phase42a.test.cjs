'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../src/file-lock.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { TASK_STATES, createTaskEngine } = require('../src/task-engine.cjs');
const { createHubTokenStore, verifyOwnerOnlyAcl } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createTestCredentialResolver } = require('./remote-oauth-credential-fixture.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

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

test('Phase 4.2A: task creation, owner isolation, idempotency, ACLs, atomic recovery, trailing JSONL repair, and lock ordering', async () => {
  const dir = makeSafeDir('p42a-store');
  try {
    let clock = 1_700_000_000_000;
    const store = createTaskStore({ coordinationDir: dir, now: () => clock });
    const engine = createTaskEngine({ taskStore: store, now: () => clock });

    const ownerA = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
    const ownerB = { ownerClientId: 'mcp:chatgpt:1', source: 'mcp_delegation', requesterClientId: 'chatgpt', requesterGeneration: 1 };

    // Validation
    assert.throws(() => engine.createTask({ goal: '   ' }, ownerA), /invalid_task_goal/);
    assert.throws(() => engine.createTask({ goal: 'ok', requestKey: 'bad key!' }, ownerA), /invalid_request_key/);
    assert.throws(() => engine.createTask({ goal: 'ok' }, {}), /authenticated_owner_context_required/);

    // Secret redaction in goal/events
    const secret = 'sk-or-fake-secret-must-redact-123456';
    const createdA = engine.createTask({ goal: `Check repo with ${secret}`, requestKey: 'req-1' }, ownerA);
    assert.equal(createdA.created, true);
    assert.equal(createdA.task.status, TASK_STATES.CREATED);
    assert.equal(createdA.task.budgets.paidBudgetUsd, 0);
    assert.equal(createdA.task.goal.includes(secret), false, 'secret must be redacted from task record');

    // Owner-only NTFS ACLs on persisted task + events files
    assert.equal(verifyOwnerOnlyAcl(store.taskFilePath(createdA.task.taskId)).ok, true);
    assert.equal(verifyOwnerOnlyAcl(store.eventsFilePath(createdA.task.taskId)).ok, true);

    // Idempotent duplicate: same owner + same key + same spec -> returns existing task
    const replayA = engine.createTask({ goal: `Check repo with ${secret}`, requestKey: 'req-1' }, ownerA);
    assert.equal(replayA.created, false);
    assert.equal(replayA.task.taskId, createdA.task.taskId);

    // Idempotency conflict: same owner + same key + different spec -> throws
    assert.throws(
      () => engine.createTask({ goal: 'Different goal', requestKey: 'req-1' }, ownerA),
      /idempotency_conflict/
    );

    // Different owner + same requestKey -> independent task
    const createdB = engine.createTask({ goal: 'ChatGPT task', requestKey: 'req-1' }, ownerB);
    assert.equal(createdB.created, true);
    assert.notEqual(createdB.task.taskId, createdA.task.taskId);

    // Cross-owner isolation
    assert.throws(() => engine.getTask(createdA.task.taskId, ownerB), /task_access_denied/);
    assert.throws(() => engine.getEvents(createdA.task.taskId, ownerB), /task_access_denied/);
    await assert.rejects(() => engine.cancelTask(createdA.task.taskId, {}, ownerB), /task_access_denied/);
    assert.equal(engine.listTasks(ownerB).total, 1);

    // Partial trailing JSONL recovery: append truncated line, then mutate -> repairs cleanly & keeps seq monotonic
    const evPath = store.eventsFilePath(createdA.task.taskId);
    fs.appendFileSync(evPath, '{"schema":"maple.task-event/1","seq":2,"trun', 'utf8');
    const tRun = engine.transitionTask(createdA.task.taskId, { toStatus: TASK_STATES.RUNNING }, ownerA);
    assert.equal(tRun.lastEventSeq, 2);
    const evList = engine.getEvents(createdA.task.taskId, ownerA, { afterSeq: 0 });
    assert.equal(evList.events.length, 2);
    assert.equal(evList.events[0].seq, 1);
    assert.equal(evList.events[1].seq, 2);

    // Atomic write failure recovery preserves previous valid task file
    const beforeFault = fs.readFileSync(store.taskFilePath(createdA.task.taskId), 'utf8');
    const faultyStore = createTaskStore({
      coordinationDir: dir,
      injectRename: () => { throw new Error('injected_rename_fail'); }
    });
    const faultyEngine = createTaskEngine({ taskStore: faultyStore });
    assert.throws(
      () => faultyEngine.transitionTask(createdA.task.taskId, { toStatus: TASK_STATES.PAUSED }, ownerA),
      /injected_rename_fail/
    );
    assert.equal(fs.readFileSync(store.taskFilePath(createdA.task.taskId), 'utf8'), beforeFault);

    // Lock ordering: TASK_STORE (6) > PROVIDER_STORE (5) > POLICY_STORE (4)
    assert.equal(LOCK_RANK.TASK_STORE > LOCK_RANK.PROVIDER_STORE, true);
    assert.throws(() => {
      store.withTaskLock(() => {
        withFileLock({ lockPath: path.join(dir, 'ai-providers.json.lock'), rank: LOCK_RANK.PROVIDER_STORE }, () => {});
      });
    }, /lock_order_violation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2A: lifecycle transitions, terminal immutability, checkpoint/budget/cancel races, and restart recovery', async () => {
  const dir = makeSafeDir('p42a-life');
  try {
    let clock = 1_700_000_000_000;
    const store = createTaskStore({ coordinationDir: dir, now: () => clock });
    const engine = createTaskEngine({ taskStore: store, now: () => clock });
    const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

    // 1. Valid & invalid transitions + step budget + cancellation hook + late completion immutability
    const t1 = engine.createTask({ goal: 'Bounded task', budgets: { maxSteps: 1 } }, owner).task;
    assert.throws(() => engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.COMPLETED }, owner), /invalid_state_transition/);

    engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 's1' }, owner);
    engine.recordCheckpoint(t1.taskId, { stepIndex: 1, stepId: 's1', summary: 'step 1 ok', verifiedFacts: ['file_read'] }, owner);
    engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    // Second step exceeds maxSteps=1
    assert.throws(() => engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 's2' }, owner), /step_budget_exceeded/);

    let cancelHookFired = false;
    engine.registerCancelHook(t1.taskId, async () => {
      cancelHookFired = true;
      return { stopped: true };
    });
    const cancelled = await engine.cancelTask(t1.taskId, { reason: 'user_clicked_stop' }, owner);
    assert.equal(cancelled.status, TASK_STATES.CANCELLED);
    assert.equal(cancelHookFired, true);
    // Late completion cannot overwrite terminal CANCELLED state
    assert.throws(() => engine.transitionTask(t1.taskId, { toStatus: TASK_STATES.COMPLETED }, owner), /terminal_state_immutable/);
    assert.throws(() => engine.recordCheckpoint(t1.taskId, { stepIndex: 2 }, owner), /terminal_state_immutable/);

    // 2. Restart recovery scenarios
    // (a) EXECUTING_STEP -> UNKNOWN (preserving interrupted step ID)
    const tExec = engine.createTask({ goal: 'Crash mid-step' }, owner).task;
    engine.transitionTask(tExec.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tExec.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_write_42' }, owner);

    // (b) Between-step RUNNING -> PAUSED (preserving checkpoint)
    const tRun = engine.createTask({ goal: 'Crash between steps' }, owner).task;
    engine.transitionTask(tRun.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.recordCheckpoint(tRun.taskId, { stepIndex: 2, summary: 'ready for step 3' }, owner);

    // (c) WAITING_INPUT preserved
    const tInput = engine.createTask({ goal: 'Wait input' }, owner).task;
    engine.transitionTask(tInput.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tInput.taskId, { toStatus: TASK_STATES.WAITING_INPUT, pendingQuestion: 'Which branch?' }, owner);

    // (d) WAITING_APPROVAL: one unexpired (preserved), one expired (BLOCKED)
    const tApprValid = engine.createTask({ goal: 'Wait approval valid' }, owner).task;
    engine.transitionTask(tApprValid.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tApprValid.taskId, { toStatus: TASK_STATES.WAITING_APPROVAL, pendingApprovalId: 'apr_1', pendingApprovalExpiresAt: clock + 60_000 }, owner);

    const tApprExp = engine.createTask({ goal: 'Wait approval expired' }, owner).task;
    engine.transitionTask(tApprExp.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tApprExp.taskId, { toStatus: TASK_STATES.WAITING_APPROVAL, pendingApprovalId: 'apr_2', pendingApprovalExpiresAt: clock + 1_000 }, owner);

    // (e) Corrupted task record on disk -> reported explicitly, never deleted
    const corruptPath = path.join(store.tasksDir, 'tsk_deadbeefdeadbeef1234.json');
    fs.writeFileSync(corruptPath, '{broken json', 'utf8');

    // Simulate gateway restart 5 seconds later
    clock += 5_000;
    const restartedStore = createTaskStore({ coordinationDir: dir, now: () => clock });
    const restartedEngine = createTaskEngine({ taskStore: restartedStore, now: () => clock });
    const rec = restartedEngine.recoverOnStartup();

    assert.equal(rec.corruptedCount, 1);
    assert.equal(fs.existsSync(corruptPath), true, 'corrupted task file must never be silently deleted');

    const afterExec = restartedEngine.getTask(tExec.taskId, owner);
    assert.equal(afterExec.status, TASK_STATES.UNKNOWN);
    assert.equal(afterExec.lastReason, 'step_dispatch_interrupted');
    assert.equal(afterExec.activeStepId, 'step_write_42');
    // UNKNOWN must NOT be directly resumable
    assert.throws(() => restartedEngine.resumeTask(tExec.taskId, owner), /unknown_task_requires_explicit_recovery/);

    const afterRun = restartedEngine.getTask(tRun.taskId, owner);
    assert.equal(afterRun.status, TASK_STATES.PAUSED);
    assert.equal(afterRun.checkpoint.stepIndex, 2);
    // PAUSED IS resumable -> RUNNING
    assert.equal(restartedEngine.resumeTask(tRun.taskId, owner).status, TASK_STATES.RUNNING);

    const afterInput = restartedEngine.getTask(tInput.taskId, owner);
    assert.equal(afterInput.status, TASK_STATES.WAITING_INPUT);
    assert.equal(afterInput.pendingQuestion, 'Which branch?');
    assert.equal(restartedEngine.submitInput(tInput.taskId, { input: 'feat/main' }, owner).status, TASK_STATES.RUNNING);

    assert.equal(restartedEngine.getTask(tApprValid.taskId, owner).status, TASK_STATES.WAITING_APPROVAL);
    const afterExp = restartedEngine.getTask(tApprExp.taskId, owner);
    assert.equal(afterExp.status, TASK_STATES.BLOCKED);
    assert.equal(afterExp.lastReason, 'approval_expired_on_restart');

    // Terminal task remained unchanged
    assert.equal(restartedEngine.getTask(t1.taskId, owner).status, TASK_STATES.CANCELLED);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2A Control API & SSE: auth/CSRF, concurrent idempotency, cross-owner denial, SSE cursor/limits/logout cleanup, and remote-oauth 404', async () => {
  const dir = makeSafeDir('p42a-api');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let controlApi;
  let remoteGw;
  let taskEngine;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json') });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives });
    const taskStore = createTaskStore({ coordinationDir: coordDir });
    taskEngine = createTaskEngine({ taskStore, auditLogger });
    const agentLoopStub = { enqueue: null };
    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const resolveMapleCredential = createTestCredentialResolver({ tokenStore, clientId: 'gemini-web', token: gemini.token });

    controlApi = createControlApiServer({
      policyStore, grantStore, tokenStore, authzEngine, auditLogger, oauthStore, taskEngine, agentLoop: agentLoopStub,
      maxSseClients: 2,
      host: '127.0.0.1', port: 0
    });
    const addr = await controlApi.listen();

    // Unauthenticated rejected
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/tasks' })).statusCode, 401);
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/events' })).statusCode, 401);

    // Login
    const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    const sid = extractCookie(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf = JSON.parse(login.body).csrfToken;
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': csrf };

    // Missing CSRF rejected
    assert.equal((await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/tasks',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${sid}` },
      body: { goal: 'no csrf' }
    })).statusCode, 403);

    // Missing dispatcher must fail honestly without persisting a task.
    const unavailable = await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/tasks', headers: authHeaders,
      body: { goal: 'This must not be accepted without a dispatcher' }
    });
    assert.equal(unavailable.statusCode, 503);
    assert.equal(JSON.parse(unavailable.body).error, 'dispatcher_unavailable');
    assert.equal(taskEngine.listTasks({ ownerClientId: 'owner-control-center', source: 'control_center_chat' }).total, 0);
    let enqueueCalls = 0;
    agentLoopStub.enqueue = () => { enqueueCalls += 1; return Promise.resolve(); };
    // Concurrent duplicate idempotent submissions -> strictly one task created!
    const [c1, c2] = await Promise.all([
      httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/tasks', headers: authHeaders, body: { goal: 'Concurrent goal', requestKey: 'idem-concurrent-1' } }),
      httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/tasks', headers: authHeaders, body: { goal: 'Concurrent goal', requestKey: 'idem-concurrent-1' } })
    ]);
    const j1 = JSON.parse(c1.body);
    const j2 = JSON.parse(c2.body);
    assert.equal(j1.task.taskId, j2.task.taskId);
    assert.equal([c1.statusCode, c2.statusCode].sort().join(','), '200,201');
    assert.equal(enqueueCalls, 1, 'only the newly created idempotent task is enqueued');
    const taskId = j1.task.taskId;

    // Cross-owner task created by chatgpt -> owner-control-center cannot read/cancel/events
    const chatgptTask = taskEngine.createTask({ goal: 'ChatGPT private task' }, { ownerClientId: 'mcp:chatgpt:1', source: 'mcp_delegation', requesterClientId: 'chatgpt', requesterGeneration: 1 }).task;
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: `/api/v1/tasks/${chatgptTask.taskId}`, headers: authHeaders })).statusCode, 403);
    assert.equal((await httpReq(addr.port, { method: 'GET', urlPath: `/api/v1/tasks/${chatgptTask.taskId}/events`, headers: authHeaders })).statusCode, 403);
    assert.equal((await httpReq(addr.port, { method: 'POST', urlPath: `/api/v1/tasks/${chatgptTask.taskId}/cancel`, headers: authHeaders, body: {} })).statusCode, 403);

    // Advance task to WAITING_INPUT -> test SSE cursor replay + live event delivery + connection limit + logout disconnect
    taskEngine.transitionTask(taskId, { toStatus: TASK_STATES.RUNNING }, { ownerClientId: 'owner-control-center', source: 'control_center_chat' });
    taskEngine.transitionTask(taskId, { toStatus: TASK_STATES.WAITING_INPUT, pendingQuestion: 'Proceed?' }, { ownerClientId: 'owner-control-center', source: 'control_center_chat' });

    const openSse = (urlPath) => new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port: addr.port, path: urlPath, method: 'GET', headers: { Host: `127.0.0.1:${addr.port}`, Cookie: `${SESSION_COOKIE_NAME}=${sid}` } }, res => {
        let buf = '';
        let closed = false;
        const closedPromise = new Promise(r => {
          res.once('end', () => { closed = true; r(); });
          res.once('close', () => { closed = true; r(); });
        });
        res.on('data', c => { buf += c.toString('utf8'); });
        resolve({ statusCode: res.statusCode, getBuf: () => buf, isClosed: () => closed, closedPromise, abort: () => req.destroy() });
      });
      req.on('error', reject);
      req.end();
    });

    const sse1 = await openSse(`/api/v1/events?taskId=${taskId}&afterSeq=1`);
    assert.equal(sse1.statusCode, 200);
    const sse2 = await openSse(`/api/v1/events`);
    assert.equal(sse2.statusCode, 200);
    // 3rd SSE client exceeds maxSseClients=2 -> 429
    const sse3 = await httpReq(addr.port, { method: 'GET', urlPath: '/api/v1/events', headers: authHeaders });
    assert.equal(sse3.statusCode, 429);

    // Submit input via HTTP API -> live event streams to sse1
    const inputRes = await httpReq(addr.port, { method: 'POST', urlPath: `/api/v1/tasks/${taskId}/input`, headers: authHeaders, body: { input: 'Yes proceed' } });
    assert.equal(inputRes.statusCode, 200);
    assert.equal(JSON.parse(inputRes.body).task.status, TASK_STATES.RUNNING);

    await new Promise(r => setTimeout(r, 80));
    const sseData = sse1.getBuf();
    assert.ok(sseData.includes('id: 2'), 'SSE afterSeq=1 must replay seq 2');
    assert.ok(sseData.includes('Yes proceed'), 'SSE must deliver live owner input event');

    // Logout terminates active SSE streams immediately
    const logoutRes = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/logout', headers: authHeaders });
    assert.equal(logoutRes.statusCode, 200);
    await Promise.race([
      Promise.all([sse1.closedPromise, sse2.closedPromise]),
      new Promise((_, rej) => setTimeout(() => rej(new Error('sse_logout_close_timeout')), 3000))
    ]);

    // Remote OAuth gateway must NEVER expose /api/v1/tasks or /api/v1/events
    remoteGw = createRemoteOAuthGateway({
      publicUrl: 'https://maple-p42a-test.example.com',
      hubUrl: 'http://127.0.0.1:47821/mcp',
      mapleClientId: 'gemini-web',
      resolveMapleCredential,
      oauthStore, tokenStore, auditLogger,
      host: '127.0.0.1', port: 0,
      allowLoopbackHost: true,
      approveConsent: async () => ({ status: 'DENIED' })
    });
    const gwAddr = await remoteGw.listen();
    assert.equal((await httpReq(gwAddr.port, { method: 'GET', urlPath: '/api/v1/tasks' })).statusCode, 404);
    assert.equal((await httpReq(gwAddr.port, { method: 'GET', urlPath: '/api/v1/events' })).statusCode, 404);
  } finally {
    if (taskEngine) taskEngine.shutdown();
    if (remoteGw) await remoteGw.close();
    if (controlApi) await controlApi.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.2A Cancellation Hardening: authoritative termination verification, races, recovery, and event ordering', async () => {
  const dir = makeSafeDir('p42a-cancel');
  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  try {
    let clock = 1_700_100_000_000;
    const store = createTaskStore({ coordinationDir: dir, now: () => clock });
    const engine = createTaskEngine({ taskStore: store, now: () => clock, defaultCancelTimeoutMs: 500 });
    const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };

    // Scenario 1: Cancellation without active work -> direct CANCELLED
    const tIdle = engine.createTask({ goal: 'Idle task' }, owner).task;
    engine.transitionTask(tIdle.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    const idleCancelled = await engine.cancelTask(tIdle.taskId, { reason: 'idle_stop' }, owner);
    assert.equal(idleCancelled.status, TASK_STATES.CANCELLED);
    assert.equal(idleCancelled.lastReason, 'idle_stop');
    const idleEvents = engine.getEvents(tIdle.taskId, owner).events;
    assert.equal(idleEvents[idleEvents.length - 2].type, 'cancel_requested');
    assert.equal(idleEvents[idleEvents.length - 2].payload.hadActiveOperation, false);
    assert.equal(idleEvents[idleEvents.length - 1].type, 'cancelled');
    assert.equal(idleEvents[idleEvents.length - 1].payload.terminationVerified, true);

    // Scenario 2, 3, 8, 9, 12, 13: Active work -> CANCEL_REQUESTED first (on disk), duplicate joins,
    // verified TREE_STOP_VERIFIED -> CANCELLED, late completion & re-cancel rejected, monotonic events
    const tActive = engine.createTask({ goal: 'Active step task' }, owner).task;
    engine.transitionTask(tActive.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tActive.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_exec_1' }, owner);
    // Direct EXECUTING_STEP -> CANCELLED via transitionTask is forbidden
    assert.throws(
      () => engine.transitionTask(tActive.taskId, { toStatus: TASK_STATES.CANCELLED }, owner),
      /invalid_state_transition/
    );

    const hookGate = deferred();
    let hookInvocations = 0;
    engine.registerCancelHook(tActive.taskId, async () => {
      hookInvocations += 1;
      return hookGate.promise;
    });

    const pCancel1 = engine.cancelTask(tActive.taskId, { reason: 'user_stop' }, owner);
    // Immediately after initiating cancel, persisted state MUST be CANCEL_REQUESTED (never premature CANCELLED)
    const midState = store.getTask(tActive.taskId);
    assert.equal(midState.status, TASK_STATES.CANCEL_REQUESTED);
    assert.equal(midState.activeStepId, 'step_exec_1');
    assert.ok(midState.cancelRequestedAt > 0);
    // Cannot resume a task in CANCEL_REQUESTED
    assert.throws(() => engine.resumeTask(tActive.taskId, owner), /task_not_resumable_from_CANCEL_REQUESTED/);

    // Duplicate concurrent cancellation while CANCEL_REQUESTED joins in-flight cancel; hook runs once
    const pCancel2 = engine.cancelTask(tActive.taskId, { reason: 'duplicate_click' }, owner);
    await Promise.resolve();
    assert.equal(hookInvocations, 1);

    // Authoritative stop receipt resolves both callers to CANCELLED
    hookGate.resolve({ status: 'TREE_STOP_VERIFIED' });
    const [res1, res2] = await Promise.all([pCancel1, pCancel2]);
    assert.equal(res1.status, TASK_STATES.CANCELLED);
    assert.equal(res2.status, TASK_STATES.CANCELLED);
    assert.equal(res1.activeStepId, null);
    assert.equal(hookInvocations, 1);

    // Late completion & duplicate post-terminal cancel rejected
    assert.throws(() => engine.transitionTask(tActive.taskId, { toStatus: TASK_STATES.COMPLETED }, owner), /terminal_state_immutable/);
    await assert.rejects(() => engine.cancelTask(tActive.taskId, { reason: 'too_late' }, owner), /terminal_state_immutable/);

    // Event ordering and persisted lastEventSeq consistency
    const activeEvents = engine.getEvents(tActive.taskId, owner).events;
    const cancelReqIdx = activeEvents.findIndex(e => e.type === 'cancel_requested');
    const cancelledIdx = activeEvents.findIndex(e => e.type === 'cancelled');
    assert.ok(cancelReqIdx >= 0 && cancelledIdx > cancelReqIdx, 'cancel_requested must precede cancelled');
    for (let i = 1; i < activeEvents.length; i += 1) {
      assert.equal(activeEvents[i].seq, activeEvents[i - 1].seq + 1);
    }
    assert.equal(store.getTask(tActive.taskId).lastEventSeq, activeEvents[activeEvents.length - 1].seq);

    // Scenario 4: Cancellation hook failure (rejects) -> UNKNOWN (cancel_hook_failed)
    const tFail = engine.createTask({ goal: 'Hook failure task' }, owner).task;
    engine.transitionTask(tFail.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tFail.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_fail_hook' }, owner);
    engine.registerCancelHook(tFail.taskId, async () => { throw new Error('kill_ipc_broken'); });
    const failRes = await engine.cancelTask(tFail.taskId, { reason: 'stop_fail' }, owner);
    assert.equal(failRes.status, TASK_STATES.UNKNOWN);
    assert.equal(failRes.lastReason, 'cancel_hook_failed');
    assert.equal(failRes.activeStepId, 'step_fail_hook');
    const failEvents = engine.getEvents(tFail.taskId, owner).events;
    assert.equal(failEvents[failEvents.length - 2].type, 'cancel_requested');
    assert.equal(failEvents[failEvents.length - 1].type, 'recovery');
    assert.equal(failEvents[failEvents.length - 1].payload.to, TASK_STATES.UNKNOWN);

    // Scenario 5: Cancellation hook timeout -> UNKNOWN (cancel_hook_timeout)
    const tTimeout = engine.createTask({ goal: 'Hook timeout task' }, owner).task;
    engine.transitionTask(tTimeout.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tTimeout.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_hang' }, owner);
    const neverResolving = deferred();
    engine.registerCancelHook(tTimeout.taskId, () => neverResolving.promise);
    const timeoutRes = await engine.cancelTask(tTimeout.taskId, { reason: 'stop_hang', timeoutMs: 25 }, owner);
    assert.equal(timeoutRes.status, TASK_STATES.UNKNOWN);
    assert.equal(timeoutRes.lastReason, 'cancel_hook_timeout');
    assert.equal(timeoutRes.activeStepId, 'step_hang');

    // Scenario 6a: Process explicitly ignores cancellation ({ stopped: false }) -> UNKNOWN
    const tIgnored = engine.createTask({ goal: 'Ignored cancel task' }, owner).task;
    engine.transitionTask(tIgnored.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tIgnored.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_ignore' }, owner);
    engine.registerCancelHook(tIgnored.taskId, async () => ({ stopped: false }));
    const ignoredRes = await engine.cancelTask(tIgnored.taskId, { reason: 'stop_ignored' }, owner);
    assert.equal(ignoredRes.status, TASK_STATES.UNKNOWN);
    assert.equal(ignoredRes.lastReason, 'operation_ignored_cancellation');

    // Scenario 6b: Hook returns bare undefined without stop receipt -> UNKNOWN (cancel_termination_unverified)
    const tBare = engine.createTask({ goal: 'Unverified receipt task' }, owner).task;
    engine.transitionTask(tBare.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tBare.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_bare' }, owner);
    engine.registerCancelHook(tBare.taskId, async () => undefined);
    const bareRes = await engine.cancelTask(tBare.taskId, { reason: 'stop_bare' }, owner);
    assert.equal(bareRes.status, TASK_STATES.UNKNOWN);
    assert.equal(bareRes.lastReason, 'cancel_termination_unverified');

    // Scenario 6c: EXECUTING_STEP with NO registered cancel hook -> UNKNOWN (no_cancellation_hook_for_active_step)
    const tNoHook = engine.createTask({ goal: 'No hook task' }, owner).task;
    engine.transitionTask(tNoHook.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tNoHook.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_no_hook' }, owner);
    const noHookRes = await engine.cancelTask(tNoHook.taskId, { reason: 'stop_no_hook' }, owner);
    assert.equal(noHookRes.status, TASK_STATES.UNKNOWN);
    assert.equal(noHookRes.lastReason, 'no_cancellation_hook_for_active_step');

    // Scenario 7 & 12: Completion racing with cancellation -> preserves truthful COMPLETED outcome
    const tRace = engine.createTask({ goal: 'Race completion task' }, owner).task;
    engine.transitionTask(tRace.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tRace.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_race' }, owner);
    const raceGate = deferred();
    engine.registerCancelHook(tRace.taskId, () => raceGate.promise);

    const pRaceCancel = engine.cancelTask(tRace.taskId, { reason: 'race_cancel' }, owner);
    assert.equal(store.getTask(tRace.taskId).status, TASK_STATES.CANCEL_REQUESTED);
    // Operation finishes while cancellation is still awaiting stop receipt
    const completedFirst = engine.transitionTask(tRace.taskId, { toStatus: TASK_STATES.COMPLETED, reason: 'finished_before_kill' }, owner);
    assert.equal(completedFirst.status, TASK_STATES.COMPLETED);
    // Now cancel hook resolves  EPhase 3 MUST preserve COMPLETED and never overwrite with CANCELLED
    raceGate.resolve({ stopped: true });
    const raceCancelResult = await pRaceCancel;
    assert.equal(raceCancelResult.status, TASK_STATES.COMPLETED);
    assert.equal(store.getTask(tRace.taskId).status, TASK_STATES.COMPLETED);
    // Subsequent cancel on COMPLETED rejects with terminal_state_immutable
    await assert.rejects(() => engine.cancelTask(tRace.taskId, {}, owner), /terminal_state_immutable/);

    // Scenario 10 & 11: Restart recovery during pending CANCEL_REQUESTED
    // (a) Pending CANCEL_REQUESTED with activeStepId (unverifiable across restart) -> UNKNOWN
    const tRestartPending = engine.createTask({ goal: 'Restart during cancel' }, owner).task;
    engine.transitionTask(tRestartPending.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tRestartPending.taskId, { toStatus: TASK_STATES.EXECUTING_STEP, activeStepId: 'step_crash_cancel' }, owner);
    engine.transitionTask(tRestartPending.taskId, { toStatus: TASK_STATES.CANCEL_REQUESTED, reason: 'user_stop_before_crash' }, owner);

    // (b) Pending CANCEL_REQUESTED with linked job still RUNNING (unverifiable stop) -> UNKNOWN
    const tRestartRunningJob = engine.createTask({ goal: 'Restart running job', linkedJobRefs: ['job_still_running'] }, owner).task;
    engine.transitionTask(tRestartRunningJob.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tRestartRunningJob.taskId, { toStatus: TASK_STATES.CANCEL_REQUESTED, reason: 'stop_running_job' }, owner);

    // (c) Pending CANCEL_REQUESTED with linked job whose status inspection throws -> UNKNOWN
    const tRestartProbeErr = engine.createTask({ goal: 'Restart probe error', linkedJobRefs: ['job_probe_err'] }, owner).task;
    engine.transitionTask(tRestartProbeErr.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tRestartProbeErr.taskId, { toStatus: TASK_STATES.CANCEL_REQUESTED, reason: 'stop_probe_err' }, owner);

    // (d) Pending CANCEL_REQUESTED with linked job authoritatively verified stopped & no activeStepId -> CANCELLED
    const tRestartVerified = engine.createTask({ goal: 'Restart verified stopped', linkedJobRefs: ['job_verified_stopped'] }, owner).task;
    engine.transitionTask(tRestartVerified.taskId, { toStatus: TASK_STATES.RUNNING }, owner);
    engine.transitionTask(tRestartVerified.taskId, { toStatus: TASK_STATES.CANCEL_REQUESTED, reason: 'stop_verified_job' }, owner);

    clock += 5_000;
    const restartedStore = createTaskStore({ coordinationDir: dir, now: () => clock });
    const restartedEngine = createTaskEngine({
      taskStore: restartedStore,
      now: () => clock,
      inspectJobStatus: (jobRef) => {
        if (jobRef === 'job_verified_stopped') return { status: 'TREE_STOP_VERIFIED' };
        if (jobRef === 'job_still_running') return { status: 'RUNNING' };
        if (jobRef === 'job_probe_err') throw new Error('job_store_unreadable');
        return null;
      }
    });
    const rec = restartedEngine.recoverOnStartup();
    assert.ok(rec.reconciledCount >= 4);

    const afterPending = restartedEngine.getTask(tRestartPending.taskId, owner);
    assert.equal(afterPending.status, TASK_STATES.UNKNOWN);
    assert.equal(afterPending.lastReason, 'cancel_interrupted_on_restart');
    assert.equal(afterPending.activeStepId, 'step_crash_cancel');
    assert.throws(() => restartedEngine.resumeTask(tRestartPending.taskId, owner), /unknown_task_requires_explicit_recovery/);

    const afterRunningJob = restartedEngine.getTask(tRestartRunningJob.taskId, owner);
    assert.equal(afterRunningJob.status, TASK_STATES.UNKNOWN);
    assert.equal(afterRunningJob.lastReason, 'cancel_interrupted_on_restart');

    const afterProbeErr = restartedEngine.getTask(tRestartProbeErr.taskId, owner);
    assert.equal(afterProbeErr.status, TASK_STATES.UNKNOWN);
    assert.equal(afterProbeErr.lastReason, 'cancel_interrupted_on_restart');

    const afterVerified = restartedEngine.getTask(tRestartVerified.taskId, owner);
    assert.equal(afterVerified.status, TASK_STATES.CANCELLED);
    assert.equal(afterVerified.lastReason, 'cancel_verified_on_restart');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});
