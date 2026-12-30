'use strict';
// Centralized, source-only authorization action catalog and deterministic test-recipe hasher.
// Covers all 50 default registered Maple tools plus optional 51st tool (maple_terminal).
//
// IMPORTANT SECURITY NOTE:
// Recipe pinning and npm script allowlisting are NOT a sandbox and do NOT provide OS
// or dependency (node_modules) isolation. Approved commands execute with the Windows
// user's privileges. Rank 3 operations are NEVER eligible for reusable grants.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RISK_RANK = Object.freeze({
  LOW: 1,
  CONTROLLED: 2,
  CRITICAL: 3
});

const ALLOWED_BOUNDED_NPM_SCRIPTS = Object.freeze([
  'test', 'lint', 'typecheck', 'build', 'test:unit', 'test:ci'
]);
const ALLOWED_NPM_SCRIPT_SET = new Set(ALLOWED_BOUNDED_NPM_SCRIPTS);

const ALLOWED_PROJECT_SERVICE_SCRIPTS = Object.freeze(['dev', 'start']);
const ALLOWED_PROJECT_SERVICE_SCRIPT_SET = new Set(ALLOWED_PROJECT_SERVICE_SCRIPTS);

// Capabilities an owner may grant via the Control API / grant store.
// Single source of truth for owner grantable capabilities (used by authz-profiles
// and control-api). Rank 3 capabilities are NEVER grantable.
const OWNER_GRANTABLE_CAPABILITIES = Object.freeze(['source.edit', 'tests.run', 'git.stage', 'git.commit', 'git.push_review']);
const OUTBOUND_MCP_TOOL_RE = /^mcp\.([a-z0-9][a-z0-9_-]{0,47})\.([a-zA-Z0-9._:/-]{1,120})$/;

function isOutboundMcpTool(name) {
  return typeof name === 'string' && OUTBOUND_MCP_TOOL_RE.test(name);
}

function parseOutboundMcpTool(name) {
  if (typeof name !== 'string') return null;
  const m = OUTBOUND_MCP_TOOL_RE.exec(name);
  if (!m) return null;
  return { serverId: m[1], toolName: m[2] };
}

const PROJECT_ALIASES = Object.freeze({
  maple_project_git: 'maple_dev_git',
  maple_project_search: 'maple_dev_search',
  maple_project_read_file: 'maple_dev_read_file',
  maple_project_replace_text: 'maple_dev_replace_text',
  maple_project_create_file: 'maple_dev_create_file',
  maple_project_check: 'maple_dev_check',
  maple_project_git_stage: 'maple_dev_git_stage',
  maple_project_git_commit: 'maple_dev_git_commit',
  maple_project_git_push_review: 'maple_dev_git_push_review'
});

// Exact 50 default registered tools (verified against server.cjs tools/list).
// Exported as a frozen array; internal lookup Set remains strictly private.
const DEFAULT_REGISTERED_TOOL_NAMES = Object.freeze([
  'maple_browser',
  'maple_browser_fixture',
  'maple_browser_public_read',
  'maple_command_permissions',
  'maple_dc_poll',
  'maple_dc_status',
  'maple_dc_submit',
  'maple_demo_workflow',
  'maple_desktop',
  'maple_dev_check',
  'maple_dev_create_file',
  'maple_dev_edit_test_once',
  'maple_dev_git',
  'maple_dev_git_commit',
  'maple_dev_git_push_review',
  'maple_dev_git_stage',
  'maple_dev_read_file',
  'maple_dev_replace_text',
  'maple_dev_repos',
  'maple_dev_search',
  'maple_feedback',
  'maple_foreground_app_status',
  'maple_host_command',
  'maple_host_job',
  'maple_host_output',
  'maple_host_read_file',
  'maple_managed_process',
  'maple_media_audio_context',
  'maple_media_review_catalog',
  'maple_media_review_frames',
  'maple_media_status',
  'maple_owned_process',
  'maple_playwright_preflight',
  'maple_project_check',
  'maple_project_create_file',
  'maple_project_git',
  'maple_project_git_commit',
  'maple_project_git_push_review',
  'maple_project_git_stage',
  'maple_project_read_file',
  'maple_project_replace_text',
  'maple_project_search',
  'maple_rank_session',
  'maple_read_project_file',
  'maple_repo_status',
  'maple_status',
  'maple_task_read_grant',
  'maple_visual_fixture',
  'maple_window_inspect',
  'maple_windows_diagnostic'
]);

const OPTIONAL_TOOL_NAMES = Object.freeze(['maple_terminal']);

const ALL_CATALOG_TOOL_NAMES = Object.freeze([
  ...DEFAULT_REGISTERED_TOOL_NAMES,
  ...OPTIONAL_TOOL_NAMES
]);

// Private lookup Set 窶・never exported (Object.freeze(new Set()) does not prevent .add/.delete).
const PRIVATE_CATALOG_SET = new Set(ALL_CATALOG_TOOL_NAMES);

const MAX_PACKAGE_JSON_BYTES = 256 * 1024;
const MAX_TEST_FILE_BYTES = 2 * 1024 * 1024;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function isCatalogedTool(name) {
  return typeof name === 'string' && (PRIVATE_CATALOG_SET.has(name) || isOutboundMcpTool(name));
}

