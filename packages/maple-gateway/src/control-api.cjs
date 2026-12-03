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
const { createLiveProviderAdapterRegistry } = require('./ai-provider-adapters.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');
const {
  RISK_RANK,
  ALLOWED_BOUNDED_NPM_SCRIPTS,
  computeTestRecipeHash
} = require('./authz-catalog.cjs');
const {
  canonicalizeTargetPath,
  defaultGitRead,
  sameCanonicalPath,
  isPathWithinRoot,
  PROTECTED_BRANCHES
} = require('./grant-store.cjs');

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
const OWNER_GRANTABLE_CAPABILITIES = new Set(['source.edit', 'tests.run', 'git.stage']);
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
    target: g.target,
    constraints: g.constraints ? {
      allowedTestOps: g.constraints.allowedTestOps ?? null,
      allowedNpmScripts: g.constraints.allowedNpmScripts ?? null,
      cwd: g.constraints.cwd ?? null,
      testPath: g.constraints.testPath ?? null,
      recipePinned: Boolean(g.constraints.recipeHash)
    } : null,
    createdAt: g.createdAt,
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt
  };
}

function validateSafeRelativeSubpath(rel, { allowDot = false } = {}) {
  if (typeof rel !== 'string') return null;
  const trimmed = rel.trim();
  if (!trimmed) return allowDot ? '.' : null;
  if (allowDot && trimmed === '.') return '.';
  if (trimmed.includes('\0') || trimmed.includes('\\') || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return null;
  }
  const parts = trimmed.split('/');
  if (parts.some(seg => !seg || seg === '.' || seg === '..')) return null;
  return trimmed;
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
  taskEngine = null,
  agentLoop = null,
  listDiscoveredRepos = null,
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
  now = () => Date.now()
} = {}) {
  const effectiveProviderRegistry = providerRegistry || createLiveProviderAdapterRegistry();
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

  const rawBootstrap = typeof ownerBootstrapToken === 'string' && ownerBootstrapToken.trim().length >= 24
    ? ownerBootstrapToken.trim()
    : `mctl_${crypto.randomBytes(24).toString('hex')}`;
  const bootstrapHash = sha256Hex(rawBootstrap);

  const sessions = new Map(); // sessionIdHash -> { createdAt, expiresAt, csrfHash, revoked }
  const sseClients = new Set(); // { sidHash, ownerClientId, res, unsubscribe, heartbeat, close }
  let boundPort = port;
  let closed = false;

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

  function recordControlAudit({ action, decision, reason = null, targetSummary = null }) {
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
        approvalMode: 'OWNER_CONTROL_API',
        reason,
        targetSummary
      });
    } catch {}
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
    if (!isValidLoopbackOrigin(req.headers.origin, boundPort, allowedOrigins)) {
      sendJson(res, 403, { error: 'invalid_origin_header' });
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

    // 1. Owner Session Establishment (Bootstrap Token -> HttpOnly SameSite=Strict Cookie + CSRF Token)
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
        'Set-Cookie': `${SESSION_COOKIE_NAME}=${created.rawSid}; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=${Math.floor(sessionTtlMs / 1000)}`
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
            'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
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

    // Require CSRF token on ALL state-changing requests (POST, PATCH, DELETE).
    if (['POST', 'PATCH', 'DELETE'].includes(method) && !verifyCsrf(req, auth.session)) {
      recordControlAudit({ action: `${method} ${p}`, decision: 'DENIED', reason: 'csrf_token_mismatch' });
      sendJson(res, 403, { error: 'invalid_csrf_token' });
      return;
    }

    // Logout
    if (p === '/api/v1/auth/logout' && method === 'POST') {
      sessions.delete(auth.sidHash);
      closeSseClientsForSession(auth.sidHash);
      recordControlAudit({ action: 'control_auth_logout', decision: 'ALLOW', reason: 'owner_session_revoked' });
      sendJson(res, 200, { authenticated: false }, {
        'Set-Cookie': `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api/v1; Max-Age=0`
      });
      return;
    }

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

    // 6b. Trusted Discovered Repositories (/api/v1/security/repos)
    if (p === '/api/v1/security/repos') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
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
        try {
          canonicalPath = canonicalizeTargetPath(entry.path, 'repository', { driveProbe });
          const top = gitRead(canonicalPath, ['rev-parse', '--show-toplevel']);
          if (top && sameCanonicalPath(top, canonicalPath)) {
            branch = gitRead(canonicalPath, ['branch', '--show-current']) || null;
            head = gitRead(canonicalPath, ['rev-parse', 'HEAD']) || null;
            protectedBranch = !branch || PROTECTED_BRANCHES.has(branch.toLowerCase());
          }
          const pkgPath = path.join(canonicalPath, 'package.json');
          if (fs.existsSync(pkgPath) && !fs.lstatSync(pkgPath).isSymbolicLink()) {
            const parsedPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
            if (isPlainObject(parsedPkg?.scripts)) {
              availableScripts = ALLOWED_BOUNDED_NPM_SCRIPTS.filter(s => typeof parsedPkg.scripts[s] === 'string' && parsedPkg.scripts[s].trim().length > 0);
            }
          }
        } catch {}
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
            availableScripts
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
          grants: listed.grants.map(safeGrantView)
        });
        return;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return;
        }
        const extra = assertAllowedKeys(body, ['clientId', 'repoId', 'capability', 'ttlMs', 'testOp', 'script', 'cwd', 'testPath']);
        if (extra) {
          sendJson(res, 400, { error: `unknown_field:${extra}` });
          return;
        }
        const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
        const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : '';
        const capability = typeof body.capability === 'string' ? body.capability.trim() : '';
        const ttlMs = body.ttlMs === undefined ? DEFAULT_OWNER_GRANT_TTL_MS : body.ttlMs;

        if (!OWNER_GRANTABLE_CAPABILITIES.has(capability)) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'unsupported_grant_capability', targetSummary: `${clientId}:${capability}` });
          sendJson(res, 400, { error: 'unsupported_grant_capability', allowed: [...OWNER_GRANTABLE_CAPABILITIES] });
          return;
        }
        if (!Number.isInteger(ttlMs) || ttlMs < MIN_OWNER_GRANT_TTL_MS || ttlMs > MAX_OWNER_GRANT_TTL_MS) {
          sendJson(res, 400, { error: 'invalid_grant_ttl', minMs: MIN_OWNER_GRANT_TTL_MS, maxMs: MAX_OWNER_GRANT_TTL_MS });
          return;
        }
        if (typeof tokenStore.getActiveClient !== 'function') {
          sendJson(res, 500, { error: 'token_store_unavailable' });
          return;
        }
        const activeClient = tokenStore.getActiveClient(clientId);
        if (!activeClient || !activeClient.ok) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: activeClient?.reason || 'client_not_active', targetSummary: clientId });
          sendJson(res, 404, { error: activeClient?.reason || 'client_not_active' });
          return;
        }
        const inv = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : null;
        const repoEntry = Array.isArray(inv?.repos)
          ? inv.repos.find(r => r && r.id === repoId && typeof r.path === 'string')
          : null;
        if (!repoEntry) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'unknown_repository', targetSummary: `${clientId}:${repoId}` });
          sendJson(res, 404, { error: 'unknown_repository' });
          return;
        }

        let canonicalPath;
        try {
          canonicalPath = canonicalizeTargetPath(repoEntry.path, 'repository', { driveProbe });
        } catch (err) {
          sendJson(res, 400, { error: err?.message || 'invalid_repository_path' });
          return;
        }
        const top = gitRead(canonicalPath, ['rev-parse', '--show-toplevel']);
        if (!top || !sameCanonicalPath(top, canonicalPath)) {
          sendJson(res, 409, { error: 'repository_root_mismatch' });
          return;
        }
        const liveBranch = gitRead(canonicalPath, ['branch', '--show-current']);
        if (!liveBranch || PROTECTED_BRANCHES.has(liveBranch.toLowerCase())) {
          recordControlAudit({ action: 'control_grant_create', decision: 'DENIED', reason: 'protected_or_detached_branch', targetSummary: `${repoId}@${liveBranch || 'detached'}` });
          sendJson(res, 409, { error: 'protected_or_detached_branch', branch: liveBranch || null });
          return;
        }

        let constraints = null;
        if (capability === 'tests.run') {
          const testOp = typeof body.testOp === 'string' ? body.testOp.trim() : '';
          if (testOp === 'npm_script') {
            const script = typeof body.script === 'string' ? body.script.trim() : '';
            if (!ALLOWED_NPM_SCRIPT_SET.has(script)) {
              sendJson(res, 400, { error: 'invalid_npm_script', allowed: [...ALLOWED_BOUNDED_NPM_SCRIPTS] });
              return;
            }
            const cwdRel = validateSafeRelativeSubpath(body.cwd === undefined ? '.' : body.cwd, { allowDot: true });
            if (!cwdRel) {
              sendJson(res, 400, { error: 'invalid_test_cwd' });
              return;
            }
            const absCwd = cwdRel === '.' ? canonicalPath : path.resolve(canonicalPath, ...cwdRel.split('/'));
            if (!isPathWithinRoot(absCwd, canonicalPath)) {
              sendJson(res, 400, { error: 'test_cwd_outside_repo' });
              return;
            }
            const pkgPath = path.join(absCwd, 'package.json');
            let recipe;
            try {
              const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
              if (!isPlainObject(pkg?.scripts) || typeof pkg.scripts[script] !== 'string' || !pkg.scripts[script].trim()) {
                sendJson(res, 400, { error: 'npm_script_not_defined_in_package_json' });
                return;
              }
              recipe = computeTestRecipeHash({
                executable: process.platform === 'win32' ? 'npm.cmd' : 'npm',
                args: ['run', script],
                cwd: absCwd,
                repoPath: canonicalPath,
                branch: liveBranch,
                packageJsonPath: pkgPath,
                testFilePath: null
              });
            } catch (err) {
              sendJson(res, 400, { error: err?.message || 'recipe_hash_failed' });
              return;
            }
            constraints = {
              recipeHash: recipe.recipeHash,
              allowedTestOps: ['npm_script'],
              allowedNpmScripts: [script],
              cwd: cwdRel
            };
          } else if (testOp === 'node_test') {
            const testPath = validateSafeRelativeSubpath(body.testPath, { allowDot: false });
            if (!testPath) {
              sendJson(res, 400, { error: 'invalid_test_path' });
              return;
            }
            const absTest = path.resolve(canonicalPath, ...testPath.split('/'));
            if (!isPathWithinRoot(absTest, canonicalPath)) {
              sendJson(res, 400, { error: 'test_path_outside_repo' });
              return;
            }
            let recipe;
            try {
              recipe = computeTestRecipeHash({
                executable: process.execPath,
                args: ['--test', testPath],
                cwd: canonicalPath,
                repoPath: canonicalPath,
                branch: liveBranch,
                packageJsonPath: null,
                testFilePath: absTest
              });
            } catch (err) {
              sendJson(res, 400, { error: err?.message || 'recipe_hash_failed' });
              return;
            }
            constraints = {
              recipeHash: recipe.recipeHash,
              allowedTestOps: ['node_test'],
              testPath
            };
          } else {
            sendJson(res, 400, { error: 'invalid_test_op', allowed: ['npm_script', 'node_test'] });
            return;
          }
        }

        const health = typeof grantStore.getStoreHealth === 'function' ? grantStore.getStoreHealth() : { status: 'OK', globalEpoch: null };
        if (health.status !== 'OK') {
          sendJson(res, 503, { error: health.reason || 'grant_store_unavailable' });
          return;
        }
        try {
          const added = grantStore.addGrant({
            clientId: activeClient.clientId,
            clientGeneration: activeClient.generation,
            rank: RISK_RANK.CONTROLLED,
            capability,
            target: { kind: 'repository', canonicalPath, branch: liveBranch },
            constraints,
            lifetime: 'temporary',
            ttlMs,
            createdBy: 'owner_control_api',
            expectedGlobalEpoch: health.globalEpoch,
            expectedClientGeneration: activeClient.generation,
            tokenStore
          });
          recordControlAudit({
            action: 'control_grant_create',
            decision: 'ALLOW',
            reason: 'owner_control_api_grant_created',
            targetSummary: `${activeClient.clientId}:${capability}:${repoId}@${liveBranch}`
          });
          sendJson(res, 201, {
            ok: true,
            grant: safeGrantView(added.grant),
            storeVersion: added.storeVersion,
            globalEpoch: added.globalEpoch
          });
        } catch (err) {
          recordControlAudit({
            action: 'control_grant_create',
            decision: 'DENIED',
            reason: err?.message || 'grant_creation_failed',
            targetSummary: `${activeClient.clientId}:${capability}:${repoId}`
          });
          sendJson(res, 400, { error: err?.message || 'grant_creation_failed' });
        }
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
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
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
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
        try { oauthStore.revokeByMapleClient(clientId); } catch {}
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
            : (code === 'idempotency_conflict' || code === 'terminal_state_immutable' || code === 'unknown_task_requires_explicit_recovery' || code === 'task_not_waiting_for_input' || code.startsWith('task_not_resumable') || code.startsWith('invalid_state_transition')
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
          let body;
          try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
            sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
            return;
          }
          const extra = assertAllowedKeys(body, ['goal', 'requestKey', 'budgets', 'plan', 'linkedJobRefs']);
          if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
          try {
            const resCreate = taskEngine.createTask(body, ownerCtx);
            if (resCreate.created && agentLoop && typeof agentLoop.enqueue === 'function') {
              void Promise.resolve().then(() => agentLoop.enqueue(resCreate.task.taskId, ownerCtx)).catch(() => {});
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

      const taskActionMatch = p.match(/^\/api\/v1\/tasks\/(tsk_[a-f0-9]{16,32})\/(input|cancel|resume)$/);
      if (taskActionMatch) {
        if (method !== 'POST') { sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' }); return; }
        const [, taskId, action] = taskActionMatch;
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
            if (agentLoop && typeof agentLoop.enqueue === 'function') {
              void Promise.resolve().then(() => agentLoop.enqueue(task.taskId, ownerCtx)).catch(() => {});
            }
          } else if (action === 'cancel') {
            const extra = assertAllowedKeys(body, ['reason']);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            task = await taskEngine.cancelTask(taskId, body, ownerCtx);
          } else {
            const extra = assertAllowedKeys(body, []);
            if (extra) { sendJson(res, 400, { error: `unknown_field:${extra}` }); return; }
            task = taskEngine.resumeTask(taskId, ownerCtx);
            if (agentLoop && typeof agentLoop.enqueue === 'function') {
              void Promise.resolve().then(() => agentLoop.enqueue(task.taskId, ownerCtx)).catch(() => {});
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
    return new Promise(resolve => {
      server.close(() => resolve());
    });
  }

  return Object.freeze({
    listen,
    close,
    revokeAllSessions,
    getBootstrapToken: () => rawBootstrap,
    getActiveSessionCount: () => { pruneExpiredSessions(); return sessions.size; }
  });
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_SESSION_TTL_MS,
  createControlApiServer
};
