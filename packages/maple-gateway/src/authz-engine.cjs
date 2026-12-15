'use strict';
// Centralized Multi-AI Authorization Engine (Milestone 2.2 Foundation).
//
// Combines:
// - authz-catalog.cjs   (exhaustive 50+1 tool normalization & Rank 1/2/3 classification)
// - grant-store.cjs     (epoch-bound, locked, Windows ACL-hardened per-client grants)
// - hub-tokens.cjs      (authoritative client identity & generation)
// - autonomy-config.cjs (validated persistent "balanced" | "maximum" preference)
// - audit-log.cjs       (pre-execution fail-closed audit for Rank 2/3)
//
// NOTE: Milestone 2.2 builds and tests this engine in isolation. Integration into
// gateway-runtime.cjs and replacement of the temporary Phase 1 HTTP read-only gate
// belong to Milestone 2.3.
const crypto = require('node:crypto');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  RISK_RANK,
  normalizeToolCall,
  computeTestRecipeHash
} = require('./authz-catalog.cjs');
const {
  PROTECTED_BRANCHES,
  isProtectedBranch,
  canonicalizeTargetPath,
  sameCanonicalPath
} = require('./grant-store.cjs');
const { DEFAULT_AUTONOMY_MODE, VALID_AUTONOMY_MODES } = require('./autonomy-config.cjs');
const { requestRankApproval } = require('./local-rank-approval.cjs');
const { requestExactApproval } = require('./ranked-exact-approval.cjs');
const { evaluatePolicy } = require('./policy-evaluator.cjs');
const { canonicalActionFromClassification, createAuthorizationDecision, fromLegacyAuthorizationResult } = require('./authorization-contract.cjs');

const DEFAULT_TEMPORARY_TTL_MS = 2 * 60 * 60 * 1000;
const NON_SANDBOX_WARNING = 'WARNING: Approved test/command execution runs with your Windows user privileges. NOT an OS or dependency sandbox.';

function defaultGitRead(repoPath, args) {
  const res = spawnSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 5000,
    maxBuffer: 16384
  });
  if (res.status !== 0) return null;
  return String(res.stdout || '').trim();
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
}

function computeApprovalDigest({
  clientId,
  clientGeneration,
  canonicalTool,
  capability,
  riskRank,
  target,
  recipeHash,
  args
}) {
  return crypto.createHash('sha256').update(stableJson({
    schema: 'maple.approval-digest/1',
    clientId,
    clientGeneration,
    canonicalTool,
    capability,
    riskRank,
    target: target || null,
    recipeHash: recipeHash || null,
    argsHash: crypto.createHash('sha256').update(stableJson(args ?? {})).digest('hex')
  }), 'utf8').digest('hex');
}

function createDialogMutex() {
  let tail = Promise.resolve();
  return function runSerialized(fn) {
    const next = tail.then(fn, fn);
    tail = next.catch(() => {});
    return next;
  };
}

function buildDefaultApproveDialog() {
  return async function defaultApproveDialog(req) {
    const clientLabel = `${req.clientName} (${req.clientId})`;
    if (req.riskRank >= RISK_RANK.CRITICAL || (!req.allowTemporary && !req.allowPersistent)) {
      const promptLines = [
        `Operation: ${req.capability} (${req.canonicalTool})`,
        `Target: ${req.targetLabel}`,
        `Why approval is needed: ${req.reason}`,
        `Approval Digest: ${req.approvalDigest}`,
        ...(req.capability === 'tests.run' || req.riskRank >= RISK_RANK.CRITICAL ? [NON_SANDBOX_WARNING] : [])
      ];
      const mode = req.capability === 'tests.run' ? 'source_test' : 'exact_launch';
      const res = await requestExactApproval(promptLines.join('\n'), mode, { clientLabel });
      if (res?.status === 'APPROVED') return { status: 'ALLOW_ONCE' };
      if (res?.status === 'DENIED') return { status: 'DENIED', reason: res.reason || 'owner_declined' };
      return { status: 'BLOCKED', reason: res?.reason || 'local_approval_unavailable' };
    }

    const res = await requestRankApproval({
      rank: req.riskRank,
      rankName: req.riskRank === RISK_RANK.CONTROLLED ? 'Develop' : 'Operate',
      durationMs: req.ttlMs,
      canRemember: req.allowTemporary || req.allowPersistent,
      rankOnly: false,
      actions: [req.capability],
      clientLabel,
      workspaceLabel: req.targetLabel,
      ...(req.capability === 'tests.run' ? { rankScopeNote: NON_SANDBOX_WARNING } : {})
    });
    if (res?.status === 'ALLOW_ONCE') return { status: 'ALLOW_ONCE' };
    if (res?.status === 'ALLOW_RANK') return { status: 'ALLOW_TEMPORARY' };
    if (res?.status === 'DENIED') return { status: 'DENIED', reason: 'owner_declined' };
    return { status: 'BLOCKED', reason: res?.reason || 'local_approval_unavailable' };
  };
}

function formatTargetLabel(target) {
  if (!target) return 'host';
  if (target.kind === 'repository') return `Repository ${target.canonicalPath} @ ${target.branch}`;
  if (target.canonicalPath) return `${target.kind} ${target.canonicalPath}`;
  return `${target.kind} ${target.id || ''}`.trim();
}