function canonicalToolName(rawName) {
  if (typeof rawName !== 'string' || !rawName) return null;
  return Object.hasOwn(PROJECT_ALIASES, rawName) ? PROJECT_ALIASES[rawName] : rawName;
}

function riskName(riskRank) {
  switch (riskRank) {
    case RISK_RANK.LOW: return 'low';
    case RISK_RANK.CONTROLLED: return 'controlled';
    case RISK_RANK.CRITICAL: return 'critical';
    default: return 'unknown';
  }
}

function ok(canonicalTool, capability, riskRank, {
  targetKind = 'host',
  targetSpec = null,
  constraints = null,
  reusableGrantAllowed = riskRank === RISK_RANK.CONTROLLED,
  callerOwnershipRequired = false,
  consentOwner = null,
  operationKey = null,
  httpAvailability = 'unavailable',
  httpUnavailableReason = 'http_privileged_action_requires_phase2_client_scoping'
} = {}) {
  const effectiveReusable = riskRank >= RISK_RANK.CRITICAL ? false : Boolean(reusableGrantAllowed);
  const normalizedOperationKey = typeof operationKey === 'string' && /^[a-z0-9_]+$/.test(operationKey)
    ? operationKey
    : null;
  const effectiveHttpAvailability = ['always', 'feature_gated'].includes(httpAvailability)
    ? httpAvailability
    : 'unavailable';
  const effectiveConsentOwner = consentOwner || (
    capability === 'media.share' || capability === 'media.audio_share' ? 'resource' : 'central'
  );
  const consentMode = riskRank >= RISK_RANK.CRITICAL
    ? 'exact_approval'
    : effectiveConsentOwner === 'resource'
      ? 'resource_approval'
      : riskRank === RISK_RANK.LOW
        ? 'none'
        : effectiveReusable ? 'reusable_or_approval' : 'approval';
  return Object.freeze({
    ok: true,
    actionId: `maple.action.${canonicalTool}.${capability}${normalizedOperationKey ? `.${normalizedOperationKey}` : ''}`,
    operationKey: normalizedOperationKey,
    canonicalTool,
    capability,
    riskRank,
    risk: riskName(riskRank),
    targetKind,
    targetPolicy: Object.freeze({ kind: targetKind, resolution: targetSpec ? 'required' : targetKind === 'host' ? 'not_applicable' : 'handler_resolved' }),
    targetSpec: targetSpec ? Object.freeze({ ...targetSpec }) : null,
    constraints: constraints ? Object.freeze({ ...constraints }) : null,
    grantPolicy: Object.freeze({ mode: effectiveReusable ? 'reusable' : 'none' }),
    consentPolicy: Object.freeze({ owner: effectiveConsentOwner, mode: consentMode }),
    transportPolicy: Object.freeze({
      stdio: 'available',
      internalAgent: 'available',
      http: Object.freeze({
        availability: effectiveHttpAvailability,
        featureFlag: effectiveHttpAvailability === 'feature_gated' ? 'httpDevWritesEnabled' : null,
        unavailableReason: httpUnavailableReason
      }),
      ownerApi: 'not_mcp'
    }),
    reusableGrantAllowed: effectiveReusable,
    sensitiveAuditRequired: riskRank >= RISK_RANK.CONTROLLED,
    callerOwnershipRequired: Boolean(callerOwnershipRequired)
  });
}

function fail(reason) {
  return Object.freeze({ ok: false, reason });
}

function classifyDevCheckOperation(canonical, checkArgs, { resourceConsent = false } = {}) {
  if (!isPlainObject(checkArgs) || typeof checkArgs.operation !== 'string') {
    return fail('invalid_arguments');
  }
  const repo = typeof checkArgs.repo === 'string' ? checkArgs.repo : null;
  switch (checkArgs.operation) {
    case 'git_diff_check':
    case 'node_syntax':
      return ok(canonical, 'repo.check', RISK_RANK.LOW, {
        targetKind: 'repository',
        targetSpec: { repo, path: typeof checkArgs.path === 'string' ? checkArgs.path : null },
        reusableGrantAllowed: false,
        operationKey: checkArgs.operation,
        httpAvailability: 'always'
      });
    case 'node_test':
      if (typeof checkArgs.path !== 'string' || !checkArgs.path.trim()) {
        return fail('invalid_arguments');
      }
      return ok(canonical, 'tests.run', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo, path: checkArgs.path },
        constraints: { testOp: 'node_test', testPath: checkArgs.path, cwd: '.' },
        reusableGrantAllowed: true,
        operationKey: checkArgs.operation,
        httpAvailability: 'feature_gated',
        ...(resourceConsent ? { consentOwner: 'resource' } : {})
      });
    case 'npm_script':
      if (typeof checkArgs.script !== 'string' || !checkArgs.script.trim()) {
        return fail('invalid_arguments');
      }
      // Bounded allowlisted npm scripts -> Rank 2 (tests.run); custom/unallowlisted scripts -> Rank 3.
      if (!ALLOWED_NPM_SCRIPT_SET.has(checkArgs.script)) {
        return ok(canonical, 'command.exec', RISK_RANK.CRITICAL, {
          targetKind: 'repository',
          targetSpec: { repo, script: checkArgs.script, cwd: typeof checkArgs.cwd === 'string' ? checkArgs.cwd : '.' },
          reusableGrantAllowed: false,
          operationKey: checkArgs.operation,
          ...(resourceConsent ? { consentOwner: 'resource' } : {})
        });
      }
      return ok(canonical, 'tests.run', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo, script: checkArgs.script, cwd: typeof checkArgs.cwd === 'string' ? checkArgs.cwd : '.' },
        constraints: { testOp: 'npm_script', script: checkArgs.script, cwd: typeof checkArgs.cwd === 'string' ? checkArgs.cwd : '.' },
        reusableGrantAllowed: true,
        operationKey: checkArgs.operation,
        httpAvailability: 'feature_gated',
        ...(resourceConsent ? { consentOwner: 'resource' } : {})
      });
    default:
      return fail('unclassified_operation');
  }
}

