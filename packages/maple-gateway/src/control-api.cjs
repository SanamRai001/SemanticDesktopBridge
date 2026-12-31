'use strict';
// Loopback-only, owner-authenticated Maple Control Center Permission Management API.
//
// Security boundaries:
// - Strictly binds to 127.0.0.1 only (never exposed through remote-oauth-gateway or tunnels).
// - Strict Host and Origin loopback validation (prevents DNS rebinding & cross-origin abuse).
// - Cryptographically unpredictable owner bootstrap token + HttpOnly SameSite=Strict session cookie
//   + per-session CSRF token (X-Maple-Csrf) required on every state-changing request.
// - Delegates ALL policy evaluation, grant storage, and revocation to Maple's single centralized
//   policyStore, grantStore, tokenStore, authzEngine, and auditLogger.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createLiveProviderAdapterRegistry } = require('./ai-provider-adapters.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');
const { derivePrincipal, SOURCE } = require('./requester-principal.cjs');
const { MAX_TTL_MS } = require('./rank-wide-broker.cjs');
const { createFreefallController } = require('./adapters/freefall-bridge.cjs');
const {
  RISK_RANK,
  ALLOWED_BOUNDED_NPM_SCRIPTS,
  computeTestRecipeHash,
  OWNER_GRANTABLE_CAPABILITIES
} = require('./authz-catalog.cjs');
const {
  CAPABILITY_METADATA,
  PROFILE_DEFINITIONS,
  resolveProfileCapabilities
} = require('./authz-profiles.cjs');
const {
  validateSafeRelativeSubpath,
  discoverTestTargets,
  buildTestConstraints,
  buildRepositoryTestConstraints
} = require('./test-target-discovery.cjs');
const {
  canonicalizeTargetPath,
  defaultGitRead,
  sameCanonicalPath,
  isPathWithinRoot,
  PROTECTED_BRANCHES,
  isProtectedBranch
} = require('./grant-store.cjs');
// Local Windows Yes/No consent dialog. This is the ONLY owner-approval mechanism used
// for consent-gated grant issuance; a frontend boolean is never evidence of consent.
const { requestRankApproval: requestLocalOwnerConsent } = require('./local-rank-approval.cjs');
const { isPidDead } = require('./file-lock.cjs');
const { verifyProcessRole, queryWindowsProcesses } = require('./process-identity.cjs');
const { createAdapterRegistry } = require('./adapter-registry.cjs');
const { createConfigRouteHandler } = require('./control-routes/config-routes.cjs');
const { createOutboundMcpRouteHandler } = require('./control-routes/mcp-outbound-routes.cjs');
const { createAdaptersRouteHandler, createClientProvisionHandler } = require('./control-routes/adapters-and-clients-routes.cjs');
const { createRoadmapRouteHandler } = require('./control-routes/roadmap-routes.cjs');
const { createEcosystemRouteHandler } = require('./control-routes/ecosystem-routes.cjs');
const { createWorkspaceRouteHandler } = require('./control-routes/workspace-routes.cjs');
const { createConnectivityRouteHandler } = require('./control-routes/connectivity-routes.cjs');
const { createPhase6RouteHandler } = require('./control-routes/phase6-routes.cjs');
const { createAiAgentRouteHandler } = require('./control-routes/ai-agent-routes.cjs');

const STATIC_MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
});

const {
  FOLDER_CAPABILITIES,
  FEATURE_NAMES,
  FEATURE_STATES,
  BLOCK_KINDS,
  AUTONOMY_PROFILES
} = require('./policy-store.cjs');

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 16;
const SESSION_COOKIE_NAME = 'maple_ctl_sid';
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost)(?::(\d+))?$/i;
const SENSITIVE_FOLDER_CAPS = new Set(['write', 'create', 'delete', 'execute']);
const ALLOWED_NPM_SCRIPT_SET = new Set(ALLOWED_BOUNDED_NPM_SCRIPTS);
const MIN_OWNER_GRANT_TTL_MS = 60 * 1000;
const MAX_OWNER_GRANT_TTL_MS = 8 * 60 * 60 * 1000;
const DEFAULT_OWNER_GRANT_TTL_MS = 4 * 60 * 60 * 1000;

function sha256Hex(val) {
  return crypto.createHash('sha256').update(String(val), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function isPlainObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
}

function assertAllowedKeys(obj, allowedKeys) {
  const allowed = new Set(allowedKeys);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) return k;
  }
  return null;
}

function isValidLoopbackHost(hostHeader, boundPort) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
  const m = hostHeader.trim().match(LOOPBACK_HOST_RE);
  if (!m) return false;
  if (m[2] !== undefined && boundPort && Number(m[2]) !== boundPort) return false;
  return true;
}

function isValidLoopbackOrigin(originHeader, boundPort, allowedOrigins = []) {
  if (originHeader === undefined) return true;
  if (typeof originHeader !== 'string' || !originHeader.trim()) return false;
  const trimmed = originHeader.trim();
  if (Array.isArray(allowedOrigins) && allowedOrigins.includes(trimmed)) return true;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:') return false;
    if (!['127.0.0.1', 'localhost'].includes(u.hostname.toLowerCase())) return false;
    const originPort = u.port ? Number(u.port) : 80;
    if (boundPort && originPort !== boundPort) return false;
    return true;
  } catch {
    return false;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function readBoundedJson(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', c => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        const err = new Error('payload_too_large');
        err.code = 'PAYLOAD_TOO_LARGE';
        req.pause();
        fail(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
          const err = new Error('json_object_required');
          err.code = 'INVALID_JSON';
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('invalid_json');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', fail);
  });
}

function safeGrantView(g) {
  return {
    grantId: g.grantId,
    clientId: g.clientId,
    clientGeneration: g.clientGeneration,
    globalEpoch: g.globalEpoch,
    capability: g.capability,
    riskRank: g.rank ?? g.riskRank ?? 2,
    scope: g.scope ?? g.lifetime ?? null,
    lifetime: typeof g.lifetime === 'string' ? g.lifetime : null,
    target: g.target,
    constraints: g.constraints ? {
      allowedTestOps: g.constraints.allowedTestOps ?? null,
      allowedNpmScripts: g.constraints.allowedNpmScripts ?? null,
      cwd: g.constraints.cwd ?? null,
      testPath: g.constraints.testPath ?? null,
      recipePinned: Boolean(g.constraints.recipeHash || g.constraints.recipeManifestHash),
      recipeManifestVersion: g.constraints.recipeManifestVersion ?? null,
      recipeCount: Number.isInteger(g.constraints.recipeCount) ? g.constraints.recipeCount : (Array.isArray(g.constraints.recipeHashes) ? g.constraints.recipeHashes.length : null)
    } : null,
    createdAt: g.createdAt,
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt
  };
}

function hasSensitiveFolderRelaxation(capabilities) {
  if (!isPlainObject(capabilities)) return false;
  for (const cap of SENSITIVE_FOLDER_CAPS) {
    if (capabilities[cap] === 'allow') return true;
  }
  return false;
}

