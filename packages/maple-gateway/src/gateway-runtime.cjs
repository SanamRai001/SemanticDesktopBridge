'use strict';
// Transport-independent Maple Gateway runtime.
// Owns the single native child server, tool catalog (50 tools), audit logger,
// and Phase 1 multi-client security boundary. Used by both standalone stdio
// (src/server.cjs) and loopback Streamable HTTP Hub (src/hub-http.cjs).
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { loadAutonomyConfig } = require('./autonomy-config.cjs');
const { normalizeToolCall, getHttpToolExposure, isOutboundMcpTool, parseOutboundMcpTool } = require('./authz-catalog.cjs');
const { createAuthzEngine } = require('./authz-engine.cjs');
const { createGrantStore } = require('./grant-store.cjs');
const { createHubTokenStore } = require('./hub-tokens.cjs');
const { createPolicyStore } = require('./policy-store.cjs');
const { runAuthorized } = require('./rank-execution-context.cjs');
const { createNativeFolderPicker } = require('./native-folder-picker.cjs');
const { AsyncLocalStorage } = require('node:async_hooks');
const { derivePrincipal, SOURCE } = require('./requester-principal.cjs');

// Request-scoped verified requester principal. Set once per dispatched message by
// handleMessage() from authenticated server-side transport state; consumed by the
// rank dispatcher's resolveRequester(). Nothing client-supplied ever enters here.
const requestIdentityStore = new AsyncLocalStorage();

const CHILD_MAX_LINE_BYTES = 65536;
const DEFAULT_CHILD_TIMEOUT_MS = 15000;
// Module-private unforgeable capability for trusted internal control-center agent dispatches.
// Never exported, never serializable over JSON/HTTP/stdio, never exposed on public APIs.
const INTERNAL_AGENT_CAPABILITY = Symbol('maple.control_center_agent');
const AGENT_TASK_ID_RE = /^tsk_[a-f0-9]{16,32}$/;
const HTTP_ALLOWED_JSONRPC_METHODS = Object.freeze([
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'tools/call'
]);
const HTTP_ALLOWED_JSONRPC_METHOD_SET = new Set(HTTP_ALLOWED_JSONRPC_METHODS);
const HTTP_REPO_EXEC_TOOLS = new Set([
  'maple_dev_git',
  'maple_dev_search',
  'maple_dev_read_file',
  'maple_dev_replace_text',
  'maple_dev_create_file',
  'maple_dev_git_stage',
  'maple_dev_git_commit',
  'maple_dev_git_push_review',
  'maple_dev_check'
]);
// Unified write/control tools eligible for HTTP exposure/grants.
// Remote background terminal tools (maple_terminal_bg_start/input/stop) are
// additionally gated on rank3ControlGrant.checkRemoteTerminalGrant({ clientId })
// (OFF by default, max 15 min, in-memory only).
const HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS = new Set([
  'maple_noca_act',
  'maple_noca_open_app',
  'maple_noca_browser_navigate',
  'maple_noca_browser_act',
  'maple_media_control',
  'maple_media_ffmpeg',
  'maple_capcut_edit',
  'maple_terminal_bg_start',
  'maple_terminal_bg_input',
  'maple_terminal_bg_stop',
  'maple_personal_set_today',
  'maple_personal_upsert_task',
  'maple_personal_checkin_habit',
  'maple_personal_upsert_note'
]);

// Compatibility wrapper: the canonical action catalog owns HTTP availability.
// This function remains exported for existing callers/tests, but contains no tool allowlist.
function classifyHttpTier(canonical, rawName, args, httpDevWritesEnabled = false) {
  const classification = normalizeToolCall(rawName, args);
  if (!classification.ok) {
    return { allowed: false, tier: 'DEFERRED', reason: classification.reason || 'unclassified_operation' };
  }
  // Rank preflight is strictly observational: it validates repository identity and
  // reports whether a reusable grant is ready, but never creates or renews authority.
  if (canonical === 'maple_rank_session' && args?.action === 'preflight') {
    return { allowed: true, tier: 'A' };
  }
  const policy = classification.transportPolicy?.http;
  if (!policy || policy.availability === 'unavailable') {
    return { allowed: false, tier: 'DEFERRED', outcome: 'TRANSPORT_UNAVAILABLE', reason: policy?.unavailableReason || 'http_privileged_action_requires_phase2_client_scoping' };
  }
  if (policy.availability === 'feature_gated' && httpDevWritesEnabled !== true) {
    return { allowed: false, tier: 'B', outcome: 'BLOCKED', reason: 'http_privileged_action_requires_phase2_client_scoping' };
  }
  return { allowed: true, tier: policy.availability === 'feature_gated' ? 'B' : 'A' };
}

// Preserved for backward-compatible unit tests of the Phase 1 read-only matrix.
function checkHttpPhase1Policy(canonical, rawName, args) {
  const action = args && typeof args === 'object' && !Array.isArray(args) ? args.action : undefined;
  if ((canonical === 'maple_rank_session' || rawName === 'maple_command_permissions') && action === 'revoke_all') {
    return { allowed: false, reason: 'global_revocation_requires_owner_authorization' };
  }
  if (canonical === 'maple_dev_repos' && action === 'select') {
    return { allowed: false, reason: 'http_privileged_action_requires_phase2_client_scoping' };
  }
  if (canonical === 'maple_dev_check') {
    return { allowed: false, reason: 'http_privileged_action_requires_phase2_client_scoping' };
  }
  if (canonical === 'maple_rank_session' && action === 'preflight') {
    return { allowed: true };
  }
  const tier = classifyHttpTier(canonical, rawName, args, false);
  return tier.allowed ? { allowed: true } : { allowed: false, reason: tier.reason };
}