function normalizeToolCall(rawToolName, rawArgs = {}) {
  const args = rawArgs === undefined ? {} : rawArgs;
  if (!isPlainObject(args)) {
    return fail('invalid_arguments');
  }
  if (isOutboundMcpTool(rawToolName)) {
    const parsed = parseOutboundMcpTool(rawToolName);
    return ok(rawToolName, 'mcp.outbound.call', RISK_RANK.CONTROLLED, {
      targetKind: 'mcp_server',
      targetSpec: { serverId: parsed.serverId, toolName: parsed.toolName },
      reusableGrantAllowed: false,
      operationKey: parsed.toolName,
      httpAvailability: 'unavailable'
    });
  }
  if (typeof rawToolName !== 'string' || !PRIVATE_CATALOG_SET.has(rawToolName)) {
    return fail('unclassified_operation');
  }

  const canonical = canonicalToolName(rawToolName);
  const action = Object.hasOwn(args, 'action') ? args.action : undefined;

  switch (canonical) {
    // --- Child Read-Only Diagnostics & Fixtures ---
    case 'maple_status':
      return ok(canonical, 'host.status', RISK_RANK.LOW, { targetKind: 'host', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_repo_status':
      return ok(canonical, 'repo.status', RISK_RANK.LOW, { targetKind: 'repository', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_windows_diagnostic':
      if (typeof args.check !== 'string' || !args.check) return fail('invalid_arguments');
      return ok(canonical, 'host.diagnostic', RISK_RANK.LOW, { targetKind: 'host', targetSpec: { check: args.check }, reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_media_status':
      return ok(canonical, 'media.status', RISK_RANK.LOW, { targetKind: 'host', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_playwright_preflight':
      return ok(canonical, 'repo.preflight', RISK_RANK.LOW, { targetKind: 'repository', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_foreground_app_status':
    case 'maple_window_inspect':
      return ok(canonical, 'desktop.observe', RISK_RANK.LOW, { targetKind: 'desktop_window', reusableGrantAllowed: false });
    case 'maple_read_project_file':
      if (typeof args.file !== 'string' || !args.file) return fail('invalid_arguments');
      return ok(canonical, 'source.read', RISK_RANK.LOW, { targetKind: 'repository', targetSpec: { file: args.file }, reusableGrantAllowed: false });
    case 'maple_visual_fixture':
      return ok(canonical, 'fixture.visual', RISK_RANK.LOW, { targetKind: 'host', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_browser_fixture':
      return ok(canonical, 'fixture.browser', RISK_RANK.LOW, { targetKind: 'browser_session', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_browser_public_read':
      if (typeof args.site !== 'string' || !args.site) return fail('invalid_arguments');
      return ok(canonical, 'browser.public_read', RISK_RANK.CONTROLLED, { targetKind: 'browser_session', targetSpec: { site: args.site } });

    // --- Child Host Command & Output ---
    case 'maple_host_command':
      if (action === 'preview') {
        return ok(canonical, 'command.preview', RISK_RANK.LOW, { targetKind: 'host', reusableGrantAllowed: false });
      }
      if (action === 'run') {
        return ok(canonical, 'command.exec', RISK_RANK.CRITICAL, {
          targetKind: 'host',
          targetSpec: { program: typeof args.program === 'string' ? args.program : null, cwd: typeof args.cwd === 'string' ? args.cwd : null },
          reusableGrantAllowed: false
        });
      }
      return fail('unclassified_operation');
    case 'maple_host_output':
      if (['read', 'read_bytes', 'discard'].includes(action) && typeof args.runId === 'string') {
        return ok(canonical, 'command.output', RISK_RANK.CONTROLLED, {
          targetKind: 'command_output',
          targetSpec: { runId: args.runId },
          callerOwnershipRequired: true
        });
      }
      return fail('unclassified_operation');

    // --- Child Permissions & External File/Dir Reads ---
    case 'maple_command_permissions':
      if (action === 'status') {
        return ok(canonical, 'authz.status', RISK_RANK.LOW, { targetKind: 'authz', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      if (action === 'revoke_all') {
        return ok(canonical, 'authz.revoke_self', RISK_RANK.LOW, { targetKind: 'authz', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      return fail('unclassified_operation');
    case 'maple_task_read_grant':
      if (['preview', 'preview_directory', 'status'].includes(action)) {
        return ok(canonical, 'fs.read_grant.observe', RISK_RANK.LOW, {
          targetKind: 'filesystem',
          targetSpec: { directory: typeof args.directory === 'string' ? args.directory : null },
          callerOwnershipRequired: action === 'status',
          reusableGrantAllowed: false
        });
      }
      if (action === 'revoke') {
        return ok(canonical, 'fs.read_grant.revoke_self', RISK_RANK.LOW, {
          targetKind: 'filesystem',
          callerOwnershipRequired: true,
          reusableGrantAllowed: false
        });
      }
      if (['start', 'start_directory'].includes(action)) {
        return ok(canonical, 'fs.read_grant.create', RISK_RANK.CONTROLLED, {
          targetKind: 'filesystem',
          targetSpec: { directory: typeof args.directory === 'string' ? args.directory : null }
        });
      }
      return fail('unclassified_operation');
    case 'maple_host_read_file':
      if (typeof args.file !== 'string' || !args.file) return fail('invalid_arguments');
      return ok(canonical, 'fs.read_external', RISK_RANK.CONTROLLED, {
        targetKind: 'file',
        targetSpec: { file: args.file },
        callerOwnershipRequired: true
      });

    // --- Child Owned Process & Demo Workflow ---
    case 'maple_owned_process':
      if (action === 'status') {
        return ok(canonical, 'process.owned.status', RISK_RANK.LOW, { targetKind: 'owned_process', callerOwnershipRequired: true, reusableGrantAllowed: false });
      }
      if (['start', 'stop'].includes(action)) {
        return ok(canonical, 'process.owned.manage', RISK_RANK.CONTROLLED, { targetKind: 'owned_process', callerOwnershipRequired: true });
      }
      return fail('unclassified_operation');
    case 'maple_demo_workflow':
      if (args.after === 'none') {
        return ok(canonical, 'demo.run', RISK_RANK.CONTROLLED, { targetKind: 'host', reusableGrantAllowed: false });
      }
      if (args.after === 'shutdown_pc') {
        return ok(canonical, 'demo.shutdown_preview', RISK_RANK.CRITICAL, { targetKind: 'host', reusableGrantAllowed: false });
      }
      return fail('unclassified_operation');

    // --- Dev & Project Repository Tools (Canonicalized) ---
    case 'maple_dev_repos':
      if (action === undefined || action === 'find' || action === 'lookup') {
        return ok(canonical, 'repo.discover', RISK_RANK.LOW, {
          targetKind: 'repository',
          targetSpec: { path: typeof args.path === 'string' ? args.path : null, query: typeof args.query === 'string' ? args.query : null },
          reusableGrantAllowed: false,
          operationKey: action || 'list',
          httpAvailability: 'always'
        });
      }
      if (action === 'select') {
        if (typeof args.path !== 'string' || !args.path) return fail('invalid_arguments');
        return ok(canonical, 'repo.select', RISK_RANK.LOW, {
          targetKind: 'repository',
          targetSpec: { path: args.path },
          callerOwnershipRequired: true,
          reusableGrantAllowed: false,
          operationKey: action,
          httpAvailability: 'always'
        });
      }
      return fail('unclassified_operation');
    case 'maple_dev_git':
      if (!['status', 'head', 'branches', 'worktrees', 'log', 'diff', 'staged_diff'].includes(args.operation)) {
        return fail('unclassified_operation');
      }
      return ok(canonical, 'repo.read', RISK_RANK.LOW, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, operation: args.operation },
        reusableGrantAllowed: false,
        operationKey: args.operation,
        httpAvailability: 'always'
      });
    case 'maple_dev_search':
      if (!['files', 'text'].includes(args.operation) || typeof args.query !== 'string') {
        return fail('unclassified_operation');
      }
      return ok(canonical, 'repo.search', RISK_RANK.LOW, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, operation: args.operation },
        reusableGrantAllowed: false,
        operationKey: args.operation,
        httpAvailability: 'always'
      });
    case 'maple_dev_read_file':
      if (typeof args.path !== 'string' || !args.path) return fail('invalid_arguments');
      return ok(canonical, 'source.read', RISK_RANK.LOW, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, path: args.path },
        reusableGrantAllowed: false,
        operationKey: 'read',
        httpAvailability: 'always'
      });
    case 'maple_dev_replace_text':
    case 'maple_dev_create_file':
      if (typeof args.path !== 'string' || !args.path) return fail('invalid_arguments');
      return ok(canonical, 'source.edit', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, path: args.path },
        reusableGrantAllowed: true,
        operationKey: canonical === 'maple_dev_create_file' ? 'create' : 'replace',
        httpAvailability: 'feature_gated'
      });
    case 'maple_dev_check':
      return classifyDevCheckOperation(canonical, args);
    case 'maple_dev_git_stage':
      if (!Array.isArray(args.paths) || args.paths.length < 1) return fail('invalid_arguments');
      return ok(canonical, 'git.stage', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, branch: typeof args.expectedBranch === 'string' ? args.expectedBranch : null },
        reusableGrantAllowed: true,
        operationKey: 'stage',
        httpAvailability: 'feature_gated'
      });
    case 'maple_dev_git_commit':
      if (typeof args.message !== 'string' || !args.message.trim()) return fail('invalid_arguments');
      if (args.paths !== undefined && (!Array.isArray(args.paths) || args.paths.length < 1)) return fail('invalid_arguments');
      return ok(canonical, 'git.commit', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, branch: typeof args.expectedBranch === 'string' ? args.expectedBranch : null },
        reusableGrantAllowed: true,
        operationKey: 'commit',
        httpAvailability: 'feature_gated'
      });
    case 'maple_dev_git_push_review':
      if (typeof args.reviewBranch !== 'string' || !args.reviewBranch) return fail('invalid_arguments');
      return ok(canonical, 'git.push_review', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, branch: typeof args.expectedBranch === 'string' ? args.expectedBranch : null, reviewBranch: args.reviewBranch },
        reusableGrantAllowed: true,
        operationKey: 'push_review',
        httpAvailability: 'feature_gated'
      });
    case 'maple_dev_edit_test_once':
      if (typeof args.path !== 'string' || typeof args.testPath !== 'string') return fail('invalid_arguments');
      return ok(canonical, 'dev.edit_test_once', RISK_RANK.CONTROLLED, {
        targetKind: 'repository',
        targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, path: args.path, testPath: args.testPath },
        reusableGrantAllowed: false
      });

    // --- Rank Session ---
    case 'maple_rank_session':
      if (action === 'status' || action === 'preflight') {
        return ok(canonical, 'authz.session.observe', RISK_RANK.LOW, { targetKind: 'authz', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      if (action === 'revoke_all') {
        return ok(canonical, 'authz.revoke_self', RISK_RANK.LOW, { targetKind: 'authz', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      if (action === 'renew') {
        return ok(canonical, 'authz.session.renew', RISK_RANK.CONTROLLED, {
          targetKind: 'repository',
          targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null },
          callerOwnershipRequired: true,
          reusableGrantAllowed: false,
          consentOwner: 'resource'
        });
      }
      return fail('unclassified_operation');

    // --- Host Jobs ---
    case 'maple_host_job':
      if (action === 'list') {
        return ok(canonical, 'job.list', RISK_RANK.LOW, { targetKind: 'job', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      if (['status', 'output', 'cancel'].includes(action)) {
        return ok(canonical, 'job.manage', RISK_RANK.CONTROLLED, {
          targetKind: 'job',
          targetSpec: { jobId: typeof args.jobId === 'string' ? args.jobId : null },
          callerOwnershipRequired: true,
          consentOwner: 'resource'
        });
      }
      if (action === 'start_dev') {
        return classifyDevCheckOperation(canonical, args.check, { resourceConsent: true });
      }
      if (action === 'start_dev_batch') {
        if (!Array.isArray(args.jobs) || args.jobs.length !== 2) return fail('invalid_arguments');
        const c1 = classifyDevCheckOperation(canonical, args.jobs[0]?.check, { resourceConsent: true });
        const c2 = classifyDevCheckOperation(canonical, args.jobs[1]?.check, { resourceConsent: true });
        if (!c1.ok) return c1;
        if (!c2.ok) return c2;
        const maxRank = Math.max(c1.riskRank, c2.riskRank);
        return ok(canonical, maxRank >= RISK_RANK.CRITICAL ? 'command.exec' : 'tests.run', maxRank, {
          targetKind: 'repository',
          reusableGrantAllowed: maxRank === RISK_RANK.CONTROLLED,
          ...(maxRank >= RISK_RANK.CONTROLLED ? { consentOwner: 'resource' } : {})
        });
      }
      if (action === 'start' || action === 'recover') {
        return ok(canonical, 'command.exec', RISK_RANK.CRITICAL, {
          targetKind: 'host',
          targetSpec: { program: typeof args.program === 'string' ? args.program : null, cwd: typeof args.cwd === 'string' ? args.cwd : null },
          reusableGrantAllowed: false,
          consentOwner: 'resource'
        });
      }
      return fail('unclassified_operation');

    // --- Managed Processes ---
    case 'maple_managed_process':
      if (action === 'list' || action === 'list_reviewed') {
        return ok(canonical, 'service.list', RISK_RANK.LOW, { targetKind: 'service', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: 'always' });
      }
      if (['status', 'output', 'stop'].includes(action)) {
        return ok(canonical, 'service.manage', RISK_RANK.CONTROLLED, {
          targetKind: 'service',
          targetSpec: { jobId: typeof args.jobId === 'string' ? args.jobId : null },
          callerOwnershipRequired: true,
          consentOwner: 'resource'
        });
      }
      if (action === 'start_reviewed') {
        return ok(canonical, 'service.start_reviewed', RISK_RANK.CONTROLLED, {
          targetKind: 'service',
          targetSpec: { name: typeof args.name === 'string' ? args.name : null },
          consentOwner: 'resource'
        });
      }
      if (action === 'start_project') {
        if (typeof args.script !== 'string' || !ALLOWED_PROJECT_SERVICE_SCRIPT_SET.has(args.script)) {
          return fail('unclassified_operation');
        }
        return ok(canonical, 'service.start_project', RISK_RANK.CONTROLLED, {
          targetKind: 'repository',
          targetSpec: { repo: typeof args.repo === 'string' ? args.repo : null, script: args.script, cwd: typeof args.projectCwd === 'string' ? args.projectCwd : '.' },
          consentOwner: 'resource'
        });
      }
      if (action === 'start' || action === 'recover') {
        return ok(canonical, 'command.exec', RISK_RANK.CRITICAL, {
          targetKind: 'host',
          targetSpec: { program: typeof args.program === 'string' ? args.program : null, cwd: typeof args.cwd === 'string' ? args.cwd : null },
          reusableGrantAllowed: false,
          consentOwner: 'resource'
        });
      }
      return fail('unclassified_operation');

    // --- Browser ---
    case 'maple_browser':
      if (['status', 'existing_status', 'revoke', 'existing_revoke'].includes(action)) {
        return ok(canonical, 'browser.status', RISK_RANK.LOW, { targetKind: 'browser_session', callerOwnershipRequired: true, reusableGrantAllowed: false, operationKey: action, httpAvailability: ['status', 'existing_status'].includes(action) ? 'always' : 'unavailable' });
      }
      if (['open', 'step'].includes(action)) {
        return ok(canonical, 'browser.operate', RISK_RANK.CONTROLLED, { targetKind: 'browser_session', callerOwnershipRequired: true, consentOwner: 'resource' });
      }
      if (action === 'existing_step') {
        const op = args.existingStep?.op;
        if (op === 'tabs' || op === 'tab_select' || op === 'dom_observe' || op === 'dom_verify') {
          return ok(canonical, 'browser.existing.observe', RISK_RANK.CONTROLLED, { targetKind: 'browser_session', callerOwnershipRequired: true, consentOwner: 'resource', operationKey: op });
        }
        if (op === 'tab_open' || op === 'tab_close') {
          return ok(canonical, 'browser.existing.manage', RISK_RANK.CONTROLLED, { targetKind: 'browser_session', consentOwner: 'resource', operationKey: op });
        }
        if (op === 'dom_fill' || op === 'dom_click' || op === 'dom_submit') {
          // Signed-in existing-browser DOM writes are Rank 3 Critical with
          // key-only secret redaction and origin/tab revalidation.
          return ok(canonical, 'browser.existing.write', RISK_RANK.CRITICAL, { targetKind: 'browser_session', reusableGrantAllowed: false, consentOwner: 'resource', operationKey: op });
        }
        return fail('unclassified_operation');
      }
      if (action === 'existing_begin') {
        // The owner approves an exact origin list and the extension pairs one
        // selected window; the resulting broker grant is limited to that session.
        return ok(canonical, 'browser.existing.manage', RISK_RANK.CONTROLLED, { targetKind: 'browser_session', consentOwner: 'resource' });
      }
      return fail('unclassified_operation');

    // --- Desktop ---
    case 'maple_desktop':
      if (['list', 'list_windows', 'inspect', 'verify', 'release', 'close', 'plan'].includes(action)) {
        return ok(canonical, 'desktop.observe', RISK_RANK.LOW, {
          targetKind: 'desktop_window',
          callerOwnershipRequired: !['list', 'list_windows', 'plan'].includes(action),
          reusableGrantAllowed: false,
          operationKey: action,
          httpAvailability: ['list', 'list_windows', 'plan'].includes(action) ? 'always' : 'unavailable'
        });
      }
      if (['select', 'select_operate', 'focus', 'act', 'set_text', 'press_key', 'click_control', 'screenshot'].includes(action)) {
        return ok(canonical, 'desktop.operate', RISK_RANK.CONTROLLED, { targetKind: 'desktop_window', callerOwnershipRequired: true, consentOwner: 'resource', operationKey: action });
      }
      if (action === 'invoke') {
        return ok(canonical, 'desktop.critical_invoke', RISK_RANK.CRITICAL, { targetKind: 'desktop_window', reusableGrantAllowed: false, consentOwner: 'resource' });
      }
      return fail('unclassified_operation');

    // --- Feedback ---
    case 'maple_feedback':
      // Reports are sanitized, append-only and owner-feature-gated; they do not
      // open a per-report approval dialog. Inbox reads/reviews retain handler-owned
      // shared-read opt-in or exact local approval.
      if (action === 'report') {
        if (!isPlainObject(args.report)) return fail('invalid_arguments');
        return ok(canonical, 'feedback.report', RISK_RANK.LOW, {
          targetKind: 'host', reusableGrantAllowed: false, operationKey: action
        });
      }
      if (['list', 'get', 'summary', 'note', 'update', 'review'].includes(action)) {
        return ok(canonical, `feedback.${action}`, RISK_RANK.CONTROLLED, {
          targetKind: 'host', reusableGrantAllowed: false, consentOwner: 'resource',
          operationKey: action
        });
      }
      return fail('unclassified_operation');

    // --- Media, Audio & DC Bridges ---
    case 'maple_media_review_catalog':
      return ok(canonical, 'media.review_catalog', RISK_RANK.LOW, { targetKind: 'filesystem', reusableGrantAllowed: false, consentOwner: 'resource' });
    case 'maple_media_review_frames':
      return ok(canonical, 'media.share', RISK_RANK.CONTROLLED, { targetKind: 'filesystem', reusableGrantAllowed: false, consentOwner: 'resource' });
    case 'maple_media_audio_context':
      return ok(canonical, 'media.audio_share', RISK_RANK.CONTROLLED, { targetKind: 'filesystem', reusableGrantAllowed: false, consentOwner: 'resource' });
    case 'maple_dc_status':
      return ok(canonical, 'dc.status', RISK_RANK.LOW, { targetKind: 'host', reusableGrantAllowed: false, httpAvailability: 'always' });
    case 'maple_dc_poll':
      return ok(canonical, 'dc.poll', RISK_RANK.CONTROLLED, { targetKind: 'job', callerOwnershipRequired: true });
    case 'maple_dc_submit':
      // The sidecar accepts only bounded read operations beneath its isolated
      // home; keep central one-shot approval, but do not label it critical shell access.
      if (!['list', 'info', 'read'].includes(args.operation) ||
          (args.path !== undefined && (typeof args.path !== 'string' || args.path.length > 320))) {
        return fail('invalid_arguments');
      }
      return ok(canonical, 'dc.read_submit', RISK_RANK.CONTROLLED, {
        targetKind: 'host', reusableGrantAllowed: false, operationKey: args.operation
      });

    // --- Opt-in 51st Tool: Terminal ---
    // The terminal's one exact local approval authorizes a bounded interactive
    // session. Subsequent I/O is admitted by that session binding, not a second
    // generic dialog for every write/resize/interrupt.
    case 'maple_terminal':
      if (['status', 'read'].includes(action)) {
        return ok(canonical, 'terminal.observe', RISK_RANK.LOW, {
          targetKind: 'host', callerOwnershipRequired: true, reusableGrantAllowed: false,
          operationKey: action
        });
      }
      if (action === 'open') {
        return ok(canonical, 'terminal.session.open', RISK_RANK.CRITICAL, {
          targetKind: 'host', reusableGrantAllowed: false, consentOwner: 'resource',
          operationKey: action
        });
      }
      if (['write', 'interrupt'].includes(action)) {
        return ok(canonical, 'terminal.session.input', RISK_RANK.CRITICAL, {
          targetKind: 'host', reusableGrantAllowed: false, consentOwner: 'resource',
          operationKey: action
        });
      }
      if (['resize', 'close'].includes(action)) {
        return ok(canonical, 'terminal.session.manage', RISK_RANK.CONTROLLED, {
          targetKind: 'host', reusableGrantAllowed: false, consentOwner: 'resource',
          operationKey: action
        });
      }
      return fail('unclassified_operation');

    default:
      return fail('unclassified_operation');
  }
}

const HTTP_DISCOVERY_PROBES = Object.freeze({
  maple_status: [{}],
  maple_repo_status: [{}],
  maple_windows_diagnostic: [{ check: 'node_version' }],
  maple_media_status: [{}],
  maple_playwright_preflight: [{}],
  maple_read_project_file: [{ file: 'README.md' }],
  maple_dev_repos: [{}, { action: 'find' }, { action: 'lookup' }, { action: 'select', path: 'probe' }],
  maple_dev_git: ['status', 'head', 'branches', 'worktrees', 'log', 'diff', 'staged_diff'].map(operation => ({ operation })),
  maple_dev_search: ['files', 'text'].map(operation => ({ operation, query: 'probe' })),
  maple_dev_read_file: [{ path: 'probe' }],
  maple_dev_replace_text: [{ path: 'probe' }],
  maple_dev_create_file: [{ path: 'probe' }],
  maple_dev_git_stage: [{ paths: ['probe'] }],
  maple_dev_git_commit: [{ paths: ['probe'], message: 'probe' }],
  maple_dev_git_push_review: [{ reviewBranch: 'review/probe' }],
  maple_dev_check: [
    { operation: 'git_diff_check' },
    { operation: 'node_syntax' },
    { operation: 'node_test', path: 'probe.test.cjs' },
    { operation: 'npm_script', script: 'test' }
  ],
  maple_rank_session: ['status', 'revoke_all', 'preflight'].map(action => ({ action })),
  maple_command_permissions: ['status', 'revoke_all'].map(action => ({ action })),
  maple_host_job: [{ action: 'list' }],
  maple_managed_process: [{ action: 'list' }, { action: 'list_reviewed' }],
  maple_desktop: [{ action: 'list' }],
  maple_browser: [{ action: 'status' }, { action: 'existing_status' }],
  maple_feedback: [{ action: 'report' }]
});

function getHttpToolExposure(rawToolName, { httpDevWritesEnabled = false } = {}) {
  const canonical = canonicalToolName(rawToolName);
  const probes = canonical ? HTTP_DISCOVERY_PROBES[canonical] : null;
  if (!Array.isArray(probes)) return Object.freeze({ available: false, operations: Object.freeze([]) });

  const operations = [];
  for (const args of probes) {
    const classification = normalizeToolCall(rawToolName, args);
    if (!classification.ok) continue;
    const policy = classification.transportPolicy?.http;
    if (!policy || policy.availability === 'unavailable') continue;
    if (policy.availability === 'feature_gated' && httpDevWritesEnabled !== true) continue;
    operations.push(Object.freeze({
      action: Object.hasOwn(args, 'action') ? args.action : null,
      operation: Object.hasOwn(args, 'operation') ? args.operation : null,
      operationKey: classification.operationKey,
      actionId: classification.actionId,
      tier: policy.availability === 'feature_gated' ? 'B' : 'A',
      allowedScripts: args.operation === 'npm_script' ? ALLOWED_BOUNDED_NPM_SCRIPTS : Object.freeze([])
    }));
  }

  return Object.freeze({ available: operations.length > 0, operations: Object.freeze(operations) });
}

function canonicalNativePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('invalid_recipe_path');
  }
  const resolved = path.resolve(rawPath);
  const st = fs.lstatSync(resolved);
  if (st.isSymbolicLink()) {
    throw new Error('symlink_recipe_path_rejected');
  }
  return fs.realpathSync.native(resolved);
}

function readNormalizedPackageScripts(packageJsonPath) {
  const realPkg = canonicalNativePath(packageJsonPath);
  const st = fs.lstatSync(realPkg);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_PACKAGE_JSON_BYTES) {
    throw new Error('invalid_package_json');
  }
  const parsed = JSON.parse(fs.readFileSync(realPkg, 'utf8'));
  if (!isPlainObject(parsed)) {
    throw new Error('malformed_package_json');
  }
  if (!Object.hasOwn(parsed, 'scripts') || parsed.scripts === undefined) {
    return Object.freeze({});
  }
  if (!isPlainObject(parsed.scripts)) {
    throw new Error('malformed_package_scripts');
  }
  // Deterministically normalize the ENTIRE scripts object (sorted keys, exact string values),
  // capturing pretest/posttest lifecycle hooks and any chained npm run scripts.
  const sorted = {};
  for (const key of Object.keys(parsed.scripts).sort()) {
    const val = parsed.scripts[key];
    if (typeof val !== 'string') {
      throw new Error(`non_string_package_script:${key}`);
    }
    sorted[key] = val;
  }
  return Object.freeze(sorted);
}

function hashRegularFile(filePath, maxBytes = MAX_TEST_FILE_BYTES) {
  const realFile = canonicalNativePath(filePath);
  const st = fs.lstatSync(realFile);
  if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) {
    throw new Error('invalid_test_file');
  }
  return crypto.createHash('sha256').update(fs.readFileSync(realFile)).digest('hex');
}

/**
 * Computes a deterministic SHA-256 recipe hash for bounded test execution.
 * NOTE: Recipe pinning is NOT a sandbox and does NOT provide OS or dependency
 * (node_modules) isolation. Approved commands run with Windows user privileges.
 */
function computeTestRecipeHash({
  executable,
  args = [],
  cwd,
  repoPath,
  branch,
  packageJsonPath = null,
  testFilePath = null
} = {}) {
  if (typeof executable !== 'string' || !executable.trim()) throw new Error('invalid_recipe_executable');
  if (!Array.isArray(args) || !args.every(a => typeof a === 'string')) throw new Error('invalid_recipe_args');
  if (typeof branch !== 'string' || !branch.trim()) throw new Error('invalid_recipe_branch');

  const canonicalExecutable = fs.existsSync(executable) ? canonicalNativePath(executable) : path.resolve(executable);
  const canonicalCwd = canonicalNativePath(cwd);
  const canonicalRepo = canonicalNativePath(repoPath);
  const normalizedScripts = packageJsonPath ? readNormalizedPackageScripts(packageJsonPath) : null;
  const testFileSha256 = testFilePath ? hashRegularFile(testFilePath) : null;

  const normForHash = p => (process.platform === 'win32' ? p.replaceAll('/', '\\').toLowerCase() : p);
  const canonicalInput = {
    schema: 'maple.test-recipe/1',
    executable: normForHash(canonicalExecutable),
    args: [...args],
    cwd: normForHash(canonicalCwd),
    repoPath: normForHash(canonicalRepo),
    branch,
    scripts: normalizedScripts,
    testFileSha256
  };
  const recipeHash = crypto.createHash('sha256').update(JSON.stringify(canonicalInput), 'utf8').digest('hex');

  return Object.freeze({
    recipeHash,
    canonicalExecutable,
    canonicalCwd,
    canonicalRepo,
    branch,
    testFileSha256,
    scriptCount: normalizedScripts ? Object.keys(normalizedScripts).length : 0,
    sandboxed: false,
    securityNote: 'Recipe pinning is NOT a sandbox and does NOT provide OS or dependency (node_modules) isolation. Approved commands execute with Windows user privileges.'
  });
}

module.exports = {
  RISK_RANK,
  ALLOWED_BOUNDED_NPM_SCRIPTS,
  ALLOWED_PROJECT_SERVICE_SCRIPTS,
  OWNER_GRANTABLE_CAPABILITIES,
  OUTBOUND_MCP_TOOL_RE,
  PROJECT_ALIASES,
  DEFAULT_REGISTERED_TOOL_NAMES,
  OPTIONAL_TOOL_NAMES,
  ALL_CATALOG_TOOL_NAMES,
  isOutboundMcpTool,
  parseOutboundMcpTool,
  isCatalogedTool,
  canonicalToolName,
  normalizeToolCall,
  getHttpToolExposure,
  readNormalizedPackageScripts,
  computeTestRecipeHash
};
