'use strict';
// Pure, deterministic centralized policy evaluator for Maple.
// Enforces:
// 1. Immutable protected OS/sensitive locations & symlink/junction/UNC defense (volume-policy.cjs)
// 2. Explicit Blocked Resources (path, app, command, domain, tool) — DENY always overrides ALLOW
// 3. Global Feature Permissions (enabled | ask_only | disabled)
// 4. Folder/Project Policy (independent read/write/create/delete/execute/list + explicit inheritance)
// 5. Default-deny when strictFolderDefaultDeny is active, or safe FALLBACK_EXISTING in migration mode
const fs = require('node:fs');
const path = require('node:path');

const { PROJECT_ALIASES } = require('./authz-catalog.cjs');
const { sameCanonicalPath } = require('./grant-store.cjs');
const volumePolicy = require('./volume-policy.cjs');
const { FOLDER_CAPABILITIES } = require('./policy-store.cjs');

const TOOL_FEATURE_MAP = Object.freeze({
  // Filesystem & Repository
  maple_dev_read_file: 'filesystem',
  maple_dev_replace_text: 'filesystem',
  maple_dev_create_file: 'filesystem',
  maple_dev_search: 'filesystem',
  maple_dev_repos: 'filesystem',
  maple_dev_git: 'filesystem',
  maple_dev_git_stage: 'filesystem',
  maple_dev_git_commit: 'filesystem',
  maple_dev_git_push_review: 'filesystem',
  maple_dev_edit_test_once: 'filesystem',
  maple_read_project_file: 'filesystem',
  maple_repo_status: 'filesystem',
  maple_host_read_file: 'filesystem',
  maple_task_read_grant: 'filesystem',
  // Terminal / Command Execution
  maple_host_command: 'terminal',
  maple_terminal: 'terminal',
  maple_dev_check: 'terminal',
  // Browser
  maple_browser: 'browser',
  maple_browser_public_read: 'browser',
  maple_browser_fixture: 'browser',
  maple_playwright_preflight: 'browser',
  // Applications & Windows Desktop
  maple_desktop: 'apps',
  maple_foreground_app_status: 'apps',
  maple_window_inspect: 'apps',
  maple_windows_diagnostic: 'apps',
  // Screen & Media Inspection
  maple_visual_fixture: 'screen',
  maple_media_review_frames: 'screen',
  maple_media_review_catalog: 'screen',
  maple_media_status: 'screen',
  maple_media_audio_context: 'screen',
  // Process Management
  maple_managed_process: 'processes',
  maple_owned_process: 'processes',
  // Jobs
  maple_host_job: 'jobs',
  maple_host_output: 'jobs',
  // Automation & Desktop Commander Bridge
  maple_dc_submit: 'automation',
  maple_dc_poll: 'automation',
  maple_dc_status: 'automation',
  maple_demo_workflow: 'automation'
});

function canonicalToolName(rawTool) {
  if (typeof rawTool !== 'string') return '';
  return PROJECT_ALIASES[rawTool] || rawTool;
}

function classifyToolForPolicy(rawTool, args = {}) {
  const canonical = canonicalToolName(rawTool);
  const feature = Object.hasOwn(TOOL_FEATURE_MAP, canonical) ? TOOL_FEATURE_MAP[canonical] : null;
  let folderCapability = null;

  switch (canonical) {
    case 'maple_dev_read_file':
    case 'maple_read_project_file':
    case 'maple_host_read_file':
      folderCapability = 'read';
      break;
    case 'maple_dev_search':
    case 'maple_dev_repos':
    case 'maple_dev_git':
    case 'maple_repo_status':
      folderCapability = 'list';
      break;
    case 'maple_dev_replace_text':
    case 'maple_dev_git_stage':
    case 'maple_dev_git_commit':
    case 'maple_dev_edit_test_once':
      folderCapability = 'write';
      break;
    case 'maple_dev_create_file':
      folderCapability = 'create';
      break;
    case 'maple_dev_check':
    case 'maple_host_command':
    case 'maple_terminal':
      folderCapability = 'execute';
      break;
    case 'maple_host_job':
      if (args && ['start', 'start_dev', 'start_dev_batch'].includes(args.action)) {
        folderCapability = 'execute';
      }
      break;
    case 'maple_task_read_grant':
      if (args && ['preview_directory', 'start_directory'].includes(args.action)) {
        folderCapability = 'list';
      } else if (args && ['preview', 'start'].includes(args.action)) {
        folderCapability = 'read';
      }
      break;
    default:
      break;
  }

  return { canonicalTool: canonical, feature, folderCapability };
}

