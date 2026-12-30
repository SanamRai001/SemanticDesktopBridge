'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const volumePolicy = require('../src/volume-policy.cjs');

const { normalizeToolCall, getHttpToolExposure } = require('../src/authz-catalog.cjs');
const { classifyHttpTier, createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { createTaskEngine } = require('../src/task-engine.cjs');
const {
  DECISION_SCHEMA,
  DECISION_OUTCOMES,
  canonicalActionFromClassification,
  createAuthorizationDecision,
  fromLegacyAuthorizationResult
} = require('../src/authorization-contract.cjs');

test('catalog classifications expose stable canonical action and capability metadata', () => {
  const canonical = normalizeToolCall('maple_dev_replace_text', {
    repo: 'demo',
    path: 'src/index.cjs',
    oldText: 'before',
    newText: 'after'
  });
  const alias = normalizeToolCall('maple_project_replace_text', {
    repo: 'demo',
    path: 'src/index.cjs',
    oldText: 'before',
    newText: 'after'
  });

  assert.equal(canonical.ok, true);
  assert.equal(alias.ok, true);
  assert.equal(canonical.actionId, 'maple.action.maple_dev_replace_text.source.edit.replace');
  assert.equal(alias.actionId, canonical.actionId);
  assert.equal(canonical.risk, 'controlled');
  assert.deepEqual(canonical.grantPolicy, { mode: 'reusable' });
  assert.deepEqual(canonical.targetPolicy, { kind: 'repository', resolution: 'required' });

  const action = canonicalActionFromClassification(canonical);
  assert.equal(action.actionId, canonical.actionId);
  assert.equal(action.capability, 'source.edit');
  assert.equal(action.consentPolicy.owner, 'central');
});

test('catalog metadata keeps critical operations non-reusable and exact-approval only', () => {
  const classification = normalizeToolCall('maple_dev_check', {
    repo: 'demo',
    operation: 'npm_script',
    script: 'custom-unallowlisted'
  });

  assert.equal(classification.ok, true);
  assert.equal(classification.risk, 'critical');
  assert.deepEqual(classification.grantPolicy, { mode: 'none' });
  assert.equal(classification.consentPolicy.mode, 'exact_approval');
  assert.equal(classification.reusableGrantAllowed, false);
  assert.equal(classification.targetPolicy.resolution, 'required');
});

test('resource-owned runtime and media actions declare handler-owned consent without changing central actions', () => {
  const mediaActions = [
    ['maple_media_review_catalog', { projectId: 'review-12345678-1234-4234-8234-123456789abc' }],
    ['maple_media_review_frames', { projectId: 'review-12345678-1234-4234-8234-123456789abc', frames: [{ clipId: 'clip_001', frameIndex: 1, sha256: 'a'.repeat(64) }] }],
    ['maple_media_audio_context', { projectId: 'review-12345678-1234-4234-8234-123456789abc', audioId: 'audio-12345678-1234-4234-8234-123456789abc' }]
  ];
  const runtimeActions = [
    ['maple_host_job', { action: 'start', program: 'node', cwd: '.' }],
    ['maple_host_job', { action: 'start_dev', check: { operation: 'node_test', path: 'test/sample.test.cjs' } }],
    ['maple_host_job', { action: 'status', jobId: 'a'.repeat(64) }],
    ['maple_managed_process', { action: 'start_project', script: 'dev', repo: 'demo' }],
    ['maple_browser', { action: 'open' }],
    ['maple_browser', { action: 'existing_begin', existingOrigins: ['https://example.com'] }],
    ['maple_desktop', { action: 'select' }],
    ['maple_desktop', { action: 'invoke' }]
  ];
  for (const [tool, args] of [...mediaActions, ...runtimeActions]) {
    const classification = normalizeToolCall(tool, args);
    assert.equal(classification.ok, true, tool + ':' + (args.action || 'share'));
    assert.equal(classification.consentPolicy.owner, 'resource', tool + ':' + (args.action || 'share'));
    assert.equal(classification.consentPolicy.mode, classification.riskRank >= 3 ? 'exact_approval' : 'resource_approval');
  }

  const rankRenew = normalizeToolCall('maple_rank_session', { action: 'renew', repo: 'demo' });
  assert.equal(rankRenew.ok, true);
  assert.equal(rankRenew.consentPolicy.owner, 'resource', 'the local rank broker owns the renew approval');
  const repoSelection = normalizeToolCall('maple_dev_repos', { action: 'select', path: 'C:\\repo' });
  assert.equal(repoSelection.ok, true);
  assert.equal(repoSelection.riskRank, 1);
  assert.equal(repoSelection.consentPolicy.owner, 'central');

  const ordinaryEdit = normalizeToolCall('maple_dev_replace_text', {
    repo: 'demo', path: 'src/index.cjs', oldText: 'before', newText: 'after'
  });
  assert.equal(ordinaryEdit.consentPolicy.owner, 'central');
  assert.equal(ordinaryEdit.consentPolicy.mode, 'reusable_or_approval');
  const ordinaryTest = normalizeToolCall('maple_dev_check', { operation: 'node_test', path: 'test/sample.test.cjs' });
  assert.equal(ordinaryTest.consentPolicy.owner, 'central', 'the same bounded test action remains centrally authorized outside host-job handlers');
});

test('paired existing-browser actions align with the scoped reusable resource broker', () => {
  const cases = [
    ['maple_browser', { action: 'existing_begin', existingOrigins: ['https://example.com'] }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tabs' } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_select', tabRef: 'a'.repeat(32) } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_open', url: 'https://example.com' } }],
    ['maple_browser', { action: 'existing_step', existingStep: { op: 'tab_close', tabRef: 'a'.repeat(32) } }]
  ];
  for (const [tool, args] of cases) {
    const classification = normalizeToolCall(tool, args);
    assert.equal(classification.ok, true);
    assert.equal(classification.riskRank, 2, args.action + ':' + (args.existingStep?.op || 'begin'));
    assert.equal(classification.grantPolicy.mode, 'reusable');
    assert.equal(classification.consentPolicy.owner, 'resource');
    assert.equal(classification.consentPolicy.mode, 'resource_approval');
  }
});

test('optional terminal operations are canonically classified and retain one resource-owned session approval', () => {
  const cases = [
    [{ action: 'status' }, 1, 'central', 'none'],
    [{ action: 'read', sessionId: 'a'.repeat(64), offset: 0, length: 128 }, 1, 'central', 'none'],
    [{ action: 'open', requestKey: 'b'.repeat(32), cols: 100, rows: 30 }, 3, 'resource', 'exact_approval'],
    [{ action: 'write', sessionId: 'a'.repeat(64), sequence: 1, text: 'echo hello' }, 3, 'resource', 'exact_approval'],
    [{ action: 'interrupt', sessionId: 'a'.repeat(64), sequence: 2 }, 3, 'resource', 'exact_approval'],
    [{ action: 'resize', sessionId: 'a'.repeat(64), cols: 120, rows: 40 }, 2, 'resource', 'resource_approval'],
    [{ action: 'close', sessionId: 'a'.repeat(64) }, 2, 'resource', 'resource_approval']
  ];
  for (const [args, riskRank, owner, consentMode] of cases) {
    const classification = normalizeToolCall('maple_terminal', args);
    assert.equal(classification.ok, true, args.action);
    assert.equal(classification.riskRank, riskRank, args.action);
    assert.equal(classification.consentPolicy.owner, owner, args.action);
    assert.equal(classification.consentPolicy.mode, consentMode, args.action);
    assert.equal(classification.grantPolicy.mode, 'none', args.action);
    assert.equal(classification.operationKey, args.action);
  }
  assert.equal(normalizeToolCall('maple_terminal', { action: 'send' }).ok, false, 'stale action names fail closed');
});

test('feedback catalog matches the live schema and preserves owner-enabled report/read consent', () => {
  const report = normalizeToolCall('maple_feedback', {
    action: 'report',
    report: {
      requestKey: 'a'.repeat(32), kind: 'bug', severity: 'low',
      tool: 'maple_status', title: 'Status receipt missing',
      observed: 'Status response did not include availability'
    }
  });
  assert.equal(report.ok, true);
  assert.equal(report.capability, 'feedback.report');
  assert.equal(report.riskRank, 1);
  assert.equal(report.consentPolicy.owner, 'central');
  assert.equal(report.reusableGrantAllowed, false);

  for (const action of ['list', 'get', 'summary', 'note', 'update', 'review']) {
    const classification = normalizeToolCall('maple_feedback', { action });
    assert.equal(classification.ok, true, action);
    assert.equal(classification.riskRank, 2, action);
    assert.equal(classification.consentPolicy.owner, 'resource', action);
    assert.equal(classification.consentPolicy.mode, 'resource_approval', action);
    assert.equal(classification.grantPolicy.mode, 'none', action);
  }
  for (const staleAction of ['status', 'submit', 'read']) {
    assert.equal(normalizeToolCall('maple_feedback', { action: staleAction }).ok, false, staleAction);
  }
  assert.equal(getHttpToolExposure('maple_feedback').available, false, 'feedback is not exposed over HTTP without an explicit shared-feedback policy');
});

test('HTTP transport availability is action-catalog metadata, not a gateway tool allowlist', () => {
  const defaultCheck = getHttpToolExposure('maple_dev_check');
  const enabledCheck = getHttpToolExposure('maple_dev_check', { httpDevWritesEnabled: true });
  assert.equal(defaultCheck.available, true);
  assert.deepEqual(defaultCheck.operations.map(item => item.operation), ['git_diff_check', 'node_syntax']);
  assert.deepEqual(enabledCheck.operations.map(item => item.operation), ['git_diff_check', 'node_syntax', 'node_test', 'npm_script']);
  assert.deepEqual(enabledCheck.operations.find(item => item.operation === 'npm_script').allowedScripts, [
    'test', 'lint', 'typecheck', 'build', 'test:unit', 'test:ci'
  ]);
  assert.equal(classifyHttpTier('maple_dev_check', 'maple_dev_check', {
    operation: 'npm_script',
    script: 'arbitrary-shell-chain'
  }, true).outcome, 'TRANSPORT_UNAVAILABLE');

  assert.equal(getHttpToolExposure('maple_project_git').available, true);
  assert.equal(getHttpToolExposure('maple_project_git_commit').available, false);
  assert.equal(getHttpToolExposure('maple_terminal').available, false);

  assert.deepEqual(classifyHttpTier('maple_dev_replace_text', 'maple_dev_replace_text', { path: 'src/index.cjs' }, false), {
    allowed: false,
    tier: 'B',
    outcome: 'BLOCKED',
    reason: 'http_privileged_action_requires_phase2_client_scoping'
  });
  assert.deepEqual(classifyHttpTier('maple_dev_replace_text', 'maple_dev_replace_text', { path: 'src/index.cjs' }, true), {
    allowed: true,
    tier: 'B'
  });
  assert.deepEqual(classifyHttpTier('maple_dev_git_commit', 'maple_dev_git_commit', {
    paths: ['src/index.cjs'],
    message: 'review',
    expectedBranch: 'feat/review'
  }, false), {
    allowed: false,
    tier: 'B',
    outcome: 'BLOCKED',
    reason: 'http_privileged_action_requires_phase2_client_scoping'
  });
  assert.deepEqual(classifyHttpTier('maple_dev_git_commit', 'maple_dev_git_commit', {
    paths: ['src/index.cjs'],
    message: 'review',
    expectedBranch: 'feat/review'
  }, true), {
    allowed: true,
    tier: 'B'
  });
  assert.deepEqual(classifyHttpTier('maple_dev_git_push_review', 'maple_dev_git_push_review', {
    reviewBranch: 'review/test',
    expectedBranch: 'feat/review'
  }, false), {
    allowed: false,
    tier: 'B',
    outcome: 'BLOCKED',
    reason: 'http_privileged_action_requires_phase2_client_scoping'
  });
  assert.deepEqual(classifyHttpTier('maple_dev_git_push_review', 'maple_dev_git_push_review', {
    reviewBranch: 'review/test',
    expectedBranch: 'feat/review'
  }, true), {
    allowed: true,
    tier: 'B'
  });
  assert.deepEqual(classifyHttpTier('maple_rank_session', 'maple_rank_session', { action: 'preflight' }, true), { allowed: true, tier: 'A' });

  const status = normalizeToolCall('maple_rank_session', { action: 'status' });
  const preflight = normalizeToolCall('maple_rank_session', { action: 'preflight' });
  assert.notEqual(status.actionId, preflight.actionId, 'distinct operations must have distinct canonical action IDs');
});

test('decision contract validates outcomes and returns a stable immutable envelope', () => {
  const action = canonicalActionFromClassification(normalizeToolCall('maple_status', {}));
  const decision = createAuthorizationDecision({
    outcome: 'ALLOW',
    action,
    principal: { clientId: 'client-a', generation: 3 },
    authorization: { mode: 'AUTO_RANK1' },
    transport: 'stdio'
  });

  assert.equal(decision.schema, DECISION_SCHEMA);
  assert.equal(decision.outcome, 'ALLOW');
  assert.equal(decision.actionId, action.actionId);
  assert.equal(decision.principal.clientId, 'client-a');
  assert.equal(decision.transport, 'stdio');
  assert.ok(Object.isFrozen(decision));

  const mutableInput = { scope: { paths: ['src'] } };
  const copied = createAuthorizationDecision({ outcome: 'ALLOW', principal: mutableInput });
  mutableInput.scope.paths.push('outside');
  assert.deepEqual(copied.principal.scope.paths, ['src']);
  assert.ok(Object.isFrozen(copied.principal.scope));
  assert.ok(Object.isFrozen(copied.principal.scope.paths));
  assert.throws(() => copied.principal.scope.paths.push('blocked'), TypeError);

  assert.throws(() => createAuthorizationDecision({ outcome: 'MAYBE' }), /invalid_authorization_outcome/);
  assert.deepEqual(DECISION_OUTCOMES, [
    'ALLOW',
    'DENY',
    'NEEDS_APPROVAL',
    'BLOCKED',
    'TRANSPORT_UNAVAILABLE',
    'STALE_TARGET',
    'UNKNOWN'
  ]);
});

test('legacy engine results map without treating unknown statuses as permission grants', () => {
  const action = canonicalActionFromClassification(normalizeToolCall('maple_dev_read_file', {
    repo: 'demo',
    path: 'README.md'
  }));
  const allowed = fromLegacyAuthorizationResult({
    allowed: true,
    status: 'ALLOW',
    approvalMode: 'GRANT_REUSE',
    grantId: 'grt_test',
    clientId: 'client-a',
    clientGeneration: 4,
    globalEpoch: 2,
    policyVersion: 7,
    targetSummary: { kind: 'repository', branch: 'main', id: 'demo' }
  }, { action, transport: 'http' });

  assert.equal(allowed.outcome, 'ALLOW');
  assert.equal(allowed.authorization.mode, 'GRANT_REUSE');
  assert.equal(allowed.authorization.grantId, 'grt_test');
  assert.equal(allowed.principal.generation, 4);
  assert.equal(allowed.resource.branch, 'main');

  const denied = fromLegacyAuthorizationResult({ status: 'DENIED', reason: 'policy_blocked' }, { action });
  assert.equal(denied.outcome, 'DENY');

  const unknown = fromLegacyAuthorizationResult({ status: 'UNRECOGNIZED', allowed: true }, { action });
  assert.equal(unknown.outcome, 'BLOCKED');
  assert.equal(unknown.reason, null);

  const inconsistent = fromLegacyAuthorizationResult({ status: 'ALLOW', allowed: false }, { action });
  assert.equal(inconsistent.outcome, 'BLOCKED');
});

test('internal Agent and stdio use canonical decisions before specialized handlers without duplicate resource consent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-agent-resource-consent-'));
  const coordDir = path.join(dir, 'coord');
  const mediaRoot = path.join(dir, 'media');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(mediaRoot, { recursive: true });

  const projectId = 'review-12345678-1234-4234-8234-123456789abc';
  const projectDir = path.join(mediaRoot, projectId);
  fs.mkdirSync(projectDir, { recursive: true });
  const frameDigests = [];
  const frames = [1, 2, 3].map(frameIndex => {
    const bytes = Buffer.alloc(64, frameIndex);
    Buffer.from('ffd8ff', 'hex').copy(bytes, 0);
    Buffer.from('ffd9', 'hex').copy(bytes, bytes.length - 2);
    const file = 'clip_001_frame_' + frameIndex + '.jpg';
    fs.writeFileSync(path.join(projectDir, file), bytes);
    frameDigests.push(crypto.createHash('sha256').update(bytes).digest('hex'));
    return { file, atSeconds: frameIndex * 2 };
  });
  fs.writeFileSync(path.join(projectDir, 'review.json'), JSON.stringify({
    schema: 'maple.media.review/0.1',
    version: 1,
    sourceCount: 1,
    frameWidth: 320,
    clips: [{
      id: 'clip_001',
      metadata: { durationSeconds: 10, width: 1920, height: 1080, fps: 30, hasAudio: true },
      frames
    }]
  }));

  const audioId = 'audio-12345678-1234-4234-8234-123456789abc';
  const audioDir = path.join(mediaRoot, audioId);
  fs.mkdirSync(audioDir, { recursive: true });
  fs.writeFileSync(path.join(audioDir, 'audio-context.json'), JSON.stringify({
    schema: 'maple.media.audio-context/0.1',
    status: 'VERIFIED_LOCAL',
    projectId,
    uploaded: false,
    sharing: 'NOT_AUTHORIZED',
    clips: [{
      clipId: 'clip_001',
      status: 'ANALYZED',
      durationSeconds: 10,
      transcript: { status: 'NOT_RUN', segments: [] },
      audio: null
    }]
  }));

  let runtime = null;
  let bindAgentDispatcher = null;
  let genericApprovalCalls = 0;
  let localDisclosureCalls = 0;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      approveDialog: async () => {
        genericApprovalCalls += 1;
        return { status: 'ALLOW_ONCE' };
      },
      mediaReviewRoot: mediaRoot,
      approveLocalDisclosure: async prompt => {
        localDisclosureCalls += 1;
        assert.match(prompt, /Maple .* privacy approval/);
        return { status: 'APPROVED' };
      },
      onInternalDispatcher: fn => { bindAgentDispatcher = fn; }
    });

    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({ taskStore, auditLogger: runtime.auditLogger });
    const owner = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
    const task = taskEngine.createTask({ goal: 'Review media disclosure authorization' }, owner).task;
    const dispatch = bindAgentDispatcher(taskEngine);

    async function call(tool, args) {
      const reply = await dispatch({
        taskId: task.taskId,
        ownerClientId: owner.ownerClientId,
        method: 'tools/call',
        params: { name: tool, arguments: args }
      });
      assert.equal(reply.result.isError, false, tool);
      return JSON.parse(reply.result.content[0].text);
    }

    const catalog = await call('maple_media_review_catalog', { projectId });
    assert.equal(catalog.status, 'SHARED_CATALOG');

    const sharedFrames = await call('maple_media_review_frames', {
      projectId,
      frames: [{ clipId: 'clip_001', frameIndex: 1, sha256: frameDigests[0] }]
    });
    assert.equal(sharedFrames.status, 'SHARED_FRAMES');

    const audio = await call('maple_media_audio_context', { projectId, audioId });
    assert.equal(audio.status, 'SHARED_CONTEXT');

    // Standalone stdio uses the same canonical gate before specialized handlers.
    const stdioCtx = { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };
    async function stdioCall(tool, args, id, allowHandlerError = false) {
      const reply = await runtime.handleMessage({
        jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args }
      }, stdioCtx);
      if (!allowHandlerError) assert.equal(reply.result.isError, false, tool);
      return JSON.parse(reply.result.content[0].text);
    }
    const stdioCatalog = await stdioCall('maple_media_review_catalog', { projectId }, 101);
    assert.equal(stdioCatalog.status, 'SHARED_CATALOG');
    const stdioFrames = await stdioCall('maple_media_review_frames', {
      projectId,
      frames: [{ clipId: 'clip_001', frameIndex: 2, sha256: frameDigests[1] }]
    }, 102);
    assert.equal(stdioFrames.status, 'SHARED_FRAMES');
    const stdioAudio = await stdioCall('maple_media_audio_context', { projectId, audioId }, 103);
    assert.equal(stdioAudio.status, 'SHARED_CONTEXT');
    await stdioCall('maple_browser', { action: 'status' }, 104, true);
    await stdioCall('maple_desktop', { action: 'list' }, 105, true);
    const dcStatus = await stdioCall('maple_dc_status', {}, 106, true);
    assert.equal(dcStatus.status, 'BLOCKED', 'the isolated sidecar is intentionally unavailable in this fixture');
    await stdioCall('maple_rank_session', { action: 'status' }, 107, true);
    await stdioCall('maple_command_permissions', { action: 'status' }, 108, true);
    await stdioCall('maple_dev_repos', { action: 'find', query: 'maple' }, 109, true);
    const globalRevoke = await stdioCall('maple_command_permissions', { action: 'revoke_all' }, 110, true);
    assert.equal(globalRevoke.status, 'REVOKED', 'global owner revocation must pass canonical admission before dispatch');

    const stdioMediaAudit = runtime.auditLogger.readEvents({
      clientId: 'local-stdio', eventType: 'authz_decision', tool: 'maple_media_review_catalog'
    });
    assert.ok(stdioMediaAudit.events.some(event =>
      event.transport === 'stdio' && event.decision === 'NEEDS_APPROVAL' &&
      event.approvalMode === 'RESOURCE_CONSENT'
    ), 'stdio media disclosure must be admitted and audited as resource-owned consent');
    const stdioBrowserAudit = runtime.auditLogger.readEvents({
      clientId: 'local-stdio', eventType: 'authz_decision', tool: 'maple_browser'
    });
    assert.ok(stdioBrowserAudit.events.some(event =>
      event.transport === 'stdio' && event.decision === 'ALLOW' && event.approvalMode === 'AUTO_RANK1'
    ), 'stdio browser observation must pass canonical Rank 1 authorization');
    const stdioDcAudit = runtime.auditLogger.readEvents({
      clientId: 'local-stdio', eventType: 'authz_decision', tool: 'maple_dc_status'
    });
    assert.ok(stdioDcAudit.events.some(event =>
      event.transport === 'stdio' && event.decision === 'ALLOW' && event.approvalMode === 'AUTO_RANK1'
    ), 'stdio Desktop Commander sidecar status must pass canonical Rank 1 authorization');
    for (const tool of ['maple_rank_session', 'maple_command_permissions', 'maple_dev_repos']) {
      const events = runtime.auditLogger.readEvents({
        clientId: 'local-stdio', eventType: 'authz_decision', tool
      }).events;
      assert.ok(events.some(event =>
        event.transport === 'stdio' && event.decision === 'ALLOW' && event.approvalMode === 'AUTO_RANK1'
      ), tool + ' must pass canonical Rank 1 authorization before its local handler');
    }

    assert.equal(localDisclosureCalls, 6, 'each disclosure across Agent and stdio must receive exactly one resource-owned approval');
    assert.equal(genericApprovalCalls, 0, 'the generic authorization dialog must not duplicate resource-owned disclosure approval');
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('stdio feedback uses canonical preflight without adding per-report or duplicate inbox prompts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-feedback-canonical-'));
  const previous = {
    localAppData: process.env.LOCALAPPDATA,
    enabled: process.env.MAPLE_FEEDBACK_ENABLED,
    readEnabled: process.env.MAPLE_FEEDBACK_READ_ENABLED
  };
  let runtime = null;
  let genericApprovalCalls = 0;
  try {
    process.env.LOCALAPPDATA = dir;
    process.env.MAPLE_FEEDBACK_ENABLED = '1';
    process.env.MAPLE_FEEDBACK_READ_ENABLED = '1';
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      approveDialog: async () => {
        genericApprovalCalls += 1;
        return { status: 'ALLOW_ONCE' };
      }
    });
    const ctx = { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };
    async function call(id, args) {
      const reply = await runtime.handleMessage({
        jsonrpc: '2.0', id, method: 'tools/call',
        params: { name: 'maple_feedback', arguments: args }
      }, ctx);
      assert.equal(reply.result.isError, false);
      return JSON.parse(reply.result.content[0].text);
    }

    const report = await call(1, {
      action: 'report',
      report: {
        requestKey: 'c'.repeat(32), kind: 'bug', severity: 'low',
        tool: 'maple_status', title: 'Status receipt missing',
        observed: 'Status response did not include availability'
      }
    });
    assert.equal(report.status, 'RECORDED');

    const inbox = await call(2, { action: 'list' });
    assert.equal(inbox.status, 'OK');
    assert.equal(inbox.groups.length, 1);

    const events = runtime.auditLogger.readEvents({
      clientId: 'local-stdio', eventType: 'authz_decision', tool: 'maple_feedback'
    }).events;
    assert.ok(events.some(event =>
      event.transport === 'stdio' && event.decision === 'ALLOW' && event.approvalMode === 'AUTO_RANK1'
    ), 'append-only report is owner-feature-gated and needs no per-report approval');
    assert.ok(events.some(event =>
      event.transport === 'stdio' && event.decision === 'NEEDS_APPROVAL' && event.approvalMode === 'RESOURCE_CONSENT'
    ), 'inbox read consent is delegated to the feedback handler and owner read opt-in');
    assert.equal(genericApprovalCalls, 0, 'feedback handler owns any local review approval; generic authz must not duplicate it');
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    if (previous.localAppData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous.localAppData;
    if (previous.enabled === undefined) delete process.env.MAPLE_FEEDBACK_ENABLED; else process.env.MAPLE_FEEDBACK_ENABLED = previous.enabled;
    if (previous.readEnabled === undefined) delete process.env.MAPLE_FEEDBACK_READ_ENABLED; else process.env.MAPLE_FEEDBACK_READ_ENABLED = previous.readEnabled;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('HTTP tools/list filters unsupported tools and narrows action schemas to the active transport policy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-http-discovery-'));
  let runtime = null;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    tokenStore.provisionClient({ clientId: 'discovery-client', name: 'Discovery Test' });

    runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: false });
    const ctx = { transport: 'http', clientId: 'discovery-client', sessionId: 'discovery-session', authenticated: true };
    const reply = await runtime.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, ctx);
    const tools = reply.result.tools;
    const byName = new Map(tools.map(tool => [tool.name, tool]));
    const stdioReply = await runtime.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, {
      transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true
    });
    const stdioNames = new Set(stdioReply.result.tools.map(tool => tool.name));
    assert.ok(stdioReply.result.tools.length >= 48, 'stdio runtime must retain its broader native tool catalog');
    for (const name of byName.keys()) assert.ok(stdioNames.has(name), `HTTP must not advertise a tool absent from stdio: ${name}`);

    assert.ok(byName.has('maple_status'));
    assert.ok(byName.has('maple_dev_repos'));
    assert.ok(byName.has('maple_dev_git'));
    assert.ok(byName.has('maple_dev_check'));
    assert.ok(byName.has('maple_rank_session'));
    assert.ok(byName.has('maple_repo_status'));
    assert.ok(byName.has('maple_windows_diagnostic'));
    assert.ok(byName.has('maple_media_status'));
    assert.ok(byName.has('maple_playwright_preflight'));
    assert.ok(!byName.has('maple_foreground_app_status'));
    assert.ok(!byName.has('maple_read_project_file'), 'maple_read_project_file remains unavailable over HTTP by transport policy');
    const readProjectFileValid = normalizeToolCall('maple_read_project_file', { file: 'README.md' });
    assert.equal(readProjectFileValid.ok, true);
    assert.equal(readProjectFileValid.capability, 'source.read');
    assert.deepEqual(readProjectFileValid.targetSpec, { file: 'README.md' });
    assert.equal(normalizeToolCall('maple_read_project_file', { path: 'README.md' }).ok, false);
    assert.equal(getHttpToolExposure('maple_read_project_file').available, false);
    assert.ok(!byName.has('maple_dev_git_commit'));
    assert.ok(!byName.has('maple_terminal'));
    assert.ok(!byName.has('maple_feedback'), 'feedback actions are not exposed over HTTP without an explicit shared-feedback transport policy');
    assert.ok(!byName.has('maple_dev_replace_text'));

    const checkSchema = byName.get('maple_dev_check').inputSchema;
    assert.deepEqual(checkSchema.properties.operation.enum, ['git_diff_check', 'node_syntax']);
    assert.match(byName.get('maple_dev_check').description, /HTTP transport supports/);
    assert.ok(!byName.has('maple_host_job'), 'tools without a native MCP schema must not be invented during discovery');
    assert.ok(!byName.has('maple_managed_process'), 'tools without a native MCP schema must not be invented during discovery');
    assert.deepEqual(byName.get('maple_browser').inputSchema.properties.action.enum, ['status', 'existing_status']);
    assert.deepEqual(byName.get('maple_rank_session').inputSchema.properties.action.enum, ['status', 'revoke_all', 'preflight']);

    const statusCall = await runtime.handleMessage({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'maple_rank_session', arguments: { action: 'status' } }
    }, ctx);
    assert.equal(JSON.parse(statusCall.result.content[0].text).status, 'OBSERVED');

    const revokeCall = await runtime.handleMessage({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'maple_rank_session', arguments: { action: 'revoke_all' } }
    }, ctx);
    assert.equal(JSON.parse(revokeCall.result.content[0].text).status, 'REVOKED');

    const httpAuthz = runtime.auditLogger.readEvents({
      clientId: 'discovery-client', eventType: 'authz_decision', tool: 'maple_rank_session'
    });
    assert.ok(httpAuthz.events.some(event =>
      event.transport === 'http' && event.decision === 'ALLOW' && event.approvalMode === 'AUTO_RANK1'
    ), 'HTTP status and client self-revocation must pass canonical authorization and admission');
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
  }

  runtime = null;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients-enabled.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants-enabled.json') });
    tokenStore.provisionClient({ clientId: 'discovery-client', name: 'Discovery Test' });
    runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore, httpDevWritesEnabled: true });
    const ctx = { transport: 'http', clientId: 'discovery-client', sessionId: 'discovery-enabled', authenticated: true };
    const reply = await runtime.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, ctx);
    const byName = new Map(reply.result.tools.map(tool => [tool.name, tool]));

    assert.ok(byName.has('maple_dev_replace_text'));
    assert.ok(byName.has('maple_dev_create_file'));
    assert.ok(byName.has('maple_dev_git_stage'));
    assert.deepEqual(byName.get('maple_dev_check').inputSchema.properties.operation.enum, [
      'git_diff_check', 'node_syntax', 'node_test', 'npm_script'
    ]);
    assert.deepEqual(byName.get('maple_dev_check').inputSchema.properties.script.enum, [
      'test', 'lint', 'typecheck', 'build', 'test:unit', 'test:ci'
    ]);
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('authz engine exposes canonical decisions without changing legacy authorize receipts', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'authorization-contract-engine-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    tokenStore.provisionClient({ clientId: 'contract-client', name: 'Contract Test' });

    let genericDialogCalls = 0;
    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      approveDialog: async () => {
        genericDialogCalls += 1;
        return { status: 'DENIED' };
      }
    });
    const ctx = {
      transport: 'http',
      clientId: 'contract-client',
      clientName: 'Contract Test',
      sessionId: 'contract-session',
      authenticated: true
    };

    const decision = await engine.authorizeCanonical({
      tool: 'maple_status',
      args: {},
      ctx
    });

    assert.equal(decision.schema, DECISION_SCHEMA);
    assert.equal(decision.outcome, 'ALLOW');
    assert.equal(decision.actionId, 'maple.action.maple_status.host.status');
    assert.equal(decision.capability, 'host.status');
    assert.equal(decision.principal.clientId, 'contract-client');
    assert.equal(decision.authorization.mode, 'AUTO_RANK1');

    const admitted = engine.admitCanonicalAndExecute({ decision, ctx, executeSync: () => 'executed' });
    assert.equal(admitted.admitted, true);
    assert.equal(admitted.value, 'executed');
    const forged = engine.admitCanonicalAndExecute({ decision: { ...decision }, ctx, executeSync: () => 'must-not-run' });
    assert.equal(forged.admitted, false);
    assert.equal(forged.reason, 'unrecognized_canonical_authorization_decision');

    const invalid = await engine.authorizeCanonical(null);
    assert.equal(invalid.outcome, 'BLOCKED');
    assert.equal(invalid.reason, 'invalid_authorization_request');

    const resourceCtx = {
      transport: 'stdio',
      clientId: 'local-stdio',
      sessionId: null,
      authenticated: true
    };
    const browserDecision = await engine.authorizeCanonical({
      tool: 'maple_browser',
      args: { action: 'open' },
      ctx: resourceCtx
    });
    assert.equal(browserDecision.outcome, 'NEEDS_APPROVAL');
    assert.equal(browserDecision.authorization.mode, 'RESOURCE_CONSENT_REQUIRED');
    const browserAdmission = engine.admitCanonicalAndExecute({
      decision: browserDecision,
      ctx: resourceCtx,
      executeSync: () => 'resource-handler-invoked'
    });
    assert.equal(browserAdmission.admitted, true);
    assert.equal(browserAdmission.value, 'resource-handler-invoked');

    const jobDecision = await engine.authorizeCanonical({
      tool: 'maple_host_job',
      args: { action: 'start', program: 'node', cwd: '.' },
      ctx: resourceCtx
    });
    assert.equal(jobDecision.outcome, 'NEEDS_APPROVAL');
    assert.equal(jobDecision.authorization.mode, 'RESOURCE_CONSENT_REQUIRED');
    assert.equal(genericDialogCalls, 0, 'resource-owned actions must not invoke the generic approval dialog');

    const legacy = await engine.authorize({ tool: 'maple_status', args: {}, ctx });
    assert.equal(legacy.allowed, true);
    assert.equal(legacy.status, 'ALLOW');

    // A canonical decision is not a durable permission: revoke/reactivate changes
    // the client generation, so an already-issued decision cannot execute later.
    assert.equal(tokenStore.revokeClient('contract-client').status, 'REVOKED');
    assert.equal(tokenStore.reactivateClient('contract-client').status, 'REACTIVATED');
    let staleExecutionRan = false;
    const staleAdmission = engine.admitCanonicalAndExecute({
      decision,
      ctx,
      executeSync: () => { staleExecutionRan = true; }
    });
    assert.equal(staleAdmission.admitted, false);
    assert.equal(staleAdmission.reason, 'client_generation_mismatch');
    assert.equal(staleExecutionRan, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical authorization decisions preserve action and consent parity across stdio, HTTP, and the internal Agent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-transport-authz-parity-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    tokenStore.provisionClient({ clientId: 'http-parity-client', name: 'HTTP Parity Test' });

    let genericDialogCalls = 0;
    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      verifyInternalAgentCtx: ctx => ctx?.internalAgentCapability === true,
      approveDialog: async () => {
        genericDialogCalls += 1;
        return { status: 'DENIED' };
      }
    });

    const transports = [
      { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true },
      { transport: 'http', clientId: 'http-parity-client', sessionId: 'http-parity-session', authenticated: true },
      {
        transport: 'control-center-agent',
        clientId: 'owner-control-center',
        sessionId: 'agent-parity-session',
        authenticated: true,
        internalAgentCapability: true
      }
    ];

    const expectedStatusAction = normalizeToolCall('maple_status', {});
    const expectedResourceAction = normalizeToolCall('maple_browser', { action: 'open' });
    assert.equal(expectedStatusAction.ok, true);
    assert.equal(expectedResourceAction.ok, true);
    assert.equal(expectedResourceAction.consentPolicy.owner, 'resource');

    for (const ctx of transports) {
      const status = await engine.authorizeCanonical({ tool: 'maple_status', args: {}, ctx });
      assert.equal(status.outcome, 'ALLOW', ctx.transport);
      assert.equal(status.actionId, expectedStatusAction.actionId, ctx.transport);
      assert.equal(status.capability, expectedStatusAction.capability, ctx.transport);
      assert.equal(status.transport, ctx.transport, ctx.transport);

      const resource = await engine.authorizeCanonical({
        tool: 'maple_browser',
        args: { action: 'open' },
        ctx
      });
      assert.equal(resource.outcome, 'NEEDS_APPROVAL', ctx.transport);
      assert.equal(resource.actionId, expectedResourceAction.actionId, ctx.transport);
      assert.equal(resource.capability, expectedResourceAction.capability, ctx.transport);
      assert.equal(resource.authorization.mode, 'RESOURCE_CONSENT_REQUIRED', ctx.transport);
      assert.equal(resource.transport, ctx.transport, ctx.transport);

      let handlerRan = false;
      const admission = engine.admitCanonicalAndExecute({
        decision: resource,
        ctx,
        executeSync: () => { handlerRan = true; return 'resource-handler'; }
      });
      assert.equal(admission.admitted, true, ctx.transport);
      assert.equal(admission.value, 'resource-handler', ctx.transport);
      assert.equal(handlerRan, true, ctx.transport);
    }

    assert.equal(genericDialogCalls, 0, 'resource consent remains owned by the resource handler, with no generic duplicate prompt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical controlled authorization fails closed when the required audit write is unavailable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-canonical-audit-failure-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit-disabled'), enabled: false });
    tokenStore.provisionClient({ clientId: 'audit-failure-client', name: 'Audit Failure Test' });
    let approvalCalls = 0;
    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      verifyInternalAgentCtx: ctx => ctx?.internalAgentCapability === true,
      approveDialog: async () => {
        approvalCalls += 1;
        return { status: 'ALLOW_ONCE' };
      }
    });
    const transports = [
      {
        transport: 'stdio',
        clientId: 'local-stdio',
        sessionId: null,
        authenticated: true
      },
      {
        transport: 'http',
        clientId: 'audit-failure-client',
        sessionId: 'audit-failure-session',
        authenticated: true
      },
      {
        transport: 'control-center-agent',
        clientId: 'owner-control-center',
        sessionId: 'audit-failure-agent-session',
        authenticated: true,
        internalAgentCapability: true
      }
    ];

    for (const ctx of transports) {
      const decision = await engine.authorizeCanonical({
        tool: 'maple_dev_replace_text',
        args: { path: 'src/example.cjs', oldText: 'before', newText: 'after' },
        ctx
      });
      assert.equal(decision.outcome, 'BLOCKED', ctx.transport);
      assert.equal(decision.reason, 'audit_log_unavailable', ctx.transport);

      let executionRan = false;
      const admission = engine.admitCanonicalAndExecute({
        decision,
        ctx,
        executeSync: () => { executionRan = true; }
      });
      assert.equal(admission.admitted, false, ctx.transport);
      assert.equal(executionRan, false, ctx.transport);
    }

    assert.equal(approvalCalls, transports.length, 'each transport reaches the same one-time approval path before audit failure blocks admission');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical authorization converts thrown audit-writer failures into a blocked decision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-canonical-audit-throw-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    tokenStore.provisionClient({ clientId: 'audit-throw-client', name: 'Audit Throw Test' });
    const auditLogger = {
      recordAuthzDecision() {
        const error = new Error('simulated audit disk failure');
        error.code = 'EIO';
        throw error;
      }
    };
    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      verifyInternalAgentCtx: ctx => ctx?.internalAgentCapability === true,
      approveDialog: async () => ({ status: 'ALLOW_ONCE' })
    });
    const contexts = [
      { transport: 'stdio', clientId: 'local-stdio', authenticated: true },
      { transport: 'http', clientId: 'audit-throw-client', sessionId: 'audit-throw-session', authenticated: true },
      { transport: 'control-center-agent', clientId: 'owner-control-center', sessionId: 'audit-throw-agent-session', authenticated: true, internalAgentCapability: true }
    ];

    for (const ctx of contexts) {
      const decision = await engine.authorizeCanonical({
        tool: 'maple_dev_replace_text',
        args: { path: 'src/example.cjs', oldText: 'before', newText: 'after' },
        ctx
      });
      assert.equal(decision.outcome, 'BLOCKED', ctx.transport);
      assert.equal(decision.reason, 'audit_log_unavailable', ctx.transport);

      let executionRan = false;
      const admission = engine.admitCanonicalAndExecute({
        decision,
        ctx,
        executeSync: () => { executionRan = true; }
      });
      assert.equal(admission.admitted, false, ctx.transport);
      assert.equal(executionRan, false, ctx.transport);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('task-bound internal Agent adapter fails closed on audit-storage failure before resource dispatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-agent-audit-adapter-'));
  const previousAuditDir = process.env.MAPLE_AUDIT_DIR;
  const auditDir = path.join(dir, 'audit');
  process.env.MAPLE_AUDIT_DIR = auditDir;

  let runtime = null;
  try {
    const coordDir = path.join(dir, 'coord');
    fs.mkdirSync(coordDir, { recursive: true });
    const tokenStore = createHubTokenStore({
      storePath: path.join(coordDir, 'clients.json'),
      coordinationDir: coordDir
    });
    const grantStore = createGrantStore({
      storePath: path.join(coordDir, 'grants.json'),
      coordinationDir: coordDir
    });
    tokenStore.provisionClient({
      clientId: 'owner-control-center',
      name: 'Control Center'
    });

    let bindAgentDispatcher = null;
    let genericApprovalCalls = 0;
    runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      onInternalDispatcher: factory => { bindAgentDispatcher = factory; },
      approveDialog: async () => {
        genericApprovalCalls += 1;
        return { status: 'ALLOW_ONCE' };
      }
    });
    assert.equal(typeof bindAgentDispatcher, 'function');

    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({
      taskStore,
      auditLogger: runtime.auditLogger
    });
    const task = taskEngine.createTask(
      { goal: 'Verify audit failure blocks delegated resource action' },
      { ownerClientId: 'owner-control-center', source: 'control_center_chat' }
    ).task;
    const dispatchAgentTool = bindAgentDispatcher(taskEngine);

    // Simulate the real filesystem failure mode after the task is durably created:
    // the configured audit directory path is occupied by a regular file.
    fs.rmSync(auditDir, { recursive: true, force: true });
    fs.writeFileSync(auditDir, 'not-a-directory', 'utf8');

    const reply = await dispatchAgentTool({
      taskId: task.taskId,
      ownerClientId: 'owner-control-center',
      method: 'tools/call',
      params: {
        name: 'maple_browser',
        arguments: { action: 'open' }
      }
    });

    assert.equal(reply.result.isError, true);
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(body.status, 'BLOCKED');
    assert.equal(body.decisionOutcome, 'BLOCKED');
    assert.equal(body.reason, 'audit_log_unavailable');
    assert.equal(genericApprovalCalls, 0, 'resource-owned browser consent must not be replaced by a generic dialog');
    assert.equal(taskEngine.getTask(task.taskId, { ownerClientId: 'owner-control-center' }).taskId, task.taskId);
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true }).catch(() => {});
    if (previousAuditDir === undefined) delete process.env.MAPLE_AUDIT_DIR;
    else process.env.MAPLE_AUDIT_DIR = previousAuditDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical admission rejects policy version drift and newly required approval', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'authorization-contract-policy-drift-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    let policyVersion = 1;
    let filesystemFeatureState = 'enabled';
    const policyStore = {
      getSnapshot: () => ({
        ok: true,
        store: {
          policyVersion,
          strictFolderDefaultDeny: false,
          features: {
            filesystem: filesystemFeatureState, terminal: 'enabled', browser: 'enabled',
            apps: 'enabled', screen: 'enabled', processes: 'enabled',
            network: 'enabled', jobs: 'enabled', automation: 'enabled'
          },
          folderRules: [],
          blockedResources: [],
          autonomy: { globalDefault: 'balanced', projectOverrides: {} }
        }
      })
    };
    const engine = createAuthzEngine({ grantStore, tokenStore, auditLogger, policyStore });
    const ctx = { transport: 'stdio', clientId: 'local-stdio', authenticated: true };

    const decision = await engine.authorizeCanonical({
      tool: 'maple_dev_read_file', args: { path: 'README.md' }, ctx
    });
    assert.equal(decision.outcome, 'ALLOW');

    policyVersion += 1;
    filesystemFeatureState = 'ask_only';
    let executionRan = false;
    const admission = engine.admitCanonicalAndExecute({
      decision, ctx, executeSync: () => { executionRan = true; }
    });
    assert.equal(admission.admitted, false);
    assert.equal(admission.reason, 'policy_version_mismatch');
    assert.equal(executionRan, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('policy updates while an owner approval dialog is open invalidate that approval', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'authorization-contract-policy-dialog-drift-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    let policyVersion = 1;
    let filesystemFeatureState = 'enabled';
    const policyStore = {
      getSnapshot: () => ({
        ok: true,
        store: {
          policyVersion,
          strictFolderDefaultDeny: false,
          features: {
            filesystem: filesystemFeatureState, terminal: 'enabled', browser: 'enabled',
            apps: 'enabled', screen: 'enabled', processes: 'enabled',
            network: 'enabled', jobs: 'enabled', automation: 'enabled'
          },
          folderRules: [],
          blockedResources: [],
          autonomy: { globalDefault: 'balanced', projectOverrides: {} }
        }
      })
    };
    let approvalCalls = 0;
    const engine = createAuthzEngine({
      grantStore, tokenStore, auditLogger, policyStore,
      approveDialog: async () => {
        approvalCalls += 1;
        policyVersion += 1;
        filesystemFeatureState = 'ask_only';
        return { status: 'ALLOW_ONCE' };
      }
    });
    const ctx = { transport: 'stdio', clientId: 'local-stdio', authenticated: true };
    const decision = await engine.authorizeCanonical({
      tool: 'maple_dev_replace_text',
      args: { path: 'src/example.cjs', oldText: 'before', newText: 'after' },
      ctx
    });
    assert.equal(approvalCalls, 1);
    assert.equal(decision.outcome, 'BLOCKED');
    assert.equal(decision.reason, 'policy_version_changed_during_approval');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('critical exact approval is one-run across supported local transports and stale targets map to STALE_TARGET', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'authorization-contract-critical-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  try {
    let liveBranch = 'feat/e3';
    let approvalCalls = 0;
    const root = path.parse(path.resolve(repoDir)).root;
    const driveProbe = () => [{
      root,
      driveType: volumePolicy.DRIVE_TYPE.FIXED,
      isReady: true
    }];
    const gitRead = (repoPath, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return path.resolve(repoPath);
      if (args[0] === 'branch' && args[1] === '--show-current') return liveBranch;
      return null;
    };
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    const contexts = [
      { transport: 'stdio', clientId: 'local-stdio', authenticated: true },
      {
        transport: 'control-center-agent',
        clientId: 'owner-control-center',
        sessionId: 'critical-agent-session',
        authenticated: true,
        internalAgentCapability: true
      }
    ];
    const tool = 'maple_dev_check';
    const args = {
      repo: 'contract-target',
      operation: 'npm_script',
      script: 'custom-unallowlisted'
    };
    const target = { kind: 'repository', canonicalPath: repoDir, branch: 'feat/e3' };
    const classification = normalizeToolCall(tool, args);
    assert.equal(classification.ok, true);
    assert.equal(classification.risk, 'critical');
    assert.equal(classification.consentPolicy.mode, 'exact_approval');
    assert.equal(classification.grantPolicy.mode, 'none');
    assert.equal(classification.transportPolicy.http.availability, 'unavailable');

    const engine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe,
      gitRead,
      verifyInternalAgentCtx: ctx => ctx?.internalAgentCapability === true,
      approveDialog: async () => {
        approvalCalls += 1;
        return { status: 'ALLOW_ONCE' };
      }
    });

    for (const ctx of contexts) {
      const decision = await engine.authorizeCanonical({ tool, args, ctx, target });
      assert.equal(decision.outcome, 'ALLOW', ctx.transport);
      assert.equal(decision.authorization.mode, 'EXACT_ONE_RUN', ctx.transport);
      assert.equal(decision.authorization.grantId, undefined, ctx.transport);

      let executionCount = 0;
      const admitted = engine.admitCanonicalAndExecute({
        decision,
        ctx,
        resolvedContext: {
          target,
          canonicalPath: repoDir,
          branch: 'feat/e3',
          canonicalTool: tool,
          resolvedArgs: args
        },
        executeSync: () => { executionCount += 1; return 'committed'; }
      });
      assert.equal(admitted.admitted, true, ctx.transport);
      assert.equal(admitted.value, 'committed', ctx.transport);
      assert.equal(executionCount, 1, ctx.transport);
    }
    assert.equal(approvalCalls, 2, 'each critical operation requires its own exact approval');

    liveBranch = 'feat/e3';
    const preAdmissionDecision = await engine.authorizeCanonical({
      tool,
      args,
      ctx: contexts[0],
      target
    });
    assert.equal(preAdmissionDecision.outcome, 'ALLOW');
    liveBranch = 'feat/changed-before-execution';
    let staleExecutionRan = false;
    const staleAdmission = engine.admitCanonicalAndExecute({
      decision: preAdmissionDecision,
      ctx: contexts[0],
      resolvedContext: {
        target,
        canonicalPath: repoDir,
        branch: 'feat/e3',
        canonicalTool: tool,
        resolvedArgs: args
      },
      executeSync: () => { staleExecutionRan = true; }
    });
    assert.equal(staleAdmission.admitted, false);
    assert.equal(staleAdmission.reason, 'repository_branch_mismatch');
    assert.equal(staleExecutionRan, false, 'execution must not run after repository branch drift');

    const staleEngine = createAuthzEngine({
      grantStore,
      tokenStore,
      auditLogger,
      driveProbe,
      gitRead,
      approveDialog: async () => {
        liveBranch = 'feat/drifted';
        return { status: 'ALLOW_ONCE' };
      }
    });
    liveBranch = 'feat/e3';
    const stale = await staleEngine.authorizeCanonical({
      tool,
      args,
      ctx: contexts[0],
      target
    });
    assert.equal(stale.outcome, 'STALE_TARGET');
    assert.equal(stale.reason, 'target_changed_after_approval');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('canonical admission rejects an authorization decision after central policy version changes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-policy-version-drift-'));
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    const policyStore = createPolicyStore({ storePath: path.join(dir, 'policy.json') });
    tokenStore.provisionClient({ clientId: 'policy-drift-client', name: 'Policy Drift Test' });
    const engine = createAuthzEngine({ grantStore, tokenStore, auditLogger, policyStore });
    const ctx = {
      transport: 'http',
      clientId: 'policy-drift-client',
      sessionId: 'policy-drift-session',
      authenticated: true
    };

    const decision = await engine.authorizeCanonical({ tool: 'maple_status', args: {}, ctx });
    assert.equal(decision.outcome, 'ALLOW');
    assert.equal(decision.authorization.policyVersion, 0);

    // Change an unrelated feature: the current status action still evaluates ALLOW,
    // but the decision was made against an older policy snapshot.
    assert.equal(policyStore.setFeatureState('filesystem', 'disabled').ok, true);
    let executionRan = false;
    const admission = engine.admitCanonicalAndExecute({
      decision,
      ctx,
      executeSync: () => { executionRan = true; return 'executed'; }
    });

    assert.equal(admission.admitted, false);
    assert.equal(admission.reason, 'policy_version_mismatch');
    assert.equal(executionRan, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('ask-only central policy cannot be bypassed by a reusable capability grant', async () => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'authorization-contract-policy-ask-only-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 1;\n');
  try {
    const root = path.parse(path.resolve(repoDir)).root;
    const driveProbe = () => [{ root, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    const gitRead = (repoPath, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return path.resolve(repoPath);
      if (args[0] === 'branch' && args[1] === '--show-current') return 'feat/policy-ask-only';
      return null;
    };
    const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json') });
    const auditLogger = createAuditLogger({ dir: path.join(dir, 'audit'), enabled: true });
    tokenStore.provisionClient({ clientId: 'ask-only-client', name: 'Ask Only Test' });
    let grantLookupCalls = 0;
    let approvalCalls = 0;
    let approvalRequest = null;
    const grantStore = {
      findMatchingGrant: () => { grantLookupCalls += 1; return { grantId: 'existing-grant' }; },
      verifyGrantForExecution: () => ({ allowed: true, globalEpoch: 1 }),
      getStoreHealth: () => ({ status: 'OK', globalEpoch: 1 }),
      withAdmissionLock: callback => callback(),
      addGrant: () => { throw new Error('ask_only_must_not_create_reusable_grant'); }
    };
    const policyStore = {
      getSnapshot: () => ({ ok: true, store: {
        policyVersion: 4, strictFolderDefaultDeny: false,
        features: { filesystem: 'ask_only' }, folderRules: [], blockedResources: [],
        autonomy: { globalDefault: 'balanced', projectOverrides: {} }
      } })
    };
    const engine = createAuthzEngine({
      grantStore, tokenStore, auditLogger, policyStore, driveProbe, gitRead,
      approveDialog: async request => { approvalCalls += 1; approvalRequest = request; return { status: 'ALLOW_ONCE' }; }
    });
    const ctx = { transport: 'http', clientId: 'ask-only-client', sessionId: 'ask-only-session', authenticated: true };
    const decision = await engine.authorizeCanonical({
      tool: 'maple_dev_replace_text',
      args: { repo: 'ask-only-repo', path: 'src/app.cjs', oldText: '1', newText: '2' },
      target: { kind: 'repository', canonicalPath: repoDir, branch: 'feat/policy-ask-only' },
      ctx
    });

    assert.equal(decision.outcome, 'ALLOW', JSON.stringify(decision));
    assert.equal(decision.authorization.mode, 'ONCE');
    assert.equal(decision.authorization.policyVersion, 4);
    assert.equal(approvalCalls, 1, 'ask_only requires a fresh owner decision even when a reusable grant matches');
    assert.equal(approvalRequest.allowTemporary, false);
    assert.equal(approvalRequest.allowPersistent, false);
    assert.equal(grantLookupCalls, 0, 'ask_only must not consult reusable grants');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