function createAuthzEngine({
  grantStore,
  tokenStore,
  auditLogger,
  policyStore = null,
  getAutonomyMode = () => DEFAULT_AUTONOMY_MODE,
  approveDialog = buildDefaultApproveDialog(),
  verifyInternalAgentCtx = null,
  gitRead = defaultGitRead,
  driveProbe = null,
  temporaryTtlMs = DEFAULT_TEMPORARY_TTL_MS,
  now = () => Date.now()
} = {}) {
  if (!grantStore || typeof grantStore.findMatchingGrant !== 'function' || typeof grantStore.verifyGrantForExecution !== 'function') {
    throw new TypeError('trusted_grant_store_required');
  }
  if (!tokenStore || typeof tokenStore.getActiveClient !== 'function') {
    throw new TypeError('trusted_token_store_required');
  }
  if (!auditLogger || typeof auditLogger.recordAuthzDecision !== 'function') {
    throw new TypeError('trusted_audit_logger_required');
  }
  if (typeof approveDialog !== 'function') {
    throw new TypeError('trusted_approve_dialog_required');
  }

  const runDialogSerialized = createDialogMutex();
  const activeLeases = new Set();
  // Canonical decisions are opaque handles: only this engine instance can recover
  // the exact legacy execution receipt that was produced for that decision.
  const canonicalExecutionReceipts = new WeakMap();

  function evaluateCentralPolicy({
    tool = '',
    args = {},
    targetPath = null,
    capability = null,
    command = null,
    app = null,
    domain = null
  } = {}) {
    if (!policyStore || typeof policyStore.getSnapshot !== 'function') {
      return Object.freeze({
        decision: 'FALLBACK_EXISTING',
        allowed: true,
        requiresApproval: false,
        reason: null,
        matchedRule: null,
        policyVersion: null,
        feature: null,
        folderCapability: null,
        trace: Object.freeze(['no_policy_store'])
      });
    }
    const snapshot = policyStore.getSnapshot();
    return evaluatePolicy({
      snapshot,
      tool,
      args,
      targetPath,
      capability,
      command,
      app,
      domain,
      driveProbe,
      now
    });
  }

  function resolvePolicyTargetPath(canonicalTarget, args) {
    if (canonicalTarget?.canonicalPath) {
      if (typeof args?.path === 'string' && args.path.trim() && !path.isAbsolute(args.path)) {
        return path.resolve(canonicalTarget.canonicalPath, ...args.path.split(/[\\/]+/));
      }
      return canonicalTarget.canonicalPath;
    }
    return null;
  }

  function resolveAutonomyMode() {
    try {
      const m = typeof getAutonomyMode === 'function' ? getAutonomyMode() : DEFAULT_AUTONOMY_MODE;
      return typeof m === 'string' && VALID_AUTONOMY_MODES.includes(m) ? m : DEFAULT_AUTONOMY_MODE;
    } catch {
      return DEFAULT_AUTONOMY_MODE;
    }
  }

  function resolveAuthenticatedClient(ctx) {
    if (!ctx || typeof ctx !== 'object' || ctx.authenticated !== true) {
      return { ok: false, reason: 'unauthenticated_transport_context' };
    }
    if (typeof ctx.clientId !== 'string' || !ctx.clientId.trim()) {
      return { ok: false, reason: 'missing_authenticated_client_id' };
    }
    if (ctx.transport === 'stdio' && ctx.clientId === 'local-stdio') {
      return { ok: true, clientId: 'local-stdio', name: 'Local Stdio', generation: 1, isLegacyStdio: true, isLocalOwner: false };
    }
    if (ctx.transport === 'control-center-agent') {
      if (typeof verifyInternalAgentCtx !== 'function' || !verifyInternalAgentCtx(ctx)) {
        return { ok: false, reason: 'invalid_internal_agent_capability' };
      }
      if (ctx.clientId === 'owner-control-center') {
        return { ok: true, clientId: 'owner-control-center', name: 'Maple Control Center (Owner)', generation: 1, isLegacyStdio: false, isLocalOwner: true };
      }
    }
    const active = tokenStore.getActiveClient(ctx.clientId);
    if (!active.ok) {
      return { ok: false, reason: active.reason || 'client_not_active' };
    }
    return {
      ok: true,
      clientId: active.clientId,
      name: active.name,
      generation: active.generation,
      isLegacyStdio: false,
      isLocalOwner: false
    };
  }

  function resolveLiveTargetAndRecipe({ classification, target, recipeInput }) {
    if (!target) {
      return { ok: true, canonicalTarget: null, recipe: null };
    }
    if (typeof target !== 'object' || Array.isArray(target) || typeof target.kind !== 'string') {
      return { ok: false, reason: 'invalid_target_descriptor' };
    }

    let canonicalTarget = { ...target };
    if (target.kind === 'repository' || target.kind === 'directory' || target.kind === 'file') {
      if (typeof target.canonicalPath !== 'string' || !target.canonicalPath.trim()) {
        return { ok: false, reason: 'missing_target_path' };
      }
      let liveCanonical;
      try {
        liveCanonical = canonicalizeTargetPath(target.canonicalPath, target.kind, { driveProbe });
      } catch (err) {
        return { ok: false, reason: err?.message || 'target_canonicalization_failed' };
      }
      canonicalTarget = { ...canonicalTarget, canonicalPath: liveCanonical };

      if (target.kind === 'repository') {
        const top = gitRead(liveCanonical, ['rev-parse', '--show-toplevel']);
        const liveBranch = gitRead(liveCanonical, ['branch', '--show-current']);
        if (!top || !sameCanonicalPath(top, liveCanonical)) {
          return { ok: false, reason: 'repository_root_mismatch' };
        }
        if (!liveBranch) {
          return { ok: false, reason: 'repository_branch_unavailable' };
        }
        if (classification.riskRank >= RISK_RANK.CONTROLLED && isProtectedBranch(liveBranch)) {
          return { ok: false, reason: 'protected_branch' };
        }
        if (typeof target.branch === 'string' && target.branch && target.branch !== liveBranch) {
          return { ok: false, reason: 'repository_branch_mismatch' };
        }
        canonicalTarget.branch = liveBranch;
      }
    }

    let recipe = null;
    if (classification.capability === 'tests.run' && recipeInput) {
      try {
        recipe = computeTestRecipeHash({
          ...recipeInput,
          repoPath: canonicalTarget.canonicalPath || recipeInput.repoPath,
          branch: canonicalTarget.branch || recipeInput.branch
        });
      } catch (err) {
        return { ok: false, reason: err?.message || 'recipe_hash_failed' };
      }
    }

    return { ok: true, canonicalTarget, recipe };
  }

  function recordDecisionAudit({
    client,
    ctx,
    tool,
    classification,
    autonomyMode,
    decision,
    approvalMode = null,
    reason = null,
    grantRef = null,
    approvalDigest = null,
    targetSummary = null
  }) {
    try {
      return auditLogger.recordAuthzDecision({
        clientId: client?.clientId || ctx?.clientId || null,
        clientGeneration: client?.generation ?? null,
        transport: ctx?.transport || null,
        sessionId: ctx?.sessionId || null,
        tool,
        capability: classification?.capability || null,
        riskRank: classification?.riskRank ?? null,
        autonomyMode,
        decision,
        approvalMode,
        reason,
        grantRef,
        approvalDigest,
        targetSummary
      });
    } catch (err) {
      return {
        ok: false,
        reason: err?.code ? `audit_io_error:${err.code}` : 'audit_write_failed'
      };
    }
  }

  async function authorize({
    tool,
    args = {},
    ctx = null,
    target = null,
    recipeInput = null,
    resourceOwnerClientId = null,
    beforeGrantPersistHook = null
  } = {}) {
    const autonomyMode = resolveAutonomyMode();

    // 1. Authenticate transport identity & authoritative generation.
    const client = resolveAuthenticatedClient(ctx);
    if (!client.ok) {
      recordDecisionAudit({ client: null, ctx, tool, classification: null, autonomyMode, decision: 'BLOCKED', reason: client.reason });
      return Object.freeze({ allowed: false, status: 'BLOCKED', reason: client.reason });
    }

    // 2. Normalize aliases and classify via immutable catalog (fail closed on unknown/malformed).
    const classification = normalizeToolCall(tool, args);
    if (!classification.ok) {
      recordDecisionAudit({ client, ctx, tool, classification: null, autonomyMode, decision: 'DENIED', reason: classification.reason });
      return Object.freeze({ allowed: false, status: 'DENIED', reason: classification.reason, clientId: client.clientId });
    }

    // 3. Enforce caller ownership when the operation targets a client-owned resource.
    if (classification.callerOwnershipRequired && typeof resourceOwnerClientId === 'string' && resourceOwnerClientId !== client.clientId) {
      recordDecisionAudit({
        client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
        decision: 'DENIED', reason: 'cross_client_resource_denied'
      });
      return Object.freeze({ allowed: false, status: 'DENIED', reason: 'cross_client_resource_denied', clientId: client.clientId });
    }

    // 4. Validate live canonical resource boundaries & Git/recipe identity.
    const liveBefore = resolveLiveTargetAndRecipe({ classification, target, recipeInput });
    if (!liveBefore.ok) {
      recordDecisionAudit({
        client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
        decision: 'BLOCKED', reason: liveBefore.reason
      });
      return Object.freeze({ allowed: false, status: 'BLOCKED', reason: liveBefore.reason, clientId: client.clientId });
    }

    const canonicalTarget = liveBefore.canonicalTarget;
    const recipeBefore = liveBefore.recipe;
    const targetSummary = canonicalTarget ? { kind: canonicalTarget.kind, branch: canonicalTarget.branch || null, id: canonicalTarget.id || null } : null;
    const approvalDigest = computeApprovalDigest({
      clientId: client.clientId,
      clientGeneration: client.generation,
      canonicalTool: classification.canonicalTool,
      capability: classification.capability,
      riskRank: classification.riskRank,
      target: canonicalTarget,
      recipeHash: recipeBefore?.recipeHash || null,
      args
    });

    // 4b. Evaluate Centralized Policy Store (protected paths, explicit blocks, features, folder rules).
    const policyTargetPath = resolvePolicyTargetPath(canonicalTarget, args);
    const policyRes = evaluateCentralPolicy({
      tool: classification.canonicalTool,
      args,
      targetPath: policyTargetPath
    });
    if (policyRes.decision === 'DENY') {
      recordDecisionAudit({
        client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
        decision: 'DENIED', reason: policyRes.reason, approvalDigest, targetSummary
      });
      return Object.freeze({
        allowed: false,
        status: 'DENIED',
        reason: policyRes.reason,
        policyVersion: policyRes.policyVersion,
        matchedRule: policyRes.matchedRule,
        clientId: client.clientId
      });
    }

    // ASK is a per-invocation policy requirement: an existing reusable grant and a
    // newly offered reusable choice must not bypass the owner's fresh decision.
    const policyRequiresPerCallApproval = policyRes.decision === 'ASK';

    // Resource-owned consent is completed by the exact resource adapter (e.g. media
    // disclosure). Do not show a second generic dialog. Identity, catalog, policy,
    // store health (for controlled actions), and fail-closed audit still apply here.
    if (classification.consentPolicy?.owner === 'resource' && policyRes.decision !== 'ASK') {
      const resourceStoreHealth = grantStore.getStoreHealth();
      if (classification.riskRank >= RISK_RANK.CONTROLLED && resourceStoreHealth.status !== 'OK') {
        recordDecisionAudit({
          client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
          decision: 'BLOCKED', approvalMode: 'RESOURCE_CONSENT', reason: resourceStoreHealth.reason || 'grant_store_unavailable',
          approvalDigest, targetSummary
        });
        return Object.freeze({ allowed: false, status: 'BLOCKED', reason: resourceStoreHealth.reason || 'grant_store_unavailable', clientId: client.clientId });
      }
      const resourceAudit = recordDecisionAudit({
        client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
        decision: 'NEEDS_APPROVAL', approvalMode: 'RESOURCE_CONSENT',
        reason: 'resource_owner_consent_required', approvalDigest, targetSummary
      });
      if (!resourceAudit.ok) {
        return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'audit_log_unavailable', auditError: resourceAudit.reason, clientId: client.clientId });
      }
      return Object.freeze({
        allowed: true,
        status: 'ALLOW',
        approvalMode: 'RESOURCE_CONSENT_REQUIRED',
        resourceConsentRequired: true,
        riskRank: classification.riskRank,
        canonicalTool: classification.canonicalTool,
        capability: classification.capability,
        clientId: client.clientId,
        clientGeneration: client.generation,
        globalEpoch: resourceStoreHealth.status === 'OK' ? resourceStoreHealth.globalEpoch : null,
        policyVersion: policyRes.policyVersion,
        policyTargetPath,
        policyArgs: args,
        autonomyMode,
        approvalDigest
      });
    }

    // 5. Rank 1 (Low Risk): auto-allow ONLY after identity, catalog, ownership, resource, and central policy checks succeeded.
    if (classification.riskRank === RISK_RANK.LOW && policyRes.decision !== 'ASK') {
      const storeHealth = grantStore.getStoreHealth();
      recordDecisionAudit({
        client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
        decision: 'ALLOW', approvalMode: 'AUTO_RANK1', reason: 'rank1_validated', approvalDigest, targetSummary
      });
      return Object.freeze({
        allowed: true,
        status: 'ALLOW',
        approvalMode: 'AUTO_RANK1',
        riskRank: RISK_RANK.LOW,
        canonicalTool: classification.canonicalTool,
        capability: classification.capability,
        clientId: client.clientId,
        clientGeneration: client.generation,
        globalEpoch: storeHealth.status === 'OK' ? storeHealth.globalEpoch : null,
        policyVersion: policyRes.policyVersion,
        policyTargetPath,
        policyArgs: args,
        autonomyMode,
        approvalDigest
      });
    }

    const reqConstraints = classification.capability === 'tests.run'
      ? {
        recipeHash: recipeBefore?.recipeHash || null,
        testOp: classification.constraints?.testOp || null,
        script: classification.constraints?.script || null
      }
      : (typeof args?.path === 'string' && canonicalTarget?.canonicalPath
        ? { targetPath: canonicalTarget.canonicalPath }
        : null);

    // 6. Rank 2 fast path (NO dialog mutex held!): reuse existing valid client grant if present.
    if (!policyRequiresPerCallApproval && classification.riskRank === RISK_RANK.CONTROLLED && classification.reusableGrantAllowed && canonicalTarget) {
      const existing = grantStore.findMatchingGrant({
        clientId: client.clientId,
        clientGeneration: client.generation,
        capability: classification.capability,
        target: canonicalTarget,
        constraints: reqConstraints,
        now: now()
      });
      if (existing) {
        const execTokenStore = (client.isLegacyStdio || client.isLocalOwner)
          ? { getActiveClient: id => (id === client.clientId ? { ok: true, clientId: client.clientId, name: client.name, generation: client.generation } : { ok: false, reason: 'client_not_active' }) }
          : tokenStore;
        const verified = grantStore.verifyGrantForExecution({
          grantId: existing.grantId,
          clientId: client.clientId,
          capability: classification.capability,
          target: canonicalTarget,
          constraints: reqConstraints,
          tokenStore: execTokenStore,
          gitRead,
          driveProbe,
          recipeInput,
          now: now()
        });
        if (verified.allowed) {
          // Fail-closed pre-execution audit for Rank 2 BEFORE returning ALLOW!
          const auditRes = recordDecisionAudit({
            client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
            decision: 'ALLOW', approvalMode: 'GRANT_REUSE', reason: 'grant_verified',
            grantRef: existing.grantId, approvalDigest, targetSummary
          });
          if (!auditRes.ok) {
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'audit_log_unavailable', auditError: auditRes.reason, clientId: client.clientId });
          }
          return Object.freeze({
            allowed: true,
            status: 'ALLOW',
            approvalMode: 'GRANT_REUSE',
            grantId: existing.grantId,
            riskRank: RISK_RANK.CONTROLLED,
            capability: classification.capability,
            clientId: client.clientId,
            clientGeneration: client.generation,
            globalEpoch: verified.globalEpoch,
            policyVersion: policyRes.policyVersion,
            policyTargetPath,
            policyArgs: args,
            autonomyMode,
            approvalDigest
          });
        }
      }
    }

    // 7. Interactive owner approval path (serialized via dialog mutex; never blocks already-granted requests).
    return runDialogSerialized(async () => {
      // Re-check store health & capture pre-dialog epoch.
      const healthBefore = grantStore.getStoreHealth();
      if (healthBefore.status !== 'OK') {
        return Object.freeze({ allowed: false, status: 'BLOCKED', reason: healthBefore.reason || 'grant_store_unavailable', clientId: client.clientId });
      }
      const epochBefore = healthBefore.globalEpoch;

      // Re-check if an identical grant was created while waiting in the dialog queue (Rank 2 only).
      if (!policyRequiresPerCallApproval && classification.riskRank === RISK_RANK.CONTROLLED && classification.reusableGrantAllowed && canonicalTarget) {
        const queuedMatch = grantStore.findMatchingGrant({
          clientId: client.clientId,
          clientGeneration: client.generation,
          capability: classification.capability,
          target: canonicalTarget,
          constraints: reqConstraints,
          now: now()
        });
        if (queuedMatch) {
          const auditRes = recordDecisionAudit({
            client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
            decision: 'ALLOW', approvalMode: 'GRANT_REUSE', reason: 'grant_verified_after_queue',
            grantRef: queuedMatch.grantId, approvalDigest, targetSummary
          });
          if (!auditRes.ok) {
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'audit_log_unavailable', auditError: auditRes.reason, clientId: client.clientId });
          }
          return Object.freeze({
            allowed: true,
            status: 'ALLOW',
            approvalMode: 'GRANT_REUSE',
            grantId: queuedMatch.grantId,
            riskRank: RISK_RANK.CONTROLLED,
            capability: classification.capability,
            clientId: client.clientId,
            clientGeneration: client.generation,
            globalEpoch: epochBefore,
            policyVersion: policyRes.policyVersion,
            policyTargetPath,
            policyArgs: args,
            autonomyMode,
            approvalDigest
          });
        }
      }

      // Determine allowed grant-creation options based on Risk Rank and Autonomy Mode.
      // Rank 3 NEVER permits reusable grants in either mode.
      // tests.run permits reusable bounded recipe grants ONLY in "maximum" mode (when explicitly owner-approved).
      const isRank3 = classification.riskRank >= RISK_RANK.CRITICAL;
      const canOfferReusable = !policyRequiresPerCallApproval && !isRank3 && classification.reusableGrantAllowed && Boolean(canonicalTarget) &&
        (classification.capability !== 'tests.run' || (autonomyMode === 'maximum' && Boolean(recipeBefore?.recipeHash)));

      const dialogRequest = Object.freeze({
        clientId: client.clientId,
        clientName: client.name,
        clientLabel: `${client.name} (${client.clientId})`,
        canonicalTool: classification.canonicalTool,
        capability: classification.capability,
        riskRank: classification.riskRank,
        autonomyMode,
        target: canonicalTarget,
        targetLabel: formatTargetLabel(canonicalTarget),
        approvalDigest,
        reason: isRank3
          ? 'Rank 3 critical operation always requires fresh one-time owner approval.'
          : `No active grant for client "${client.clientId}" covering ${classification.capability} on this target.`,
        allowOnce: true,
        allowTemporary: canOfferReusable,
        allowPersistent: canOfferReusable, // Explicit advanced owner choice only, never default.
        ttlMs: temporaryTtlMs,
        nonSandboxWarning: (classification.capability === 'tests.run' || isRank3) ? NON_SANDBOX_WARNING : null
      });

      let choice;
      try {
        choice = await approveDialog(dialogRequest);
      } catch {
        choice = { status: 'BLOCKED', reason: 'approval_dialog_error' };
      }

      if (choice?.status === 'DENIED') {
        recordDecisionAudit({
          client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
          decision: 'DENIED', reason: choice.reason || 'owner_declined', approvalDigest, targetSummary
        });
        return Object.freeze({ allowed: false, status: 'DENIED', reason: choice.reason || 'owner_declined', clientId: client.clientId });
      }
      if (!['ALLOW_ONCE', 'ALLOW_TEMPORARY', 'ALLOW_PERSISTENT'].includes(choice?.status)) {
        recordDecisionAudit({
          client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
          decision: 'BLOCKED', reason: choice?.reason || 'local_approval_unavailable', approvalDigest, targetSummary
        });
        return Object.freeze({ allowed: false, status: 'BLOCKED', reason: choice?.reason || 'local_approval_unavailable', clientId: client.clientId });
      }

      // Enforce policy ceiling even if a buggy/malicious dialog returned a broader choice than offered.
      if ((choice.status === 'ALLOW_TEMPORARY' || choice.status === 'ALLOW_PERSISTENT') && !canOfferReusable) {
        recordDecisionAudit({
          client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
          decision: 'BLOCKED', reason: isRank3 ? 'rank3_never_reusable' : 'reusable_grant_not_permitted', approvalDigest, targetSummary
        });
        return Object.freeze({
          allowed: false,
          status: 'BLOCKED',
          reason: isRank3 ? 'rank3_never_reusable' : 'reusable_grant_not_permitted',
          clientId: client.clientId
        });
      }

      if (typeof beforeGrantPersistHook === 'function') {
        beforeGrantPersistHook();
      }

      // HIGH-1: Serialize post-dialog authoritative revalidation, fail-closed audit, and
      // grant persistence under ADMISSION -> GRANT_STORE lock hierarchy so a concurrent
      // global or client revocation can NEVER be outraced or survived by a newly persisted grant.
      let postDialogOutcome;
      try {
        postDialogOutcome = grantStore.withAdmissionLock(() => {
          const clientAfter = resolveAuthenticatedClient(ctx);
          if (!clientAfter.ok || clientAfter.generation !== client.generation) {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: 'revoked_during_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'revoked_during_approval', clientId: client.clientId });
          }
          const healthAfter = grantStore.getStoreHealth();
          if (healthAfter.status !== 'OK' || healthAfter.globalEpoch !== epochBefore) {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: 'global_epoch_changed_during_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'global_epoch_changed_during_approval', clientId: client.clientId });
          }
          const policyAfterApproval = evaluateCentralPolicy({
            tool: classification.canonicalTool,
            args,
            targetPath: resolvePolicyTargetPath(canonicalTarget, args)
          });
          if (policyAfterApproval.policyVersion !== policyRes.policyVersion) {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: 'policy_version_changed_during_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'policy_version_changed_during_approval', clientId: client.clientId });
          }
          if (policyAfterApproval.decision === 'DENY') {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: policyAfterApproval.reason || 'policy_denied_during_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: policyAfterApproval.reason || 'policy_denied_during_approval', clientId: client.clientId });
          }

          const liveAfter = resolveLiveTargetAndRecipe({ classification, target, recipeInput });
          if (!liveAfter.ok) {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: 'target_changed_after_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'target_changed_after_approval', clientId: client.clientId });
          }
          const digestAfter = computeApprovalDigest({
            clientId: clientAfter.clientId,
            clientGeneration: clientAfter.generation,
            canonicalTool: classification.canonicalTool,
            capability: classification.capability,
            riskRank: classification.riskRank,
            target: liveAfter.canonicalTarget,
            recipeHash: liveAfter.recipe?.recipeHash || null,
            args
          });
          if (digestAfter !== approvalDigest) {
            recordDecisionAudit({
              client, ctx, tool: classification.canonicalTool, classification, autonomyMode,
              decision: 'BLOCKED', reason: 'target_changed_after_approval', approvalDigest, targetSummary
            });
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'target_changed_after_approval', clientId: client.clientId });
          }

          // Fail-closed pre-execution audit for Rank 2/3 BEFORE persisting grant or returning ALLOW!
          const isReusableChoice = choice.status === 'ALLOW_TEMPORARY' || choice.status === 'ALLOW_PERSISTENT';
          const approvalMode = isRank3 ? 'EXACT_ONE_RUN' : (isReusableChoice ? 'NEW_GRANT' : 'ONCE');
          const auditRes = recordDecisionAudit({
            client: clientAfter, ctx, tool: classification.canonicalTool, classification, autonomyMode,
            decision: 'ALLOW', approvalMode, reason: 'owner_approved', approvalDigest, targetSummary
          });
          if (!auditRes.ok) {
            return Object.freeze({ allowed: false, status: 'BLOCKED', reason: 'audit_log_unavailable', auditError: auditRes.reason, clientId: client.clientId });
          }

          let createdGrant = null;
          if (isReusableChoice) {
            const lifetime = choice.status === 'ALLOW_PERSISTENT' ? 'persistent' : 'temporary';
            const storedConstraints = classification.capability === 'tests.run'
              ? {
                recipeHash: liveAfter.recipe.recipeHash,
                allowedTestOps: [classification.constraints.testOp],
                allowedNpmScripts: classification.constraints.script ? [classification.constraints.script] : []
              }
              : null;
            try {
              const added = grantStore.addGrant({
                clientId: clientAfter.clientId,
                clientGeneration: clientAfter.generation,
                rank: RISK_RANK.CONTROLLED,
                capability: classification.capability,
                target: liveAfter.canonicalTarget,
                constraints: storedConstraints,
                lifetime,
                ...(lifetime === 'temporary' ? { ttlMs: temporaryTtlMs } : {}),
                createdBy: 'owner_dialog',
                approvalDigest,
                expectedGlobalEpoch: epochBefore,
                expectedClientGeneration: clientAfter.generation,
                tokenStore: (clientAfter.isLegacyStdio || clientAfter.isLocalOwner) ? null : tokenStore
              });
              createdGrant = added.grant;
            } catch (err) {
              return Object.freeze({ allowed: false, status: 'BLOCKED', reason: err?.message || 'grant_persist_failed', clientId: client.clientId });
            }
          }

          return Object.freeze({
            allowed: true,
            status: 'ALLOW',
            approvalMode,
            grantId: createdGrant?.grantId || null,
            grantLifetime: createdGrant?.lifetime || null,
            riskRank: classification.riskRank,
            capability: classification.capability,
            clientId: clientAfter.clientId,
            clientGeneration: clientAfter.generation,
            globalEpoch: healthAfter.globalEpoch,
            policyVersion: policyAfterApproval.policyVersion,
            policyTargetPath,
            policyArgs: args,
            autonomyMode,
            approvalDigest
          });
        });
      } catch (err) {
        return Object.freeze({ allowed: false, status: 'BLOCKED', reason: err?.message || 'admission_lock_unavailable', clientId: client.clientId });
      }
      return postDialogOutcome;
    });
  }

  // Stable decision envelope for new transport adapters. The existing authorize()
  // receipt remains unchanged for current callers and execution admission.
  async function authorizeCanonical(request = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return createAuthorizationDecision({ outcome: 'BLOCKED', reason: 'invalid_authorization_request' });
    }
    const classification = normalizeToolCall(request.tool, request.args === undefined ? {} : request.args);
    const action = classification.ok ? canonicalActionFromClassification(classification) : null;
    const legacyResult = await authorize(request);
    const decision = legacyResult?.resourceConsentRequired === true
      ? createAuthorizationDecision({
          outcome: 'NEEDS_APPROVAL',
          action,
          principal: {
            clientId: legacyResult.clientId,
            generation: legacyResult.clientGeneration
          },
          authorization: {
            mode: 'RESOURCE_CONSENT_REQUIRED',
            approvalDigest: legacyResult.approvalDigest,
            globalEpoch: legacyResult.globalEpoch,
            policyVersion: legacyResult.policyVersion
          },
          transport: request.ctx?.transport || null,
          reason: 'resource_owner_consent_required'
        })
      : fromLegacyAuthorizationResult(legacyResult, { action, transport: request.ctx?.transport || null });

    if (legacyResult?.allowed === true) canonicalExecutionReceipts.set(decision, legacyResult);
    return decision;
  }

  // A canonical decision is not itself an executable grant. This adapter only
  // accepts an opaque decision minted by this engine instance and retrieves its
  // private execution receipt; serialized or caller-constructed decisions fail closed.
  function admitCanonicalAndExecute({ decision, ctx, resolvedContext = null, constraints = null, executeSync, beforeAdmissionHook = null } = {}) {
    const receipt = decision && typeof decision === 'object'
      ? canonicalExecutionReceipts.get(decision)
      : null;
    if (!receipt || !['ALLOW', 'NEEDS_APPROVAL'].includes(decision.outcome)) {
      return Object.freeze({ admitted: false, status: 'BLOCKED', reason: 'unrecognized_canonical_authorization_decision' });
    }
    return admitAndExecute({
      authzReceipt: receipt,
      ctx,
      resolvedContext,
      constraints,
      executeSync,
      beforeAdmissionHook
    });
  }

  /**
   * Cross-process execution admission coordinator (Milestone 2.3.3).
   * Acquires shared authz-admission.lock ONLY for final authoritative revalidation +
   * lease registration (linearization point), releases the lock immediately, and runs
   * executeSync() outside the lock so long-running operations never block other clients
   * or revocations.
   */
  function admitAndExecute({
    authzReceipt,
    ctx,
    resolvedContext = null,
    constraints = null,
    executeSync,
    beforeAdmissionHook = null
  } = {}) {
    if (!authzReceipt || authzReceipt.allowed !== true) {
      return Object.freeze({ admitted: false, status: 'BLOCKED', reason: 'missing_valid_authorization_receipt' });
    }
    if (typeof executeSync !== 'function') {
      return Object.freeze({ admitted: false, status: 'BLOCKED', reason: 'execute_callback_required' });
    }
    if (typeof beforeAdmissionHook === 'function') {
      beforeAdmissionHook();
    }

    let lease = null;
    let denial = null;
    try {
      grantStore.withAdmissionLock(() => {
        // 1. Authoritative client activity & generation check (Rank 1, 2, and 3).
        const active = resolveAuthenticatedClient(ctx);
        if (!active.ok) {
          denial = { admitted: false, status: 'BLOCKED', reason: active.reason || 'client_not_active' };
          return;
        }
        if (active.generation !== authzReceipt.clientGeneration) {
          denial = { admitted: false, status: 'BLOCKED', reason: 'client_generation_mismatch' };
          return;
        }

        // 2. Authoritative grant-store health & globalEpoch check.
        const health = grantStore.getStoreHealth();
        if (authzReceipt.riskRank >= RISK_RANK.CONTROLLED && health.status !== 'OK') {
          denial = { admitted: false, status: 'BLOCKED', reason: health.reason || 'grant_store_unavailable' };
          return;
        }
        if (authzReceipt.globalEpoch !== null && authzReceipt.globalEpoch !== undefined && health.status === 'OK' && health.globalEpoch !== authzReceipt.globalEpoch) {
          denial = { admitted: false, status: 'BLOCKED', reason: 'global_epoch_mismatch' };
          return;
        }

        // 3. If a reusable grant backs this operation, run full grantStore.verifyGrantForExecution (including constraints).
        //    Mirror the authorize-time constraints: carry the live recipe hash for tests.run so
        //    array-manifest (Control-API-minted) grants revalidate identically to single-hash grants.
        let effectiveConstraints = constraints;
        if (!effectiveConstraints) {
          const base = (typeof resolvedContext?.resolvedArgs?.path === 'string' && resolvedContext?.canonicalPath)
            ? { targetPath: path.resolve(resolvedContext.canonicalPath, ...resolvedContext.resolvedArgs.path.split('/')) }
            : (resolvedContext?.canonicalPath ? { targetPath: resolvedContext.canonicalPath } : null);
          if (resolvedContext?.recipeInput && authzReceipt.capability === 'tests.run') {
            const live = resolveLiveTargetAndRecipe({
              classification: { capability: authzReceipt.capability, riskRank: authzReceipt.riskRank },
              target: resolvedContext?.target || null,
              recipeInput: resolvedContext.recipeInput
            });
            if (live.ok && live.recipe?.recipeHash) {
              effectiveConstraints = Object.assign({}, base || {}, { recipeHash: live.recipe.recipeHash });
            } else {
              effectiveConstraints = base;
            }
          } else {
            effectiveConstraints = base;
          }
        }
        if (authzReceipt.grantId) {
          const execTokenStore = (active.isLegacyStdio || active.isLocalOwner)
            ? { getActiveClient: id => (id === active.clientId ? { ok: true, clientId: active.clientId, name: active.name, generation: active.generation } : { ok: false, reason: 'client_not_active' }) }
            : tokenStore;
          const verified = grantStore.verifyGrantForExecution({
            grantId: authzReceipt.grantId,
            clientId: active.clientId,
            capability: authzReceipt.capability,
            target: resolvedContext?.target || null,
            constraints: effectiveConstraints,
            tokenStore: execTokenStore,
            gitRead,
            driveProbe,
            recipeInput: resolvedContext?.recipeInput || null,
            now: now()
          });
          if (!verified.allowed) {
            denial = { admitted: false, status: 'BLOCKED', reason: verified.reason || 'grant_revalidation_failed' };
            return;
          }
        } else if (resolvedContext?.target) {
          // 4. Revalidate live canonical target, Git root/branch, and recipeHash.
          const live = resolveLiveTargetAndRecipe({
            classification: { capability: authzReceipt.capability, riskRank: authzReceipt.riskRank },
            target: resolvedContext.target,
            recipeInput: resolvedContext.recipeInput || null
          });
          if (!live.ok) {
            denial = { admitted: false, status: 'BLOCKED', reason: live.reason };
            return;
          }
          if (resolvedContext.canonicalPath && !sameCanonicalPath(live.canonicalTarget?.canonicalPath, resolvedContext.canonicalPath)) {
            denial = { admitted: false, status: 'BLOCKED', reason: 'target_path_mismatch' };
            return;
          }
          if (resolvedContext.branch && live.canonicalTarget?.branch !== resolvedContext.branch) {
            denial = { admitted: false, status: 'BLOCKED', reason: 'repository_branch_mismatch' };
            return;
          }
        }

        // Enforce expectedHead inside authz-admission.lock for git.stage, git.commit, and git.push_review admissions.
        if (['git.stage', 'git.commit', 'git.push_review'].includes(authzReceipt.capability) && resolvedContext?.resolvedArgs?.expectedHead && resolvedContext?.canonicalPath) {
          const liveHead = gitRead(resolvedContext.canonicalPath, ['rev-parse', 'HEAD']);
          if (!liveHead || liveHead !== resolvedContext.resolvedArgs.expectedHead) {
            denial = { admitted: false, status: 'BLOCKED', reason: 'head_mismatch' };
            return;
          }
        }

        // 4b. Execution-time centralized policy revalidation under authz-admission.lock (prevents TOCTOU drift).
        if (policyStore) {
          const livePolicyTarget = resolvePolicyTargetPath(
            resolvedContext?.target || (resolvedContext?.canonicalPath ? { canonicalPath: resolvedContext.canonicalPath } : null),
            resolvedContext?.resolvedArgs || authzReceipt.policyArgs || {}
          ) || authzReceipt.policyTargetPath || null;
          const livePolicy = evaluateCentralPolicy({
            tool: resolvedContext?.canonicalTool || authzReceipt.canonicalTool || '',
            args: resolvedContext?.resolvedArgs || authzReceipt.policyArgs || {},
            targetPath: livePolicyTarget
          });
          if (authzReceipt.policyVersion !== null && authzReceipt.policyVersion !== undefined &&
              livePolicy.policyVersion !== authzReceipt.policyVersion) {
            denial = { admitted: false, status: 'BLOCKED', reason: 'policy_version_mismatch' };
            return;
          }
          if (livePolicy.decision === 'DENY') {
            denial = { admitted: false, status: 'BLOCKED', reason: livePolicy.reason || 'policy_denied' };
            return;
          }
        }

        // 5. Commit admission lease (Cross-Process Linearization Point).
        lease = Object.freeze({
          leaseId: `lse_${crypto.randomBytes(8).toString('hex')}`,
          clientId: active.clientId,
          clientGeneration: active.generation,
          globalEpoch: health.status === 'OK' ? health.globalEpoch : null,
          capability: authzReceipt.capability,
          startedAt: now()
        });
        activeLeases.add(lease);
      });
    } catch (err) {
      return Object.freeze({ admitted: false, status: 'BLOCKED', reason: err?.message || 'admission_lock_unavailable' });
    }

    if (denial) return Object.freeze(denial);

    // Execute OUTSIDE authz-admission.lock so long-running operations never block other clients/revocations.
    try {
      const value = executeSync();
      return Object.freeze({ admitted: true, leaseId: lease.leaseId, value });
    } finally {
      activeLeases.delete(lease);
    }
  }

  return Object.freeze({
    authorize,
    authorizeCanonical,
    admitCanonicalAndExecute,
    admitAndExecute,
    evaluateCentralPolicy,
    resolveAutonomyMode,
    getActiveLeaseCount: () => activeLeases.size
  });
}

module.exports = {
  createAuthzEngine,
  computeApprovalDigest,
  DEFAULT_TEMPORARY_TTL_MS,
  NON_SANDBOX_WARNING
};