function isPathInside(parentPath, childPath) {
  const rel = path.relative(
    process.platform === 'win32' ? parentPath.toLowerCase() : parentPath,
    process.platform === 'win32' ? childPath.toLowerCase() : childPath
  );
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function safeCanonicalizeForPolicy(rawPath, { driveProbe } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    return { ok: false, reason: 'invalid_target_path' };
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    return { ok: false, reason: 'unc_path_blocked' };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, reason: 'relative_path_rejected' };
  }

  const resolved = path.resolve(trimmed);
  // Find nearest existing ancestor so non-existent create targets are also validated safely.
  let existing = resolved;
  const pendingSegments = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return { ok: false, reason: 'target_path_unavailable' };
    pendingSegments.unshift(path.basename(existing));
    existing = parent;
  }

  let realExisting;
  try {
    const st = fs.lstatSync(existing);
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_target_blocked' };
    realExisting = fs.realpathSync.native(existing);
    if (process.platform === 'win32' && !volumePolicy.verifyNoSymlinkAncestors(realExisting)) {
      return { ok: false, reason: 'symlink_ancestor_blocked' };
    }
  } catch {
    return { ok: false, reason: 'target_path_unverified' };
  }

  const canonicalPath = pendingSegments.length > 0
    ? path.join(realExisting, ...pendingSegments)
    : realExisting;

  // Enforce immutable protected OS/sensitive locations via volume-policy.cjs.
  const segments = canonicalPath.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (volumePolicy.EXCLUDED_SEGMENTS.has(seg.toLowerCase())) {
      return { ok: false, reason: 'protected_location_blocked', canonicalPath };
    }
  }

  if (process.platform === 'win32') {
    const root = path.win32.parse(canonicalPath).root;
    const vol = volumePolicy.checkVolumeAllowed(root, {
      allowRemovable: false,
      ...(driveProbe ? { driveProbe } : {})
    });
    if (!vol.allowed) {
      return { ok: false, reason: vol.reason || 'volume_blocked', canonicalPath };
    }
  }

  return { ok: true, canonicalPath };
}

function extractDomainsFromArgs(args) {
  const domains = [];
  if (!args || typeof args !== 'object') return domains;
  for (const key of ['url', 'targetUrl', 'href', 'origin', 'domain']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      try {
        const u = new URL(val.includes('://') ? val : `https://${val}`);
        if (u.hostname) domains.push(u.hostname.toLowerCase());
      } catch {}
    }
  }
  return domains;
}

function extractCommandFromArgs(args) {
  if (!args || typeof args !== 'object') return null;
  for (const key of ['command', 'executable', 'program', 'binary']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key].trim();
  }
  if (args.check && typeof args.check === 'object' && typeof args.check.operation === 'string') {
    return args.check.operation;
  }
  return null;
}

function extractAppFromArgs(args) {
  if (!args || typeof args !== 'object') return null;
  for (const key of ['app', 'appName', 'processName', 'windowTitle', 'targetApp']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key].trim();
  }
  return null;
}

function extractTargetPathFromArgs(rawTool, args, explicitTargetPath = null) {
  if (typeof explicitTargetPath === 'string' && explicitTargetPath.trim()) {
    return explicitTargetPath.trim();
  }
  if (!args || typeof args !== 'object') return null;
  const canonical = canonicalToolName(rawTool);
  if (canonical === 'maple_dev_repos' && typeof args.path === 'string' && path.isAbsolute(args.path)) {
    return args.path;
  }
  if (typeof args.repo === 'string' && path.isAbsolute(args.repo)) {
    return typeof args.path === 'string' && !path.isAbsolute(args.path)
      ? path.resolve(args.repo, ...args.path.split(/[\\/]+/))
      : args.repo;
  }
  for (const key of ['file', 'filePath', 'directory', 'cwd', 'workingDirectory', 'path']) {
    if (typeof args[key] === 'string' && path.isAbsolute(args[key])) {
      return args[key];
    }
  }
  if (args.check && typeof args.check === 'object' && typeof args.check.repo === 'string' && path.isAbsolute(args.check.repo)) {
    return args.check.repo;
  }
  return null;
}