function createControlApiServer({
  policyStore,
  grantStore,
  tokenStore,
  authzEngine,
  auditLogger,
  oauthStore = null,
  providerStore = null,
  providerRegistry = null,
  providerRouter = null,
  taskEngine = null,
  agentLoop = null,
  runtimeRegistry = null,
  workspaceGrantDispatcher = null,
  rank3ControlGrant = null,
  freefallController = null,
  nocaController = null,
  nocaBrowserController = null,
  configStore = null,
  tunnelCredentialStore = null,
  outboundMcpManager = null,
  adapterRegistry = null,
  receiptStore = null,
  memoryStore = null,
  catalogStore = null,
  hybridSearch = null,
  pluginsHub = null,
  skillfulTools = null,
  agentOrchestrator = null,
  extensionBridge = null,
  personalWorkspaceStore = null,
  workflowScheduler = null,
  projectionStore = null,
  deviceRegistry = null,
  capabilityPackageManager = null,
  evolutionCapabilities = null,
  unifiedToolHub = null,
  codingAgent = null,
  allowDevPreviewSession = false,
  gatewayRuntime = null,
  oauthGateway = null,
  hubUrl = 'http://127.0.0.1:47821/mcp',
  onBootstrapTokenRotated = null,
  isPidDeadFn = isPidDead,
  listDiscoveredRepos = null,
  findDiscoveredRepos = null,
  browseDiscoveredRepoFolders = null,
  pickRepositoryFolder = null,
  selectDiscoveredRepo = null,
  httpDevWritesEnabled = false,
  gitRead = defaultGitRead,
  driveProbe = null,
  maxSseClients = 8,
  host = '127.0.0.1',
  port = 0,
  ownerBootstrapToken = null,
  sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  allowedOrigins = [],
  staticDir = null,
  // Injected only for tests. Production always uses the real local Windows consent dialog.
  approveGrantConsent = requestLocalOwnerConsent,
  now = () => Date.now()
} = {}) {
  const effectiveProviderRegistry = providerRegistry || createLiveProviderAdapterRegistry();
  const effectiveAdapterRegistry = adapterRegistry || createAdapterRegistry({
    policyStore,
    listDiscoveredRepos,
    httpDevWritesEnabled,
    outboundMcpManager,
    existingBrowser: gatewayRuntime?.existingBrowser || null,
    receiptStore,
    memoryStore
  });
  if (host !== '127.0.0.1') {
    throw new Error('loopback_only_binding_required');
  }
  if (!policyStore || typeof policyStore.getSnapshot !== 'function') {
    throw new TypeError('policy_store_required');
  }
  if (!grantStore || typeof grantStore.listGrants !== 'function') {
    throw new TypeError('grant_store_required');
  }
  if (!tokenStore || typeof tokenStore.listClients !== 'function') {
    throw new TypeError('token_store_required');
  }
  if (!authzEngine || typeof authzEngine.evaluateCentralPolicy !== 'function') {
    throw new TypeError('authz_engine_required');
  }
  if (!auditLogger || typeof auditLogger.readEvents !== 'function') {
    throw new TypeError('audit_logger_required');
  }
  if (typeof approveGrantConsent !== 'function') {
    throw new TypeError('approve_grant_consent_required');
  }

  function taskDispatcherAvailable() {
    if (!agentLoop || typeof agentLoop.enqueue !== 'function') return false;
    if (typeof agentLoop.isAccepting === 'function') {
      try { return agentLoop.isAccepting() === true; } catch { return false; }
    }
    return true;
  }

  // Opaque verified requester principal for a Maple client (HTTP transport). Used
  // to mint and revoke broker-confirmed workspace grants on the owner's behalf.
  function principalForClient(clientId) {
    if (typeof clientId !== 'string' || !clientId) return null;
    const active = tokenStore.getActiveClient(clientId);
    if (!active.ok) return null;
    return derivePrincipal({ source: SOURCE.HUB_DIRECT, clientId, generation: active.generation });
  }

  function markTaskDispatchFailed(taskId, ownerCtx, reason) {
    try {
      const current = taskEngine.getTask(taskId, ownerCtx);
      if (!['CREATED', 'RUNNING'].includes(current.status)) return current;
      return taskEngine.transitionTask(taskId, {
        toStatus: 'FAILED',
        reason,
        eventType: 'dispatch_failed',
        eventPayload: { failure: 'dispatcher_unavailable' }
      }, ownerCtx);
    } catch (err) {
      process.stderr.write('[Maple Control API] Could not persist dispatch failure for ' + taskId + ': ' +
        String(err?.message || 'task_state_update_failed').slice(0, 120) + '\n');
      return null;
    }
  }

  function enqueueTask(taskId, ownerCtx) {
    if (!taskDispatcherAvailable()) throw new Error('dispatcher_unavailable');
    const completion = agentLoop.enqueue(taskId, ownerCtx);
    if (completion && typeof completion.catch === 'function') {
      void completion.catch(err => {
        const reason = String(err?.message || 'task_enqueue_failed').slice(0, 120);
        markTaskDispatchFailed(taskId, ownerCtx, 'task_enqueue_failed');
        process.stderr.write('[Maple Control API] Asynchronous task dispatch failed for ' + taskId + ': ' + reason + '\n');
      });
    }
    return true;
  }
  function buildRuntimeStatus() {
    const checkedAtMs = now();
    let record = null;
    try {
      if (runtimeRegistry && typeof runtimeRegistry.read === 'function') {
        record = runtimeRegistry.read();
      }
    } catch {
      record = null;
    }

    const useIdentityVerification = isPidDeadFn === isPidDead;
    let batchQuery = null;
    if (useIdentityVerification && process.platform === 'win32' && record) {
      const pidsToQuery = [];
      if (Number.isSafeInteger(record.supervisorPid) && record.supervisorPid > 0 && record.supervisorPid !== process.ppid && record.supervisorPid !== process.pid) {
        pidsToQuery.push(record.supervisorPid);
      }
      if (Array.isArray(record.components)) {
        for (const c of record.components) {
          if (c && Number.isSafeInteger(c.pid) && c.pid > 0 && c.pid !== process.pid && !(c.role === 'supervisor' && c.pid === process.ppid)) {
            pidsToQuery.push(c.pid);
          }
        }
      }
      if (pidsToQuery.length > 0) {
        batchQuery = queryWindowsProcesses(pidsToQuery, { timeoutMs: 4000 });
      }
    }
    const queryFromBatch = pid => {
      if (!batchQuery) return null;
      if (!batchQuery.ok) return { ok: false, reason: batchQuery.reason };
      const entry = batchQuery.byPid.get(pid);
      return entry ? { ok: true, found: true, ...entry } : { ok: true, found: false };
    };
    const pidAlive = (pid, role = null) => {
      if (!Number.isSafeInteger(pid) || pid <= 0) return null;
      if (useIdentityVerification && role) {
        try {
          const idRes = verifyProcessRole(pid, role, batchQuery && pid !== process.pid && !(role === 'supervisor' && pid === process.ppid)
            ? { queryProcess: queryFromBatch }
            : {});
          if (idRes.status === 'verified') return true;
          if (idRes.status === 'dead' || idRes.status === 'foreign') return false;
          return null;
        } catch {
          return null;
        }
      }
      try { return isPidDeadFn(pid) !== true; } catch { return null; }
    };

    const components = Array.isArray(record?.components)
      ? record.components
        .filter(c => c && typeof c === 'object' && Number.isSafeInteger(c.pid) && c.pid > 0)
        .map(c => ({
          role: typeof c.role === 'string' ? c.role : 'unknown',
          pid: c.pid,
          port: Number.isInteger(c.port) ? c.port : null,
          spawnedAtMs: Number.isFinite(c.spawnedAtMs) ? c.spawnedAtMs : null,
          lifecycle: typeof c.lifecycle === 'string' ? c.lifecycle : 'UNKNOWN',
          alive: pidAlive(c.pid, typeof c.role === 'string' ? c.role : null),
          isCurrentHub: c.role === 'hub' && c.pid === process.pid
        }))
      : [];

    const supervisorAlive = record ? pidAlive(record.supervisorPid, 'supervisor') : null;
    const recordedSupervisor = components.find(c => c.role === 'supervisor') || null;
    const recordedHub = components.find(c => c.role === 'hub') || null;
    const uptimeMs = Math.max(0, Math.round(process.uptime() * 1000));
    const liveHubStartedAtMs = checkedAtMs - uptimeMs;
    const hubBaselineMs = Number.isFinite(recordedHub?.spawnedAtMs)
      ? recordedHub.spawnedAtMs
      : (recordedHub && recordedHub.pid === process.pid ? liveHubStartedAtMs : (Number.isFinite(record?.startedAtMs) ? record.startedAtMs : null));
    const supervisorBaselineMs = Number.isFinite(recordedSupervisor?.spawnedAtMs)
      ? recordedSupervisor.spawnedAtMs
      : (Number.isFinite(record?.startedAtMs) ? record.startedAtMs : null);

    const sourceFiles = [
      { label: 'hub-server.cjs', file: path.join(__dirname, 'hub-server.cjs'), scope: 'hub' },
      { label: 'control-api.cjs', file: __filename, scope: 'hub' },
      { label: 'gateway-runtime.cjs', file: path.join(__dirname, 'gateway-runtime.cjs'), scope: 'hub' },
      { label: 'unified-local-supervisor.cjs', file: path.resolve(__dirname, '..', 'scripts', 'unified-local-supervisor.cjs'), scope: 'supervisor' }
    ];
    let latestSourceMtimeMs = null;
    let staleFiles = [];
    let hubStaleFiles = [];
    let supervisorStaleFiles = [];
    let codeFreshness = 'unknown';
    if (record && Number.isFinite(supervisorBaselineMs) && Number.isFinite(hubBaselineMs)) {
      const mtimes = [];
      for (const item of sourceFiles) {
        try {
          const mtimeMs = fs.statSync(item.file).mtimeMs;
          mtimes.push(mtimeMs);
          const baselineMs = item.scope === 'hub' ? hubBaselineMs : supervisorBaselineMs;
          if (mtimeMs > baselineMs) {
            staleFiles.push(item.label);
            if (item.scope === 'hub') hubStaleFiles.push(item.label);
            else supervisorStaleFiles.push(item.label);
          }
        } catch {
          // Missing source metadata makes freshness unknown rather than falsely current.
        }
      }
      if (mtimes.length === sourceFiles.length) {
        latestSourceMtimeMs = Math.max(...mtimes);
        codeFreshness = staleFiles.length > 0 ? 'stale' : 'current';
      }
    }

    // Registry health is strictly separate from code freshness:
    // - 'stale' means the recorded supervisor is dead or the recorded Hub PID mismatches this Hub.
    // - 'degraded' means at least one recorded component is dead/DEGRADED/STOPPED.
    // - 'unknown' means liveness could not be established or Hub record is absent.
    // - 'current' means the registry accurately matches the live runtime processes.
    let registryStatus = 'missing';
    if (record) {
      const hasHubRecord = Boolean(recordedHub);
      const deadComponents = components.some(c => c.alive === false || c.lifecycle === 'DEGRADED' || c.lifecycle === 'STOPPED');
      const unknownLiveness = supervisorAlive === null || components.some(c => c.alive === null);
      if (supervisorAlive === false || (hasHubRecord && recordedHub.pid !== process.pid)) {
        registryStatus = 'stale';
      } else if (unknownLiveness || !hasHubRecord) {
        registryStatus = 'unknown';
      } else if (deadComponents) {
        registryStatus = 'degraded';
      } else {
        registryStatus = 'current';
      }
    }

    // Additive diagnostics: retain the legacy status while explaining every
    // independently observed condition. Consumers can safely ignore this field.
    const reasonCodes = [];
    if (!record) {
      reasonCodes.push('registry_record_missing');
    } else {
      if (supervisorAlive === false) reasonCodes.push('supervisor_not_alive');
      if (recordedHub && recordedHub.pid !== process.pid) reasonCodes.push('hub_pid_mismatch');
      if (!recordedHub) reasonCodes.push('hub_record_missing');
      if (codeFreshness === 'stale') reasonCodes.push('source_runtime_drift');
      if (supervisorStaleFiles.length > 0) reasonCodes.push('supervisor_source_drift');
      if (codeFreshness === 'unknown') reasonCodes.push('source_freshness_unknown');
      if (supervisorAlive === null || components.some(c => c.alive === null)) {
        reasonCodes.push('process_liveness_unknown');
      }
      if (components.some(c => c.alive === false)) reasonCodes.push('component_process_not_alive');
      if (components.some(c => c.lifecycle === 'DEGRADED')) reasonCodes.push('component_lifecycle_degraded');
      if (components.some(c => c.lifecycle === 'STOPPED')) reasonCodes.push('component_lifecycle_stopped');
    }

    return {
      ok: true,
      checkedAtMs,
      registry: {
        status: registryStatus,
        reasonCodes,
        runId: typeof record?.runId === 'string' ? record.runId : null,
        generation: Number.isInteger(record?.generation) ? record.generation : null,
        startedAtMs: Number.isFinite(record?.startedAtMs) ? record.startedAtMs : null,
        updatedAtMs: Number.isFinite(record?.updatedAtMs) ? record.updatedAtMs : null
      },
      supervisor: {
        pid: Number.isSafeInteger(record?.supervisorPid) ? record.supervisorPid : null,
        alive: supervisorAlive
      },
      hub: {
        pid: process.pid,
        startedAtMs: liveHubStartedAtMs,
        uptimeMs,
        matchesRegistry: recordedHub ? recordedHub.pid === process.pid : false
      },
      components,
      agentDispatcherAvailable: taskDispatcherAvailable(),
      codeFreshness: {
        status: codeFreshness,
        latestSourceMtimeMs,
        staleFiles,
        hubStaleFiles,
        supervisorStaleFiles,
        fullRestartRecommended: supervisorStaleFiles.length > 0
      }
    };
  }
  let rawBootstrap = typeof ownerBootstrapToken === 'string' && ownerBootstrapToken.trim().length >= 24
    ? ownerBootstrapToken.trim()
    : `mctl_${crypto.randomBytes(24).toString('hex')}`;
  let bootstrapHash = sha256Hex(rawBootstrap);

  const sessions = new Map(); // sessionIdHash -> { createdAt, expiresAt, csrfHash, revoked }
  const sseClients = new Set(); // { sidHash, ownerClientId, res, unsubscribe, heartbeat, close }
  let boundPort = port;
  let closed = false;
  const ownsFreefallController = !freefallController;
  const effectiveFreefall = freefallController || createFreefallController({ controlGrant: rank3ControlGrant });
  const effectiveControlGrant = rank3ControlGrant || effectiveFreefall;

  function closeSseClientsForSession(sidHash) {
    for (const client of [...sseClients]) {
      if (!sidHash || client.sidHash === sidHash) {
        client.close();
      }
    }
  }

  function pruneExpiredSessions() {
    const ts = now();
    for (const [h, s] of sessions) {
      if (s.revoked || ts >= s.expiresAt) {
        sessions.delete(h);
        closeSseClientsForSession(h);
      }
    }
  }

  function createOwnerSession() {
    pruneExpiredSessions();
    if (sessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey !== undefined) sessions.delete(oldestKey);
    }
    const rawSid = `msid_${crypto.randomBytes(24).toString('hex')}`;
    const rawCsrf = `mcsrf_${crypto.randomBytes(16).toString('hex')}`;
    const ts = now();
    const expiresAt = ts + sessionTtlMs;
    sessions.set(sha256Hex(rawSid), {
      createdAt: ts,
      expiresAt,
      csrfHash: sha256Hex(rawCsrf),
      revoked: false
    });
    return { rawSid, rawCsrf, expiresAt };
  }

  function authenticateSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const authHdr = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
    const rawSid = cookies[SESSION_COOKIE_NAME] || bearer;
    if (!rawSid) return { ok: false, reason: 'missing_session' };
    const sidHash = sha256Hex(rawSid);
    const entry = sessions.get(sidHash);
    if (!entry || entry.revoked) {
      pruneExpiredSessions();
      return { ok: false, reason: 'invalid_session' };
    }
    if (now() >= entry.expiresAt) {
      sessions.delete(sidHash);
      pruneExpiredSessions();
      return { ok: false, reason: 'session_expired' };
    }
    pruneExpiredSessions();
    return { ok: true, sidHash, session: entry };
  }

  function verifyCsrf(req, session) {
    const csrfHdr = typeof req.headers['x-maple-csrf'] === 'string' ? req.headers['x-maple-csrf'].trim() : '';
    if (!csrfHdr) return false;
    return timingSafeHexEqual(sha256Hex(csrfHdr), session.csrfHash);
  }

  function revokeAllSessions() {
    const count = sessions.size;
    sessions.clear();
    closeSseClientsForSession(null);
    return count;
  }

  function rotateBootstrapToken({ revokeSessions = false } = {}) {
    const nextToken = `mctl_${crypto.randomBytes(24).toString('hex')}`;
    const rotatedAt = now();
    if (typeof onBootstrapTokenRotated === 'function') {
      onBootstrapTokenRotated(nextToken);
    }
    rawBootstrap = nextToken;
    bootstrapHash = sha256Hex(rawBootstrap);
    const sessionsRevoked = revokeSessions ? revokeAllSessions() : 0;
    recordControlAudit({
      action: 'control_auth_rotate_bootstrap',
      decision: 'ALLOW',
      reason: revokeSessions ? 'bootstrap_rotated_and_sessions_revoked' : 'bootstrap_rotated',
      targetSummary: `sessionsRevoked=${sessionsRevoked}`
    });
    return { rotatedAt, sessionsRevoked };
  }

  function recordControlAudit({ action, decision, reason = null, targetSummary = null, approvalMode = 'OWNER_CONTROL_API' }) {
    try {
      auditLogger.recordAuthzDecision({
        clientId: 'owner-control-center',
        clientGeneration: 1,
        transport: 'control-api',
        sessionId: null,
        tool: action,
        capability: 'control.policy',
        riskRank: 2,
        autonomyMode: null,
        decision,
        approvalMode,
        reason,
        targetSummary
      });
    } catch {}
  }

  const handleConfigRoutes = createConfigRouteHandler({
    configStore,
    tunnelCredentialStore,
    outboundMcpManager,
    readBoundedJson,
    maxBodyBytes,
    sendJson,
    recordControlAudit
  });
  const handleOutboundMcpRoutes = createOutboundMcpRouteHandler({
    outboundMcpManager,
    pluginsHub,
    readBoundedJson,
    maxBodyBytes,
    sendJson,
    assertAllowedKeys
  });
  const handleAdapterRoutes = createAdaptersRouteHandler({
    adapterRegistry: effectiveAdapterRegistry,
    sendJson
  });
  const handleClientProvision = createClientProvisionHandler({
    tokenStore,
    readBoundedJson,
    maxBodyBytes,
    assertAllowedKeys,
    sendJson,
    recordControlAudit
  });
  const handleRoadmapRoutes = createRoadmapRouteHandler({
    sendJson,
    readJsonBody: async reqObj => {
      try {
        const value = await readBoundedJson(reqObj, maxBodyBytes);
        return { ok: true, value };
      } catch (err) {
        return { ok: false, status: err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, error: err?.message || 'invalid_json' };
      }
    },
    tokenStore,
    auditLogger,
    adapterRegistry: effectiveAdapterRegistry,
    receiptStore,
    memoryStore,
    taskEngine,
    gatewayRuntime,
    hubUrl
  });
  const ecosystemRoutes = createEcosystemRouteHandler({
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    extensionBridge,
    sendJson,
    readBoundedJson,
    maxBodyBytes: Math.max(maxBodyBytes, 256 * 1024)
  });
  const handleWorkspaceRoutes = createWorkspaceRouteHandler({
    personalWorkspaceStore,
    workflowScheduler,
    projectionStore,
    providerRouter,
    sendJson,
    readBoundedJson,
    maxBodyBytes: Math.max(maxBodyBytes, 256 * 1024)
  });
  const connectivityRoutes = createConnectivityRouteHandler({
    deviceRegistry,
    personalWorkspaceStore,
    agentOrchestrator,
    receiptStore,
    codingAgent,
    unifiedToolHub,
    sendJson,
    readBoundedJson,
    maxBodyBytes: Math.max(maxBodyBytes, 256 * 1024)
  });
  const phase6Routes = createPhase6RouteHandler({
    capabilityPackageManager,
    evolutionCapabilities,
    sendJson,
    readBoundedJson,
    maxBodyBytes: Math.max(maxBodyBytes, 512 * 1024)
  });
  const handleAiAgentRoutes = createAiAgentRouteHandler({
    unifiedToolHub,
    codingAgent,
    sendJson,
    readBoundedJson,
    maxBodyBytes: Math.max(maxBodyBytes, 512 * 1024)
  });

  function sessionCookieHeader(_req, sidValue, maxAgeSec) {
    return `${SESSION_COOKIE_NAME}=${sidValue}; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=${maxAgeSec}`;
  }

  function getActiveGrantClient(clientId) {
    if (typeof tokenStore.getActiveClient !== 'function') {
      return { ok: false, reason: 'token_store_unavailable' };
    }
    const active = tokenStore.getActiveClient(clientId);
    if (!active || !active.ok) {
      return { ok: false, reason: active?.reason || 'client_not_active' };
    }
    return { ok: true, active };
  }

  function resolveRepoEntry(repoId) {
    const inv = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : { status: 'OK', repos: [] };
    const entry = Array.isArray(inv?.repos)
      ? inv.repos.find(r => r && r.id === repoId && typeof r.path === 'string')
      : null;
    if (!entry) {
      return { ok: false, status: 404, error: 'unknown_repository' };
    }
    let canonicalPath;
    try {
      canonicalPath = canonicalizeTargetPath(entry.path, 'repository', { driveProbe });
    } catch (err) {
      return { ok: false, status: 400, error: err?.message || 'invalid_repository_path' };
    }
    const top = gitRead(canonicalPath, ['rev-parse', '--show-toplevel']);
    if (!top || !sameCanonicalPath(top, canonicalPath)) {
      return { ok: false, status: 409, error: 'repository_root_mismatch' };
    }
    const branch = gitRead(canonicalPath, ['branch', '--show-current']) || null;
    const head = gitRead(canonicalPath, ['rev-parse', 'HEAD']) || null;
    if (!head || !/^[a-f0-9]{40,64}$/i.test(head)) {
      return { ok: false, status: 409, error: 'repository_head_unavailable' };
    }
    return {
      ok: true,
      entry,
      canonicalPath,
      branch,
      head,
      protectedBranch: !branch || isProtectedBranch(branch)
    };
  }

  function grantDraftFingerprint(draft) {
    const identity = {
      clientId: draft.clientId,
      repoId: draft.repoId,
      canonicalPath: draft.canonicalPath,
      branch: draft.branch,
      head: draft.head || null,
      profile: draft.profile?.id || null,
      capabilities: [...draft.capabilities],
      lifetime: draft.lifetime,
      ttlMs: draft.ttlMs,
      grantStore: draft.grantStore ? {
        status: draft.grantStore.status,
        storeVersion: draft.grantStore.storeVersion,
        globalEpoch: draft.grantStore.globalEpoch
      } : null,
      drafts: draft.drafts.map(d => ({
        capability: d.capability,
        constraints: d.constraints ? { ...d.constraints } : null,
        policy: d.policy ? {
          decision: d.policy.decision,
          policyVersion: d.policy.policyVersion,
          allowed: d.policy.allowed,
          requiresApproval: d.policy.requiresApproval
        } : null
      }))
    };
    return crypto.createHash('sha256').update(JSON.stringify(identity), 'utf8').digest('hex');
  }
  // Shared draft builder for BOTH the grant preview endpoint and the grant creation
  // endpoint, so the UI/CLI preview always matches the grant actually issued.
  // Supports the legacy single-capability payload shape AND the new profile shape.
  function draftGrantsForBody(body) {
    const extra = assertAllowedKeys(body, ['clientId', 'repoId', 'capability', 'profile', 'capabilities', 'lifetime', 'ttlMs', 'testOp', 'script', 'cwd', 'testPath', 'expectedBranch', 'expectedHead', 'expectedCanonicalPath', 'expectedPreviewFingerprint']);
    if (extra) {
      return { ok: false, status: 400, error: `unknown_field:${extra}` };
    }
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : '';
    const legacyCapability = typeof body.capability === 'string' && body.capability.trim() ? body.capability.trim() : null;
    if (legacyCapability && (body.profile !== undefined || body.capabilities !== undefined)) {
      return { ok: false, status: 400, error: 'ambiguous_grant_request' };
    }
    const lifetime = body.lifetime === undefined ? 'temporary' : body.lifetime;
    if (!['temporary', 'persistent'].includes(lifetime)) {
      return { ok: false, status: 400, error: 'invalid_grant_lifetime' };
    }
    const ttlMs = lifetime === 'temporary'
      ? (body.ttlMs === undefined ? DEFAULT_OWNER_GRANT_TTL_MS : body.ttlMs)
      : null;
    if (lifetime === 'temporary' && (!Number.isInteger(ttlMs) || ttlMs < MIN_OWNER_GRANT_TTL_MS || ttlMs > MAX_OWNER_GRANT_TTL_MS)) {
      return { ok: false, status: 400, error: 'invalid_grant_ttl' };
    }
    if (lifetime === 'persistent' && body.ttlMs !== undefined && body.ttlMs !== null) {
      return { ok: false, status: 400, error: 'ttl_not_allowed_for_persistent_grant' };
    }
    const cl = getActiveGrantClient(clientId);
    if (!cl.ok) {
      return { ok: false, status: 404, error: cl.reason };
    }
    const repo = resolveRepoEntry(repoId);
    if (!repo.ok) {
      return { ok: false, status: repo.status, error: repo.error };
    }
    if (Object.hasOwn(body, 'expectedCanonicalPath') &&
        (typeof body.expectedCanonicalPath !== 'string' || !sameCanonicalPath(body.expectedCanonicalPath, repo.canonicalPath))) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    if (Object.hasOwn(body, 'expectedBranch') && body.expectedBranch !== repo.branch) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    if (Object.hasOwn(body, 'expectedHead') &&
        (typeof body.expectedHead !== 'string' || body.expectedHead !== repo.head)) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }

    let storeHealth;
    try {
      storeHealth = grantStore.getStoreHealth();
    } catch {
      storeHealth = { status: 'UNAVAILABLE', storeVersion: null, globalEpoch: null, grantCount: null };
    }
    const grantStorePreview = {
      status: storeHealth?.status || 'UNAVAILABLE',
      storeVersion: Number.isInteger(storeHealth?.storeVersion) ? storeHealth.storeVersion : null,
      globalEpoch: Number.isInteger(storeHealth?.globalEpoch) ? storeHealth.globalEpoch : null,
      grantCount: Number.isInteger(storeHealth?.grantCount) ? storeHealth.grantCount : null
    };
    const blockers = [];
    const warnings = [];
    if (grantStorePreview.status !== 'OK') {
      blockers.push({ code: 'grant_store_unavailable', reason: grantStorePreview.status });
    }

    let capabilities;
    let profileObj = null;
    if (legacyCapability) {
      if (!OWNER_GRANTABLE_CAPABILITIES.includes(legacyCapability)) {
        return { ok: false, status: 400, error: 'unsupported_grant_capability' };
      }
      capabilities = [legacyCapability];
    } else {
      const profileRaw = typeof body.profile === 'string' ? body.profile.trim() : '';
      const capabilitiesArg = Array.isArray(body.capabilities)
        ? body.capabilities.filter(c => typeof c === 'string')
        : [];
      const effectiveProfile = profileRaw || 'development';
      const prof = resolveProfileCapabilities(effectiveProfile, capabilitiesArg);
      if (!prof.ok) {
        return { ok: false, status: 400, error: prof.reason };
      }
      capabilities = prof.capabilities;
      profileObj = prof.profile;
      if (capabilities.length === 0) {
        // Read-only profile: no dev grant is needed. Report as an empty draft set so
        // the UI/CLI can explain that read-only access is already available.
        return {
          ok: true,
          clientId,
          repoId,
          canonicalPath: repo.canonicalPath,
          branch: repo.branch,
          head: repo.head,
          profile: profileObj,
          capabilities,
          lifetime,
          ttlMs,
          drafts: [],
          ready: blockers.length === 0,
          blockers,
          grantStore: grantStorePreview,
          warnings: ['Read-only access is already available for approved repositories; no Rank 2 grant is required.']
        };
      }
    }

    if (capabilities.length > 0 && repo.protectedBranch) {
      return { ok: false, status: 409, error: 'protected_or_detached_branch' };
    }

    const drafts = [];
    const testArgs = { testOp: body.testOp, script: body.script, cwd: body.cwd, testPath: body.testPath };
    for (const capability of capabilities) {
      let constraints = null;
      let policyTool;
      let policyArgs;
      let policyTargetPath = repo.canonicalPath;
      let folderCapability = 'write';

      if (capability === 'tests.run' && body.testOp === undefined) {
        const discovered = buildRepositoryTestConstraints({
          capability,
          canonicalPath: repo.canonicalPath,
          branch: repo.branch
        });
        if (!discovered.ok) {
          if (['test_target_discovery_truncated', 'repository_test_target_limit_exceeded'].includes(discovered.reason)) {
            warnings.push(`Test execution was not granted: ${discovered.guidance || discovered.reason}.`);
            continue;
          }
          return { ok: false, status: 400, error: discovered.reason || 'test_target_discovery_failed', guidance: discovered.guidance };
        }
        if (discovered.targets.length === 0) {
          warnings.push('No supported repository test files or package test scripts were discovered; no test execution grant was created.');
          continue;
        }

        const allowedTargets = [];
        let deniedTargets = 0;
        let asksPerAction = false;
        let usesFallback = false;
        let policyVersion = null;
        for (const target of discovered.targets) {
          const targetArgs = target.testOp === 'npm_script'
            ? { operation: 'npm_script', script: target.script, cwd: target.cwd, repo: repo.canonicalPath }
            : { operation: 'node_test', path: target.testPath, repo: repo.canonicalPath };
          let targetPolicy;
          try {
            targetPolicy = authzEngine.evaluateCentralPolicy({
              tool: 'maple_dev_check',
              args: targetArgs,
              targetPath: target.targetPath,
              capability: 'execute'
            });
          } catch {
            targetPolicy = null;
          }
          if (!targetPolicy || !['ALLOW', 'ASK', 'DENY', 'FALLBACK_EXISTING'].includes(targetPolicy.decision) ||
              targetPolicy.decision === 'DENY' || (targetPolicy.decision !== 'ASK' && targetPolicy.allowed !== true)) {
            deniedTargets++;
            continue;
          }
          allowedTargets.push(target);
          if (targetPolicy.decision === 'ASK') asksPerAction = true;
          if (targetPolicy.decision === 'FALLBACK_EXISTING') usesFallback = true;
          if (Number.isInteger(targetPolicy.policyVersion)) policyVersion = targetPolicy.policyVersion;
        }

        if (deniedTargets > 0) {
          warnings.push(`${deniedTargets} discovered test target(s) were excluded by the current folder policy.`);
        }
        if (discovered.summary.skippedTargets > 0) {
          warnings.push(`${discovered.summary.skippedTargets} test target(s) could not be safely pinned and were excluded.`);
        }
        if (allowedTargets.length === 0) {
          warnings.push('No discovered test targets passed the current folder policy; repository editing can still be granted without test execution.');
          continue;
        }

        const recipeHashes = allowedTargets.map(target => target.recipeHash).sort();
        constraints = {
          recipeManifestVersion: 1,
          recipeHashes,
          recipeManifestHash: sha256Hex(recipeHashes.join('|')),
          allowedTestOps: [...new Set(allowedTargets.map(target => target.testOp))].sort(),
          allowedNpmScripts: [...new Set(allowedTargets.filter(target => target.testOp === 'npm_script').map(target => target.script))].sort(),
          recipeCount: recipeHashes.length
        };
        const policyPreview = {
          decision: asksPerAction ? 'ASK' : usesFallback ? 'FALLBACK_EXISTING' : 'ALLOW',
          allowed: !asksPerAction,
          requiresApproval: asksPerAction,
          reason: deniedTargets > 0 ? 'some_test_targets_excluded_by_policy' : null,
          policyVersion
        };
        if (asksPerAction) warnings.push('Test execution targets covered by ASK policy still require per-action approval.');
        if (usesFallback) warnings.push('Some test execution targets use the existing central-policy fallback.');
        drafts.push({ capability, constraints, policy: policyPreview });
        continue;
      }

      if (capability === 'source.edit') {
        policyTool = 'maple_dev_replace_text';
        policyArgs = { repo: repo.canonicalPath, path: '.' };
      } else if (capability === 'git.stage') {
        policyTool = 'maple_dev_git_stage';
        policyArgs = { repo: repo.canonicalPath, paths: ['.'] };
      } else if (capability === 'git.commit') {
        policyTool = 'maple_dev_git_commit';
        policyArgs = { repo: repo.canonicalPath, paths: ['.'], message: 'preview', expectedBranch: repo.branch, expectedHead: repo.head };
      } else if (capability === 'git.push_review') {
        policyTool = 'maple_dev_git_push_review';
        policyArgs = { repo: repo.canonicalPath, expectedBranch: repo.branch, expectedHead: repo.head, reviewBranch: 'review/preview' };
      } else if (capability === 'tests.run') {
        const tc = buildTestConstraints({ capability, canonicalPath: repo.canonicalPath, branch: repo.branch, args: testArgs });
        if (!tc.ok) {
          return { ok: false, status: 400, error: tc.reason, guidance: tc.guidance };
        }
        constraints = tc.constraints;
        folderCapability = 'execute';
        policyTool = 'maple_dev_check';
        if (body.testOp === 'npm_script') {
          const cwdRel = constraints.cwd || '.';
          policyArgs = { operation: 'npm_script', script: body.script, cwd: cwdRel, repo: repo.canonicalPath };
          policyTargetPath = path.resolve(repo.canonicalPath, ...cwdRel.split(/[\\/]+/));
        } else {
          policyArgs = { operation: 'node_test', path: body.testPath, repo: repo.canonicalPath };
          policyTargetPath = path.resolve(repo.canonicalPath, ...String(body.testPath).split(/[\\/]+/));
        }
      } else {
        return { ok: false, status: 400, error: 'unsupported_grant_capability' };
      }

      let policy;
      try {
        policy = authzEngine.evaluateCentralPolicy({
          tool: policyTool,
          args: policyArgs,
          targetPath: policyTargetPath,
          capability: folderCapability
        });
      } catch {
        policy = null;
      }
      const validDecision = policy && ['ALLOW', 'ASK', 'DENY', 'FALLBACK_EXISTING'].includes(policy.decision);
      const policyPreview = validDecision ? {
        decision: policy.decision,
        allowed: policy.allowed === true,
        requiresApproval: policy.requiresApproval === true,
        reason: typeof policy.reason === 'string' ? policy.reason : null,
        policyVersion: Number.isInteger(policy.policyVersion) ? policy.policyVersion : null
      } : {
        decision: 'DENY',
        allowed: false,
        requiresApproval: false,
        reason: 'policy_evaluation_failed',
        policyVersion: null
      };

      if (policyPreview.decision === 'DENY') {
        blockers.push({ code: 'central_policy_denied', capability, reason: policyPreview.reason || 'policy_denied' });
      } else if (policyPreview.decision === 'ASK') {
        warnings.push(`${capability}: per-action approval remains required by central policy.`);
      } else if (policyPreview.decision === 'FALLBACK_EXISTING') {
        warnings.push(`${capability}: central policy is using the existing authorization fallback.`);
      }
      drafts.push({ capability, constraints, policy: policyPreview });
    }
    const result = {
      ok: true,
      clientId,
      repoId,
      canonicalPath: repo.canonicalPath,
      branch: repo.branch,
      head: repo.head,
      profile: profileObj,
      capabilities,
      lifetime,
      ttlMs,
      drafts,
      ready: blockers.length === 0,
      blockers,
      grantStore: grantStorePreview,
      warnings
    };
    result.previewFingerprint = grantDraftFingerprint(result);
    if (Object.hasOwn(body, 'expectedPreviewFingerprint') && body.expectedPreviewFingerprint !== result.previewFingerprint) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Local owner consent for consent-gated grants.
  //
  // Central policy returns ASK/requiresApproval for a capability; the draft stays
  // otherwise valid. In that state the owner must be asked through the real local
  // Windows dialog before any grant is written. Nothing here authorizes a grant on
  // its own: the caller re-derives the draft and compares fingerprints afterwards.
  // ---------------------------------------------------------------------------
  const pendingGrantConsents = new Map(); // previewFingerprint -> { startedAt }

  // Hard blockers can never be cleared by owner consent. DENY is central policy
  // authority; an unavailable store is a trusted-state failure. Both fail closed.
  const CONSENT_NEVER_REQUIRED_BLOCKERS = new Set(['central_policy_denied', 'grant_store_unavailable']);

  function hasConsentUnsatisfiableBlocker(draft) {
    return (draft.blockers || []).some(b => CONSENT_NEVER_REQUIRED_BLOCKERS.has(b.code));
  }

  function requiresOwnerConsent(draft) {
    return (draft.drafts || []).some(d => d.policy && d.policy.requiresApproval === true);
  }

  function buildConsentRequest(draft) {
    const caps = [...new Set((draft.drafts || []).map(d => d.capability))];
    return {
      rank: RISK_RANK.CONTROLLED,
      rankName: 'Develop',
      durationMs: Number.isInteger(draft.ttlMs) ? draft.ttlMs : DEFAULT_OWNER_GRANT_TTL_MS,
      // One-time local consent only: canRemember=false disables the reusable
      // "Allow all of this rank" path, and rankOnly=false keeps "Allow once" enabled.
      // A reusable Rank 2 approval must never be minted from a grant click.
      canRemember: false,
      rankOnly: false,
      actions: caps,
      clientLabel: draft.clientId,
      workspaceLabel: `Repository ${draft.canonicalPath} @ ${draft.branch || 'detached'}`,
      rankScopeNote: `This consent issues ${caps.join(', ')} for the selected repository, branch and lifetime only. ` +
        'Each grant is re-validated against central policy, the grant store epoch and the client generation before it is written.'
    };
  }

  /**
   * Resolve a local-consent result into an explicit outcome. Anything that is not an
   * unambiguous one-time approval fails closed.
   * @returns {{ok:true} | {ok:false, status:number, error:string}}
   */
  function interpretConsentResult(result) {
    const status = result && typeof result === 'object' ? result.status : null;
    if (status === 'ALLOW_ONCE') return { ok: true };
    if (status === 'ALLOW_RANK') {
      // The dialog only exposes this when canRemember=true. Refuse rather than
      // silently converting a grant click into reusable Rank 2 authorization.
      return { ok: false, status: 502, error: 'reusable_consent_refused' };
    }
    if (status === 'DENIED') return { ok: false, status: 403, error: 'owner_declined' };
    if (result && result.reason === 'dialog_timeout') return { ok: false, status: 503, error: 'owner_approval_timeout' };
    if (result && (result.reason === 'dialog_unavailable' || result.reason === 'dialog_process_failed')) {
      return { ok: false, status: 503, error: 'owner_dialog_unavailable' };
    }
    return { ok: false, status: 503, error: 'owner_approval_unavailable' };
  }

  /**
   * Run local owner consent exactly once per preview fingerprint. Concurrent callers
   * for the same request are rejected instead of racing into duplicate dialogs
   * or duplicate issuance.
   */
  async function requestOwnerConsent(draft) {
    const fingerprint = draft.previewFingerprint;
    if (pendingGrantConsents.has(fingerprint)) {
      return { ok: false, status: 409, error: 'grant_approval_in_progress' };
    }
    pendingGrantConsents.set(fingerprint, { startedAt: now() });
    try {
      let result;
      try {
        result = await approveGrantConsent(buildConsentRequest(draft));
      } catch {
        return { ok: false, status: 503, error: 'owner_approval_unavailable' };
      }
      return interpretConsentResult(result);
    } finally {
      pendingGrantConsents.delete(fingerprint);
    }
  }

  /**
   * Confirm that a consent-gated draft still describes exactly what the owner agreed
   * to. Compares the full preview fingerprint (repository, branch, capabilities,
   * constraints, policy result, grant-store epoch and TTL) before any write.
   */
  function confirmConsentStillValid(consented, refreshed) {
    if (!refreshed || refreshed.ok !== true) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    if (refreshed.previewFingerprint !== consented.previewFingerprint) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    if (refreshed.ready !== true) {
      return { ok: false, status: 409, error: 'grant_preview_not_ready', blockers: refreshed.blockers };
    }
    if (refreshed.canonicalPath !== consented.canonicalPath || refreshed.branch !== consented.branch) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    if (refreshed.grantStore.globalEpoch !== consented.grantStore.globalEpoch) {
      return { ok: false, status: 409, error: 'grant_preview_stale' };
    }
    return { ok: true };
  }

  async function handleRequest(req, res) {
    if (closed) {
      sendJson(res, 503, { error: 'control_api_shutting_down' });
      return;
    }

    if (!isValidLoopbackHost(req.headers.host, boundPort)) {
      sendJson(res, 403, { error: 'invalid_host_header' });
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`);
    } catch {
      sendJson(res, 400, { error: 'invalid_request_url' });
      return;
    }
    const p = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // Paired Manifest V3 Browser Extension bridge routes (strict extension-origin + Bearer token, never wildcard CORS)
    if (p.startsWith('/api/v1/extension-bridge/')) {
      if (await ecosystemRoutes.handleExtensionBridgeRequest(req, res, urlObj)) return;
    }

    if (!isValidLoopbackOrigin(req.headers.origin, boundPort, allowedOrigins)) {
      sendJson(res, 403, { error: 'invalid_origin_header' });
      return;
    }

    // Paired Maple Android / Mobile Companion API routes (strict Bearer mdev_... + opt-in remote policy)
    if (p.startsWith('/api/v1/mobile/')) {
      if (await connectivityRoutes.handleMobileRoute(req, res, urlObj)) return;
    }

    // Dev-preview status probe (strictly disabled in production Hub unless opt-in flag is true)
    if (p === '/api/v1/auth/preview-status' && method === 'GET') {
      sendJson(res, 200, { ok: true, devPreviewAvailable: allowDevPreviewSession === true });
      return;
    }

    if (p === '/api/v1/auth/preview-session') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (allowDevPreviewSession !== true) {
        sendJson(res, 403, { error: 'preview_session_disabled' });
        return;
      }
      const created = createOwnerSession();
      recordControlAudit({ action: 'control_auth_preview_session', decision: 'ALLOW', reason: 'dev_preview_session_created' });
      sendJson(res, 200, {
        authenticated: true,
        csrfToken: created.rawCsrf,
        sessionToken: created.rawSid,
        expiresAt: created.expiresAt
      }, {
        'Set-Cookie': sessionCookieHeader(req, created.rawSid, Math.floor(sessionTtlMs / 1000))
      });
      return;
    }

    // 1. Owner Session Establishment (Bootstrap Token -> HttpOnly Cookie + CSRF Token)
    if (p === '/api/v1/auth/session') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body;
      try {
        body = await readBoundedJson(req, maxBodyBytes);
      } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['bootstrapToken']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      const supplied = typeof body.bootstrapToken === 'string' ? body.bootstrapToken.trim() : '';
      if (!supplied || !timingSafeHexEqual(sha256Hex(supplied), bootstrapHash)) {
        recordControlAudit({ action: 'control_auth_session', decision: 'DENIED', reason: 'invalid_bootstrap_token' });
        sendJson(res, 401, { error: 'invalid_credentials' });
        return;
      }
      const created = createOwnerSession();
      recordControlAudit({ action: 'control_auth_session', decision: 'ALLOW', reason: 'owner_session_created' });
      sendJson(res, 200, {
        authenticated: true,
        csrfToken: created.rawCsrf,
        expiresAt: created.expiresAt
      }, {
        'Set-Cookie': sessionCookieHeader(req, created.rawSid, Math.floor(sessionTtlMs / 1000))
      });
      return;
    }

    // All remaining /api/v1/* endpoints require an active owner session.
    if (!p.startsWith('/api/v1/')) {
      if (staticDir && method === 'GET') {
        const rawPath = String(req.url || '/').split('?')[0];
        let decodedRaw;
        try {
          decodedRaw = decodeURIComponent(rawPath);
        } catch {
          sendJson(res, 400, { error: 'invalid_static_path' });
          return;
        }
        if (decodedRaw.includes('..') || decodedRaw.includes('\0') || decodedRaw.includes('\\')) {
          sendJson(res, 400, { error: 'invalid_static_path' });
          return;
        }
        const resolvedRoot = path.resolve(staticDir);
        const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
        if (rel.includes('..') || rel.includes('\0') || rel.includes('\\')) {
          sendJson(res, 400, { error: 'invalid_static_path' });
          return;
        }
        let target = path.resolve(resolvedRoot, rel);
        if (!target.toLowerCase().startsWith(resolvedRoot.toLowerCase() + path.sep) && target.toLowerCase() !== resolvedRoot.toLowerCase()) {
          sendJson(res, 403, { error: 'static_path_escape_blocked' });
          return;
        }
        if (!fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
          // SPA fallback to index.html for client-side routes without file extensions
          if (!path.extname(rel)) {
            target = path.join(resolvedRoot, 'index.html');
          } else {
            sendJson(res, 404, { error: 'not_found' });
            return;
          }
        }
        try {
          const st = fs.lstatSync(target);
          if (!st.isFile() || st.isSymbolicLink() || st.size > 4 * 1024 * 1024) {
            sendJson(res, 404, { error: 'not_found' });
            return;
          }
          const realRoot = fs.realpathSync.native(resolvedRoot);
          const realTarget = fs.realpathSync.native(target);
          if (!realTarget.toLowerCase().startsWith(realRoot.toLowerCase() + path.sep) && realTarget.toLowerCase() !== realRoot.toLowerCase()) {
            sendJson(res, 403, { error: 'static_symlink_escape_blocked' });
            return;
          }
          const buf = fs.readFileSync(realTarget);
          const ext = path.extname(target).toLowerCase();
          res.writeHead(200, {
            'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
            'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
            'Content-Length': buf.length
          });
          res.end(buf);
          return;
        } catch {
          sendJson(res, 404, { error: 'not_found' });
          return;
        }
      }
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const auth = authenticateSession(req);
    if (!auth.ok) {
      sendJson(res, 401, { error: 'unauthorized', reason: auth.reason });
      return;
    }

    // Require CSRF token on ALL state-changing requests (POST, PUT, PATCH, DELETE).
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !verifyCsrf(req, auth.session)) {
      recordControlAudit({ action: `${method} ${p}`, decision: 'DENIED', reason: 'csrf_token_mismatch' });
      sendJson(res, 403, { error: 'invalid_csrf_token' });
      return;
    }

    // Read-only runtime overview. This reports liveness and source freshness; it never controls processes.
    if (p === '/api/v1/runtime') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      sendJson(res, 200, buildRuntimeStatus());
      return;
    }

    // Pending Remote OAuth account-linking requests (owner-only loopback approval surface)
    if (p === '/api/v1/oauth/pending') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      const pending = oauthGateway && typeof oauthGateway.listPendingConsents === 'function'
        ? oauthGateway.listPendingConsents()
        : [];
      sendJson(res, 200, { ok: true, pending });
      return;
    }
    const oauthDecideMatch = p.match(/^\/api\/v1\/oauth\/pending\/([a-zA-Z0-9_-]{3,40})\/decide$/);
    if (oauthDecideMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!oauthGateway || typeof oauthGateway.decidePendingConsent !== 'function') {
        sendJson(res, 404, { error: 'oauth_gateway_unavailable' });
        return;
      }
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const result = oauthGateway.decidePendingConsent({
        id: oauthDecideMatch[1],
        decision: body?.decision,
        mapleClientId: body?.mapleClientId
      });
      if (!result.ok) {
        sendJson(res, result.reason === 'pending_consent_not_found' ? 404 : 400, { ok: false, error: result.reason });
        return;
      }
      sendJson(res, 200, result);
      return;
    }
    // Hot-rotate owner bootstrap token (never returns plaintext token in HTTP response)
    if (p === '/api/v1/auth/rotate-bootstrap') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['revokeSessions']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      try {
        const rotated = rotateBootstrapToken({ revokeSessions: body.revokeSessions === true });
        sendJson(res, 200, { ok: true, ...rotated });
      } catch (err) {
        sendJson(res, 500, { error: scrubSecrets(err?.message || 'bootstrap_rotation_failed') });
      }
      return;
    }
    // Logout
    if (p === '/api/v1/auth/logout' && method === 'POST') {
      sessions.delete(auth.sidHash);
      closeSseClientsForSession(auth.sidHash);
      recordControlAudit({ action: 'control_auth_logout', decision: 'ALLOW', reason: 'owner_session_revoked' });
      sendJson(res, 200, { authenticated: false }, {
        'Set-Cookie': sessionCookieHeader(req, '', 0)
      });
      return;
    }

    if (await handleConfigRoutes(req, res, p, method)) return;
    if (await handleOutboundMcpRoutes(req, res, p, method)) return;
    if (await handleAdapterRoutes(req, res, p, method)) return;
    if (await handleRoadmapRoutes(req, res, { method, p, urlObj })) return;
    if (await ecosystemRoutes.handleOwnerRoute(req, res, urlObj)) return;
    if (await handleWorkspaceRoutes(req, res, urlObj)) return;
    if (await connectivityRoutes.handleOwnerRoute(req, res, urlObj)) return;
    if (await phase6Routes.handleOwnerRoute(req, res, urlObj)) return;
    if (await handleAiAgentRoutes(req, res, urlObj)) return;

    // 2. Effective Permission Dry-Run Evaluator (/api/v1/security/effective)
    if (p === '/api/v1/security/effective') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['tool', 'path', 'capability', 'command', 'app', 'domain', 'args']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      const evaluated = authzEngine.evaluateCentralPolicy({
        tool: typeof body.tool === 'string' ? body.tool : '',
        args: isPlainObject(body.args) ? body.args : {},
        targetPath: typeof body.path === 'string' ? body.path : null,
        capability: typeof body.capability === 'string' ? body.capability : null,
        command: typeof body.command === 'string' ? body.command : null,
        app: typeof body.app === 'string' ? body.app : null,
        domain: typeof body.domain === 'string' ? body.domain : null
      });
      sendJson(res, 200, { ok: true, effective: evaluated });
      return;
    }

    // 3. Folder Permissions (/api/v1/security/folders & /api/v1/security/folders/:id)
    if (p === '/api/v1/security/folders') {
      if (method === 'GET') {
        const snap = policyStore.getSnapshot();
        if (!snap.ok) { sendJson(res, 500, { error: snap.reason }); return; }
        sendJson(res, 200, {
          ok: true,
          policyVersion: snap.store.policyVersion,
          strictFolderDefaultDeny: snap.store.strictFolderDefaultDeny,
          capabilities: FOLDER_CAPABILITIES,
          folders: snap.store.folderRules.filter(r => r.revokedAt === null)
        });
        return;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['path', 'capabilities', 'inherit', 'expiresAt', 'note', 'confirmRelaxation']);
        if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
        if (hasSensitiveFolderRelaxation(body.capabilities) && body.confirmRelaxation !== true) {
          sendJson(res, 409, { error: 'confirmation_required', reason: 'sensitive_folder_capability_requires_confirmRelaxation' });
          return;
        }
        try {
          const saved = policyStore.addFolderRule({
            folderPath: body.path,
            capabilities: body.capabilities,
            inherit: body.inherit !== undefined ? body.inherit : true,
            expiresAt: body.expiresAt !== undefined ? body.expiresAt : null,
            note: body.note !== undefined ? body.note : null
          });
          recordControlAudit({ action: 'folder_rule_upsert', decision: 'ALLOW', reason: `policyVersion:${saved.policyVersion}` });
          sendJson(res, 201, saved);
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_folder_rule' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return;
    }

    const folderIdMatch = p.match(/^\/api\/v1\/security\/folders\/([a-zA-Z0-9_-]{4,64})$/);
    if (folderIdMatch) {
      const ruleId = folderIdMatch[1];
      if (method === 'DELETE') {
        const rev = policyStore.revokeFolderRule(ruleId);
        if (!rev.ok) { sendJson(res, 404, { error: rev.reason }); return; }
        recordControlAudit({ action: 'folder_rule_revoke', decision: 'REVOKED', reason: ruleId });
        sendJson(res, 200, rev);
        return;
      }
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['capabilities', 'inherit', 'expiresAt', 'note', 'confirmRelaxation']);
        if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
        const snap = policyStore.getSnapshot();
        if (!snap.ok) { sendJson(res, 500, { error: snap.reason }); return; }
        const existing = snap.store.folderRules.find(r => r.id === ruleId && r.revokedAt === null);
        if (!existing) { sendJson(res, 404, { error: 'folder_rule_not_found' }); return; }
        const nextCaps = body.capabilities !== undefined ? body.capabilities : existing.capabilities;
        if (hasSensitiveFolderRelaxation(nextCaps) && body.confirmRelaxation !== true) {
          sendJson(res, 409, { error: 'confirmation_required', reason: 'sensitive_folder_capability_requires_confirmRelaxation' });
          return;
        }
        try {
          const saved = policyStore.addFolderRule({
            folderPath: existing.path,
            capabilities: nextCaps,
            inherit: body.inherit !== undefined ? body.inherit : existing.inherit,
            expiresAt: body.expiresAt !== undefined ? body.expiresAt : existing.expiresAt,
            note: body.note !== undefined ? body.note : existing.note
          });
          recordControlAudit({ action: 'folder_rule_patch', decision: 'ALLOW', reason: `policyVersion:${saved.policyVersion}` });
          sendJson(res, 200, saved);
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_folder_rule' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'PATCH, DELETE' });
      return;
    }

    // 4. Blocked Resources (/api/v1/security/blocks & /api/v1/security/blocks/:id)
    if (p === '/api/v1/security/blocks') {
      if (method === 'GET') {
        const snap = policyStore.getSnapshot();
        if (!snap.ok) { sendJson(res, 500, { error: snap.reason }); return; }
        sendJson(res, 200, {
          ok: true,
          policyVersion: snap.store.policyVersion,
          kinds: BLOCK_KINDS,
          blocks: snap.store.blockedResources.filter(b => b.revokedAt === null)
        });
        return;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['kind', 'pattern', 'reason', 'expiresAt']);
        if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
        try {
          const saved = policyStore.addBlockedResource({
            kind: body.kind,
            pattern: body.pattern,
            reason: body.reason !== undefined ? body.reason : null,
            expiresAt: body.expiresAt !== undefined ? body.expiresAt : null
          });
          recordControlAudit({ action: 'blocked_resource_add', decision: 'ALLOW', reason: `${body.kind}:${saved.block.id}` });
          sendJson(res, 201, saved);
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_blocked_resource' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return;
    }

    const blockIdMatch = p.match(/^\/api\/v1\/security\/blocks\/([a-zA-Z0-9_-]{4,64})$/);
    if (blockIdMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['confirmRelaxation']);
      if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
      const confirmed = body.confirmRelaxation === true || urlObj.searchParams.get('confirm') === 'true';
      if (!confirmed) {
        sendJson(res, 409, { error: 'confirmation_required', reason: 'removing_block_requires_confirmation' });
        return;
      }
      const removed = policyStore.removeBlockedResource(blockIdMatch[1]);
      if (!removed.ok) { sendJson(res, 404, { error: removed.reason }); return; }
      recordControlAudit({ action: 'blocked_resource_remove', decision: 'ALLOW', reason: blockIdMatch[1] });
      sendJson(res, 200, removed);
      return;
    }

    // 5. Feature Permissions (/api/v1/security/features & /api/v1/security/features/:feature)
    if (p === '/api/v1/security/features') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      const snap = policyStore.getSnapshot();
      if (!snap.ok) { sendJson(res, 500, { error: snap.reason }); return; }
      sendJson(res, 200, {
        ok: true,
        policyVersion: snap.store.policyVersion,
        validStates: FEATURE_STATES,
        features: snap.store.features
      });
      return;
    }

    const featureMatch = p.match(/^\/api\/v1\/security\/features\/([a-z_]{2,32})$/);
    if (featureMatch) {
      if (method !== 'PATCH') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'PATCH' });
        return;
      }
      const featureName = featureMatch[1];
      if (!FEATURE_NAMES.includes(featureName)) {
        sendJson(res, 404, { error: 'unknown_feature' });
        return;
      }
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['state']);
      if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
      try {
        const updated = policyStore.setFeatureState(featureName, body.state);
        recordControlAudit({ action: 'feature_state_update', decision: 'ALLOW', reason: `${featureName}=${body.state}` });
        sendJson(res, 200, updated);
      } catch (err) {
        sendJson(res, 400, { error: err?.message || 'invalid_feature_state' });
      }
      return;
    }

    // 6. Autonomy & Default-Deny Settings (/api/v1/security/autonomy)
    if (p === '/api/v1/security/autonomy') {
      if (method === 'GET') {
        const snap = policyStore.getSnapshot();
        if (!snap.ok) { sendJson(res, 500, { error: snap.reason }); return; }
        sendJson(res, 200, {
          ok: true,
          policyVersion: snap.store.policyVersion,
          validProfiles: AUTONOMY_PROFILES,
          autonomy: snap.store.autonomy,
          strictFolderDefaultDeny: snap.store.strictFolderDefaultDeny
        });
        return;
      }
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['globalDefault', 'projectPath', 'projectProfile', 'strictFolderDefaultDeny', 'confirmRelaxation']);
        if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
        const relaxingAutonomy = body.globalDefault === 'maximum' || body.projectProfile === 'maximum';
        const relaxingDefaultDeny = body.strictFolderDefaultDeny === false;
        if ((relaxingAutonomy || relaxingDefaultDeny) && body.confirmRelaxation !== true) {
          sendJson(res, 409, { error: 'confirmation_required', reason: 'policy_relaxation_requires_confirmRelaxation' });
          return;
        }
        try {
          let latestVersion = null;
          if (body.strictFolderDefaultDeny !== undefined) {
            const r = policyStore.setStrictFolderDefaultDeny(body.strictFolderDefaultDeny);
            latestVersion = r.policyVersion;
          }
          if (body.globalDefault !== undefined || body.projectPath !== undefined) {
            const r = policyStore.setAutonomyProfile({
              globalDefault: body.globalDefault,
              projectPath: body.projectPath !== undefined ? body.projectPath : null,
              projectProfile: body.projectProfile
            });
            latestVersion = r.policyVersion;
          }
          const snap = policyStore.getSnapshot();
          recordControlAudit({ action: 'autonomy_update', decision: 'ALLOW', reason: `policyVersion:${latestVersion ?? snap.store?.policyVersion}` });
          sendJson(res, 200, {
            ok: true,
            policyVersion: snap.store.policyVersion,
            autonomy: snap.store.autonomy,
            strictFolderDefaultDeny: snap.store.strictFolderDefaultDeny
          });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_autonomy_update' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
      return;
    }

    // 6a. Safe repository folder browser (identity discovery only; never grants access).
    if (p === '/api/v1/security/repo-folders') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (typeof browseDiscoveredRepoFolders !== 'function') {
        sendJson(res, 503, { error: 'repository_folder_browser_unavailable' });
        return;
      }
      const requestedPath = urlObj.searchParams.get('path');
      let result;
      try { result = browseDiscoveredRepoFolders(requestedPath); } catch {
        sendJson(res, 400, { error: 'repository_folder_browse_failed' });
        return;
      }
      if (result?.status !== 'OK') {
        sendJson(res, 400, { error: result?.reason || 'repository_folder_browse_failed' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        currentPath: result.currentPath || null,
        parentPath: result.parentPath || null,
        roots: Array.isArray(result.roots) ? result.roots : [],
        entries: Array.isArray(result.entries) ? result.entries : [],
        truncated: result.truncated === true,
        executionAuthorized: false
      });
      return;
    }

    // Native Windows folder picker. Owner-authenticated + CSRF protected; selection never grants permissions.
    if (p === '/api/v1/security/repo-folder-picker') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (typeof pickRepositoryFolder !== 'function' || typeof selectDiscoveredRepo !== 'function') {
        sendJson(res, 503, { error: 'native_repository_folder_picker_unavailable' });
        return;
      }
      let picked;
      try { picked = await pickRepositoryFolder(); } catch (err) {
        const code = typeof err?.code === 'string' ? err.code : 'PICKER_FAILED';
        recordControlAudit({ action: 'repository_folder_picker', decision: 'DENIED', reason: code.toLowerCase() });
        sendJson(res, code === 'PLATFORM_UNSUPPORTED' ? 501 : 500, { error: 'native_folder_picker_failed', reason: code });
        return;
      }
      if (picked?.status === 'CANCELLED') {
        sendJson(res, 200, { ok: true, cancelled: true, executionAuthorized: false });
        return;
      }
      if (picked?.status !== 'SELECTED' || typeof picked.path !== 'string' || !path.isAbsolute(picked.path)) {
        sendJson(res, 500, { error: 'native_folder_picker_invalid_result' });
        return;
      }
      let selected;
      try { selected = await selectDiscoveredRepo(picked.path); } catch {
        sendJson(res, 400, { error: 'repository_identity_unverified' });
        return;
      }
      if (selected?.status !== 'OK' || !selected.project) {
        sendJson(res, 400, { error: selected?.reason || 'repository_identity_unverified' });
        return;
      }
      recordControlAudit({
        action: 'repository_identity_resolved',
        decision: 'ALLOW',
        reason: 'owner_selected_repository_with_native_picker',
        targetSummary: `${selected.project.path}@${selected.project.branch || 'unknown'}`
      });
      sendJson(res, 200, {
        ok: true,
        cancelled: false,
        repo: selected.project,
        executionAuthorized: false,
        persistence: selected.persistence || 'CONFIGURED'
      });
      return;
    }

    // 6b. Trusted Discovered Repositories (/api/v1/security/repos)
    if (p === '/api/v1/security/repos') {
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['path']);
        if (extra) {
          sendJson(res, 400, { error: `unknown_field:${extra}` });
          return;
        }
        const requestedPath = typeof body.path === 'string' ? body.path.trim() : '';
        if (!requestedPath || requestedPath.length > 500) {
          sendJson(res, 400, { error: 'valid_absolute_repository_path_required' });
          return;
        }
        if (typeof selectDiscoveredRepo !== 'function') {
          sendJson(res, 503, { error: 'repository_selection_unavailable' });
          return;
        }
        let selected;
        try { selected = await selectDiscoveredRepo(requestedPath); } catch {
          sendJson(res, 400, { error: 'repository_identity_unverified' });
          return;
        }
        if (selected?.status !== 'OK' || !selected.project) {
          sendJson(res, 400, { error: selected?.reason || 'repository_identity_unverified' });
          return;
        }
        recordControlAudit({
          action: 'repository_identity_resolved',
          decision: 'ALLOW',
          reason: 'owner_selected_repository',
          targetSummary: `${selected.project.path}@${selected.project.branch || 'unknown'}`
        });
        sendJson(res, 200, {
          ok: true,
          repo: selected.project,
          executionAuthorized: false,
          persistence: selected.persistence || 'CONFIGURED'
        });
        return;
      }
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }
      const searchQuery = urlObj.searchParams.get('search');
      if (searchQuery !== null) {
        if (typeof findDiscoveredRepos !== 'function') {
          sendJson(res, 503, { error: 'repository_search_unavailable' });
          return;
        }
        let found;
        try { found = await findDiscoveredRepos(searchQuery); } catch {
          sendJson(res, 400, { error: 'repository_search_failed' });
          return;
        }
        if (found?.status !== 'OK') {
          sendJson(res, 400, { error: found?.reason || 'repository_search_failed' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          httpDevWritesEnabled: Boolean(httpDevWritesEnabled),
          query: found.query,
          matches: Array.isArray(found.matches) ? found.matches : [],
          truncated: found.truncated === true,
          cancelled: found.cancelled === true,
          visitedDirectories: Number.isInteger(found.visitedDirectories) ? found.visitedDirectories : 0,
          elapsedMs: Number.isFinite(found.elapsedMs) ? found.elapsedMs : null,
          executionAuthorized: false
        });
        return;
      }
      const inv = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : { status: 'OK', repos: [] };
      const rawRepos = Array.isArray(inv?.repos) ? inv.repos : [];
      const requestedId = urlObj.searchParams.get('repoId');
      if (requestedId) {
        const entry = rawRepos.find(r => r && r.id === requestedId && typeof r.path === 'string');
        if (!entry) {
          sendJson(res, 404, { error: 'unknown_repository' });
          return;
        }
        let canonicalPath = null;
        let branch = null;
        let head = null;
        let protectedBranch = false;
        let availableScripts = [];
        let packageScripts = [];
        let nodeTests = [];
        let discoveryComplete = false;
        try {
          canonicalPath = canonicalizeTargetPath(entry.path, 'repository', { driveProbe });
          const top = gitRead(canonicalPath, ['rev-parse', '--show-toplevel']);
          if (top && sameCanonicalPath(top, canonicalPath)) {
            branch = gitRead(canonicalPath, ['branch', '--show-current']) || null;
            head = gitRead(canonicalPath, ['rev-parse', 'HEAD']) || null;
            protectedBranch = !branch || isProtectedBranch(branch);
          }
          const pkgPath = path.join(canonicalPath, 'package.json');
          if (fs.existsSync(pkgPath) && !fs.lstatSync(pkgPath).isSymbolicLink()) {
            const parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            if (isPlainObject(parsedPkg?.scripts)) {
              availableScripts = ALLOWED_BOUNDED_NPM_SCRIPTS.filter(s => typeof parsedPkg.scripts[s] === 'string' && parsedPkg.scripts[s].trim().length > 0);
            }
          }
          const discovery = discoverTestTargets(canonicalPath);
          if (discovery.ok) {
            packageScripts = discovery.packageScripts;
            nodeTests = discovery.nodeTests;
            // Report incompleteness explicitly: an incomplete walk must never be
            // presented to the owner as an authoritative "zero targets" result.
            discoveryComplete = discovery.truncated !== true;
          } else {
            discoveryComplete = false;
          }
        } catch {
          discoveryComplete = false;
        }
        sendJson(res, 200, {
          ok: true,
          httpDevWritesEnabled: Boolean(httpDevWritesEnabled),
          repo: {
            id: entry.id,
            path: canonicalPath || entry.path,
            status: entry.status || 'UNKNOWN',
            branch,
            head,
            protectedBranch,
            availableScripts,
            packageScripts,
            nodeTests,
            discoveryComplete
          }
        });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        httpDevWritesEnabled: Boolean(httpDevWritesEnabled),
        repos: rawRepos
          .filter(r => r && typeof r.id === 'string' && typeof r.path === 'string')
          .map(r => ({
            id: r.id,
            path: r.path,
            status: r.status || 'UNKNOWN'
          }))
      });
      return;
    }

    // 6c. Authorization Profiles (read-only; shared by the Control Center UI and CLI)
    if (p === '/api/v1/security/profiles') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      const profiles = Object.values(PROFILE_DEFINITIONS).map(pf => ({
        id: pf.id,
        name: pf.name,
        description: pf.description,
        custom: pf.custom,
        grantCapabilities: [...pf.grantCapabilities],
        optionalCapabilities: [...(pf.optionalCapabilities || [])]
      }));
      const capabilities = {};
      for (const [key, meta] of Object.entries(CAPABILITY_METADATA)) {
        capabilities[key] = {
          label: meta.label,
          description: meta.description,
          excludedDescription: meta.excludedDescription
        };
      }
      sendJson(res, 200, { ok: true, profiles, capabilities });
      return;
    }

    // 7. Grants & Global Revocation (/api/v1/security/grants, /:grantId, /revoke-all)
    if (p === '/api/v1/security/grants') {
      if (method === 'GET') {
        const clientFilter = urlObj.searchParams.get('clientId') || null;
        const listed = grantStore.listGrants({ clientId: clientFilter });
        if (!listed.ok) { sendJson(res, 500, { error: listed.reason }); return; }
        sendJson(res, 200, {
          ok: true,
          httpDevWritesEnabled: Boolean(httpDevWritesEnabled),
          storeVersion: listed.storeVersion,
          globalEpoch: listed.globalEpoch,
          grants: listed.grants.map(g => {
            let status = 'ACTIVE';
            if (g.revokedAt) {
              status = 'REVOKED';
            } else if (g.globalEpoch !== listed.globalEpoch) {
              status = 'STALE_EPOCH';
            } else {
              const client = g.clientId === 'local-stdio'
                ? { ok: true, generation: 1 }
                : tokenStore.getActiveClient(g.clientId);
              if (!client?.ok) {
                status = 'CLIENT_REVOKED';
              } else if (client.generation !== g.clientGeneration) {
                status = 'STALE_CLIENT';
              } else if (g.expiresAt !== null) {
                const expiry = Date.parse(g.expiresAt);
                status = !Number.isFinite(expiry) ? 'INVALID_EXPIRY' : (now() >= expiry ? 'EXPIRED' : 'ACTIVE');
              }
            }
            return { ...safeGrantView(g), status };
          })
        });
        return;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const initialDraft = draftGrantsForBody(body);
        let draft = initialDraft;
        if (!draft.ok) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: draft.error || 'grant_creation_failed' });
          const payload = { error: draft.error };
          if (draft.guidance) payload.guidance = draft.guidance;
          sendJson(res, draft.status, payload);
          return;
        }
        if (draft.drafts.length === 0) {
          // Read-only profile: no development grant is required.
          recordControlAudit({ action: 'control_grant_create', decision: 'ALLOW', reason: 'read_only_profile_no_grant_required' });
          sendJson(res, 200, { ok: true, grants: [], refreshed: false, warnings: draft.warnings });
          return;
        }
        if (!draft.ready) {
          // Hard blocker (central DENY, unavailable store, stale target). Owner consent
          // must never be requested here: it cannot clear policy authority or a
          // trusted-state failure, so the request fails closed immediately.
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'grant_preview_not_ready' });
          sendJson(res, 409, { error: 'grant_preview_not_ready', blockers: draft.blockers });
          return;
        }

        // ASK / requiresApproval findings need explicit local Windows owner consent
        // before any grant is written. FALLBACK_EXISTING keeps its existing behavior.
        let consentGranted = false;
        if (requiresOwnerConsent(draft)) {
          if (hasConsentUnsatisfiableBlocker(draft)) {
            recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'grant_requires_policy_authority' });
            sendJson(res, 409, { error: 'grant_preview_not_ready', blockers: draft.blockers });
            return;
          }
          const consent = await requestOwnerConsent(draft);
          if (!consent.ok) {
            recordControlAudit({
              action: 'control_grant_consent',
              decision: 'DENIED',
              reason: consent.error,
              targetSummary: `${draft.clientId}:${draft.repoId}@${draft.branch}`
            });
            const payload = { error: consent.error };
            if (consent.blockers) payload.blockers = consent.blockers;
            sendJson(res, consent.status, payload);
            return;
          }
          consentGranted = true;
          // Re-derive from live state: never trust the draft the consent was based on.
          const refreshed = draftGrantsForBody(body);
          const stillValid = confirmConsentStillValid(draft, refreshed);
          if (!stillValid.ok) {
            recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: stillValid.error });
            const payload = { error: stillValid.error };
            if (stillValid.blockers) payload.blockers = stillValid.blockers;
            sendJson(res, stillValid.status, payload);
            return;
          }
          draft = refreshed;
        }

        const health = typeof grantStore.getStoreHealth === 'function' ? grantStore.getStoreHealth() : { status: 'OK', globalEpoch: null };
        if (health.status !== 'OK') {
          sendJson(res, 503, { error: health.reason || 'grant_store_unavailable' });
          return;
        }
        const cl = getActiveGrantClient(draft.clientId);
        if (!cl.ok) {
          sendJson(res, 404, { error: cl.reason });
          return;
        }
        if (consentGranted && (health.globalEpoch !== draft.grantStore.globalEpoch)) {
          // The grant store epoch moved after consent; the approved scope is no longer
          // guaranteed to be the scope that would be written.
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'grant_preview_stale' });
          sendJson(res, 409, { error: 'grant_preview_stale' });
          return;
        }
        const auditApprovalMode = consentGranted ? 'LOCAL_OWNER_CONSENT' : 'OWNER_CONTROL_API';
        try {
          const batch = grantStore.addGrants(draft.drafts.map(d => ({
            clientId: cl.active.clientId,
            clientGeneration: cl.active.generation,
            rank: RISK_RANK.CONTROLLED,
            capability: d.capability,
            target: { kind: 'repository', canonicalPath: draft.canonicalPath, branch: draft.branch },
            constraints: d.constraints,
            lifetime: draft.lifetime,
            ttlMs: draft.ttlMs,
            createdBy: 'owner_control_api',
            expectedGlobalEpoch: health.globalEpoch,
            expectedClientGeneration: cl.active.generation,
            tokenStore,
            dedupe: true
          })));
          const created = batch.map(result => safeGrantView(result.grant));
          const anyRefreshed = batch.some(result => result.refreshed === true);
          for (let i = 0; i < batch.length; i++) {
            const result = batch[i];
            const d = draft.drafts[i];
            recordControlAudit({
              action: 'control_grant_create',
              decision: 'ALLOW',
              reason: result.refreshed ? 'owner_control_api_grant_refreshed' : 'owner_control_api_grant_created',
              targetSummary: `${cl.active.clientId}:${d.capability}:${draft.repoId}@${draft.branch}`,
              approvalMode: auditApprovalMode
            });
          }
          sendJson(res, 201, {
            ok: true,
            grants: created,
            ...(created.length === 1 ? { grant: created[0] } : {}),
            refreshed: anyRefreshed,
            storeVersion: batch[0]?.storeVersion ?? health.storeVersion ?? null,
            globalEpoch: health.globalEpoch,
            previewFingerprint: draft.previewFingerprint || grantDraftFingerprint(draft),
            approvals: {
              localOwnerConsent: consentGranted,
              mode: auditApprovalMode
            },
            warnings: draft.warnings
          });
        } catch (err) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: err?.message || 'grant_creation_failed' });
          sendJson(res, 400, { error: err?.message || 'grant_creation_failed' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return;
    }

    if (p === '/api/v1/security/grants/preview') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const draft = draftGrantsForBody(body);
      if (!draft.ok) {
        const payload = { error: draft.error };
        if (draft.guidance) payload.guidance = draft.guidance;
        sendJson(res, draft.status, payload);
        return;
      }
      sendJson(res, 200, {
        ok: true,
        clientId: draft.clientId,
        repoId: draft.repoId,
        canonicalPath: draft.canonicalPath,
        branch: draft.branch,
        head: draft.head,
        profile: draft.profile ? { id: draft.profile.id, name: draft.profile.name } : null,
        capabilities: draft.capabilities,
        lifetime: draft.lifetime,
        ttlMs: draft.ttlMs,
        drafts: draft.drafts.map(d => ({
          capability: d.capability,
          constraints: d.constraints ? {
            allowedTestOps: d.constraints.allowedTestOps || null,
            allowedNpmScripts: d.constraints.allowedNpmScripts || null,
            cwd: d.constraints.cwd || null,
            testPath: d.constraints.testPath || null,
            recipePinned: Boolean(d.constraints.recipeHash || d.constraints.recipeManifestHash),
            recipeCount: Number.isInteger(d.constraints.recipeCount) ? d.constraints.recipeCount : (Array.isArray(d.constraints.recipeHashes) ? d.constraints.recipeHashes.length : null)
          } : null,
          policy: d.policy
        })),
        ready: draft.ready,
        blockers: draft.blockers,
        grantStore: draft.grantStore,
        previewFingerprint: draft.previewFingerprint || grantDraftFingerprint(draft),
        warnings: draft.warnings
      });
      return;
    }

    if (p === '/api/v1/security/grants/revoke-all') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      const rev = grantStore.revokeAllGlobal({ ownerAuthorized: true, reason: 'owner_control_api_global_revoke' });
      if (oauthStore && typeof oauthStore.revokeAll === 'function') {
        try { oauthStore.revokeAll(); } catch {}
      }
      auditLogger.recordRevocationEvent({
        clientId: 'owner',
        transport: 'control-api',
        decision: rev.status,
        reason: 'owner_control_api_global_revoke'
      });
      sendJson(res, 200, { ok: rev.status === 'REVOKED', ...rev });
      return;
    }

    // 7b. Workspace grants — broker-confirmed reusable Rank 2 grants (owner session
    // + CSRF enforced above). These are the actual runtime authorization records;
    // the capability-store grants are an audit/visibility record only.
    if (p === '/api/v1/security/workspace-grants') {
      if (!workspaceGrantDispatcher || typeof workspaceGrantDispatcher.listGrants !== 'function') {
        sendJson(res, 503, { error: 'workspace_grant_dispatcher_unavailable' });
        return;
      }
      if (method === 'GET') {
        let list;
        try {
          list = workspaceGrantDispatcher.listGrants();
        } catch {
          sendJson(res, 500, { error: 'workspace_grant_list_failed' });
          return;
        }
        const grants = (Array.isArray(list) ? list : []).map(g => ({
          principal: String(g.principal).slice(0, 8) + '…',
          principalHash: g.principal,
          clientId: g.clientId ?? null,
          repository: g.repository ?? null,
          rank: g.rank,
          actions: Array.isArray(g.actions) ? g.actions : [],
          expiresInMs: Math.floor(g.expiresInMs),
          // Backward-compatible monotonic process-time value; use createdAt for wall-clock display.
          createdAtMs: Math.floor(g.createdAt),
          createdAt: new Date(Date.now() - (performance.now() - g.createdAt)).toISOString(),
          status: Math.floor(g.expiresInMs) > 0 ? 'ACTIVE' : 'EXPIRED'
        }));
        let state;
        try {
          const observed = typeof workspaceGrantDispatcher.status === 'function'
            ? workspaceGrantDispatcher.status()
            : {};
          state = {
            active: grants.length > 0,
            grantCount: grants.length,
            rank: grants.reduce((highest, grant) => Math.max(highest, Number(grant.rank) || 0), 0) || null,
            expiresInMs: Math.max(0, ...grants.map(grant => grant.expiresInMs)),
            eligibleActions: new Set(grants.flatMap(grant => grant.actions)).size,
            lastGrantChange: observed.lastGrantChange ?? null,
            persistence: 'PROCESS_ONLY',
            authorizationScope: observed.authorizationScope ?? null
          };
        } catch {
          sendJson(res, 500, { error: 'workspace_grant_status_failed' });
          return;
        }
        sendJson(res, 200, { ok: true, grants, state });
        return;
      }
      if (method === 'POST' || method === 'DELETE') {
        let body = {};
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const allowedKeys = method === 'POST'
          ? ['clientId', 'repoId', 'repoIds', 'folderPrefix', 'rank']
          : ['clientId', 'repoId', 'repoIds', 'revokeAll'];
        const extra = assertAllowedKeys(body, allowedKeys);
        if (extra) {
          sendJson(res, 400, { error: `unknown_field:${extra}` });
          return;
        }
        const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
        const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : '';
        const principal = principalForClient(clientId);
        if (method === 'DELETE') {
          const matchingPrincipals = principal
            ? new Set([principal])
            : new Set(
                workspaceGrantDispatcher.listGrants()
                  .filter(g => g && g.clientId === clientId && typeof g.principal === 'string')
                  .map(g => g.principal)
              );
          if (matchingPrincipals.size === 0 && !principal) {
            sendJson(res, 200, { ok: true, status: 'REVOKED', removedCount: 0, hadGrant: false });
            return;
          }
          if (body.revokeAll === true) {
            const active = workspaceGrantDispatcher.listGrants()
              .filter(g => g && matchingPrincipals.has(g.principal) && typeof g.repository === 'string');
            let removedCount = 0;
            for (const g of active) {
              const rev = workspaceGrantDispatcher.revokeRepository(g.principal, g.repository);
              if (rev.hadGrant) removedCount += 1;
            }
            auditLogger.recordRevocationEvent({
              clientId,
              transport: 'control-api',
              decision: 'REVOKED',
              reason: 'owner_control_api_revoke_all_workspace_grants'
            });
            sendJson(res, 200, { ok: true, status: 'REVOKED', removedCount, hadGrant: removedCount > 0 });
            return;
          }
          if (Array.isArray(body.repoIds)) {
            const ids = [...new Set(body.repoIds.map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))].slice(0, 50);
            if (ids.length === 0) {
              sendJson(res, 400, { error: 'valid_repository_id_required' });
              return;
            }
            let removedCount = 0;
            for (const pr of matchingPrincipals) {
              for (const id of ids) {
                const rev = workspaceGrantDispatcher.revokeRepository(pr, id);
                if (rev.hadGrant) removedCount += 1;
              }
            }
            auditLogger.recordRevocationEvent({
              clientId,
              transport: 'control-api',
              decision: 'REVOKED',
              reason: 'owner_control_api_revoke_batch_workspace_grants'
            });
            sendJson(res, 200, { ok: true, status: 'REVOKED', removedCount, hadGrant: removedCount > 0 });
            return;
          }
          let hadGrant = false;
          let lastRev = { status: 'REVOKED', hadGrant: false };
          for (const pr of matchingPrincipals) {
            lastRev = workspaceGrantDispatcher.revokeRepository(pr, repoId);
            if (lastRev.hadGrant) hadGrant = true;
          }
          auditLogger.recordRevocationEvent({
            clientId,
            transport: 'control-api',
            decision: lastRev.status,
            reason: 'owner_control_api_revoke_workspace_grant'
          });
          sendJson(res, 200, { ok: true, status: 'REVOKED', hadGrant });
          return;
        }
        if (!principal) {
          sendJson(res, 400, { error: 'invalid_client_or_generation' });
          return;
        }
        // POST: mint reusable workspace grant(s). Single repoId stays backward-compatible;
        // repoIds[] or folderPrefix resolve strictly against discovered repos.
        const rawRank = body.rank === undefined ? 2 : Number(body.rank);
        if (!Number.isInteger(rawRank) || rawRank < 1 || rawRank > 3) {
          sendJson(res, 400, { error: 'invalid_rank' });
          return;
        }
        const inventory = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : { repos: [] };
        const discovered = Array.isArray(inventory?.repos) ? inventory.repos.filter(r => r && typeof r.id === 'string') : [];
        const knownById = new Map(discovered.map(r => [r.id, r]));
        const disclosure = 'Tests, package scripts and dependency lifecycle scripts can execute code with the user\'s Windows account privileges. This is not an OS sandbox. Commit, push, deployment, public exposure, credential rotation and permission escalation are never covered by this grant unless explicitly authorized at Rank 3.';
        const sessionRemaining = Math.max(1000, auth.session.expiresAt - now());
        const ttlMs = Math.min(MAX_TTL_MS[rawRank], sessionRemaining);

        const isBatch = Array.isArray(body.repoIds) || typeof body.folderPrefix === 'string';
        if (!isBatch) {
          if (!repoId) {
            sendJson(res, 400, { error: 'valid_repository_id_required' });
            return;
          }
          if (!knownById.has(repoId)) {
            sendJson(res, 404, { error: 'unknown_repository' });
            return;
          }
          const mint = workspaceGrantDispatcher.mintWorkspaceGrant({ principal, repoId, clientId, rank: rawRank, ttlMs });
          recordControlAudit({
            action: 'control_workspace_grant_mint',
            decision: mint.status,
            reason: mint.status === 'ALLOW' ? 'owner_control_api_confirmed' : (mint.reason || 'mint_failed')
          });
          sendJson(res, mint.status === 'ALLOW' ? 201 : 400, {
            ok: mint.status === 'ALLOW',
            ...mint,
            disclosure
          });
          return;
        }

        let targetIds = [];
        let folderTruncated = false;
        if (Array.isArray(body.repoIds)) {
          targetIds = [...new Set(body.repoIds.map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))];
          if (targetIds.length === 0) {
            sendJson(res, 400, { error: 'valid_repository_id_required' });
            return;
          }
          if (targetIds.length > 50) {
            sendJson(res, 400, { error: 'too_many_repositories' });
            return;
          }
        } else {
          const rawPrefix = body.folderPrefix.trim();
          if (!rawPrefix) {
            sendJson(res, 400, { error: 'invalid_folder_prefix' });
            return;
          }
          const normPrefix = rawPrefix.replace(/[\\/]+$/, '').toLowerCase() + '\\';
          const normPrefixExact = rawPrefix.replace(/[\\/]+$/, '').toLowerCase();
          const matched = discovered
            .filter(r => {
              const rp = String(r.path || '').replace(/\//g, '\\').toLowerCase();
              return rp === normPrefixExact || rp.startsWith(normPrefix);
            })
            .map(r => r.id);
          folderTruncated = matched.length > 50;
          targetIds = matched.slice(0, 50);
          if (targetIds.length === 0) {
            sendJson(res, 404, { error: 'no_repositories_under_folder' });
            return;
          }
        }

        const granted = [];
        const failed = [];
        for (const id of targetIds) {
          if (!knownById.has(id)) {
            failed.push({ repoId: id, reason: 'unknown_repository' });
            continue;
          }
          const mint = workspaceGrantDispatcher.mintWorkspaceGrant({ principal, repoId: id, clientId, rank: rawRank, ttlMs });
          if (mint.status === 'ALLOW') {
            granted.push({ repoId: id, rank: rawRank, expiresInMs: mint.expiresInMs });
          } else {
            failed.push({ repoId: id, reason: mint.reason || 'mint_failed' });
          }
        }
        recordControlAudit({
          action: 'control_workspace_grant_batch_mint',
          decision: granted.length > 0 ? 'ALLOW' : 'DENY',
          reason: `granted=${granted.length},failed=${failed.length},rank=${rawRank}`
        });
        sendJson(res, granted.length > 0 ? 201 : 400, {
          ok: granted.length > 0,
          status: granted.length > 0 ? 'ALLOW' : 'DENY',
          rank: rawRank,
          expiresInMs: ttlMs,
          granted,
          failed,
          ...(folderTruncated ? { truncated: true } : {}),
          disclosure
        });
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST, DELETE' });
      return;
    }

    // 7d. NVIDIA NOCA Windows Desktop Controller (loopback HTTPS, state-bound SendInput + UIA).
    if (p === '/api/v1/noca/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      const st = await nocaController.getStatus();
      sendJson(res, 200, { ok: true, ...st });
      return;
    }

    if (p === '/api/v1/noca/start') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch { body = {}; }
      try {
        const st = await nocaController.start({ targetPort: body.port });
        recordControlAudit({ action: 'control_noca_start', decision: 'ALLOW', reason: `port=${st.port}` });
        sendJson(res, 200, { ok: true, ...st });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'noca_start_failed' });
      }
      return;
    }

    if (p === '/api/v1/noca/stop') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      const stopped = await nocaController.stop();
      recordControlAudit({ action: 'control_noca_stop', decision: 'ALLOW', reason: 'owner_stopped' });
      sendJson(res, 200, { ok: true, ...stopped });
      return;
    }

    if (p === '/api/v1/noca/windows') {
      if (method !== 'POST' && method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      let body = {};
      if (method === 'POST') {
        try { body = await readBoundedJson(req, maxBodyBytes); } catch { body = {}; }
      }
      try {
        const wins = await nocaController.listWindows({ app: body.app || null });
        sendJson(res, 200, { ok: true, ...wins });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'noca_windows_failed' });
      }
      return;
    }

    if (p === '/api/v1/noca/screenshot') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch { body = {}; }
      try {
        const shot = await nocaController.screenshot({
          rootId: body.rootId || null,
          app: body.app || null,
          includeBase64: body.includeBase64 === true,
        });
        sendJson(res, 200, { ok: true, ...shot });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'noca_screenshot_failed' });
      }
      return;
    }

    if (p === '/api/v1/noca/snapshot') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch { body = {}; }
      try {
        const snap = await nocaController.snapshot({
          rootId: body.rootId || null,
          detail: body.detail === 'full' ? 'full' : 'controls_only',
          maxNodes: body.maxNodes,
        });
        sendJson(res, 200, { ok: true, ...snap });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'noca_snapshot_failed' });
      }
      return;
    }

    if (p === '/api/v1/noca/act') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaController) {
        sendJson(res, 503, { ok: false, error: 'noca_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      try {
        const clientId = typeof body.clientId === 'string' && body.clientId.trim()
          ? body.clientId.trim()
          : null;
        const result = await nocaController.act({
          app: body.app || null,
          stateId: body.stateId || null,
          rootId: body.rootId || null,
          actions: Array.isArray(body.actions) ? body.actions : [],
          stopOnError: body.stopOnError !== false,
          idempotency_key: body.idempotency_key ?? body.idempotencyKey ?? undefined,
          expect: body.expect ?? undefined,
          deadline_ms: body.deadline_ms ?? body.deadlineMs ?? undefined,
          verifyAfter: body.verifyAfter === true,
          clientId,
          ownerApproved: !clientId,
        });
        recordControlAudit({
          action: 'control_noca_act',
          decision: result.status === 'DENIED' ? 'DENY' : 'ALLOW',
          reason: `app=${body.app || 'active'} ${result.completed}/${result.total} status=${result.status}`,
        });
        const httpStatus = result.status === 'DENIED'
          ? 403
          : (result.staleObservation === true && (result.completed || 0) === 0 ? 409 : 200);
        sendJson(res, httpStatus, result);
      } catch (err) {
        const msg = err?.message || 'noca_act_failed';
        const code = (
          msg === 'invalid_idempotency_key'
          || msg === 'mixed_expectation_placement'
          || msg === 'invalid_deadline_ms'
          || msg === 'invalid_expectation'
          || msg === 'noca_actions_required'
          || msg === 'noca_too_many_actions'
          || msg === 'hotkey_keys_required'
          || msg.startsWith('unsupported_noca_action:')
        ) ? 400 : 500;
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    // 7e. NVIDIA NOCA Browser Controller (loopback HTTPS, Chromium/CDP on 127.0.0.1:8001).
    if (p === '/api/v1/noca-browser/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      const st = await nocaBrowserController.getStatus();
      sendJson(res, 200, { ok: true, ...st });
      return;
    }

    if (p === '/api/v1/noca-browser/start') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      try {
        const st = await nocaBrowserController.start({
          targetPort: body.port,
          headless: typeof body.headless === 'boolean' ? body.headless : null,
        });
        recordControlAudit({ action: 'control_noca_browser_start', decision: 'ALLOW', reason: `port=${st.port}` });
        sendJson(res, 200, { ok: true, ...st });
      } catch (err) {
        const msg = err?.message || 'noca_browser_start_failed';
        sendJson(res, msg === 'invalid_noca_browser_port' ? 400 : 500, { ok: false, error: msg });
      }
      return;
    }

    if (p === '/api/v1/noca-browser/stop') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      const stopped = await nocaBrowserController.stop();
      recordControlAudit({ action: 'control_noca_browser_stop', decision: 'ALLOW', reason: 'owner_stopped' });
      sendJson(res, 200, { ok: true, ...stopped });
      return;
    }

    if (p === '/api/v1/noca-browser/navigate') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      try {
        const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : null;
        const result = await nocaBrowserController.navigate({
          url: body.url,
          sessionId: typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null,
          includeState: body.includeState !== false,
          clientId,
          ownerApproved: !clientId,
        });
        recordControlAudit({
          action: 'control_noca_browser_navigate',
          decision: result.status === 'DENIED' ? 'DENY' : 'ALLOW',
          reason: result.ok ? `session=${result.sessionId || 'none'}` : (result.reason || result.errorCode || 'failed'),
        });
        const httpStatus = result.reason === 'blocked_browser_url_scheme'
          ? 400
          : (result.status === 'DENIED' ? 403 : 200);
        sendJson(res, httpStatus, result);
      } catch (err) {
        const msg = err?.message || 'noca_browser_navigate_failed';
        sendJson(res, 400, { ok: false, error: msg });
      }
      return;
    }

    if (p === '/api/v1/noca-browser/tabs') {
      if (method !== 'GET' && method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      let body = {};
      if (method === 'POST') {
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
      }
      try {
        const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : null;
        const tabAction = method === 'GET' ? 'list' : (body.action || 'list');
        const result = await nocaBrowserController.tabs({
          action: tabAction,
          sessionId: typeof body.sessionId === 'string' && body.sessionId.trim()
            ? body.sessionId.trim()
            : (urlObj.searchParams.get('sessionId') || null),
          url: body.url || null,
          targetId: body.targetId || null,
          clientId,
          ownerApproved: !clientId,
        });
        const httpStatus = result.reason === 'blocked_browser_url_scheme'
          ? 400
          : (result.status === 'DENIED' ? 403 : 200);
        sendJson(res, httpStatus, result);
      } catch (err) {
        const msg = err?.message || 'noca_browser_tabs_failed';
        const code = (
          msg === 'noca_browser_target_id_required'
          || msg.startsWith('unsupported_noca_browser_tab_action:')
        ) ? 400 : 500;
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    if (p === '/api/v1/noca-browser/act') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      if (!nocaBrowserController) {
        sendJson(res, 503, { ok: false, error: 'noca_browser_controller_unavailable' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      try {
        const clientId = typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : null;
        const result = await nocaBrowserController.act({
          action: body.action,
          sessionId: typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null,
          index: body.index ?? null,
          text: body.text ?? null,
          key: body.key ?? null,
          pressEnter: body.pressEnter === true,
          x: body.x ?? null,
          y: body.y ?? null,
          optionIndex: body.optionIndex ?? null,
          targetId: body.targetId ?? null,
          url: body.url ?? null,
          dialogAction: body.dialogAction ?? null,
          dialogPromptText: body.dialogPromptText ?? null,
          settleMs: body.settleMs ?? null,
          includeScreenshot: body.includeScreenshot === true,
          clientId,
          ownerApproved: !clientId,
        });
        recordControlAudit({
          action: 'control_noca_browser_act',
          decision: result.status === 'DENIED' ? 'DENY' : 'ALLOW',
          reason: `action=${String(body.action || 'unknown')} status=${result.ok ? 'OK' : (result.status || 'FAILED')}`,
        });
        const httpStatus = result.reason === 'blocked_browser_url_scheme'
          ? 400
          : (result.status === 'DENIED' ? 403 : 200);
        sendJson(res, httpStatus, result);
      } catch (err) {
        const msg = err?.message || 'noca_browser_act_failed';
        const code = (
          msg === 'noca_browser_action_required'
          || msg === 'noca_browser_element_index_required'
          || msg === 'noca_browser_text_required'
          || msg === 'noca_browser_key_required'
          || msg === 'noca_browser_option_index_required'
          || msg === 'noca_browser_target_id_required'
          || msg === 'invalid_noca_browser_dialog_action'
          || msg === 'invalid_noca_browser_dialog_prompt_text'
          || msg === 'invalid_noca_browser_settle_ms'
          || msg === 'invalid_browser_target_expect'
          || msg.startsWith('unsupported_noca_browser_action:')
        ) ? 400 : 500;
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    // 7c. Freefall Windows Desktop Bridge (loopback-only, stopped by default).
    // launch-client defaults to full-screen guide mode (no time limit).
    if (p === '/api/v1/freefall/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      sendJson(res, 200, { ok: true, ...effectiveFreefall.getStatus() });
      return;
    }

    if (p === '/api/v1/freefall/start') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['port']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      const targetPort = body.port === undefined ? 8765 : Number(body.port);
      if (!Number.isInteger(targetPort) || (targetPort !== 0 && (targetPort < 1024 || targetPort > 65535))) {
        sendJson(res, 400, { error: 'invalid_freefall_port' });
        return;
      }
      try {
        const started = await effectiveFreefall.start({ port: targetPort });
        if (!started.alreadyRunning) {
          recordControlAudit({ action: 'control_freefall_start', decision: 'ALLOW', reason: `port=${started.url}` });
        }
        sendJson(res, 200, { ok: true, ...started });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.message || 'freefall_start_failed' });
      }
      return;
    }

    if (p === '/api/v1/freefall/stop') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      const stopped = await effectiveFreefall.stop();
      recordControlAudit({ action: 'control_freefall_stop', decision: 'ALLOW', reason: 'owner_stopped' });
      sendJson(res, 200, { ok: true, ...stopped });
      return;
    }

    if (p === '/api/v1/freefall/launch-client') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['app', 'mode', 'seconds', 'port']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      const targetPort = body.port === undefined ? 8765 : Number(body.port);
      if (!Number.isInteger(targetPort) || (targetPort !== 0 && (targetPort < 1024 || targetPort > 65535))) {
        sendJson(res, 400, { error: 'invalid_freefall_port' });
        return;
      }
      try {
        const started = await effectiveFreefall.launchClient({
          app: typeof body.app === 'string' && body.app.trim() ? body.app.trim() : null,
          mode: typeof body.mode === 'string' ? body.mode.trim() : 'guide',
          seconds: body.seconds === undefined ? null : Number(body.seconds),
          port: targetPort
        });
        recordControlAudit({
          action: 'control_freefall_launch_client',
          decision: 'ALLOW',
          reason: `app=${started.clientProc?.app || 'desktop'},mode=${started.clientProc?.mode || 'guide'}`
        });
        sendJson(res, 200, { ok: true, ...started });
      } catch (err) {
        const msg = err?.message || 'freefall_launch_failed';
        const code = msg.startsWith('blocked_')
          ? 403
          : (msg.startsWith('invalid_') || msg === 'background_mode_requires_target_app')
            ? 400
            : 500;
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    if (p === '/api/v1/freefall/stop-client') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      const stopped = await effectiveFreefall.stopClient();
      recordControlAudit({ action: 'control_freefall_stop_client', decision: 'ALLOW', reason: 'owner_stopped' });
      sendJson(res, 200, { ok: true, ...stopped });
      return;
    }

    if (p === '/api/v1/freefall/ax-query') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['app', 'windowsOnly', 'detail']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      try {
        const result = await effectiveFreefall.queryAx({
          app: typeof body.app === 'string' && body.app.trim() ? body.app.trim() : null,
          windowsOnly: Boolean(body.windowsOnly),
          detail: body.detail === 'full' ? 'full' : 'controls_only'
        });
        sendJson(res, 200, { ok: true, result });
      } catch (err) {
        const msg = err?.message || 'freefall_ax_failed';
        const code = msg === 'blocked_password_manager_app'
          ? 403
          : msg === 'freefall_client_not_connected'
            ? 409
            : 502;
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    if (p === '/api/v1/freefall/control-grant') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, controlGrant: effectiveControlGrant.getControlGrant() });
        return;
      }
      if (method === 'DELETE') {
        effectiveControlGrant.revokeControl();
        recordControlAudit({ action: 'control_freefall_revoke', decision: 'ALLOW', reason: 'owner_revoked' });
        sendJson(res, 200, { ok: true, controlGrant: null });
        return;
      }
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST, DELETE' });
        return;
      }
      let body = {};
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return;
      }
      const extra = assertAllowedKeys(body, ['clientId', 'apps', 'ttlMinutes', 'allowMediaControl', 'allowRemoteTerminal']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return;
      }
      const rawMinutes = body.ttlMinutes === undefined ? 15 : Number(body.ttlMinutes);
      if (!Number.isFinite(rawMinutes) || rawMinutes < 1 || rawMinutes > 30) {
        sendJson(res, 400, { error: 'invalid_grant_ttl_minutes' });
        return;
      }
      const ttlMs = Math.floor(rawMinutes * 60 * 1000);
      try {
        const grant = effectiveControlGrant.grantControl({
          clientId: typeof body.clientId === 'string' && body.clientId.trim() ? body.clientId.trim() : 'chatgpt-tunnel',
          apps: body.apps,
          ttlMs,
          allowMediaControl: body.allowMediaControl !== false,
          allowRemoteTerminal: body.allowRemoteTerminal === true
        });
        recordControlAudit({
          action: 'control_freefall_grant',
          decision: 'ALLOW',
          reason: `client=${grant.clientId} apps=${grant.apps.join(',')} ttlMs=${ttlMs} remoteTerminal=${grant.allowRemoteTerminal}`
        });
        sendJson(res, 200, { ok: true, controlGrant: grant });
      } catch (err) {
        const msg = err?.message || 'freefall_grant_failed';
        const code = msg.startsWith('blocked_') ? 403 : 400;
        recordControlAudit({ action: 'control_freefall_grant', decision: code === 403 ? 'DENY' : 'ERROR', reason: msg });
        sendJson(res, code, { ok: false, error: msg });
      }
      return;
    }

    const grantIdMatch = p.match(/^\/api\/v1\/security\/grants\/([a-zA-Z0-9_-]{4,80})$/);
    if (grantIdMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
        return;
      }
      const grantId = grantIdMatch[1];
      const rev = grantStore.revokeGrant({ grantId, ownerAuthorized: true, reason: 'owner_control_api_revoke_grant' });
      auditLogger.recordRevocationEvent({
        clientId: 'owner',
        transport: 'control-api',
        decision: rev.status,
        grantRef: grantId,
        reason: 'owner_control_api_revoke_grant'
      });
      sendJson(res, rev.status === 'NOT_FOUND' ? 404 : 200, rev);
      return;
    }

    // 8. Activity / Audit Trail (/api/v1/security/activity)
    if (p === '/api/v1/security/activity') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      const limit = urlObj.searchParams.has('limit') ? Number.parseInt(urlObj.searchParams.get('limit'), 10) : 50;
      const offset = urlObj.searchParams.has('offset') ? Number.parseInt(urlObj.searchParams.get('offset'), 10) : 0;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200 || !Number.isInteger(offset) || offset < 0) {
        sendJson(res, 400, { error: 'invalid_pagination_params' });
        return;
      }
      const result = auditLogger.readEvents({
        limit,
        offset,
        clientId: urlObj.searchParams.get('clientId') || null,
        tool: urlObj.searchParams.get('tool') || null,
        decision: urlObj.searchParams.get('decision') || null,
        eventType: urlObj.searchParams.get('eventType') || null
      });
      sendJson(res, result.ok ? 200 : 500, result);
      return;
    }

    // 9. Connected Clients (/api/v1/clients & /api/v1/clients/:id/revoke)
    if (p === '/api/v1/clients') {
      if (method === 'POST') {
        await handleClientProvision(req, res);
        return;
      }
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }
      const clients = tokenStore.listClients().map(c => ({
        clientId: c.clientId,
        name: c.name,
        generation: c.generation,
        revokedAt: c.revokedAt || null,
        createdAt: c.createdAt || null
      }));
      sendJson(res, 200, { ok: true, clients });
      return;
    }

    const clientRevMatch = p.match(/^\/api\/v1\/clients\/([a-zA-Z0-9_-]{1,64})\/revoke$/);
    if (clientRevMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return;
      }
      const clientId = clientRevMatch[1];
      const tokRes = tokenStore.revokeClient(clientId);
      if (tokRes.status === 'NOT_FOUND') {
        sendJson(res, 404, { error: 'client_not_found', clientId });
        return;
      }
      const grantRes = grantStore.revokeClientGrants(clientId, 'owner_control_api_revoke_client');
      if (oauthStore && typeof oauthStore.revokeByMapleClient === 'function') {
        try { oauthStore.revokeByMapleClient(clientId, { releaseBinding: true }); } catch {}
      }
      auditLogger.recordRevocationEvent({
        clientId,
        clientGeneration: tokRes.generation ?? null,
        transport: 'control-api',
        decision: tokRes.status,
        reason: 'owner_control_api_revoke_client'
      });
      sendJson(res, 200, {
        ok: tokRes.status === 'REVOKED',
        clientId,
        generation: tokRes.generation,
        revokedGrants: grantRes?.revokedCount ?? 0
      });
      return;
    }

    // 10. Phase 4.1A AI Provider & Credential Pool Safe Metadata APIs (never expose plaintext secrets)
    if (p === '/api/v1/providers' || p.startsWith('/api/v1/providers/')) {
      if (!providerStore) {
        sendJson(res, 501, { error: 'provider_store_not_configured' });
        return;
      }
      const sendProviderErr = (err, submittedSecret = null) => {
        const rawCode = typeof err?.message === 'string' ? err.message : 'provider_operation_failed';
        const safeCode = scrubSecrets(rawCode, submittedSecret ? [submittedSecret] : []);
        const status = (safeCode === 'provider_not_found' || safeCode === 'credential_not_found')
          ? 404
          : (/^(?:invalid_|ssrf_|https_required|untrusted_|credentials_in_url|endpoint_|unsupported_|non_standard_|local_provider_|max_)/.test(safeCode) ? 400 : 500);
        sendJson(res, status, { error: safeCode });
      };

      if (p === '/api/v1/providers') {
        if (method === 'GET') {
          try {
            const listed = providerStore.listProviders();
            sendJson(res, 200, {
              ok: true,
              storeVersion: listed.storeVersion,
              costPolicy: listed.costPolicy,
              supportedKinds: effectiveProviderRegistry.listSupportedKinds(),
              providers: listed.providers
            });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        if (method === 'POST') {

          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['kind', 'name', 'baseUrl', 'defaultModel', 'enabled', 'selectionStrategy', 'priority']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          try {
            const added = providerStore.addProvider(body);
            recordControlAudit({ action: 'provider_create', decision: 'ALLOW', reason: added.provider.kind, targetSummary: { providerId: added.provider.providerId, kind: added.provider.kind } });
            sendJson(res, 201, { ok: true, storeVersion: added.storeVersion, provider: added.provider });
          } catch (err) {
            recordControlAudit({ action: 'provider_create', decision: 'DENIED', reason: scrubSecrets(err?.message || 'provider_create_failed') });
            sendProviderErr(err);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }

      if (p === '/api/v1/providers/cost-policy') {
        if (method === 'GET') {
          try {
            sendJson(res, 200, { ok: true, costPolicy: providerStore.getCostPolicy() });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        if (method === 'PATCH') {
          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['paidUsageEnabled', 'monetaryBudgetUsd', 'allowPaidFallback', 'resetSpent', 'confirmRelaxation']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          const cur = providerStore.getCostPolicy();
          const enablingPaid = (body.paidUsageEnabled === true && !cur.paidUsageEnabled) || (body.allowPaidFallback === true && !cur.allowPaidFallback);
          if (enablingPaid && body.confirmRelaxation !== true) {
            sendJson(res, 409, {
              error: 'confirmation_required',
              reason: 'enabling_paid_provider_usage_requires_explicit_confirmation'
            });
            return;
          }
          try {
            const updated = providerStore.updateCostPolicy({
              paidUsageEnabled: body.paidUsageEnabled,
              monetaryBudgetUsd: body.monetaryBudgetUsd,
              allowPaidFallback: body.allowPaidFallback,
              resetSpent: body.resetSpent === true
            });
            recordControlAudit({
              action: 'provider_cost_policy_update',
              decision: 'ALLOW',
              reason: updated.costPolicy.paidUsageEnabled ? 'paid_enabled' : 'paid_disabled',
              targetSummary: { paidUsageEnabled: updated.costPolicy.paidUsageEnabled, monetaryBudgetUsd: updated.costPolicy.monetaryBudgetUsd, allowPaidFallback: updated.costPolicy.allowPaidFallback }
            });
            sendJson(res, 200, { ok: true, storeVersion: updated.storeVersion, costPolicy: updated.costPolicy });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
        return;
      }

      const provTestMatch = p.match(/^\/api\/v1\/providers\/(prv_[a-f0-9]{16,32})\/test$/);
      if (provTestMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
          return;
        }
        const providerId = provTestMatch[1];
        let body = {};
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['credentialId']);
        if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
        const prov = providerStore.getProvider(providerId);
        if (!prov) { sendJson(res, 404, { error: 'provider_not_found' }); return; }
        const adapter = effectiveProviderRegistry.getAdapter(prov.kind);
        if (!adapter) { sendJson(res, 400, { error: 'adapter_not_found' }); return; }
        let apiKey = null;
        if (prov.requiresApiKey) {
          const targetCred = body.credentialId
            ? prov.credentials.find(c => c.credentialId === body.credentialId)
            : prov.credentials.find(c => c.enabled && c.status !== 'invalid');
          if (!targetCred) {
            const failed = { ok: false, status: 'error', latencyMs: 0, modelCount: 0, errorCode: 'credential_missing', safeMessage: 'Add an enabled API key before testing this cloud provider.' };
            const saved = providerStore.recordProviderTestResult(providerId, failed);
            sendJson(res, 200, { ok: false, test: failed, provider: saved.provider });
            return;
          }
          try {
            apiKey = providerStore.resolveCredentialSecret(providerId, targetCred.credentialId);
          } catch (err) {
            sendProviderErr(err);
            return;
          }
        }
        const testRes = await adapter.testConnection({ baseUrl: prov.baseUrl, apiKey, timeoutMs: 8000 });
        const saved = providerStore.recordProviderTestResult(providerId, testRes);
        recordControlAudit({
          action: 'provider_connection_test',
          decision: testRes.ok ? 'ALLOW' : 'DENIED',
          reason: testRes.errorCode || testRes.status,
          targetSummary: { providerId, kind: prov.kind, status: testRes.status, modelCount: testRes.modelCount ?? 0 }
        });
        sendJson(res, 200, { ok: testRes.ok, test: testRes, provider: saved.provider });
        return;
      }

      const provModelsMatch = p.match(/^\/api\/v1\/providers\/(prv_[a-f0-9]{16,32})\/models$/);
      if (provModelsMatch) {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
          return;
        }
        const providerId = provModelsMatch[1];
        const prov = providerStore.getProvider(providerId);
        if (!prov) { sendJson(res, 404, { error: 'provider_not_found' }); return; }
        const adapter = effectiveProviderRegistry.getAdapter(prov.kind);
        if (!adapter) { sendJson(res, 400, { error: 'adapter_not_found' }); return; }
        let apiKey = null;
        if (prov.requiresApiKey) {
          const targetCred = prov.credentials.find(c => c.enabled && c.status !== 'invalid');
          if (!targetCred) {
            sendJson(res, 200, { ok: false, providerId, models: [], errorCode: 'credential_missing', safeMessage: 'Add an enabled API key to discover models.' });
            return;
          }
          try {
            apiKey = providerStore.resolveCredentialSecret(providerId, targetCred.credentialId);
          } catch (err) {
            sendProviderErr(err);
            return;
          }
        }
        const listed = await adapter.listModels({ baseUrl: prov.baseUrl, apiKey, timeoutMs: 10000 });
        sendJson(res, 200, {
          ok: listed.ok,
          providerId,
          models: listed.models || [],
          latencyMs: listed.latencyMs ?? null,
          errorCode: listed.errorCode || null,
          safeMessage: listed.safeMessage || null
        });
        return;
      }

      const provCredItemMatch = p.match(/^\/api\/v1\/providers\/(prv_[a-f0-9]{16,32})\/credentials\/(crd_[a-f0-9]{16,32})$/);
      if (provCredItemMatch) {
        const [, providerId, credentialId] = provCredItemMatch;
        if (method === 'PATCH') {
          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['apiKey', 'label', 'priority', 'enabled']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          const suppliedSecret = typeof body.apiKey === 'string' ? body.apiKey : null;
          try {
            let result = null;
            if (body.apiKey !== undefined) {
              result = providerStore.replaceCredential(providerId, credentialId, { apiKey: body.apiKey, label: body.label, priority: body.priority });
            }
            if (body.enabled !== undefined || (body.apiKey === undefined && (body.label !== undefined || body.priority !== undefined))) {
              result = providerStore.setCredentialEnabled(providerId, credentialId, body.enabled, { label: body.label, priority: body.priority });
            }
            if (!result) {
              sendJson(res, 400, { error: 'no_credential_fields_supplied' });
              return;
            }
            recordControlAudit({
              action: body.apiKey !== undefined ? 'provider_credential_replace' : 'provider_credential_update',
              decision: 'ALLOW',
              reason: result.credential.status,
              targetSummary: { providerId, credentialId, keyVersion: result.credential.keyVersion, enabled: result.credential.enabled }
            });
            sendJson(res, 200, { ok: true, storeVersion: result.storeVersion, credential: result.credential });
          } catch (err) {
            recordControlAudit({ action: 'provider_credential_update', decision: 'DENIED', reason: scrubSecrets(err?.message || 'credential_update_failed', suppliedSecret ? [suppliedSecret] : []) });
            sendProviderErr(err, suppliedSecret);
          }
          return;
        }
        if (method === 'DELETE') {
          try {
            const removed = providerStore.removeCredential(providerId, credentialId);
            recordControlAudit({ action: 'provider_credential_remove', decision: 'ALLOW', targetSummary: { providerId, credentialId } });
            sendJson(res, 200, { ok: true, storeVersion: removed.storeVersion, providerId, credentialId });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'PATCH, DELETE' });
        return;
      }

      const provCredListMatch = p.match(/^\/api\/v1\/providers\/(prv_[a-f0-9]{16,32})\/credentials$/);
      if (provCredListMatch) {
        const providerId = provCredListMatch[1];
        if (method === 'GET') {
          try {
            const listed = providerStore.listCredentials(providerId);
            sendJson(res, 200, { ok: true, storeVersion: listed.storeVersion, providerId, credentials: listed.credentials });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        if (method === 'POST') {

          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['apiKey', 'label', 'priority', 'enabled']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          const suppliedSecret = typeof body.apiKey === 'string' ? body.apiKey : null;
          try {
            const added = providerStore.addCredential(providerId, body);
            recordControlAudit({
              action: 'provider_credential_add',
              decision: 'ALLOW',
              reason: added.credential.status,
              targetSummary: { providerId, credentialId: added.credential.credentialId, keyVersion: added.credential.keyVersion }
            });
            sendJson(res, 201, { ok: true, storeVersion: added.storeVersion, credential: added.credential });
          } catch (err) {
            recordControlAudit({ action: 'provider_credential_add', decision: 'DENIED', reason: scrubSecrets(err?.message || 'credential_add_failed', suppliedSecret ? [suppliedSecret] : []) });
            sendProviderErr(err, suppliedSecret);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }

      const provItemMatch = p.match(/^\/api\/v1\/providers\/(prv_[a-f0-9]{16,32})$/);
      if (provItemMatch) {
        const providerId = provItemMatch[1];
        if (method === 'GET') {
          try {
            const prov = providerStore.getProvider(providerId);
            if (!prov) { sendJson(res, 404, { error: 'provider_not_found' }); return; }
            sendJson(res, 200, { ok: true, provider: prov });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        if (method === 'PATCH') {
          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['name', 'baseUrl', 'defaultModel', 'enabled', 'selectionStrategy', 'priority']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          try {
            const updated = providerStore.updateProvider(providerId, body);
            recordControlAudit({ action: 'provider_update', decision: 'ALLOW', targetSummary: { providerId } });
            sendJson(res, 200, { ok: true, storeVersion: updated.storeVersion, provider: updated.provider });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        if (method === 'DELETE') {
          try {
            const removed = providerStore.removeProvider(providerId);
            recordControlAudit({ action: 'provider_remove', decision: 'ALLOW', targetSummary: { providerId, removedCredentialCount: removed.removedCredentialCount } });
            sendJson(res, 200, { ok: true, storeVersion: removed.storeVersion, providerId, removedCredentialCount: removed.removedCredentialCount });
          } catch (err) {
            sendProviderErr(err);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH, DELETE' });
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    // 11. Phase 4.2A Shared Durable Task Engine APIs & Authenticated SSE Stream
    if (p === '/api/v1/events') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      if (!taskEngine) {
        sendJson(res, 501, { error: 'task_engine_not_configured' });
        return;
      }
      if (sseClients.size >= maxSseClients) {
        sendJson(res, 429, { error: 'sse_client_limit_reached' });
        return;
      }
      const ownerCtx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
      const filterTaskId = urlObj.searchParams.get('taskId') || null;
      const afterSeqRaw = urlObj.searchParams.get('afterSeq');
      const afterSeq = afterSeqRaw !== null ? Math.max(0, Number.parseInt(afterSeqRaw, 10) || 0) : 0;

      // Validate ownership before opening SSE stream if a specific taskId is requested.
      let missedEvents = [];
      if (filterTaskId) {
        try {
          missedEvents = taskEngine.getEvents(filterTaskId, ownerCtx, { afterSeq }).events;
        } catch (err) {
          const code = err?.message || 'task_not_found';
          const status = code === 'task_access_denied' ? 403 : (code === 'task_not_found' ? 404 : 400);
          sendJson(res, status, { error: code });
          return;
        }
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });

      const MAX_SSE_BUFFER_BYTES = 64 * 1024;
      let clientClosed = false;
      let unsubscribe = () => {};
      let heartbeat = null;

      const clientEntry = {
        sidHash: auth.sidHash,
        ownerClientId: ownerCtx.ownerClientId,
        res,
        close() {
          if (clientClosed) return;
          clientClosed = true;
          if (heartbeat) clearInterval(heartbeat);
          try { unsubscribe(); } catch {}
          sseClients.delete(clientEntry);
          try { if (!res.writableEnded) res.end(); } catch {}
        }
      };

      const safeWriteEvent = (ev) => {
        if (clientClosed || res.destroyed || res.writableEnded) {
          clientEntry.close();
          return;
        }
        // Drop slow consumers exceeding bounded buffer instead of unbounded memory growth.
        if (res.writableLength > MAX_SSE_BUFFER_BYTES) {
          clientEntry.close();
          return;
        }
        try {
          const chunk = `id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
          res.write(chunk);
        } catch {
          clientEntry.close();
        }
      };

      sseClients.add(clientEntry);
      res.write(': connected\n\n');
      for (const ev of missedEvents) {
        safeWriteEvent(ev);
      }

      unsubscribe = taskEngine.subscribe(ownerCtx, ev => {
        if (filterTaskId && ev.taskId !== filterTaskId) return;
        safeWriteEvent(ev);
      });

      heartbeat = setInterval(() => {
        if (clientClosed || !sessions.has(auth.sidHash) || now() >= auth.session.expiresAt) {
          clientEntry.close();
          return;
        }
        if (res.writableLength > MAX_SSE_BUFFER_BYTES) {
          clientEntry.close();
          return;
        }
        try { res.write(': ping\n\n'); } catch { clientEntry.close(); }
      }, 15_000);
      heartbeat.unref?.();

      req.on('close', () => clientEntry.close());
      req.on('error', () => clientEntry.close());
      return;
    }

    if (p === '/api/v1/tasks' || p.startsWith('/api/v1/tasks/')) {
      if (!taskEngine) {
        sendJson(res, 501, { error: 'task_engine_not_configured' });
        return;
      }
      const ownerCtx = { ownerClientId: 'owner-control-center', source: 'control_center_chat' };
      const sendTaskErr = (err) => {
        const code = scrubSecrets(typeof err?.message === 'string' ? err.message : 'task_operation_failed');
        const status = code === 'task_not_found'
          ? 404
          : (code === 'task_access_denied'
            ? 403
            : (code === 'idempotency_conflict' || code === 'terminal_state_immutable' || code === 'unknown_task_requires_explicit_recovery' || code === 'task_not_waiting_for_input' || code.startsWith('task_not_resumable') || code.startsWith('task_not_unknown') || code.startsWith('invalid_state_transition')
              ? 409
              : (code.startsWith('invalid_') || code === 'max_tasks_exceeded' || code === 'step_budget_exceeded' ? 400 : 500)));
        sendJson(res, status, { error: code });
      };

      if (p === '/api/v1/tasks') {
        if (method === 'GET') {
          try {
            const limit = Number.parseInt(urlObj.searchParams.get('limit') || '50', 10);
            const offset = Number.parseInt(urlObj.searchParams.get('offset') || '0', 10);
            const statusFilter = urlObj.searchParams.get('status') || null;
            const listed = taskEngine.listTasks(ownerCtx, { limit, offset, status: statusFilter });
            sendJson(res, 200, { ok: true, ...listed });
          } catch (err) {
            sendTaskErr(err);
          }
          return;
        }
        if (method === 'POST') {
          if (!taskDispatcherAvailable()) {
            sendJson(res, 503, {
              ok: false,
              error: 'dispatcher_unavailable',
              message: 'Maple task execution is unavailable. No task was accepted.'
            });
            return;
          }
          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['goal', 'requestKey', 'budgets', 'plan', 'linkedJobRefs']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          try {
            const resCreate = taskEngine.createTask(body, ownerCtx);
            if (resCreate.created) {
              try {
                enqueueTask(resCreate.task.taskId, ownerCtx);
              } catch (err) {
                const failedTask = markTaskDispatchFailed(
                  resCreate.task.taskId,
                  ownerCtx,
                  err?.message === 'agent_loop_shutting_down' ? 'agent_loop_shutting_down' : 'task_enqueue_failed'
                );
                sendJson(res, 503, {
                  ok: false,
                  error: 'dispatcher_unavailable',
                  message: 'Maple could not start the task. The failure has been recorded.',
                  task: failedTask || resCreate.task
                });
                return;
              }
            }
            sendJson(res, resCreate.created ? 201 : 200, { ok: true, created: resCreate.created, task: resCreate.task });
          } catch (err) {
            sendTaskErr(err);
          }
          return;
        }
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
        return;
      }

      const taskEventsMatch = p.match(/^\/api\/v1\/tasks\/(tsk_[a-f0-9]{16,32})\/events$/);
      if (taskEventsMatch) {
        if (method !== 'GET') { sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
        try {
          const afterSeq = Number.parseInt(urlObj.searchParams.get('afterSeq') || '0', 10) || 0;
          const limit = Number.parseInt(urlObj.searchParams.get('limit') || '500', 10) || 500;
          const evRes = taskEngine.getEvents(taskEventsMatch[1], ownerCtx, { afterSeq, limit });
          sendJson(res, 200, { ok: true, ...evRes });
        } catch (err) {
          sendTaskErr(err);
        }
        return;
      }

      const taskActionMatch = p.match(/^\/api\/v1\/tasks\/(tsk_[a-f0-9]{16,32})\/(input|cancel|resume|reconcile)$/);
      if (taskActionMatch) {
        if (method !== 'POST') { sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
        const [, taskId, action] = taskActionMatch;
        if ((action === 'input' || action === 'resume') && !taskDispatcherAvailable()) {
          sendJson(res, 503, { ok: false, error: 'dispatcher_unavailable', message: 'Maple task execution is unavailable. The task was not changed.' });
          return;
        }
        let body = {};
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        try {
          let task;
          if (action === 'input') {
            const extra = assertAllowedKeys(body, ['input']);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            task = taskEngine.submitInput(taskId, body, ownerCtx);
            try {
              enqueueTask(task.taskId, ownerCtx);
            } catch (err) {
              const failedTask = markTaskDispatchFailed(task.taskId, ownerCtx, 'task_enqueue_failed');
              sendJson(res, 503, { ok: false, error: 'dispatcher_unavailable', task: failedTask || task });
              return;
            }
          } else if (action === 'cancel') {
            const extra = assertAllowedKeys(body, ['reason']);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            task = await taskEngine.cancelTask(taskId, body, ownerCtx);
          } else if (action === 'reconcile') {
            const extra = assertAllowedKeys(body, ['resolution', 'note']);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            if (typeof taskEngine.reconcileUnknownTask !== 'function') {
              sendJson(res, 501, { error: 'task_reconcile_not_supported' });
              return;
            }
            task = taskEngine.reconcileUnknownTask(taskId, body, ownerCtx);
          } else {
            const extra = assertAllowedKeys(body, []);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            task = taskEngine.resumeTask(taskId, ownerCtx);
            try {
              enqueueTask(task.taskId, ownerCtx);
            } catch (err) {
              const failedTask = markTaskDispatchFailed(task.taskId, ownerCtx, 'task_enqueue_failed');
              sendJson(res, 503, { ok: false, error: 'dispatcher_unavailable', task: failedTask || task });
              return;
            }
          }
          sendJson(res, 200, { ok: true, task });
        } catch (err) {
          sendTaskErr(err);
        }
        return;
      }

      const taskItemMatch = p.match(/^\/api\/v1\/tasks\/(tsk_[a-f0-9]{16,32})$/);
      if (taskItemMatch) {
        if (method !== 'GET') { sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' }); return; }
        try {
          const task = taskEngine.getTask(taskItemMatch[1], ownerCtx);
          sendJson(res, 200, { ok: true, task });
        } catch (err) {
          sendTaskErr(err);
        }
        return;
      }

      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_control_api_error' });
      }
    });
  });

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve({ host: '127.0.0.1', port: boundPort, url: `http://127.0.0.1:${boundPort}` });
      });
    });
  }

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    revokeAllSessions();
    if (ownsFreefallController) {
      void effectiveFreefall.close().catch(() => {});
    }
    if (typeof server.closeAllConnections === 'function') {
      try { server.closeAllConnections(); } catch {}
    }
    return new Promise(resolve => {
      server.close(() => resolve());
    });
  }

  return Object.freeze({
    listen,
    close,
    revokeAllSessions,
    rotateBootstrapToken,
    getBootstrapToken: () => rawBootstrap,
    getActiveSessionCount: () => { pruneExpiredSessions(); return sessions.size; }
  });
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  createControlApiServer
};