function createGatewayRuntime({
  onChildExit = null,
  onStderr = text => process.stderr.write(text),
  childTimeoutMs = DEFAULT_CHILD_TIMEOUT_MS,
  settingsPath = null,
  tokenStore = null,
  grantStore = null,
  policyStore = null,
  approveDialog = null,
  httpDevWritesEnabled = undefined,
  driveProbe = null,
  durableJobsRoot = null,
  onInternalDispatcher = null,
  onAgentTaskBridge = null,
  mediaReviewRoot = process.env.MAPLE_MEDIA_REVIEW_ROOT,
  approveLocalDisclosure = null,
  rank3ControlGrant = null,
  nocaController = null
} = {}) {
  const effectiveChildTimeoutMs = Number.isInteger(childTimeoutMs) && childTimeoutMs > 0 ? childTimeoutMs : DEFAULT_CHILD_TIMEOUT_MS;
  const effectiveHttpDevWrites = httpDevWritesEnabled !== undefined
    ? httpDevWritesEnabled === true
    : process.env.MAPLE_PHASE2_HTTP_DEV_WRITES === '1';
  const autonomyConfig = loadAutonomyConfig({
    filePath: settingsPath,
    onWarning: warning => onStderr(`[Maple Dev] ${warning}\n`)
  });
  const { invoke, grants, repoConfig } = require('./operations.cjs');
  const { createDevRankDispatcher } = require('./dev-rank-dispatcher.cjs');
  const gatewayRankMode = process.env.MAPLE_OWNER_TRANSPORT_GRANT === '1';
  const gatewayRankIdentity = gatewayRankMode ? crypto.randomBytes(32).toString('hex') : null;
  delete process.env.MAPLE_OWNER_TRANSPORT_GRANT;

  const rankDispatcher = createDevRankDispatcher({
    invoke,
    repoConfig,
    workspaceMode: false,
    // Always derive the requester from the verified request context (ALS). When no
    // identity is present, resolveRequester() returns null and the broker fails
    // closed (rank_approval_required / trusted_requester_binding_required).
    resolveRequester: () => requestIdentityStore.getStore()
  });
  const { createBoundedEditTest } = require('./bounded-edit-test.cjs');
  const taskRunner = createBoundedEditTest({ invoke, repoConfig });
  const { makeMediaBridge } = require('./media/mcp-media-bridge.cjs');
  const { requestLocalApproval } = require('./extended-owner-approval.cjs');
  const { descriptor: feedbackDescriptor, createFeedbackTool } = require('./feedback-tool.cjs');
  const feedbackTool = createFeedbackTool({
    enabled: process.env.MAPLE_FEEDBACK_ENABLED === '1',
    readEnabled: process.env.MAPLE_FEEDBACK_READ_ENABLED === '1',
    release: path.basename(__dirname),
    approve: requestLocalApproval
  });

  const { descriptor: rawBrowserDescriptor, createBrowserTool } = require('./scripts/maple-browser-tool.cjs');
  // Clone descriptor so multiple runtime instances in tests do not mutate shared module state.
  const browserDescriptor = {
    ...rawBrowserDescriptor,
    inputSchema: {
      ...rawBrowserDescriptor.inputSchema,
      properties: {
        ...rawBrowserDescriptor.inputSchema.properties,
        action: {
          ...rawBrowserDescriptor.inputSchema.properties.action,
          enum: [...rawBrowserDescriptor.inputSchema.properties.action.enum]
        }
      }
    }
  };
  const publicBrowserRank = require('./public-browser-rank.cjs').createPublicBrowserRank({
    resolveTransport: gatewayRankMode ? () => gatewayRankIdentity : null,
    approveExact: require('./ranked-exact-approval.cjs').requestExactApproval
  });
  const browserTool = createBrowserTool({ approve: publicBrowserRank.approve });
  const existingBrowser = require('./existing-browser-boundary.cjs').createExistingBrowserBoundary({
    resolveTransport: gatewayRankMode ? () => gatewayRankIdentity : null
  });
  browserDescriptor.description += ' Existing-browser mode: existing_begin with exact existingOrigins, then local owner approval and pairing in the installed Maple extension; existing_status, existing_step and existing_revoke. Only tab management, no page content, existing-tab closure or credentials. Existing browser rank is gateway-scoped, not individual user attested.';
  browserDescriptor.inputSchema.properties.action.enum.push('existing_begin', 'existing_status', 'existing_step', 'existing_revoke');
  browserDescriptor.inputSchema.properties.existingOrigins = { type: 'array', minItems: 1, maxItems: 9, items: { type: 'string', maxLength: 160 } };
  browserDescriptor.inputSchema.properties.existingStep = {
    type: 'object',
    required: ['op'],
    additionalProperties: false,
    properties: {
      op: { type: 'string', enum: ['tabs', 'tab_open', 'tab_select', 'tab_close'] },
      url: { type: 'string', maxLength: 2048 },
      tabRef: { type: 'string', pattern: '^[a-f0-9-]{32,36}$' }
    }
  };

  const browserRoute = async a => {
    if (typeof a?.action === 'string' && a.action.startsWith('existing_')) {
      if (a.action === 'existing_begin' && (browserTool.permissionStatus().active || browserTool.permissionStatus().pending)) {
        return { content: [{ type: 'text', text: JSON.stringify({ status: 'BLOCKED', reason: 'isolated_browser_active' }) }], isError: true };
      }
      const r = await existingBrowser.route(a);
      return { content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status) };
    }
    if (a?.action === 'open' && (existingBrowser.status().active || existingBrowser.status().opening)) {
      return { content: [{ type: 'text', text: JSON.stringify({ status: 'BLOCKED', reason: 'existing_browser_active' }) }], isError: true };
    }
    return browserTool.handle(a);
  };

  const desktopRank = require('./desktop-rank-approval.cjs').createDesktopRankApproval({
    resolveTransport: gatewayRankMode ? () => gatewayRankIdentity : null,
    approveExact: require('./ranked-exact-approval.cjs').requestExactApproval
  });
  const desktopSession = require('./desktop-session.cjs').createDesktopSession({
    backend: require('./winapp-desktop-backend.cjs').createWinAppBackend(),
    approve: desktopRank.approve,
    onScopeEnd: desktopRank.revokeAll
  });
  const projectSelectionModule = require('./project-selection.cjs');
  const repositoryDiscovery = require('./discovery.cjs');
  const projectSelection = projectSelectionModule.createProjectSelection({
    repoConfig,
    discovery: repositoryDiscovery,
    refresh: () => { if (invoke('maple_dev_repos', {}).status !== 'OK') throw Error('registry_refresh_failed'); }
  });
  const overlayManager = projectSelectionModule.createClientOverlayManager({
    repoConfig,
    discovery: require('./discovery.cjs'),
    ...(driveProbe ? { driveProbe } : {})
  });
  const projectRoutingModule = require('./project-routing.cjs');
  const projectRouter = projectRoutingModule.createProjectRouter({
    selection: projectSelection,
    repoConfig,
    inventory: () => invoke('maple_dev_repos', {})
  });
  const launchApprovals = require('./exact-launch-approvals.cjs').createExactLaunchApprovals({
    approve: requestLocalApproval,
    ttlMs: process.env.MAPLE_REPEAT_TTL_MS === undefined ? 1200000 : Number(process.env.MAPLE_REPEAT_TTL_MS),
    maxUses: process.env.MAPLE_REPEAT_USES === undefined ? 8 : Number(process.env.MAPLE_REPEAT_USES)
  });

  const durableEnabled = process.env.MAPLE_DURABLE_JOBS === '1' && process.env.MAPLE_LONG_TASKS === '1';
  const parallelPolicy = durableEnabled ? require('./parallel-dev-policy.cjs').loadParallelDevPolicy({ file: process.env.MAPLE_PARALLEL_POLICY_FILE, pin: process.env.MAPLE_PARALLEL_POLICY_SHA256 }) : null;
  delete process.env.MAPLE_PARALLEL_POLICY_FILE;
  delete process.env.MAPLE_PARALLEL_POLICY_SHA256;
  const cooperativePlanner = durableEnabled ? require('./cooperative-dev-scheduling.cjs').createCooperativePlanner({ enabled: process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING === '1' }) : null;
  delete process.env.MAPLE_COOPERATIVE_DEV_SCHEDULING;

  const cooperativeScheduleSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['mode', 'sharedResources'],
    description: 'Optional advisory scheduling for known independent developer checks. Requires owner-enabled cooperative mode; not isolation or authorization. Declare shared database, tcp-port, filesystem, device, group or gpu dependencies. Omit when unknown.',
    properties: {
      mode: { type: 'string', enum: ['cooperative'] },
      sharedResources: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 160 } }
    }
  };

  let waitingQueue = null;
  const baseLongJob = process.env.MAPLE_LONG_TASKS === '1'
    ? (durableEnabled
      ? require('./parallel-job-scheduler.cjs').createParallelJobScheduler({
        root: path.join(process.env.LOCALAPPDATA, 'Maple', 'owned-jobs-v1'),
        common: require('./durable-job-common.cjs'),
        createManager: require('./durable-job-command.cjs').createDurableJobCommand,
        createDiscovery: require('./durable-job-discovery.cjs').createJobDiscovery,
        validStart: require('./long-task-command.cjs').validStart,
        limits: require('./durable-job-limits.cjs').readLocalLimits(),
        approve: requestLocalApproval,
        approveRepeat: (prompt, core) => launchApprovals.authorize(prompt, core, { kind: 'finite' }),
        ...require('./parallel-job-scheduler.cjs').readLocalJobCapacity(),
        genericAdmission: () => waitingQueue?.genericAdmission() ?? null
      })
      : require('./long-task-command.cjs').createLongTaskCommand({ approve: requestLocalApproval }))
    : null;

  const jobDiscovery = durableEnabled
    ? {
      handle: async input => {
        const r = await baseLongJob.discover(input);
        return input.action === 'list' && r.status === 'OK'
          ? { ...r, waiting: waitingQueue?.list() ?? null, parallel: { ...r.parallel, policyConfigured: parallelPolicy.enabled, profileCount: parallelPolicy.profileCount, cooperativeSchedulingEnabled: cooperativePlanner.enabled } }
          : r;
      },
      shutdown: () => {}
    }
    : (process.env.MAPLE_DURABLE_JOBS === '1'
      ? require('./durable-job-discovery.cjs').createJobDiscovery({
        root: path.join(process.env.LOCALAPPDATA, 'Maple', 'owned-jobs-v1'),
        common: require('./durable-job-common.cjs'),
        approve: requestLocalApproval
      })
      : null);

  waitingQueue = baseLongJob && durableEnabled
    ? require('./deferred-job-queue.cjs').createDeferredJobQueue({
      root: path.join(process.env.LOCALAPPDATA, 'Maple', 'owned-jobs-v1'),
      common: require('./durable-job-common.cjs'),
      canDispatch: () => {
        if (!rankDispatcher.queueGrant()) return false;
        const p = authzEngine.evaluateCentralPolicy({
          tool: 'maple_host_job',
          args: { action: 'start_dev' }
        });
        return p.decision !== 'DENY';
      }
    })
    : null;
  const queuePump = waitingQueue ? setInterval(() => { void waitingQueue.drain(); }, 1500) : null;
  queuePump?.unref();

  function suspendWaiting() { try { waitingQueue?.suspend(); } catch {} }
  function stopWaiting() { if (queuePump) clearInterval(queuePump); waitingQueue?.shutdown(); }

  const devJob = baseLongJob && process.env.MAPLE_DURABLE_JOBS === '1'
    ? require('./durable-dev-check.cjs').createDurableDevCheck({
      manager: baseLongJob,
      dispatcher: rankDispatcher,
      repoConfig,
      lookup: require('./dev-rank-dispatcher.cjs').resolveTarget,
      parallelPolicy,
      cooperativePlanner,
      waitingQueue,
      approveCustom: requestLocalApproval
    })
    : null;
  const longJob = devJob
    ? require('./queued-dev-integration.cjs').wrapRoute(require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob, devJob), waitingQueue)
    : baseLongJob;
  const genericCooperation = baseLongJob && durableEnabled
    ? require('./generic-cli-cooperation.cjs').createGenericCliCooperation({ scheduler: baseLongJob, approve: requestLocalApproval, enabled: cooperativePlanner.enabled })
    : null;
  const genericJobRoute = input => (genericCooperation && input?.action === 'start' && Object.hasOwn(input, 'scheduling')
    ? genericCooperation.handle(input)
    : longJob.handle(input));
  const rank2CliRoute = require('./rank2-cli-routing.cjs').createRank2CliRoute({
    projectRouter,
    typedRoute: input => longJob.handle(input),
    genericRoute: genericJobRoute,
    enabled: !!devJob
  });
  const jobRoute = input => {
    const resolver = require('./executable-discovery.cjs');
    if (require('./job-context.cjs').hasContext(input) && (!durableEnabled || input.action !== 'start' || Object.hasOwn(input, 'scheduling') || (input.approvalMode !== undefined && input.approvalMode !== 'once'))) {
      return Promise.resolve({ status: 'BLOCKED', reason: 'job_context_requires_exact_exclusive_start', dispatchAttempted: false });
    }
    if (input?.action === 'start' && resolver.validName(input.program)) {
      return Promise.resolve({ schema: 'maple.host-job/0.1', status: 'BLOCKED', reason: 'executable_resolution_required', dispatchAttempted: false, ...resolver.resolutionGuidance(input.program) });
    }
    return rank2CliRoute(input);
  };

  const devJobBatch = devJob
    ? require('./dev-job-batch.cjs').createDevJobBatch({
      route: projectRouter.route,
      start: longJob.handle,
      maxJobMs: require('./durable-job-limits.cjs').readLocalLimits().maxJobMs
    })
    : null;
  const managedProcesses = devJob
    ? require('./managed-processes.cjs').createManagedProcesses({
      root: path.join(process.env.LOCALAPPDATA, 'Maple', 'managed-processes-v1'),
      approve: requestLocalApproval,
      approveRepeat: launchApprovals.authorize,
      createManager: require('./durable-job-command.cjs').createDurableJobCommand,
      validStart: require('./long-task-command.cjs').validStart,
      limits: require('./durable-job-limits.cjs').readLocalLimits(),
      common: require('./durable-job-common.cjs'),
      maxServices: process.env.MAPLE_MAX_SERVICES === undefined ? 8 : Number(process.env.MAPLE_MAX_SERVICES)
    })
    : null;
  const reviewedService = require('./reviewed-service-config.cjs').createConfiguredServiceBoundary({
    manager: managedProcesses,
    resolveTransport: gatewayRankMode ? () => gatewayRankIdentity : null
  });
  const projectService = managedProcesses
    ? require('./rank3-project-service.cjs').createProjectServiceRoute({
      manager: managedProcesses,
      projectRouter,
      repoConfig,
      resolveTransport: gatewayRankMode ? () => gatewayRankIdentity : null
    })
    : null;

  const terminalEnabled = process.env.MAPLE_TERMINAL_ENABLED === '1';
  const terminalModule = require('./scripts/maple-terminal-gateway.cjs');
  const baseRoot = path.resolve(repoConfig.repositories?.maple?.path || Object.values(repoConfig.repositories || {})[0]?.path || path.resolve(__dirname, '..'));
  const terminalBoundary = terminalEnabled
    ? terminalModule.configure({
      scheduler: baseLongJob,
      resolveTransport: () => gatewayRankIdentity,
      approveExact: require('./ranked-exact-approval.cjs').requestExactApproval,
      cwd: baseRoot,
      dependencies: process.env.MAPLE_TERMINAL_DEPENDENCIES
    })
    : require('./scripts/maple-terminal-boundary.cjs').createTerminalBoundary();
  const terminalRoutes = terminalModule.coordinate({
    boundary: terminalBoundary,
    scheduler: baseLongJob,
    browser: browserTool,
    existing: existingBrowser,
    managed: managedProcesses
  });

  let terminalShutdown = null;
  const closeTerminal = () => {
    if (terminalShutdown) return terminalShutdown;
    try {
      terminalShutdown = Promise.resolve(terminalBoundary.shutdown()).then(
        r => ({ cleanupVerified: r?.status === 'DISABLED' || (r?.status === 'CLOSED' && (r.cleanupVerified === true || (!r.sessionId && r.leaseHeld !== true))) }),
        () => ({ cleanupVerified: false })
      );
    } catch {
      terminalShutdown = Promise.resolve({ cleanupVerified: false });
    }
    return terminalShutdown;
  };

  let browserShutdown = null;
  const closeBrowser = () => {
    publicBrowserRank.shutdown();
    existingBrowser.shutdown();
    desktopRank.shutdown();
    reviewedService.shutdown();
    projectService?.shutdown();
    return browserShutdown ??= Promise.all([
      closeTerminal(),
      Promise.resolve().then(() => browserTool.shutdown()).catch(() => ({ cleanupVerified: false }))
    ]).then(([terminal, browser]) => ({
      ...browser,
      cleanupVerified: terminal.cleanupVerified === true && browser?.cleanupVerified === true,
      terminalCleanupVerified: terminal.cleanupVerified === true
    }));
  };

  const localDisclosureApproval = typeof approveLocalDisclosure === 'function' ? approveLocalDisclosure : requestLocalApproval;
  const mediaBridge = makeMediaBridge({ reviewRoot: mediaReviewRoot, approveShare: localDisclosureApproval });
  const { makeAudioContextBridge } = require('./media/mcp-audio-context.cjs');
  const audioBridge = makeAudioContextBridge({ outputRoot: mediaReviewRoot, approveShare: localDisclosureApproval });
  const { createMapleDcBridge } = require('./dc-native-bridge.cjs');
  const dcBridge = createMapleDcBridge();

  const childPath = (() => {
    const p = path.join(__dirname, 'child', 'server.cjs');
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink()) throw Error('invalid_child_server');
    return p;
  })();

  const legacyNames = ['maple_dev_repos', 'maple_dev_git', 'maple_dev_search', 'maple_dev_read_file', 'maple_dev_replace_text', 'maple_dev_create_file', 'maple_dev_check', 'maple_dev_git_stage', 'maple_dev_git_commit', 'maple_dev_git_push_review'];
  const projectAliases = Object.freeze(Object.fromEntries(legacyNames.slice(1).map(name => [name.replace('maple_dev_', 'maple_project_'), name])));
  const names = new Set([...legacyNames, ...Object.keys(projectAliases)]);
  const repoProp = { type: 'string', minLength: 1, maxLength: 500, description: 'Exact absolute local Git checkout root or existing repository ID. Validated automatically for reads, scoped edits and tests; no manual registration. Omit only for Maple itself. Rank 2 authorization remains separate.' };
  const publicationRepoProp = { type: 'string', minLength: 1, maxLength: 90, description: 'Exact resolved repository ID. Git publication retains separate authorization.' };
  function tool(name, description, properties, required, readOnlyHint) {
    return { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required }, annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false } };
  }
  const repos = { repo: repoProp };
  const extra = [
    tool('maple_dev_repos', 'List bounded repository inventory across local fixed drives (may be truncated). Use action find with query to search by folder name, lookup to validate an exact absolute Git root, or select for session identity resolution. Discovery and selection never grant edit, test, or command authority.', { action: { type: 'string', enum: ['lookup', 'select', 'find'] }, path: { type: 'string' }, query: { type: 'string', minLength: 1, maxLength: 80 }, refresh: { type: 'boolean' } }, [], false),
    tool('maple_dev_git', 'Read-only Git operations in a validated local checkout: status, head, branches, worktrees, log, path-scoped diff. No mutations.', { ...repos, operation: { type: 'string', enum: ['status', 'head', 'branches', 'worktrees', 'log', 'diff', 'staged_diff'] }, path: { type: 'string' } }, ['operation'], true),
    tool('maple_dev_search', 'Bounded source search in a validated local checkout. files includes tracked/untracked names; text searches tracked sources; secrets excluded.', { ...repos, operation: { type: 'string', enum: ['files', 'text'] }, query: { type: 'string' }, prefix: { type: 'string' } }, ['operation', 'query'], true),
    tool('maple_dev_read_file', 'Bounded UTF-8 read from a validated checkout, excluding secrets/symlinks. Legacy read unchanged; for large files use startLine/endLine (one-based, inclusive, at most 500 lines) or offset:0 (byte mode). Range reads support up to 8 MiB source files and 16 KiB pages. Continue using range.nextOffset and expectedSha256 from the previous page; hash mismatch requires a fresh read. No edit authority; existing edit size limit remains.', { ...repos, path: { type: 'string' }, startLine: { type: 'integer', minimum: 1, maximum: 8388609 }, endLine: { type: 'integer', minimum: 1, maximum: 8388609 }, offset: { type: 'integer', minimum: 0, maximum: 8388608 }, maxBytes: { type: 'integer', minimum: 4, maximum: 16384 }, expectedSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['path'], true),
    tool('maple_dev_replace_text', 'Scoped SHA-256 CAS unique-substring source edit in a validated local checkout. Reuse active Rank 2; no per-project registration.', { ...repos, path: { type: 'string' }, expectedSha256: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, ['path', 'expectedSha256', 'oldText', 'newText'], false),
    tool('maple_dev_create_file', 'Create-only UTF-8 source file inside validated local checkout; never overwrite. Reuse active Rank 2.', { ...repos, path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content'], false),
    tool('maple_dev_check', 'Short checks only. Prefer maple_host_job start_dev for builds, tests and other finite checks that may exceed the synchronous budget. Use maple_managed_process for servers/watchers. Rank 2 required for project code.', { ...repos, operation: { type: 'string', enum: ['git_diff_check', 'node_syntax', 'node_test', 'npm_script'] }, path: { type: 'string' }, cwd: { type: 'string', enum: ['.', 'apps/web', 'apps/api'] }, script: { type: 'string', enum: ['test', 'lint', 'typecheck', 'build', 'test:unit', 'test:ci'] } }, ['operation'], false),
    tool('maple_dev_git_stage', 'Stage only 1-10 explicitly requested existing source files under reusable Rank 2, matching branch/HEAD and content preflight. No directories, deletion staging, wildcard, commit or push.', { repo: { type: 'string', minLength: 1, maxLength: 500 }, paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 }, expectedBranch: { type: 'string' }, expectedHead: { type: 'string' } }, ['paths', 'expectedBranch', 'expectedHead'], false),
    tool('maple_dev_git_commit', 'Commit only explicitly listed paths on expected branch/HEAD. Requires separate local COMMIT approval; never auto-commit.', { repo: publicationRepoProp, paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 }, message: { type: 'string' }, expectedBranch: { type: 'string' }, expectedHead: { type: 'string' } }, ['paths', 'message', 'expectedBranch', 'expectedHead'], false),
    tool('maple_dev_git_push_review', 'Non-force push of exact HEAD to review/* branch only, never main. Requires separate local PUSH approval and matching branch/HEAD.', { repo: publicationRepoProp, expectedBranch: { type: 'string' }, expectedHead: { type: 'string' }, reviewBranch: { type: 'string' } }, ['expectedBranch', 'expectedHead', 'reviewBranch'], false)
  ];

  const projectTools = extra.filter(t => t.name !== 'maple_dev_repos').map(t => ({
    ...t,
    name: t.name.replace('maple_dev_', 'maple_project_'),
    description: 'For discovered Git projects (including MIHDineOS). ' + t.description,
    inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties } }
  }));

  const taskTool = tool('maple_dev_edit_test_once', 'One fresh Windows approval for exactly one scoped source-text edit followed by one verified Node test. No standing grant, Git publication, arbitrary commands, or unregistered repos.', {
    repo: { type: 'string', minLength: 1, maxLength: 90 },
    branch: { type: 'string', minLength: 1, maxLength: 100 },
    head: { type: 'string', pattern: '^[a-f0-9]{40}$' },
    path: { type: 'string', minLength: 1, maxLength: 240 },
    fileSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    oldText: { type: 'string', minLength: 1, maxLength: 40000 },
    newText: { type: 'string', maxLength: 40000 },
    testPath: { type: 'string', minLength: 1, maxLength: 240 },
    testSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
  }, ['repo', 'branch', 'head', 'path', 'fileSha256', 'oldText', 'newText', 'testPath', 'testSha256'], false);
  extra.push(taskTool);
  names.add(taskTool.name);

  const ownerGrantTool = tool('maple_rank_session', 'Check Rank 2 status or preflight a validated repository before an edit/test workflow. Renew requires explicit local reusable rank approval and executes no project code. Revoke clears the process-local grant. No individual identity attestation.', {
    action: { type: 'string', enum: ['status', 'revoke_all', 'preflight', 'renew'] },
    repo: { type: 'string', minLength: 1, maxLength: 500 }
  }, ['action'], false);
  extra.push(ownerGrantTool);
  names.add(ownerGrantTool.name);

  for (const descriptor of mediaBridge.tools) {
    if (names.has(descriptor.name)) throw Error('media_tool_collision');
    extra.push(descriptor);
    names.add(descriptor.name);
  }
  for (const descriptor of audioBridge.tools) {
    if (names.has(descriptor.name)) throw Error('audio_tool_collision');
    extra.push(descriptor);
    names.add(descriptor.name);
  }
  for (const descriptor of dcBridge.tools) {
    if (names.has(descriptor.name)) throw Error('dc_native_tool_collision');
    extra.push(descriptor);
    names.add(descriptor.name);
  }
  if (names.has(feedbackDescriptor.name)) throw Error('feedback_tool_collision');
  names.add(feedbackDescriptor.name);
  extra.push({ ...feedbackDescriptor, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } });
  if (terminalEnabled) {
    if (names.has(terminalModule.descriptor.name)) throw Error('terminal_tool_collision');
    names.add(terminalModule.descriptor.name);
    extra.push(terminalModule.descriptor);
  }
  if (names.has(browserDescriptor.name)) throw Error('browser_tool_collision');
  names.add(browserDescriptor.name);
  extra.push({ ...browserDescriptor, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } });
  if (names.has('maple_desktop')) throw Error('desktop_tool_collision');
  names.add('maple_desktop');
  extra.push({
    name: 'maple_desktop',
    description: 'Selected-window Windows semantic control. List returns opaque window references; select requires local consent; inspect returns bounded semantic controls. Explicit checkbox transitions and semantic Button invocation require exact local approval. Invoke takes elementRef only, returns DISPATCHED_UNVERIFIED on dispatch; confirm application effect independently, never automatically retry. Verify uses fresh provider state, not independent application evidence. Release clears selection. Set_text takes elementRef, expectedText and text for bounded public/non-sensitive single-line text replacement in writable non-password fields; new text is visible to local process monitors. Requires exact local approval and a matching fresh precheck; comparison and write are not atomic. No arbitrary keyboard, mouse, screenshots or app launch. Do not retry uncertain actions.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'list_windows', 'select', 'select_operate', 'inspect', 'act', 'verify', 'release', 'close', 'invoke', 'click_control', 'set_text', 'focus', 'press_key', 'screenshot', 'plan'] },
        windowRef: { type: 'string', pattern: '^[a-f0-9]{32}$' },
        elementRef: { type: 'string', pattern: '^[a-f0-9]{32}$' },
        expected: { type: 'string', enum: ['on', 'off'] },
        value: { type: 'string', enum: ['on', 'off'] },
        expectedText: { type: 'string', maxLength: 256 },
        text: { type: 'string', minLength: 1, maxLength: 256 },
        key: { type: 'string', maxLength: 32 },
        steps: { type: 'array', maxItems: 20, items: { type: 'object' } }
      }
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  });

  if (longJob) {
    if (names.has('maple_host_job')) throw Error('long_job_tool_collision');
    names.add('maple_host_job');
    extra.push({
      name: 'maple_host_job',
      description: (devJob ? 'Finite background jobs: use for builds, tests, conversions, installs and long commands. start_dev uses Rank 2 for built-in validated local project tests/builds; custom manifest-defined npm scripts require exact local review and exclusive admission (no automatic queue); busy typed checks can return QUEUED with queueId (use status/cancel with jobId=queueId; admitted ticket returns actual worker jobId); no automatic prompts or raw CLI queue; generic start with cooperative scheduling is advisory, exact one-use local approval only; omit scheduling for exclusive CLI; start_dev_batch admits two typed jobs in one call, without bypassing resource conflicts or individual job preflight; optional cooperative scheduling is advisory and owner-enabled; start requires exact local command approval. Optional context on exclusive generic start supplies nonsecret env entries and finite UTF-8 stdinText (4096 bytes); exact one-run approval covers all values, no reusable/cooperative or typed context. Input may be temporarily retained or echoed; never submit credentials. Bare executable names return ordered discovery candidates without dispatch; select a canonical absolute path and submit a reviewed request. For servers/watchers use maple_managed_process instead. Preserve requestKey on retries, poll status and output, never blindly relaunch an uncertain timed-out command. Output uses byte cursors; concatenate text in nextOffset order until complete (incomplete UTF-8 tails deferred). bytesBase64 is the exact raw page; decode each page separately. textValidUtf8 is page-local; invalid bytes and truncated logs require raw bytes. Use list to inspect admission, occupied leases, pending reservations and effective capacity; job_resource_busy includes conflict details. generic_cooperative_scope_unverified includes scopeFailure and corrective guidance. Never bypass conflicts or silently switch execution mode; recover with local approval to regain a lost job handle. Not a sandbox.' : 'Opt-in, owner-approved Windows job. Start requires a fresh local dialog. Status, output and cancel require its job ID. Not a host sandbox.'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['start', 'status', 'output', 'cancel', ...(devJob ? ['start_dev', 'start_dev_batch'] : []), ...(jobDiscovery ? ['list', 'recover'] : [])] },
          ...(devJob ? {
            scheduling: cooperativeScheduleSchema,
            context: {
              type: 'object',
              additionalProperties: false,
              description: 'Only exclusive generic start with requestKey and exact one-run approval. Nonsecret data only. Byte limits also enforced locally.',
              properties: {
                env: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: false, required: ['name', 'value'], properties: { name: { type: 'string', pattern: '^[A-Z][A-Z0-9_]{0,63}$' }, value: { type: 'string', maxLength: 512 } } } },
                stdinText: { type: 'string', maxLength: 4096 }
              }
            }
          } : {}),
          ...(jobDiscovery ? { jobRef: { type: 'string', pattern: '^[a-f0-9]{64}$' }, limit: { type: 'integer', minimum: 1, maximum: 50 } } : {}),
          ...(devJobBatch ? {
            jobs: {
              type: 'array',
              minItems: 2,
              maxItems: 2,
              description: 'Exactly two typed developer checks. Each retains its own requestKey and timeout. Admission is not atomic; resource conflicts still apply. Use existing job status/output for returned handles.',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['check', 'requestKey', 'timeoutMs'],
                properties: {
                  check: { type: 'object', additionalProperties: false, required: ['operation'], properties: { repo: { type: 'string', minLength: 1, maxLength: 500 }, operation: { type: 'string', enum: ['node_test', 'npm_script'] }, path: { type: 'string', minLength: 1, maxLength: 240 }, cwd: { type: 'string', enum: ['.', 'apps/web', 'apps/api'] }, script: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$', description: 'Built-in checks reuse Rank 2; other manifest-defined scripts require exact local review and exclusive admission.' } } },
                  requestKey: { type: 'string', pattern: '^[a-f0-9]{32,64}$' },
                  timeoutMs: { type: 'integer', minimum: 1000, maximum: 86400000 },
                  scheduling: cooperativeScheduleSchema
                }
              }
            }
          } : {}),
          ...(devJob ? { approvalMode: { type: 'string', enum: ['once', 'repeat_exact', 'rank2'], description: 'Optional for generic start only. Prefer start_dev for tests/builds. rank2 explicitly routes an equivalent canonical Node single-test or Node npm-cli supported script invocation through existing validated typed Rank 2 checks; unsupported commands are refused, never fall back. once/repeat_exact preserve exact local approval.' } } : {}),
          program: { type: 'string', minLength: 3, maxLength: 400 },
          args: { type: 'array', items: { type: 'string' }, description: 'Arguments kept separate; aggregate quoted command line must fit the Windows native limit.' },
          cwd: { type: 'string', minLength: 3, maxLength: 400 },
          timeoutMs: { type: 'integer', minimum: 1000, maximum: process.env.MAPLE_DURABLE_JOBS === '1' ? require('./durable-job-limits.cjs').readLocalLimits().maxJobMs : 1800000 },
          jobId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          ...(devJob ? { check: { type: 'object', additionalProperties: false, required: ['operation'], properties: { repo: repoProp, operation: { type: 'string', enum: ['node_test', 'npm_script'] }, path: { type: 'string', minLength: 1, maxLength: 240 }, cwd: { type: 'string', enum: ['.', 'apps/web', 'apps/api'] }, script: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$', description: 'Built-in checks reuse Rank 2; other manifest-defined scripts require exact local review and exclusive admission.' } } } } : {}),
          ...(process.env.MAPLE_DURABLE_JOBS === '1' ? { requestKey: { type: 'string', pattern: '^[a-f0-9]{32,64}$' } } : {}),
          stream: { type: 'string', enum: ['stdout', 'stderr'] },
          offset: { type: 'integer', minimum: 0, maximum: process.env.MAPLE_DURABLE_JOBS === '1' ? require('./durable-job-limits.cjs').MAX_LOG_BYTES : 65536 },
          length: { type: 'integer', minimum: 1, maximum: 4096 }
        }
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
    });
  }

  if (managedProcesses) {
    const name = 'maple_managed_process';
    if (names.has(name)) throw Error('managed_process_tool_collision');
    names.add(name);
    extra.push(tool(name, 'Use for servers, watchers and persistent executables (not short host_command or finite build jobs). Check list before starting; retain name, jobId and requestKey. Start returns promptly; poll status for TCP/HTTP readiness and output for logs. Output uses byte cursors and UTF-8 continuation; bytesBase64 is the exact raw page. Recover with owner approval; stop only exact owned job. No implicit shell or PID kill. Locally configured recipes only: list_reviewed and start_reviewed by name/requestKey, with explicit scoped Rank 3 approval.', {
      action: { type: 'string', enum: ['start', 'list', 'status', 'output', 'stop', 'recover', 'list_reviewed', 'start_reviewed', 'start_project'] },
      repo: { type: 'string', minLength: 1, maxLength: 500 },
      projectCwd: { type: 'string', enum: ['.', 'apps/web', 'apps/api'] },
      script: { type: 'string', enum: ['dev', 'start'] },
      approvalMode: { type: 'string', enum: ['once', 'repeat_exact'], description: 'Optional for start. First repeat_exact launch asks explicit local consent; identical reviewed restarts may reuse it.' },
      name: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,79}$' },
      program: { type: 'string', minLength: 3, maxLength: 400 },
      args: { type: 'array', items: { type: 'string' }, description: 'Separate argv, within the Windows native budget.' },
      cwd: { type: 'string', minLength: 3, maxLength: 400 },
      timeoutMs: { type: 'integer', minimum: 1000, maximum: require('./durable-job-limits.cjs').readLocalLimits().maxJobMs },
      requestKey: { type: 'string', pattern: '^[a-f0-9]{32,64}$' },
      jobId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      readiness: { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { type: 'string', enum: ['process', 'tcp', 'http'] }, host: { type: 'string', enum: ['127.0.0.1', '::1'] }, port: { type: 'integer', minimum: 1, maximum: 65535 }, path: { type: 'string', maxLength: 2048 }, statusCode: { type: 'integer', minimum: 100, maximum: 599 }, contains: { type: 'string', minLength: 1, maxLength: 512 } } },
      stream: { type: 'string', enum: ['stdout', 'stderr'] },
      offset: { type: 'integer', minimum: 0, maximum: require('./durable-job-limits.cjs').MAX_LOG_BYTES },
      length: { type: 'integer', minimum: 1, maximum: 4096 }
    }, ['action'], false));
  }

  const gatewayStartedAt = Date.now();
  const gatewayVersion = (() => {
    for (const p of [path.join(__dirname, 'release-manifest.json'), path.join(__dirname, '..', 'package.json')]) {
      try {
        const v = JSON.parse(fs.readFileSync(p, 'utf8'))?.version;
        if (typeof v === 'string' && v) return v;
      } catch {}
    }
    return 'unknown';
  })();
  const gatewayReleaseDir = path.basename(__dirname);
  const { createAuditLogger } = require('./audit-log.cjs');
  const auditLogger = createAuditLogger();
  const effectiveTokenStore = tokenStore || createHubTokenStore();
  const coordinationDir = path.dirname(effectiveTokenStore.storePath);
  const effectiveGrantStore = grantStore || createGrantStore({
    storePath: path.join(coordinationDir, 'grants.json'),
    coordinationDir
  });
  const effectivePolicyStore = policyStore || createPolicyStore({
    storePath: path.join(coordinationDir, 'policy-store.json'),
    coordinationDir,
    ...(driveProbe ? { driveProbe } : {})
  });
  const authzEngine = createAuthzEngine({
    grantStore: effectiveGrantStore,
    tokenStore: effectiveTokenStore,
    policyStore: effectivePolicyStore,
    auditLogger,
    getAutonomyMode: () => autonomyConfig.autonomyMode,
    verifyInternalAgentCtx: ctx => Boolean(ctx && typeof ctx === 'object' && ctx[INTERNAL_AGENT_CAPABILITY] === true),
    ...(approveDialog ? { approveDialog } : {}),
    ...(driveProbe ? { driveProbe } : {})
  });

  const child = spawn(process.execPath, [childPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, cwd: baseRoot });
  child.stdin.on('error', () => {});
  child.stderr.on('data', () => {});

  let nextChildId = 1;
  const inflightChild = new Map();
  let isShutDown = false;

  function getClientActiveDevGrants(clientId) {
    try {
      if (!effectiveGrantStore || typeof effectiveGrantStore.listGrants !== 'function') return [];
      const activeClient = typeof effectiveTokenStore?.getActiveClient === 'function'
        ? effectiveTokenStore.getActiveClient(clientId)
        : null;
      const listed = effectiveGrantStore.listGrants({ clientId });
      if (!listed || !listed.ok || !Array.isArray(listed.grants)) return [];
      const nowMs = Date.now();
      return listed.grants
        .filter(g => (
          g &&
          g.revokedAt === null &&
          g.globalEpoch === listed.globalEpoch &&
          (!activeClient || !activeClient.ok || g.clientGeneration === activeClient.generation) &&
          (g.expiresAt === null || nowMs < Date.parse(g.expiresAt))
        ))
        .map(g => ({
          grantId: g.grantId,
          capability: g.capability,
          rank: g.rank,
          repoPath: g.target?.canonicalPath || null,
          branch: g.target?.branch || null,
          expiresAt: g.expiresAt || null,
          constraints: g.constraints ? {
            allowedTestOps: g.constraints.allowedTestOps || null,
            allowedNpmScripts: g.constraints.allowedNpmScripts || null,
            cwd: g.constraints.cwd || null,
            testPath: g.constraints.testPath || null
          } : null
        }));
    } catch {
      return [];
    }
  }

  function buildHttpBlockRecovery(reason, { tool = null, target = null } = {}) {
    if (reason === 'http_privileged_action_requires_phase2_client_scoping' && !effectiveHttpDevWrites) {
      return {
        code: 'ENABLE_HTTP_DEV_WRITES',
        ownerAction: 'Restart Maple launcher with -EnableHttpDevWrites, then authorize a repository in Control Center -> Grants & Clients.'
      };
    }
    if (reason === 'http_privileged_action_requires_phase2_client_scoping') {
      return {
        code: 'OPERATION_BLOCKED_OVER_HTTP',
        ownerAction: `Tool ${tool || 'requested'} is intentionally blocked over HTTP (Rank 3 / deferred). Perform it locally with explicit owner approval.`
      };
    }
    if (reason === 'local_approval_unavailable' || reason === 'owner_declined' || reason === 'approval_dialog_error') {
      const repoHint = target?.canonicalPath ? ` for ${target.canonicalPath}` : '';
      return {
        code: 'GRANT_DEV_ACCESS_IN_CONTROL_CENTER',
        ownerAction: `Open Maple Control Center (http://127.0.0.1:5173) -> Grants & Clients and create a temporary Rank 2 dev grant${repoHint} for this client.`
      };
    }
    if (reason === 'protected_or_detached_branch') {
      return {
        code: 'SWITCH_OFF_PROTECTED_BRANCH',
        ownerAction: 'Rank 2 edits and tests are blocked on protected or detached branches. Checkout a feature/fix branch first.'
      };
    }
    if (reason === 'grant_expired' || reason === 'grant_revoked' || reason === 'global_epoch_mismatch' || reason === 'client_generation_mismatch') {
      return {
        code: 'RENEW_DEV_GRANT',
        ownerAction: 'The active Rank 2 grant expired or was revoked. Re-authorize in Maple Control Center -> Grants & Clients.'
      };
    }
    return null;
  }

  function clarifyStatusReply(reply, ctx) {
    const result = reply?.result;
    if (!result || result.isError === true) return reply;
    if (Array.isArray(result.tools)) {
      for (const descriptor of result.tools) {
        if (descriptor?.name === 'maple_host_command') {
          descriptor.description = 'Short commands only (maximum eight seconds). For finite long commands use maple_host_job; for dev servers/watchers use maple_managed_process. A timed-out command can have effects: inspect state before retrying. Preview does not execute; run retains existing local approval.';
        }
        if (descriptor?.name === 'maple_command_permissions') {
          descriptor.description = 'Inspect or revoke cached development, command, exact-launch, file-read and selected desktop/browser permissions. Revoke clears cached grants and selected scopes; it does not stop existing detached jobs/services or cancel every pending one-time approval. Browser cleanup is asynchronous; inspect browserScope. Never creates grants.';
        }
        if (descriptor?.name === 'maple_status') {
          descriptor.description = 'Report native-child connectivity and capabilities. This is not an effective gateway permission check. Use maple_rank_session status for Rank 2 development access, and maple_command_permissions status for exact command approvals. No laptop secrets.';
        }
      }
    }
    if (!Array.isArray(result.content) || result.content.length !== 1 || result.content[0]?.type !== 'text') return reply;
    let receipt;
    try { receipt = JSON.parse(result.content[0].text); } catch { return reply; }
    if (!receipt || receipt.schema !== 'maple.mcp/0.1' || receipt.status !== 'AVAILABLE' ||
      receipt.execution !== 'NONE' || !Array.isArray(receipt.capabilities) ||
      !receipt.capabilities.includes('maple_status') ||
      typeof receipt.generalActEnabled !== 'boolean' || typeof receipt.ownerGrantAvailable !== 'boolean') {
      return reply;
    }
    const clarified = {
      ...receipt,
      statusScope: 'NATIVE_CHILD_ONLY',
      gatewayHealth: {
        version: gatewayVersion,
        releaseDir: gatewayReleaseDir,
        uptimeSec: Math.max(0, Math.floor((Date.now() - gatewayStartedAt) / 1000)),
        childAlive: child.exitCode === null && child.signalCode === null,
        auditLogActive: process.env.MAPLE_AUDIT_DISABLED !== '1',
        terminalEnabled,
        autonomyMode: autonomyConfig.autonomyMode
      },
      permissionStatus: {
        development: {
          state: 'CHECK_RANK_SESSION',
          tool: 'maple_rank_session',
          arguments: { action: 'status' },
          note: 'An active Rank 2 grant can permit scoped repository edits/tests while native-child ownerGrantAvailable and generalActEnabled are false. Individual requester identity is not attested.'
        },
        generalHost: {
          state: 'COMMAND_POLICY_CHECK_REQUIRED',
          tool: 'maple_command_permissions',
          arguments: { action: 'status' },
          note: 'Fixed diagnostics and exact cached approvals are separate from Rank 2. Other commands and durable starts may require local approval.'
        },
        critical: { state: 'SEPARATE_EXPLICIT_APPROVAL_REQUIRED', rank2Included: false }
      },
      ...(ctx?.transport === 'http' ? (() => {
        const capabilityStoreRecords = getClientActiveDevGrants(ctx.clientId);
        const brokerGrants = typeof rankDispatcher?.listGrants === 'function'
          ? rankDispatcher.listGrants().filter(g => g && g.clientId === ctx.clientId)
          : [];
        const activeRank2Grants = brokerGrants.map(g => ({
          authority: 'ENFORCED_RANK2_BROKER',
          repoId: g.repository || null,
          scopeKey: g.scopeKey || null,
          rank: g.rank ?? 2,
          actions: Array.isArray(g.actions) ? g.actions : [],
          expiresInMs: g.expiresInMs ?? null,
          createdAt: g.createdAt ?? null,
          lastUsedAt: g.lastUsedAt ?? null
        }));
        const recoveryHint = !effectiveHttpDevWrites
          ? 'Tier B dev writes/tests are disabled. Ask the owner to restart Maple with -EnableHttpDevWrites.'
          : (activeRank2Grants.length === 0
            ? 'Tier B is enabled, but no live Rank 2 broker grants exist for this client. Ask the owner to authorize a repository in Maple Control Center -> Grants & Clients.'
            : null);
        return {
          authenticatedClient: {
            clientId: ctx.clientId,
            clientName: ctx.clientName || ctx.clientId,
            transport: 'http',
            sessionId: ctx.sessionId || null,
            httpPolicy: effectiveHttpDevWrites ? 'PHASE2_TIER_B_DEV_WRITES_ENABLED' : 'PHASE2_TIER_A_READ_ONLY_DEFAULT',
            httpDevWritesEnabled: effectiveHttpDevWrites,
            activeGrants: activeRank2Grants,
            activeRank2Grants,
            activeRank2Authority: 'ENFORCED_RANK2_BROKER',
            capabilityStoreRecords: capabilityStoreRecords.map(r => ({ ...r, authority: 'AUDIT_VISIBILITY_ONLY' })),
            capabilityStoreAuthority: 'AUDIT_VISIBILITY_ONLY',
            recoveryHint
          }
        };
      })() : {})
    };
    result.content[0] = { ...result.content[0], text: JSON.stringify(clarified) };
    return reply;
  }

  function filterHttpToolCatalog(tools) {
    if (!Array.isArray(tools)) return [];
    const filtered = [];
    for (const tool of tools) {
      if (!tool || typeof tool.name !== 'string') continue;
      const exposure = getHttpToolExposure(tool.name, { httpDevWritesEnabled: effectiveHttpDevWrites });
      if (!exposure.available) continue;

      const exposedActions = new Set(exposure.operations.map(item => item.action).filter(Boolean));
      const exposedOperations = new Set(exposure.operations.map(item => item.operation).filter(Boolean));
      const copy = { ...tool };
      if (tool.inputSchema && typeof tool.inputSchema === 'object') {
        const schema = JSON.parse(JSON.stringify(tool.inputSchema));
        const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
        if (Array.isArray(properties.action?.enum)) {
          properties.action.enum = properties.action.enum.filter(value => exposedActions.has(value));
        }
        if (Array.isArray(properties.operation?.enum)) {
          properties.operation.enum = properties.operation.enum.filter(value => exposedOperations.has(value));
        }
        if (exposedOperations.has('npm_script') && properties.script && typeof properties.script === 'object') {
          const allowedScripts = [...new Set(exposure.operations.flatMap(item => item.allowedScripts || []))];
          properties.script.enum = allowedScripts;
        }
        copy.inputSchema = schema;
      }

      const labels = new Set();
      for (const item of exposure.operations) {
        if (item.action) labels.add(`action=${item.action}`);
        else if (item.operation) labels.add(`operation=${item.operation}`);
        else labels.add('default/list');
      }
      const summary = [...labels].join(', ');
      copy.description = `${typeof tool.description === 'string' ? tool.description : ''} HTTP transport supports: ${summary}.`.trim();
      filtered.push(copy);
    }
    return filtered;
  }

  function finalizeReply(reply, ctx) {
    try { feedbackTool.observeReply(reply); } catch {}
    try { auditLogger.observeReply(reply, ctx); } catch {}
    return reply;
  }

  function clearInflightChild(errorMessage) {
    for (const [wireKey, entry] of inflightChild) {
      if (entry.timer) clearTimeout(entry.timer);
      inflightChild.delete(wireKey);
      entry.resolve(finalizeReply({ jsonrpc: '2.0', id: entry.originalId, error: { code: -32000, message: errorMessage } }, entry.ctx));
    }
  }

  const old = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  old.on('line', line => {
    try {
      const reply = JSON.parse(line);
      if (Object.hasOwn(reply, 'id')) {
        const wireKey = String(reply.id);
        const entry = inflightChild.get(wireKey);
        // Late responses for timed-out or already-settled requests are ignored cleanly (no cross-talk).
        if (!entry) return;
        if (entry.timer) clearTimeout(entry.timer);
        inflightChild.delete(wireKey);
        reply.id = entry.originalId;
        clarifyStatusReply(reply, entry.ctx);
        if (entry.permissionRequest) {
          try {
            const item = reply.result?.content?.[0];
            const payload = JSON.parse(item?.text || 'null');
            if (payload?.schema === 'maple.command-policy/0.1' && ((entry.permissionRequest.action === 'status' && payload.status === 'ACTIVE') || (entry.permissionRequest.action === 'revoke_all' && payload.status === 'REVOKED'))) {
              const rawGrant = rank3ControlGrant?.getControlGrant?.() ?? nocaController?.getControlGrant?.() ?? null;
              const isActiveR3 = Boolean(rawGrant && rawGrant.active === true && typeof rawGrant.grantId === 'string' && rawGrant.grantId.startsWith('r3g_'));
              const clientMatched = entry.ctx?.transport !== 'http' || !entry.ctx?.clientId || rawGrant?.clientId === entry.ctx.clientId;
              const nocaControlGrant = isActiveR3
                ? {
                    active: true,
                    grantId: rawGrant.grantId,
                    clientId: rawGrant.clientId,
                    apps: Array.isArray(rawGrant.apps) ? [...rawGrant.apps] : [],
                    allowMediaControl: Boolean(rawGrant.allowMediaControl),
                    allowRemoteTerminal: Boolean(rawGrant.allowRemoteTerminal),
                    grantedAt: rawGrant.grantedAt,
                    expiresAt: rawGrant.expiresAt,
                    remainingMs: rawGrant.remainingMs
                  }
                : null;
              const nocaActionReady = Boolean(isActiveR3 && clientMatched);
              item.text = JSON.stringify({
                ...payload,
                repeatLaunchApprovals: entry.permissionRequest.result || launchApprovals.status(),
                developmentRank: rankDispatcher.status(),
                desktopScope: desktopSession.permissionStatus(),
                browserScope: browserTool.permissionStatus(),
                publicBrowserRank: publicBrowserRank.status(),
                existingBrowserRank: existingBrowser.status(),
                desktopRank: desktopRank.status(),
                reviewedServiceRank: reviewedService.status(),
                projectServiceRank: projectService?.status() ?? null,
                terminalScope: terminalBoundary.status(),
                nocaControlGrant,
                nocaActionReady,
                revocationScope: 'CACHED_GRANTS_AND_SELECTED_SCOPES',
                runningProcessesStopped: false,
                allPendingOneTimeApprovalsCancelled: false
              });
            }
          } catch {}
        }
        if (entry.isToolsList && Array.isArray(reply.result?.tools)) {
          const existing = new Set(reply.result.tools.map(t => t.name));
          reply.result.tools.push(...[...extra, ...projectTools].filter(t => !existing.has(t.name)));
          if (entry.ctx.transport === 'http') {
            reply.result.tools = filterHttpToolCatalog(reply.result.tools);
            if (agentMcpBridge?.descriptor && !reply.result.tools.some(t => t?.name === agentMcpBridge.descriptor.name)) {
              reply.result.tools.push(agentMcpBridge.descriptor);
            }
          }
        }
        entry.resolve(finalizeReply(reply, entry.ctx));
      }
    } catch {
      onStderr('[Maple Dev] malformed base output\n');
    }
  });

  child.on('error', () => onStderr('[Maple Dev] base Maple server could not start\n'));
  child.on('exit', code => {
    clearInflightChild('base_maple_server_exited');
    stopWaiting();
    desktopSession.shutdown();
    taskRunner.shutdown();
    rankDispatcher.shutdown();
    onStderr('[Maple Dev] base Maple server exited\n');
    if (typeof onChildExit === 'function') {
      void closeBrowser().then(r => onChildExit(code, r));
    }
  });

  function revokeAllGlobal({ ownerAuthorized = false } = {}) {
    if (ownerAuthorized !== true) {
      return { status: 'BLOCKED', reason: 'global_revocation_requires_owner_authorization' };
    }
    const storeRev = effectiveGrantStore.revokeAllGlobal({ ownerAuthorized: true, reason: 'gateway_global_revocation' });
    if (storeRev.status !== 'REVOKED') {
      return { status: 'BLOCKED', reason: storeRev.reason || 'global_revocation_failed' };
    }
    let overlayCleanup = 'OK';
    try { overlayManager.clearAll(); } catch { overlayCleanup = 'DEGRADED'; }
    rankDispatcher.revokeAll();
    suspendWaiting();
    publicBrowserRank.revokeAll();
    existingBrowser.revokeAll();
    reviewedService.revokeAll();
    projectService?.revokeAll();
    desktopSession.revoke();
    void terminalBoundary.revoke().catch(() => {});
    void browserTool.revoke();
    const repeatLaunchApprovals = launchApprovals.revokeAll();
    const auditRes = auditLogger.recordRevocationEvent({
      clientId: 'owner',
      transport: 'owner',
      decision: 'REVOKED',
      reason: 'global_emergency_revocation'
    });
    return {
      status: 'REVOKED',
      scope: 'GLOBAL_OWNER_AUTHORIZED',
      globalEpoch: storeRev.globalEpoch,
      revokedGrants: storeRev.revokedCount,
      overlayCleanup,
      auditRecorded: auditRes.ok,
      repeatLaunchApprovals
    };
  }

  function forwardToChild(msg, ctx, permissionRequest = null) {
    if (isShutDown || child.stdin.destroyed || child.exitCode !== null) {
      return Promise.resolve(Object.hasOwn(msg, 'id')
        ? finalizeReply({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'gateway_shutting_down' } }, ctx)
        : null);
    }
    if (!Object.hasOwn(msg, 'id')) {
      const notifLine = JSON.stringify(msg);
      if (Buffer.byteLength(notifLine, 'utf8') > CHILD_MAX_LINE_BYTES) return Promise.resolve(null);
      try { child.stdin.write(notifLine + '\n'); } catch {}
      return Promise.resolve(null);
    }
    const wireId = `maple_req_${nextChildId++}`;
    const serialized = JSON.stringify({ ...msg, id: wireId });
    // H1: Enforce child/server.cjs 65,536-byte line cap BEFORE writing so oversized requests
    // never elicit an uncorrelated id:null error or hang inflightChild.
    if (Buffer.byteLength(serialized, 'utf8') > CHILD_MAX_LINE_BYTES) {
      return Promise.resolve(finalizeReply({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32600, message: 'child_request_too_large' }
      }, ctx));
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const entry = inflightChild.get(wireId);
        if (!entry) return;
        inflightChild.delete(wireId);
        entry.resolve(finalizeReply({
          jsonrpc: '2.0',
          id: entry.originalId,
          error: { code: -32000, message: 'child_request_timeout' }
        }, entry.ctx));
      }, effectiveChildTimeoutMs);
      timer.unref();

      inflightChild.set(wireId, {
        originalId: msg.id,
        resolve,
        ctx,
        timer,
        isToolsList: msg.method === 'tools/list',
        permissionRequest
      });
      try {
        child.stdin.write(serialized + '\n');
      } catch {
        clearTimeout(timer);
        inflightChild.delete(wireId);
        resolve(finalizeReply({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'child_write_failed' } }, ctx));
      }
    });
  }

  async function handleHttpToolCall(msg, ctx) {
    if (!Object.hasOwn(msg, 'id')) return null;
    const respond = result => finalizeReply({ jsonrpc: '2.0', id: msg.id, result }, ctx);
    const respondJson = (payload, isError = false) => respond({
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError
    });

    const rawName = typeof msg.params?.name === 'string' ? msg.params.name : '';
    const rawArgs = msg.params?.arguments ?? {};
    const canonical = projectAliases[rawName] || rawName;

    // Sync overlay lifecycle with authoritative client generation (clears stale overlays after revocation/reactivation).
    if (typeof effectiveTokenStore.getActiveClient === 'function') {
      const liveClient = effectiveTokenStore.getActiveClient(ctx.clientId);
      if (liveClient.ok) {
        overlayManager.syncClientGeneration(ctx.clientId, liveClient.generation);
      } else {
        overlayManager.clearClient(ctx.clientId);
      }
    }

    if (rawName === 'maple_agent_task') {
      if (!agentMcpBridge || ctx?.authenticated !== true || ctx?.transport !== 'http') {
        return respondJson({ status: 'BLOCKED', reason: 'agent_task_bridge_unavailable' }, true);
      }
      const active = effectiveTokenStore.getActiveClient(ctx.clientId);
      if (!active.ok || active.generation !== ctx.clientGeneration) {
        return respondJson({ status: 'BLOCKED', reason: 'agent_requester_generation_stale' }, true);
      }
      const result = agentMcpBridge.execute(rawArgs, ctx);
      return respondJson(result, !['CREATED', 'EXISTS', 'OK'].includes(result?.status));
    }

    // 0b. Unified Maple Tool Hub dispatch (when attached via setUnifiedToolHub in Hub runtime).
    //     Preserves exact 50-tool behavior when unifiedToolHub is not attached.
    if (unifiedToolHub && typeof unifiedToolHub.getToolDescriptor === 'function') {
      const unifiedDesc = unifiedToolHub.getToolDescriptor(rawName);
      if (unifiedDesc) {
        const centralPolicy = authzEngine.evaluateCentralPolicy({ tool: rawName, args: rawArgs });
        if (centralPolicy.decision === 'DENY') {
          return respondJson({
            status: 'DENIED',
            decisionOutcome: 'DENY',
            reason: centralPolicy.reason,
            transport: 'http',
            clientId: ctx.clientId,
            tool: rawName
          }, true);
        }
        let httpOwnerApproved = false;
        if (unifiedDesc.requiresApproval) {
          const requiresDevWrites = unifiedDesc.name === 'maple_media_ffmpeg' || unifiedDesc.name === 'maple_capcut_edit';
          const httpGrant = (requiresDevWrites && !effectiveHttpDevWrites)
            ? { allowed: false, reason: 'http_dev_writes_disabled' }
            : (!HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS.has(unifiedDesc.name)
              ? { allowed: false, reason: 'http_unified_write_requires_canonical_grant_tool' }
              : (typeof unifiedToolHub.checkHttpUnifiedApproval === 'function'
                ? unifiedToolHub.checkHttpUnifiedApproval({ toolName: rawName, clientId: ctx.clientId, args: rawArgs })
                : { allowed: false, reason: 'http_unified_write_requires_canonical_grant_tool' }));
          if (!httpGrant || httpGrant.allowed !== true) {
            return respondJson({
              status: 'BLOCKED',
              decisionOutcome: 'BLOCKED',
              reason: httpGrant?.reason || 'http_unified_write_requires_canonical_grant_tool',
              transport: 'http',
              clientId: ctx.clientId,
              tool: rawName,
              domain: unifiedDesc.domain,
              riskRank: unifiedDesc.riskRank,
              httpPolicy: 'UNIFIED_HTTP_READ_ONLY_ENFORCED'
            }, true);
          }
          httpOwnerApproved = true;
        }
        try {
          const execRes = await unifiedToolHub.executeTool({
            name: unifiedDesc.name,
            args: rawArgs,
            requester: `mcp-http:${ctx.clientId || 'unknown'}`,
            ownerApproved: httpOwnerApproved
          });
          return respondJson(execRes, !execRes.ok);
        } catch (err) {
          return respondJson({
            status: 'FAILED',
            reason: err?.message || 'unified_tool_execution_failed',
            transport: 'http',
            clientId: ctx.clientId,
            tool: rawName
          }, true);
        }
      }
    }

    // 1. Exhaustive catalog classification (fail closed on unknown/malformed).
    const classified = normalizeToolCall(rawName, rawArgs);
    if (!classified.ok) {
      return respondJson({
        status: 'BLOCKED',
        reason: classified.reason,
        transport: 'http',
        clientId: ctx.clientId,
        tool: rawName
      }, true);
    }

    // 2. Milestone 2.3 Capability Tier Gate (Tier B OFF by default; Deferred ALWAYS blocked).
    const tier = classifyHttpTier(canonical, rawName, rawArgs, effectiveHttpDevWrites);
    if (!tier.allowed) {
      const recovery = buildHttpBlockRecovery(tier.reason, { tool: rawName });
      return respondJson({
        status: 'BLOCKED',
        decisionOutcome: tier.outcome || 'BLOCKED',
        reason: tier.reason,
        transport: 'http',
        clientId: ctx.clientId,
        tool: rawName,
        httpPolicy: effectiveHttpDevWrites ? 'PHASE2_TIER_B_DEV_WRITES_ENABLED' : 'PHASE2_TIER_A_READ_ONLY_DEFAULT',
        ...(recovery ? { recovery } : {})
      }, true);
    }

    // 3. Client-scoped self-revocation (revokes ONLY ctx.clientId grants & overlay; NEVER revokes auth token or other clients).
    if ((canonical === 'maple_rank_session' || rawName === 'maple_command_permissions') && rawArgs?.action === 'revoke_all') {
      const decision = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
      if (decision.outcome !== 'ALLOW') {
        return respondJson({
          status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
          decisionOutcome: decision.outcome,
          reason: decision.reason,
          clientId: ctx.clientId
        }, true);
      }
      const revAdmission = authzEngine.admitCanonicalAndExecute({
        decision,
        ctx,
        executeSync: () => effectiveGrantStore.revokeClientGrants(ctx.clientId, 'client_self_revoke')
      });
      if (!revAdmission.admitted) {
        return respondJson({ status: 'BLOCKED', reason: revAdmission.reason, clientId: ctx.clientId }, true);
      }
      const rev = revAdmission.value;
      if (rev.status !== 'REVOKED') {
        return respondJson({ status: 'BLOCKED', reason: rev.reason || 'client_revocation_failed', clientId: ctx.clientId }, true);
      }
      let overlayCleanup = 'OK';
      try { overlayManager.clearClient(ctx.clientId); } catch { overlayCleanup = 'DEGRADED'; }
      const auditRes = auditLogger.recordRevocationEvent({
        clientId: ctx.clientId,
        clientGeneration: decision.principal.generation,
        transport: 'http',
        sessionId: ctx.sessionId,
        tool: rawName,
        decision: 'REVOKED',
        reason: 'client_self_revoke'
      });
      return respondJson({
        status: 'REVOKED',
        scope: 'CLIENT_ONLY',
        clientId: ctx.clientId,
        revokedCount: rev.revokedCount,
        overlayCleanup,
        auditRecorded: auditRes.ok,
        authTokenRevoked: false
      }, false);
    }

    // 4. Client-isolated maple_dev_repos (select/lookup/find/list via overlayManager + admission gating).
    if (canonical === 'maple_dev_repos') {
      const decision = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
      if (decision.outcome !== 'ALLOW') {
        return respondJson({
          status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
          decisionOutcome: decision.outcome,
          reason: decision.reason,
          clientId: ctx.clientId
        }, true);
      }
      if (Object.hasOwn(rawArgs, 'action')) {
        // MEDIUM-2: Gate overlay actions (select/lookup/find) through canonical admission and commit-time revalidation.
        const preAdmit = authzEngine.admitCanonicalAndExecute({
          decision,
          ctx,
          executeSync: () => true
        });
        if (!preAdmit.admitted) {
          return respondJson({ status: 'BLOCKED', reason: preAdmit.reason, clientId: ctx.clientId }, true);
        }
        const res = await overlayManager.handleForClient(ctx.clientId, rawArgs, {
          admitCommit: commit => authzEngine.admitCanonicalAndExecute({
            decision,
            ctx,
            executeSync: commit
          })
        });
        return respondJson(res, res.status !== 'OK');
      }
      const admitted = authzEngine.admitCanonicalAndExecute({
        decision,
        ctx,
        executeSync: () => invoke('maple_dev_repos', rawArgs)
      });
      if (!admitted.admitted) return respondJson({ status: 'BLOCKED', reason: admitted.reason, clientId: ctx.clientId }, true);
      return respondJson(admitted.value, admitted.value.status !== 'OK');
    }

    // 5. Repository tools (Tier A read-only & Tier B scoped dev writes/bounded tests):
    //    Resolve immutable ResolvedExecutionContext ONCE -> authorize -> cross-process admitAndExecute
    //    -> invoke directly with { resolvedRepo } (ZERO second repo lookup; ZERO access to legacy rankDispatcher!).
    if (HTTP_REPO_EXEC_TOOLS.has(canonical)) {
      const resolved = await projectRoutingModule.resolveExecutionContext(canonical, rawArgs, {
        clientId: ctx.clientId,
        overlayManager,
        inventory: () => invoke('maple_dev_repos', {}),
        ...(driveProbe ? { driveProbe } : {})
      });
      if (resolved.status !== 'OK' || !resolved.context) {
        return respondJson(resolved, true);
      }
      const resolvedCtx = resolved.context;
      const decision = await authzEngine.authorizeCanonical({
        tool: rawName,
        args: rawArgs,
        ctx,
        target: resolvedCtx.target,
        recipeInput: resolvedCtx.recipeInput
      });
      if (decision.outcome !== 'ALLOW') {
        const recovery = buildHttpBlockRecovery(decision.reason, { tool: rawName, target: resolvedCtx.target });
        return respondJson({
          status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
          decisionOutcome: decision.outcome,
          reason: decision.reason,
          clientId: ctx.clientId,
          tool: rawName,
          riskRank: classified.riskRank,
          ...(recovery ? { recovery } : {})
        }, true);
      }

      const authKind = classified.capability === 'source.edit'
        ? 'write'
        : (classified.capability === 'git.stage'
          ? 'stage'
          : (classified.capability === 'git.commit'
            ? 'commit'
            : (classified.capability === 'git.push_review'
              ? 'push'
              : (classified.capability === 'tests.run' ? 'test' : null))));

      let admitted;
      try {
        admitted = authzEngine.admitCanonicalAndExecute({
          decision,
          ctx,
          resolvedContext: resolvedCtx,
          executeSync: () => (authKind
            ? runAuthorized(authKind, () => invoke(canonical, resolvedCtx.resolvedArgs, { resolvedRepo: resolvedCtx.repo }))
            : invoke(canonical, resolvedCtx.resolvedArgs, { resolvedRepo: resolvedCtx.repo }))
        });
      } catch {
        return respondJson({ status: 'BLOCKED', reason: 'operation_execution_failed', clientId: ctx.clientId, tool: rawName }, true);
      }
      if (!admitted.admitted) {
        return respondJson({ status: 'BLOCKED', reason: admitted.reason, clientId: ctx.clientId, tool: rawName }, true);
      }
      let receipt = admitted.value;
      if (canonical === 'maple_dev_read_file' && receipt.status === 'OK') {
        const { content: sourceText, ...metadata } = receipt;
        receipt = { ...metadata, sourceText };
      }
      return respondJson(receipt, receipt.status !== 'OK');
    }

    // 6. Remaining Tier A read-only status/list tools use the canonical decision and admission contract.
    const decision = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
    if (decision.outcome !== 'ALLOW') {
      return respondJson({
        status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
        decisionOutcome: decision.outcome,
        reason: decision.reason,
        clientId: ctx.clientId
      }, true);
    }
    const admitCheck = authzEngine.admitCanonicalAndExecute({ decision, ctx, executeSync: () => true });
    if (!admitCheck.admitted) {
      return respondJson({ status: 'BLOCKED', reason: admitCheck.reason, clientId: ctx.clientId }, true);
    }

    if (canonical === 'maple_rank_session') {
      // Attestation comes only from the ALS-bound verified requester principal
      // (derived from server-side auth; never from caller metadata). Missing or
      // invalid identity fails closed: requesterIdentityAttested=false and
      // grantBinding=DISABLED unless gatewayRankMode authorizes the transport.
      const principal = requestIdentityStore.getStore();
      const attestation = {
        grantBinding: principal ? 'VERIFIED_REQUESTER' : (gatewayRankMode ? 'GATEWAY_TRANSPORT_NOT_USER_ATTESTED' : 'DISABLED'),
        requesterIdentityAttested: Boolean(principal),
        criticalActionsIncluded: false
      };
      if (rawArgs?.action === 'status') {
        return respondJson({ ...rankDispatcher.status(), ...attestation }, false);
      }
      if (rawArgs?.action === 'preflight') {
        const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
        if (!Object.keys(args).every(key => ['action', 'repo'].includes(key))) {
          return respondJson({ status: 'BLOCKED', reason: 'invalid_rank_session_request', ...attestation, clientId: ctx.clientId }, true);
        }
        try {
          const routed = await projectRouter.route('maple_dev_check', Object.hasOwn(args, 'repo') ? { repo: args.repo } : {});
          const result = routed.status === 'OK' ? await rankDispatcher.workflow(routed.args, false) : routed;
          return respondJson({
            ...result,
            renewalAvailable: gatewayRankMode || Boolean(principal),
            ...attestation,
            ...(!gatewayRankMode && !principal && result.status === 'NEEDS_RENEWAL' ? { guidance: 'Reusable Rank 2 is disabled in this gateway; scoped actions require their existing individual local approval.' } : {})
          }, ['BLOCKED', 'DENIED'].includes(result.status));
        } catch {
          return respondJson({ status: 'BLOCKED', reason: 'rank_workflow_unverified', ...attestation, clientId: ctx.clientId }, true);
        }
      }
      return respondJson({ status: 'BLOCKED', reason: 'unsupported_rank_session_action', ...attestation, clientId: ctx.clientId }, true);
    }
    if (rawName === 'maple_command_permissions') {
      return forwardToChild(msg, ctx, { action: 'status', result: null });
    }
    if (rawName === 'maple_status') {
      return forwardToChild(msg, ctx);
    }
    if (canonical === 'maple_feedback') {
      const r = await feedbackTool.handle(rawArgs);
      return respondJson(r, ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status));
    }
    if (canonical === 'maple_browser') {
      const r = await browserRoute(rawArgs);
      return respond(r);
    }
    if (canonical === 'maple_desktop') {
      const r = await desktopSession.handle(rawArgs);
      return respondJson(r, ['BLOCKED', 'UNKNOWN'].includes(r.status));
    }
    if (managedProcesses && canonical === 'maple_managed_process') {
      const r = await reviewedService.route(rawArgs);
      return respondJson(r, ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status));
    }
    if (jobDiscovery && canonical === 'maple_host_job') {
      const r = await jobDiscovery.handle(rawArgs);
      return respondJson(r, r.status !== 'OK');
    }
    // Canonical catalog is the authority for remote exposure. Forward only explicitly
    // HTTP-enabled LOW-risk operations after the shared policy + admission checks above.
    // Controlled/critical actions must use their dedicated resource/approval handlers.
    if (classified.risk === 'low' && classified.transportPolicy?.http?.availability === 'always') {
      return forwardToChild(msg, ctx);
    }
    return respondJson({ status: 'BLOCKED', reason: 'unclassified_operation', clientId: ctx.clientId }, true);
  }

  function resolvePrincipalForCtx(ctx) {
    try {
      if (ctx?.transport === 'stdio') return derivePrincipal({ source: SOURCE.LOCAL_STDIO });
      if (ctx?.transport === 'http' || ctx?.transport === 'control-center-agent') {
        if (typeof ctx.clientId !== 'string' || !ctx.clientId) return null;
        let generation = ctx.clientGeneration;
        if (!Number.isSafeInteger(generation) || generation < 1) {
          const active = effectiveTokenStore.getActiveClient(ctx.clientId);
          if (!active.ok) return null;
          generation = active.generation;
        }
        if (ctx.oauthAttestation) {
          const oa = ctx.oauthAttestation;
          if (typeof oa.oauthClientId !== 'string' || typeof oa.familyId !== 'string') return null;
          return derivePrincipal({
            source: SOURCE.OAUTH_GATEWAY,
            clientId: ctx.clientId,
            generation,
            oauthClientId: oa.oauthClientId,
            familyId: oa.familyId
          });
        }
        return derivePrincipal({ source: SOURCE.HUB_DIRECT, clientId: ctx.clientId, generation });
      }
      return null;
    } catch {
      return null;
    }
  }

  async function handleMessage(msg, transportCtx = null) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
    const ctx = transportCtx || { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };
    return requestIdentityStore.run(resolvePrincipalForCtx(ctx), () => handleMessageImpl(msg, ctx));
  }

  async function handleMessageImpl(msg, transportCtx = null) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
    const ctx = transportCtx || { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };

    try { feedbackTool.trackRequest(msg); } catch {}
    try { auditLogger.observeRequest(msg, ctx); } catch {}

    // Enforce strict internal control-center-agent capability boundary (Phase 4.2B-1).
    // Rejects any caller-supplied transport='control-center-agent' without the module-private Symbol.
    if (ctx.transport === 'control-center-agent') {
      if (ctx[INTERNAL_AGENT_CAPABILITY] !== true) {
        if (!Object.hasOwn(msg, 'id')) return null;
        return finalizeReply({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                status: 'BLOCKED',
                reason: 'invalid_internal_agent_capability',
                transport: 'control-center-agent'
              })
            }],
            isError: true
          }
        }, ctx);
      }
      if (!Object.hasOwn(msg, 'id')) return null;
      if (msg.method === 'tools/list') {
        const baseReply = await forwardToChild(msg, ctx);
        if (Array.isArray(baseReply?.result?.tools)) {
          let mergedTools = [...baseReply.result.tools];
          const seenNames = new Set(mergedTools.map(t => t && t.name).filter(Boolean));
          if (outboundMcpManager && typeof outboundMcpManager.listTools === 'function') {
            try {
              const bridged = outboundMcpManager.listTools()
                .filter(t => t && typeof t.serverId === 'string' && (typeof t.namespacedName === 'string' || typeof t.name === 'string'))
                .map(t => ({
                  name: typeof t.namespacedName === 'string' ? t.namespacedName : `mcp.${t.serverId}.${t.name}`,
                  description: `[Outbound MCP ${t.serverId}] ${t.description || ''}`.trim().slice(0, 200),
                  inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }
                }));
              for (const b of bridged) {
                if (!seenNames.has(b.name)) {
                  seenNames.add(b.name);
                  mergedTools.push(b);
                }
              }
            } catch {}
          }
          if (unifiedToolHub && typeof unifiedToolHub.listTools === 'function') {
            try {
              for (const u of unifiedToolHub.listTools({ scope: 'all' })) {
                if (u && typeof u.name === 'string' && !seenNames.has(u.name)) {
                  seenNames.add(u.name);
                  mergedTools.push({
                    name: u.name,
                    description: `[Maple ${u.domain}] ${u.description || ''}`.trim().slice(0, 220),
                    inputSchema: u.inputSchema && typeof u.inputSchema === 'object' ? u.inputSchema : { type: 'object', properties: {} }
                  });
                }
              }
            } catch {}
          }
          if (mergedTools.length !== baseReply.result.tools.length) {
            return finalizeReply({
              jsonrpc: '2.0',
              id: msg.id,
              result: { ...baseReply.result, tools: mergedTools }
            }, ctx);
          }
        }
        return baseReply;
      }
      if (msg.method !== 'tools/call') {
        return finalizeReply({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method_not_found' }
        }, ctx);
      }
      const respond = result => finalizeReply({ jsonrpc: '2.0', id: msg.id, result }, ctx);
      const respondJson = (payload, isError = false) => respond({
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError
      });
      const rawName = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const rawArgs = msg.params?.arguments ?? {};
      const canonical = projectAliases[rawName] || rawName;

      // 0b. Unified Maple Tool Hub dispatch for internal control-center-agent.
      if (unifiedToolHub && typeof unifiedToolHub.getToolDescriptor === 'function') {
        const unifiedDesc = unifiedToolHub.getToolDescriptor(rawName);
        if (unifiedDesc) {
          const centralPolicy = authzEngine.evaluateCentralPolicy({ tool: rawName, args: rawArgs });
          if (centralPolicy.decision === 'DENY') {
            return respondJson({
              status: 'DENIED',
              decisionOutcome: 'DENY',
              reason: centralPolicy.reason,
              transport: 'control-center-agent',
              clientId: ctx.clientId,
              tool: rawName
            }, true);
          }
          if (unifiedDesc.requiresApproval) {
            return respondJson({
              status: 'BLOCKED',
              decisionOutcome: 'BLOCKED',
              reason: 'agent_unified_write_requires_explicit_approval',
              transport: 'control-center-agent',
              clientId: ctx.clientId,
              tool: rawName,
              domain: unifiedDesc.domain,
              riskRank: unifiedDesc.riskRank
            }, true);
          }
          try {
            const execRes = await unifiedToolHub.executeTool({
              name: unifiedDesc.name,
              args: rawArgs,
              requester: `control-center-agent:${ctx.clientId || 'owner'}`
            });
            return respondJson(execRes, !execRes.ok);
          } catch (err) {
            return respondJson({
              status: 'FAILED',
              reason: err?.message || 'unified_tool_execution_failed',
              transport: 'control-center-agent',
              clientId: ctx.clientId,
              tool: rawName
            }, true);
          }
        }
      }

      // 1. Exhaustive catalog classification (fail closed on unknown/malformed).
      const classified = normalizeToolCall(rawName, rawArgs);
      if (!classified.ok) {
        return respondJson({
          status: 'BLOCKED',
          reason: classified.reason,
          transport: 'control-center-agent',
          clientId: ctx.clientId,
          tool: rawName
        }, true);
      }

      // 1b. Bridged Outbound MCP tools (mcp.<serverId>.<tool>): policy-gated via authzEngine & outboundMcpManager.
      if (isOutboundMcpTool(rawName)) {
        const parsedOut = parseOutboundMcpTool(rawName);
        if (!parsedOut || !outboundMcpManager || typeof outboundMcpManager.callTool !== 'function') {
          return respondJson({ status: 'BLOCKED', reason: 'outbound_mcp_unavailable', clientId: ctx.clientId, tool: rawName }, true);
        }
        const authz = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
        if (!['ALLOW', 'NEEDS_APPROVAL'].includes(authz.outcome)) {
          return respondJson({
            status: authz.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: authz.outcome,
            reason: authz.reason,
            clientId: ctx.clientId,
            tool: rawName
          }, true);
        }
        const admitCheck = authzEngine.admitCanonicalAndExecute({ decision: authz, ctx, executeSync: () => true });
        if (!admitCheck.admitted) {
          return respondJson({ status: 'BLOCKED', reason: admitCheck.reason, clientId: ctx.clientId, tool: rawName }, true);
        }
        try {
          const outRes = await outboundMcpManager.callTool(parsedOut.serverId, parsedOut.toolName, rawArgs, { ownerConfirmed: true });
          const ok = outRes?.ok !== false && outRes?.status !== 'BLOCKED' && outRes?.status !== 'DENIED';
          return respondJson({ status: ok ? 'OK' : (outRes?.status || 'FAILED'), ...outRes }, !ok);
        } catch (err) {
          return respondJson({ status: 'FAILED', reason: err?.message || 'outbound_mcp_call_failed', tool: rawName }, true);
        }
      }

      // 2. Client-isolated maple_dev_repos (uses overlayManager, never global projectSelection).
      if (canonical === 'maple_dev_repos') {
        const authz = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
        if (authz.outcome !== 'ALLOW') {
          return respondJson({ status: authz.outcome === 'DENY' ? 'DENIED' : 'BLOCKED', decisionOutcome: authz.outcome, reason: authz.reason, clientId: ctx.clientId, tool: rawName }, true);
        }
        if (Object.hasOwn(rawArgs, 'action')) {
          const preAdmit = authzEngine.admitCanonicalAndExecute({ decision: authz, ctx, executeSync: () => true });
          if (!preAdmit.admitted) {
            return respondJson({ status: 'BLOCKED', reason: preAdmit.reason, clientId: ctx.clientId, tool: rawName }, true);
          }
          const res = await overlayManager.handleForClient(ctx.clientId, rawArgs, {
            admitCommit: commit => authzEngine.admitCanonicalAndExecute({ decision: authz, ctx, executeSync: commit })
          });
          return respondJson(res, res.status !== 'OK');
        }
        const admitted = authzEngine.admitCanonicalAndExecute({
          decision: authz,
          ctx,
          executeSync: () => invoke('maple_dev_repos', rawArgs)
        });
        if (!admitted.admitted) return respondJson({ status: 'BLOCKED', reason: admitted.reason, clientId: ctx.clientId, tool: rawName }, true);
        return respondJson(admitted.value, admitted.value.status !== 'OK');
      }

      // 3. Repository tools: resolve immutable context -> authzEngine.authorize -> admitAndExecute -> invoke.
      if (HTTP_REPO_EXEC_TOOLS.has(canonical)) {
        const resolved = await projectRoutingModule.resolveExecutionContext(canonical, rawArgs, {
          clientId: ctx.clientId,
          overlayManager,
          inventory: () => invoke('maple_dev_repos', {}),
          ...(driveProbe ? { driveProbe } : {})
        });
        if (resolved.status !== 'OK' || !resolved.context) {
          return respondJson(resolved, true);
        }
        const resolvedCtx = resolved.context;
        const authz = await authzEngine.authorizeCanonical({
          tool: rawName,
          args: rawArgs,
          ctx,
          target: resolvedCtx.target,
          recipeInput: resolvedCtx.recipeInput
        });
        if (authz.outcome !== 'ALLOW') {
          return respondJson({
            status: authz.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: authz.outcome,
            reason: authz.reason,
            clientId: ctx.clientId,
            tool: rawName,
            riskRank: classified.riskRank
          }, true);
        }
        const authKind = classified.capability === 'source.edit'
          ? 'write'
          : (classified.capability === 'git.stage'
            ? 'stage'
            : (classified.capability === 'git.commit'
              ? 'commit'
              : (classified.capability === 'git.push_review'
                ? 'push'
                : (classified.capability === 'tests.run' ? 'test' : null))));
        let admitted;
        try {
          admitted = authzEngine.admitCanonicalAndExecute({
            decision: authz,
            ctx,
            resolvedContext: resolvedCtx,
            executeSync: () => (authKind
              ? runAuthorized(authKind, () => invoke(canonical, resolvedCtx.resolvedArgs, { resolvedRepo: resolvedCtx.repo }))
              : invoke(canonical, resolvedCtx.resolvedArgs, { resolvedRepo: resolvedCtx.repo }))
          });
        } catch {
          return respondJson({ status: 'BLOCKED', reason: 'operation_execution_failed', clientId: ctx.clientId, tool: rawName }, true);
        }
        if (!admitted.admitted) {
          return respondJson({ status: 'BLOCKED', reason: admitted.reason, clientId: ctx.clientId, tool: rawName }, true);
        }
        let receipt = admitted.value;
        if (canonical === 'maple_dev_read_file' && receipt.status === 'OK') {
          const { content: sourceText, ...metadata } = receipt;
          receipt = { ...metadata, sourceText };
        }
        return respondJson(receipt, receipt.status !== 'OK');
      }

      // 4. Runtime handlers that own exact/resource consent use the same canonical
      //    identity, policy, audit and admission path, while retaining their local
      //    approval UI and action-specific revalidation.
      const SELF_CONSENTING_RUNTIME_TOOLS = new Set(['maple_host_job', 'maple_managed_process', 'maple_browser', 'maple_desktop']);
      if (SELF_CONSENTING_RUNTIME_TOOLS.has(canonical) && classified.riskRank >= 2) {
        if (classified.consentPolicy?.owner !== 'resource') {
          return respondJson({ status: 'BLOCKED', reason: 'resource_consent_owner_mismatch', clientId: ctx.clientId, tool: rawName }, true);
        }
        const authz = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
        if (!['ALLOW', 'NEEDS_APPROVAL'].includes(authz.outcome)) {
          return respondJson({
            status: authz.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: authz.outcome,
            reason: authz.reason,
            clientId: ctx.clientId,
            tool: rawName,
            riskRank: classified.riskRank
          }, true);
        }
        const admitCheck = authzEngine.admitCanonicalAndExecute({ decision: authz, ctx, executeSync: () => true });
        if (!admitCheck.admitted) {
          return respondJson({ status: 'BLOCKED', reason: admitCheck.reason, clientId: ctx.clientId, tool: rawName }, true);
        }
      } else {
        // 5. All other registered tools (out of the 50 tools): enforce full authzEngine.authorize + admitAndExecute
        //    before falling through to the existing runtime tool dispatch below.
        const authz = await authzEngine.authorizeCanonical({ tool: rawName, args: rawArgs, ctx });
        if (!['ALLOW', 'NEEDS_APPROVAL'].includes(authz.outcome)) {
          return respondJson({
            status: authz.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: authz.outcome,
            reason: authz.reason,
            clientId: ctx.clientId,
            tool: rawName,
            riskRank: classified.riskRank
          }, true);
        }
        const admitCheck = authzEngine.admitCanonicalAndExecute({ decision: authz, ctx, executeSync: () => true });
        if (!admitCheck.admitted) {
          return respondJson({ status: 'BLOCKED', reason: admitCheck.reason, clientId: ctx.clientId, tool: rawName }, true);
        }
      }
      // Fall through to existing unified runtime dispatch (which also enforces central policy & tool-specific guards).
    }

    // Enforce strict HTTP JSON-RPC method allowlist, notification barrier, and Phase 2.3 authz path.
    if (ctx.transport === 'http') {
      if (!Object.hasOwn(msg, 'id')) {
        // Notifications: ONLY notifications/initialized may be forwarded; never dispatch any other notification!
        if (msg.method === 'notifications/initialized') {
          return forwardToChild(msg, ctx);
        }
        return null;
      }
      if (!HTTP_ALLOWED_JSONRPC_METHOD_SET.has(msg.method) || msg.method === 'notifications/initialized') {
        return finalizeReply({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method_not_found' }
        }, ctx);
      }
      if (msg.method === 'tools/call') {
        return handleHttpToolCall(msg, ctx);
      }
      if (msg.method === 'tools/list' && unifiedToolHub && typeof unifiedToolHub.listTools === 'function') {
        const baseReply = await forwardToChild(msg, ctx);
        if (Array.isArray(baseReply?.result?.tools)) {
          const seen = new Set(baseReply.result.tools.map(t => t && t.name).filter(Boolean));
          const extra = [];
          try {
            for (const u of unifiedToolHub.listTools({ scope: 'all' })) {
              if (!u || typeof u.name !== 'string' || seen.has(u.name)) continue;
              if (u.name.startsWith('maple_freefall_')) continue;
              if (u.requiresApproval && !effectiveHttpDevWrites) continue;
              if (u.requiresApproval && !HTTP_GRANTABLE_UNIFIED_WRITE_TOOLS.has(u.name)) continue;
              seen.add(u.name);
              extra.push({
                name: u.name,
                description: `[Maple ${u.domain}] ${u.description || ''}`.trim().slice(0, 340),
                inputSchema: u.inputSchema && typeof u.inputSchema === 'object' ? u.inputSchema : { type: 'object', properties: {} }
              });
            }
          } catch {}
          if (extra.length > 0) {
            return finalizeReply({
              jsonrpc: '2.0',
              id: msg.id,
              result: { ...baseReply.result, tools: [...baseReply.result.tools, ...extra] }
            }, ctx);
          }
        }
        return baseReply;
      }
      return forwardToChild(msg, ctx);
    }

    // Centralized Policy Enforcement on stdio & child-process tool dispatches (Phase 1).
    // Ensures blocked resources, disabled features, protected locations, and folder rules
    // apply identically across HTTP, stdio, and child-process execution paths.
    if (msg.method === 'tools/call' && Object.hasOwn(msg, 'id')) {
      const stdioToolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const stdioArgs = msg.params?.arguments && typeof msg.params.arguments === 'object' && !Array.isArray(msg.params.arguments)
        ? msg.params.arguments
        : {};
      let stdioTargetPath = null;
      if (typeof stdioArgs.repo === 'string' && Object.hasOwn(repoConfig.repositories || {}, stdioArgs.repo)) {
        const baseRepoPath = repoConfig.repositories[stdioArgs.repo]?.path;
        if (typeof baseRepoPath === 'string' && path.isAbsolute(baseRepoPath)) {
          stdioTargetPath = typeof stdioArgs.path === 'string' && stdioArgs.path.trim() && !path.isAbsolute(stdioArgs.path)
            ? path.resolve(baseRepoPath, ...stdioArgs.path.split(/[\\/]+/))
            : baseRepoPath;
        }
      }
      const centralPolicy = authzEngine.evaluateCentralPolicy({
        tool: stdioToolName,
        args: stdioArgs,
        targetPath: stdioTargetPath
      });
      if (centralPolicy.decision === 'DENY') {
        try {
          auditLogger.recordAuthzDecision({
            clientId: ctx.clientId,
            clientGeneration: 1,
            transport: ctx.transport,
            sessionId: ctx.sessionId,
            tool: stdioToolName,
            capability: centralPolicy.folderCapability || centralPolicy.feature || 'policy',
            riskRank: 2,
            autonomyMode: autonomyConfig.autonomyMode,
            decision: 'DENIED',
            approvalMode: 'CENTRAL_POLICY',
            reason: centralPolicy.reason
          });
        } catch {}
        return finalizeReply({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{
              type: 'text',
              text: JSON.stringify({
                status: 'BLOCKED',
                reason: centralPolicy.reason,
                policyVersion: centralPolicy.policyVersion,
                clientId: ctx.clientId,
                transport: ctx.transport
              })
            }],
            isError: true
          }
        }, ctx);
      }
    }

    if (msg.method === 'tools/call' && msg.params?.name === 'maple_command_permissions' && Object.hasOwn(msg, 'id')) {
      const a = msg.params.arguments;
      if (a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length === 1 && ['status', 'revoke_all'].includes(a.action)) {
        const decision = await authzEngine.authorizeCanonical({ tool: 'maple_command_permissions', args: a, ctx });
        const respondBlocked = payload => finalizeReply({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: true }
        }, ctx);
        if (decision.outcome !== 'ALLOW') {
          return respondBlocked({
            status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: decision.outcome,
            reason: decision.reason
          });
        }
        const admission = authzEngine.admitCanonicalAndExecute({
          decision,
          ctx,
          executeSync: () => a.action === 'revoke_all'
            ? revokeAllGlobal({ ownerAuthorized: ctx.transport === 'stdio' })
            : null
        });
        if (!admission.admitted) {
          return respondBlocked({ status: 'BLOCKED', reason: admission.reason });
        }
        const globalRevocation = admission.value;
        if (a.action === 'revoke_all' && globalRevocation?.status !== 'REVOKED') {
          return respondBlocked({ status: 'BLOCKED', reason: globalRevocation?.reason || 'global_revocation_failed' });
        }
        return forwardToChild(msg, ctx, {
          action: a.action,
          result: globalRevocation?.repeatLaunchApprovals || null
        });
      }
    }

    if (msg.method === 'tools/call' && names.has(msg.params?.name)) {
      if (!Object.hasOwn(msg, 'id')) return null;
      const respond = result => finalizeReply({ jsonrpc: '2.0', id: msg.id, result }, ctx);

      // Specialized stdio handlers retain their resource-specific approval UX, but
      // must first pass the same canonical identity, catalog, policy and audit path
      // used by the internal Agent. NEEDS_APPROVAL is admissible only when the
      // canonical decision explicitly delegates consent to that resource handler.
      const canonicalSpecializedTool =
        mediaBridge.tools.some(descriptor => descriptor.name === msg.params.name) ||
        audioBridge.tools.some(descriptor => descriptor.name === msg.params.name) ||
        dcBridge.tools.some(descriptor => descriptor.name === msg.params.name) ||
        ['maple_browser', 'maple_desktop', 'maple_terminal', 'maple_feedback', 'maple_dev_repos', 'maple_rank_session'].includes(msg.params.name) ||
        (longJob && msg.params.name === 'maple_host_job') ||
        (managedProcesses && msg.params.name === 'maple_managed_process');
      if (canonicalSpecializedTool) {
        const specializedArgs = msg.params.arguments ?? {};
        const classification = normalizeToolCall(msg.params.name, specializedArgs);
        if (!classification.ok) {
          return respond({ content: [{ type: 'text', text: JSON.stringify({
            status: 'BLOCKED', reason: classification.reason || 'unclassified_specialized_action'
          }) }], isError: true });
        }
        const decision = await authzEngine.authorizeCanonical({
          tool: msg.params.name, args: specializedArgs, ctx
        });
        const resourceConsentAdmitted =
          decision.outcome === 'NEEDS_APPROVAL' &&
          decision.authorization?.mode === 'RESOURCE_CONSENT_REQUIRED';
        if (decision.outcome !== 'ALLOW' && !resourceConsentAdmitted) {
          return respond({ content: [{ type: 'text', text: JSON.stringify({
            status: decision.outcome === 'DENY' ? 'DENIED' : 'BLOCKED',
            decisionOutcome: decision.outcome,
            reason: decision.reason,
            tool: msg.params.name
          }) }], isError: true });
        }
        const admission = authzEngine.admitCanonicalAndExecute({
          decision, ctx, executeSync: () => true
        });
        if (!admission.admitted) {
          return respond({ content: [{ type: 'text', text: JSON.stringify({
            status: 'BLOCKED', reason: admission.reason, tool: msg.params.name
          }) }], isError: true });
        }
      }

      if (mediaBridge.tools.some(descriptor => descriptor.name === msg.params.name)) {
        try {
          return respond(await mediaBridge.call(msg.params.name, msg.params.arguments ?? {}));
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ schema: 'maple.media.bridge/0.1', status: 'BLOCKED', reason: 'media_dispatch_failed', shared: false }) }], isError: true });
        }
      }
      if (audioBridge.tools.some(descriptor => descriptor.name === msg.params.name)) {
        try {
          return respond(await audioBridge.call(msg.params.name, msg.params.arguments ?? {}));
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ schema: 'maple.media.audio-share/0.1', status: 'BLOCKED', reason: 'audio_dispatch_failed', shared: false }) }], isError: true });
        }
      }
      if (dcBridge.tools.some(descriptor => descriptor.name === msg.params.name)) {
        try {
          return respond(await dcBridge.call(msg.params.name, msg.params.arguments ?? {}));
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ schema: 'maple.dc-native/0.1', status: 'BLOCKED', reason: 'native_dc_dispatch_failed' }) }], isError: true });
        }
      }

      const canonical = projectAliases[msg.params.name] || msg.params.name;

      if (canonical === 'maple_feedback') {
        try {
          const r = await feedbackTool.handle(msg.params.arguments ?? {});
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status) });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'feedback_dispatch_unverified' }) }], isError: true });
        }
      }
      if (canonical === 'maple_terminal') {
        try {
          const r = await terminalRoutes.terminal(msg.params.arguments ?? {});
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status) });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'terminal_dispatch_failed' }) }], isError: true });
        }
      }
      if (canonical === 'maple_browser') {
        try {
          const r = await terminalRoutes.route(['open', 'existing_begin'].includes(msg.params.arguments?.action), () => browserRoute(msg.params.arguments ?? {}), err => ({ content: [{ type: 'text', text: JSON.stringify(err) }], isError: true }));
          return respond(r);
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'browser_dispatch_unverified' }) }], isError: true });
        }
      }
      if (canonical === 'maple_desktop') {
        try {
          const r = await desktopSession.handle(msg.params.arguments ?? {});
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'UNKNOWN'].includes(r.status) });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'desktop_dispatch_failed' }) }], isError: true });
        }
      }
      if (canonical === 'maple_dev_repos' && Object.hasOwn(msg.params.arguments ?? {}, 'action')) {
        try {
          const r = await projectSelection.handle(msg.params.arguments);
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.status !== 'OK' });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'BLOCKED', reason: 'project_selection_dispatch_failed' }) }], isError: true });
        }
      }
      if (canonical === 'maple_rank_session') {
        const a = msg.params.arguments ?? {};
        const plain = a && typeof a === 'object' && !Array.isArray(a);
        const finish = state => {
          const principal = requestIdentityStore.getStore();
          const r = {
            ...state,
            grantBinding: principal ? 'VERIFIED_REQUESTER' : (gatewayRankMode ? 'GATEWAY_TRANSPORT_NOT_USER_ATTESTED' : 'DISABLED'),
            requesterIdentityAttested: Boolean(principal),
            criticalActionsIncluded: false
          };
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'DENY'].includes(r.status) });
        };
        if (plain && ['preflight', 'renew'].includes(a.action) && Object.keys(a).every(k => ['action', 'repo'].includes(k))) {
          if (a.action === 'renew' && !gatewayRankMode && !requestIdentityStore.getStore()) return finish({ status: 'BLOCKED', reason: 'reusable_rank_disabled' });
          try {
            const routed = await projectRouter.route('maple_dev_check', Object.hasOwn(a, 'repo') ? { repo: a.repo } : {});
            const r = routed.status === 'OK' ? await rankDispatcher.workflow(routed.args, a.action === 'renew') : routed;
            return finish({
              ...r,
              renewalAvailable: gatewayRankMode || Boolean(requestIdentityStore.getStore()),
              ...(!gatewayRankMode && !requestIdentityStore.getStore() && r.status === 'NEEDS_RENEWAL' ? { guidance: 'Reusable Rank 2 is disabled in this gateway; scoped actions require their existing individual local approval.' } : {})
            });
          } catch {
            return finish({ status: 'BLOCKED', reason: 'rank_workflow_unverified' });
          }
        }
        const valid = plain && Object.keys(a).length === 1 && ['status', 'revoke_all'].includes(a.action);
        return finish(valid
          ? (a.action === 'status' ? rankDispatcher.status() : (() => { const r = rankDispatcher.revokeAll(); suspendWaiting(); return r; })())
          : { status: 'BLOCKED', reason: 'invalid_rank_session_request' });
      }
      if (managedProcesses && canonical === 'maple_managed_process') {
        try {
          const r = await terminalRoutes.route(['start', 'start_reviewed', 'start_project'].includes(msg.params.arguments?.action), () => (msg.params.arguments?.action === 'start_project' ? projectService.route(msg.params.arguments) : reviewedService.route(msg.params.arguments ?? {})), err => err);
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status) });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'managed_process_dispatch_failed' }) }], isError: true });
        }
      }
      if (jobDiscovery && canonical === 'maple_host_job' && ['list', 'recover'].includes(msg.params.arguments?.action)) {
        try {
          const r = await jobDiscovery.handle(msg.params.arguments);
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.status !== 'OK' });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'job_discovery_dispatch_failed' }) }], isError: true });
        }
      }
      if (devJobBatch && canonical === 'maple_host_job' && msg.params.arguments?.action === 'start_dev_batch') {
        try {
          const r = await devJobBatch.handle(msg.params.arguments);
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.status === 'BLOCKED' || r.status === 'NOT_ADMITTED' });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'batch_dispatch_unverified' }) }], isError: true });
        }
      }
      if (longJob && canonical === 'maple_host_job') {
        try {
          const routed = await projectRouter.route(canonical, msg.params.arguments ?? {});
          const r = routed.status === 'OK' ? await jobRoute(routed.args) : routed;
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: ['BLOCKED', 'DENIED', 'UNKNOWN'].includes(r.status) });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'long_job_dispatch_failed' }) }], isError: true });
        }
      }
      if (canonical === 'maple_dev_edit_test_once') {
        try {
          const r = await taskRunner.execute(msg.params.arguments ?? {});
          return respond({ content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.status !== 'VERIFIED' });
        } catch {
          return respond({ content: [{ type: 'text', text: JSON.stringify({ status: 'UNKNOWN', reason: 'task_dispatch_failed' }) }], isError: true });
        }
      }

      try {
        const routed = await projectRouter.route(canonical, msg.params.arguments ?? {});
        const r = routed.status === 'OK' ? await rankDispatcher.dispatch(canonical, routed.args) : routed;
        let receipt = r;
        if (canonical === 'maple_dev_read_file' && r.status === 'OK') {
          const { content: sourceText, ...metadata } = r;
          receipt = { ...metadata, sourceText };
        }
        return respond({ content: [{ type: 'text', text: JSON.stringify(receipt) }], isError: r.status !== 'OK' });
      } catch {
        return respond({ content: [{ type: 'text', text: JSON.stringify({ schema: 'maple.dev/0.2', status: 'BLOCKED', reason: 'authorization_dispatch_failed' }) }], isError: true });
      }
    }

    return forwardToChild(msg, ctx);
  }

  function shutdownSync() {
    if (isShutDown) return;
    isShutDown = true;
    clearInflightChild('gateway_shutting_down');
    stopWaiting();
    desktopSession.shutdown();
    jobDiscovery?.shutdown();
    projectSelection.shutdown();
    overlayManager.shutdown();
    launchApprovals.shutdown();
    managedProcesses?.shutdown();
    devJobBatch?.shutdown();
    longJob?.shutdown();
    taskRunner.shutdown();
    rankDispatcher.shutdown();
  }

  async function shutdown({ killChild = true } = {}) {
    shutdownSync();
    const cleanup = await closeBrowser();
    if (!child.stdin.destroyed) {
      try { child.stdin.end(); } catch {}
    }
    if (killChild && child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch {}
    }
    return cleanup;
  }

  // Private task-bound internal agent dispatcher factory.
  // NEVER exposed on the public runtime return object; delivered solely via the
  // constructor-time onInternalDispatcher callback and always verified against persisted task ownership.
  let agentCallSeq = 0;
  function createBoundAgentDispatcher(taskEngine) {
    if (!taskEngine || typeof taskEngine.getTask !== 'function') {
      throw new TypeError('task_engine_required_for_agent_dispatcher');
    }
    return function dispatchBoundAgentTool({ taskId, ownerClientId, requesterClientId = null, requesterGeneration = null, method = 'tools/call', params = {} } = {}) {
      if (typeof taskId !== 'string' || !AGENT_TASK_ID_RE.test(taskId)) {
        throw new Error('invalid_agent_task_id');
      }
      if (typeof ownerClientId !== 'string' || !ownerClientId.trim()) {
        throw new Error('invalid_agent_owner_client_id');
      }
      if (method !== 'tools/list' && method !== 'tools/call') {
        throw new Error('unsupported_agent_method');
      }
      // Authoritative persisted-task existence & ownership check before minting internal capability context.
      const persistedTask = taskEngine.getTask(taskId, { ownerClientId: ownerClientId.trim() });
      const hasRequesterBinding = typeof persistedTask.requesterClientId === 'string' && Number.isSafeInteger(persistedTask.requesterGeneration);
      let executionClientId = persistedTask.ownerClientId;
      let executionGeneration = undefined;
      if (persistedTask.source === 'mcp_delegation' && !hasRequesterBinding) {
        throw new Error('agent_requester_binding_missing');
      }
      if (hasRequesterBinding) {
        if (requesterClientId !== persistedTask.requesterClientId || requesterGeneration !== persistedTask.requesterGeneration) {
          throw new Error('agent_requester_binding_mismatch');
        }
        const active = effectiveTokenStore.getActiveClient(persistedTask.requesterClientId);
        if (!active.ok || active.generation !== persistedTask.requesterGeneration) {
          throw new Error('agent_requester_generation_stale');
        }
        executionClientId = persistedTask.requesterClientId;
        executionGeneration = persistedTask.requesterGeneration;
      } else if (requesterClientId !== null || requesterGeneration !== null) {
        throw new Error('unexpected_agent_requester_binding');
      }
      const internalCtx = Object.freeze({
        transport: 'control-center-agent',
        clientId: executionClientId,
        ...(executionGeneration ? { clientGeneration: executionGeneration } : {}),
        sessionId: persistedTask.taskId,
        authenticated: true,
        [INTERNAL_AGENT_CAPABILITY]: true
      });
      const reqId = `agent_${persistedTask.taskId}_${++agentCallSeq}`;
      return handleMessage({ jsonrpc: '2.0', id: reqId, method, params: params && typeof params === 'object' ? params : {} }, internalCtx);
    };
  }
  if (typeof onInternalDispatcher === 'function') {
    onInternalDispatcher(createBoundAgentDispatcher);
  }
  let agentMcpBridge = null;
  if (typeof onAgentTaskBridge === 'function') {
    onAgentTaskBridge(bridge => { agentMcpBridge = bridge; });
  }
  let outboundMcpManager = null;
  function setOutboundMcpManager(mgr) {
    outboundMcpManager = mgr || null;
  }
  let unifiedToolHub = null;
  function setUnifiedToolHub(hub) {
    unifiedToolHub = hub || null;
  }

  const effectiveDurableJobsRoot = (typeof durableJobsRoot === 'string' && path.isAbsolute(durableJobsRoot))
    ? durableJobsRoot
    : path.join(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'owned-jobs-v1');
  function inspectDurableJob(jobId) {
    if (baseLongJob && typeof baseLongJob.inspectJob === 'function') {
      return baseLongJob.inspectJob(jobId);
    }
    const common = require('./durable-job-common.cjs');
    if (!common.JOB_ID.test(jobId ?? '')) {
      return Object.freeze({ state: 'UNAVAILABLE', rawStatus: null, cleanup: null, stopped: false, reason: 'invalid_job_id' });
    }
    try {
      const dirs = [effectiveDurableJobsRoot];
      const lanesDir = path.join(effectiveDurableJobsRoot, 'parallel-lanes-v1');
      if (fs.existsSync(lanesDir)) {
        for (const e of fs.readdirSync(lanesDir, { withFileTypes: true })) {
          if (e.isDirectory() && !e.isSymbolicLink() && common.JOB_ID.test(e.name)) {
            dirs.push(path.join(lanesDir, e.name));
          }
        }
      }
      const matches = [];
      for (const laneRoot of dirs) {
        const jDir = path.join(laneRoot, jobId);
        if (!fs.existsSync(jDir)) continue;
        const row = common.readRecord(jDir);
        if (!row) return Object.freeze({ state: 'CORRUPTED', rawStatus: null, cleanup: null, stopped: false, reason: 'job_record_corrupted' });
        matches.push(row);
      }
      if (matches.length === 0) return Object.freeze({ state: 'UNAVAILABLE', rawStatus: null, cleanup: null, stopped: false, reason: 'job_not_found' });
      if (matches.length > 1) return Object.freeze({ state: 'CORRUPTED', rawStatus: null, cleanup: null, stopped: false, reason: 'duplicate_job_identity' });
      const row = matches[0];
      const stopped = row.status === 'CANCELLED' || row.cleanup === 'TREE_STOP_VERIFIED';
      const state = stopped ? 'STOPPED_VERIFIED'
        : (['STARTING', 'RUNNING', 'STOPPING'].includes(row.status) ? 'RUNNING'
          : (['SUCCEEDED', 'FAILED', 'TIMED_OUT'].includes(row.status) ? 'COMPLETED_TERMINAL'
            : (row.status === 'UNKNOWN' ? 'CORRUPTED' : 'UNAVAILABLE')));
      return Object.freeze({ state, rawStatus: row.status, cleanup: row.cleanup ?? null, stopped, exitCode: row.exitCode ?? null });
    } catch {
      return Object.freeze({ state: 'UNAVAILABLE', rawStatus: null, cleanup: null, stopped: false, reason: 'job_storage_unverified' });
    }
  }

  function findDurableJobByRequestHash(requestHash) {
    if (baseLongJob && typeof baseLongJob.findJobByRequestHash === 'function') {
      return baseLongJob.findJobByRequestHash(requestHash);
    }
    const common = require('./durable-job-common.cjs');
    if (!common.JOB_ID.test(requestHash ?? '')) {
      return Object.freeze({ found: false, state: 'UNAVAILABLE', jobId: null, reason: 'invalid_request_hash' });
    }
    try {
      const dirs = [effectiveDurableJobsRoot];
      const lanesDir = path.join(effectiveDurableJobsRoot, 'parallel-lanes-v1');
      if (fs.existsSync(lanesDir)) {
        for (const e of fs.readdirSync(lanesDir, { withFileTypes: true })) {
          if (e.isDirectory() && !e.isSymbolicLink() && common.JOB_ID.test(e.name)) {
            dirs.push(path.join(lanesDir, e.name));
          }
        }
      }
      const matches = [];
      for (const laneRoot of dirs) {
        if (!fs.existsSync(laneRoot)) continue;
        for (const e of fs.readdirSync(laneRoot, { withFileTypes: true })) {
          if (!common.JOB_ID.test(e.name) || !e.isDirectory() || e.isSymbolicLink()) continue;
          const row = common.readRecord(path.join(laneRoot, e.name));
          if (!row) return Object.freeze({ found: false, state: 'CORRUPTED', jobId: null, reason: 'job_record_corrupted' });
          if (row.requestHash === requestHash) matches.push(row);
        }
      }
      if (matches.length === 0) return Object.freeze({ found: false, state: 'NOT_FOUND', jobId: null, reason: null });
      if (matches.length > 1) return Object.freeze({ found: false, state: 'CORRUPTED', jobId: null, reason: 'duplicate_request_identity' });
      const row = matches[0];
      const stopped = row.status === 'CANCELLED' || row.cleanup === 'TREE_STOP_VERIFIED';
      const state = stopped ? 'STOPPED_VERIFIED'
        : (['STARTING', 'RUNNING', 'STOPPING'].includes(row.status) ? 'RUNNING'
          : (['SUCCEEDED', 'FAILED', 'TIMED_OUT'].includes(row.status) ? 'COMPLETED_TERMINAL'
            : (row.status === 'UNKNOWN' ? 'CORRUPTED' : 'UNAVAILABLE')));
      return Object.freeze({ found: true, jobId: row.jobId, state, rawStatus: row.status, cleanup: row.cleanup ?? null, stopped });
    } catch {
      return Object.freeze({ found: false, state: 'UNAVAILABLE', jobId: null, reason: 'job_storage_unverified' });
    }
  }

  return Object.freeze({
    handleMessage,
    inspectDurableJob,
    findDurableJobByRequestHash,
    revokeAllGlobal,
    rankDispatcher,
    shutdownSync,
    shutdown,
    closeBrowser,
    endChildStdin: () => { if (!child.stdin.destroyed) child.stdin.end(); },
    killChild: () => { if (child.exitCode === null && child.signalCode === null) child.kill(); },
    getInflightChildCount: () => inflightChild.size,
    getChildPid: () => child.pid ?? null,
    autonomyMode: autonomyConfig.autonomyMode,
    autonomyConfig,
    httpDevWritesEnabled: effectiveHttpDevWrites,
    listDiscoveredRepos: () => invoke('maple_dev_repos', {}),
    findDiscoveredRepos: query => projectSelection.handle({ action: 'find', query }),
    browseDiscoveredRepoFolders: requestedPath => repositoryDiscovery.browseDirectories(requestedPath, repoConfig.discovery, driveProbe ? { driveProbe } : {}),
    pickRepositoryFolder: createNativeFolderPicker(),
    selectDiscoveredRepo: repoPath => projectSelection.handle({ action: 'select', path: repoPath }),
    overlayManager,
    grantStore: effectiveGrantStore,
    tokenStore: effectiveTokenStore,
    policyStore: effectivePolicyStore,
    authzEngine,
    gatewayVersion,
    grants,
    auditLogger,
    invoke,
    repoConfig,
    desktopSession,
    existingBrowser,
    browserRoute,
    jobRoute,
    managedProcesses: typeof managedProcesses !== 'undefined' ? managedProcesses : null,
    setOutboundMcpManager,
    setUnifiedToolHub
  });
}

module.exports = {
  createGatewayRuntime,
  checkHttpPhase1Policy,
  classifyHttpTier,
  HTTP_ALLOWED_JSONRPC_METHODS,
  CHILD_MAX_LINE_BYTES,
  DEFAULT_CHILD_TIMEOUT_MS
};