function matchesDomainBlock(host, pattern) {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith(`.${suffix}`);
  }
  return h === p || h.endsWith(`.${p}`);
}

function matchesCommandBlock(cmd, pattern) {
  const c = cmd.toLowerCase();
  const p = pattern.toLowerCase();
  const base = path.basename(c);
  const pBase = path.basename(p);
  return c === p || base === p || base === pBase;
}

function evaluatePolicy({
  snapshot,
  tool = '',
  args = {},
  targetPath = null,
  capability = null,
  command = null,
  app = null,
  domain = null,
  driveProbe = null,
  now = () => Date.now()
} = {}) {
  const trace = [];
  if (!snapshot || snapshot.ok !== true || !snapshot.store) {
    return Object.freeze({
      decision: 'DENY',
      allowed: false,
      requiresApproval: false,
      reason: snapshot?.reason || 'policy_store_unavailable',
      matchedRule: null,
      policyVersion: null,
      feature: null,
      folderCapability: null,
      trace: Object.freeze(['policy_store_unavailable -> DENY'])
    });
  }

  const store = snapshot.store;
  const ts = now();
  const classified = classifyToolForPolicy(tool, args);
  const effectiveCap = capability && FOLDER_CAPABILITIES.includes(capability)
    ? capability
    : classified.folderCapability;

  const rawTarget = extractTargetPathFromArgs(tool, args, targetPath);
  const effectiveCommand = command || extractCommandFromArgs(args);
  const effectiveApp = app || extractAppFromArgs(args);
  const effectiveDomains = domain ? [String(domain).toLowerCase()] : extractDomainsFromArgs(args);

  // Step 1: Canonicalize & enforce immutable protected locations / symlinks / UNC if a path target is present.
  let canonicalTarget = null;
  if (rawTarget) {
    const canon = safeCanonicalizeForPolicy(rawTarget, { driveProbe });
    if (!canon.ok) {
      trace.push(`protected_path_guard:${canon.reason} -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: canon.reason,
        matchedRule: { kind: 'system_protected_guard' },
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    canonicalTarget = canon.canonicalPath;
    trace.push('protected_path_guard:ok');
  }

  // Step 2: Explicit Blocked Resources (explicit DENY always overrides ALLOW).
  const activeBlocks = (store.blockedResources || []).filter(
    b => b && b.revokedAt === null && (b.expiresAt === null || ts < b.expiresAt)
  );
  for (const blk of activeBlocks) {
    if (blk.kind === 'tool' && (blk.pattern === tool || blk.pattern === classified.canonicalTool)) {
      trace.push(`blocked_resource:${blk.id}:tool -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'blocked_tool',
        matchedRule: blk,
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    if (blk.kind === 'path' && canonicalTarget && isPathInside(blk.pattern, canonicalTarget)) {
      trace.push(`blocked_resource:${blk.id}:path -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'blocked_path',
        matchedRule: blk,
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    if (blk.kind === 'command' && effectiveCommand && matchesCommandBlock(effectiveCommand, blk.pattern)) {
      trace.push(`blocked_resource:${blk.id}:command -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'blocked_command',
        matchedRule: blk,
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    if (blk.kind === 'app' && effectiveApp && effectiveApp.toLowerCase().includes(blk.pattern.toLowerCase())) {
      trace.push(`blocked_resource:${blk.id}:app -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'blocked_app',
        matchedRule: blk,
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    if (blk.kind === 'domain' && effectiveDomains.some(d => matchesDomainBlock(d, blk.pattern))) {
      trace.push(`blocked_resource:${blk.id}:domain -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'blocked_domain',
        matchedRule: blk,
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
  }
  trace.push('blocked_resources:none_matched');

  // Step 3: Global Feature Permissions.
  let featureRequiresAsk = false;
  if (classified.feature) {
    const featState = store.features?.[classified.feature] || 'enabled';
    if (featState === 'disabled') {
      trace.push(`feature:${classified.feature}:disabled -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: `feature_disabled:${classified.feature}`,
        matchedRule: { kind: 'feature', feature: classified.feature, state: 'disabled' },
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
    if (featState === 'ask_only') {
      featureRequiresAsk = true;
      trace.push(`feature:${classified.feature}:ask_only`);
    } else {
      trace.push(`feature:${classified.feature}:enabled`);
    }
  }

  // Step 4: Folder / Project Policy (independent capabilities + explicit inheritance + deny precedence).
  if (canonicalTarget && effectiveCap) {
    const activeRules = (store.folderRules || []).filter(
      r => r && r.revokedAt === null && (r.expiresAt === null || ts < r.expiresAt)
    );
    const matchingRules = activeRules.filter(r => {
      if (sameCanonicalPath(r.path, canonicalTarget)) return true;
      return r.inherit === true && isPathInside(r.path, canonicalTarget);
    });

    if (matchingRules.length > 0) {
      // Explicit deny on ANY matching rule (exact or inheriting ancestor) overrides allow.
      const denyRule = matchingRules.find(r => r.capabilities?.[effectiveCap] === 'deny');
      if (denyRule) {
        trace.push(`folder_rule:${denyRule.id}:${effectiveCap}:deny -> DENY`);
        return Object.freeze({
          decision: 'DENY',
          allowed: false,
          requiresApproval: false,
          reason: `folder_capability_denied:${effectiveCap}`,
          matchedRule: denyRule,
          policyVersion: store.policyVersion,
          feature: classified.feature,
          folderCapability: effectiveCap,
          trace: Object.freeze(trace)
        });
      }

      // Most-specific matching folder rule wins for allow vs ask.
      matchingRules.sort((a, b) => b.path.length - a.path.length);
      const specific = matchingRules[0];
      const capDecision = specific.capabilities?.[effectiveCap] || 'deny';
      if (capDecision === 'ask' || featureRequiresAsk) {
        trace.push(`folder_rule:${specific.id}:${effectiveCap}:ask -> ASK`);
        return Object.freeze({
          decision: 'ASK',
          allowed: false,
          requiresApproval: true,
          reason: featureRequiresAsk ? `feature_requires_approval:${classified.feature}` : `folder_capability_requires_approval:${effectiveCap}`,
          matchedRule: specific,
          policyVersion: store.policyVersion,
          feature: classified.feature,
          folderCapability: effectiveCap,
          trace: Object.freeze(trace)
        });
      }
      if (capDecision === 'allow') {
        trace.push(`folder_rule:${specific.id}:${effectiveCap}:allow -> ALLOW`);
        return Object.freeze({
          decision: 'ALLOW',
          allowed: true,
          requiresApproval: false,
          reason: `folder_capability_allowed:${effectiveCap}`,
          matchedRule: specific,
          policyVersion: store.policyVersion,
          feature: classified.feature,
          folderCapability: effectiveCap,
          trace: Object.freeze(trace)
        });
      }
    }

    // No folder rule matched this target.
    if (store.strictFolderDefaultDeny === true) {
      trace.push(`strict_default_deny:${effectiveCap} -> DENY`);
      return Object.freeze({
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'default_deny_no_folder_rule',
        matchedRule: { kind: 'default_deny' },
        policyVersion: store.policyVersion,
        feature: classified.feature,
        folderCapability: effectiveCap,
        trace: Object.freeze(trace)
      });
    }
  }

  if (featureRequiresAsk) {
    return Object.freeze({
      decision: 'ASK',
      allowed: false,
      requiresApproval: true,
      reason: `feature_requires_approval:${classified.feature}`,
      matchedRule: { kind: 'feature', feature: classified.feature, state: 'ask_only' },
      policyVersion: store.policyVersion,
      feature: classified.feature,
      folderCapability: effectiveCap,
      trace: Object.freeze(trace)
    });
  }

  trace.push('fallback_existing_authz');
  return Object.freeze({
    decision: 'FALLBACK_EXISTING',
    allowed: true,
    requiresApproval: false,
    reason: null,
    matchedRule: null,
    policyVersion: store.policyVersion,
    feature: classified.feature,
    folderCapability: effectiveCap,
    trace: Object.freeze(trace)
  });
}

module.exports = {
  TOOL_FEATURE_MAP,
  canonicalToolName,
  classifyToolForPolicy,
  isPathInside,
  safeCanonicalizeForPolicy,
  evaluatePolicy
};
