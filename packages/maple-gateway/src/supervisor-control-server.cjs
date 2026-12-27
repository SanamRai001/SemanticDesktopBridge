'use strict';
// Supervisor-owned lifecycle control endpoint (Phase 4).
//
// This server is the ONLY lifecycle authority reachable while the Gateway is stopped. It lives in
// the unified supervisor process, binds to loopback only, and is deliberately separate from the
// Hub Control API (which is unavailable when the Gateway is down).
//
// Security invariants:
// - 256-bit bearer token per supervisor run, stored owner-only at <state>\supervisor-control.token.
// - The token is never returned to callers, logged, or placed in a URL/argv.
// - Exact Host + Origin, POST content-type + X-Maple-Lifecycle header, 4 KiB body limit.
// - Stop/Restart/Shutdown require an explicit {"confirm":true} body; confirmation never replaces auth.
// - Only the five supported routes exist. Unknown paths are rejected without forwarding.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const {
  verifyOwnerOnlyAcl,
  writeAtomicProtectedFile
} = require('./hub-tokens.cjs');

const DEFAULT_LIFECYCLE_PORT = 47824;
const TOKEN_FILE_NAME = 'supervisor-control.token';
const TOKEN_BYTES = 32; // 256 bits
const TOKEN_HEX_RE = /^[0-9a-f]{64}$/;
const MAX_BODY_BYTES = 4096;
const MAX_AUDIT_BYTES = 256 * 1024;
// Remediation A.1 (F2): upper bound for draining the loopback lifecycle listener during
// supervisor shutdown. Local responses are tiny, so two seconds is generous while still
// guaranteeing that a hung or half-open client cannot keep a stopped supervisor alive.
const DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS = 2000;

function defaultLifecycleTokenPath(stateDir) {
  return path.join(stateDir, TOKEN_FILE_NAME);
}

function constantTimeEquals(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  // Hash both values so the comparison is fixed-length and length does not leak.
  const a = crypto.createHash('sha256').update(left, 'utf8').digest();
  const b = crypto.createHash('sha256').update(right, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function bearerToken(headerValue) {
  if (typeof headerValue !== 'string') return null;
  const match = headerValue.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

function createLifecycleTokenStore({
  stateDir = null,
  tokenPath = null,
  fsImpl = fs,
  writeFile = writeAtomicProtectedFile,
  verifyAcl = verifyOwnerOnlyAcl,
  randomBytes = size => crypto.randomBytes(size)
} = {}) {
  if (!stateDir && !tokenPath) throw new Error('lifecycle_token_state_dir_required');
  const resolvedPath = path.resolve(tokenPath || defaultLifecycleTokenPath(stateDir));

  function ensure() {
    const token = randomBytes(TOKEN_BYTES).toString('hex');
    if (!TOKEN_HEX_RE.test(token)) throw new Error('lifecycle_token_generation_failed');
    writeFile(resolvedPath, token + '\n');
    return token;
  }

  function read() {
    try {
      const st = fsImpl.lstatSync(resolvedPath);
      if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_rejected' };
      if (!st.isFile()) return { ok: false, reason: 'invalid_type' };
      if (st.size <= 0 || st.size > 256) return { ok: false, reason: 'invalid_size' };
      const raw = fsImpl.readFileSync(resolvedPath, 'utf8').trim();
      if (!TOKEN_HEX_RE.test(raw)) return { ok: false, reason: 'invalid_token' };
      const acl = verifyAcl(resolvedPath);
      if (!acl || acl.ok !== true) return { ok: false, reason: `acl_${acl?.reason || 'unverified'}` };
      return { ok: true, token: raw };
    } catch (err) {
      return { ok: false, reason: err?.code === 'ENOENT' ? 'missing' : `read_failed_${err?.code || 'unknown'}` };
    }
  }

  function remove() {
    try {
      if (!fsImpl.existsSync(resolvedPath)) return { ok: true, removed: false, reason: 'missing' };
      fsImpl.unlinkSync(resolvedPath);
      return { ok: true, removed: true };
    } catch (err) {
      return { ok: false, removed: false, reason: err?.code || 'unlink_failed' };
    }
  }

  return Object.freeze({ path: resolvedPath, ensure, read, remove });
}

const AUDIT_FIELDS = Object.freeze([
  'ts', 'action', 'route', 'decision', 'code', 'httpStatus', 'transitionId',
  'supervisorPid', 'gatewayPid', 'nativeChildPid', 'gatewayState', 'supervisorState', 'detail'
]);

// Bounded, owner-only lifecycle JSONL audit. It records decisions and state only; never headers,
// bodies, credentials or environment values.
function createLifecycleAuditLog({
  filePath,
  maxBytes = MAX_AUDIT_BYTES,
  fsImpl = fs,
  writeFile = writeAtomicProtectedFile,
  now = Date.now
} = {}) {
  if (!filePath) throw new Error('lifecycle_audit_path_required');
  const resolvedPath = path.resolve(filePath);

  function ensureFile() {
    if (fsImpl.existsSync(resolvedPath)) return;
    fsImpl.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
    writeFile(resolvedPath, '');
  }

  function rotateIfNeeded() {
    let size = 0;
    try { size = fsImpl.statSync(resolvedPath).size; } catch { size = 0; }
    if (size < maxBytes) return;
    const backup = `${resolvedPath}.1`;
    try { fsImpl.unlinkSync(backup); } catch {}
    try { fsImpl.renameSync(resolvedPath, backup); } catch {}
    writeFile(resolvedPath, '');
  }

  function record(event = {}) {
    try {
      ensureFile();
      rotateIfNeeded();
      const safe = { ts: now() };
      for (const key of AUDIT_FIELDS) {
        if (key === 'ts') continue;
        if (event[key] !== undefined && event[key] !== null) safe[key] = event[key];
      }
      fsImpl.appendFileSync(resolvedPath, JSON.stringify(safe) + '\n', { encoding: 'utf8' });
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.code || 'audit_write_failed' };
    }
  }

  return Object.freeze({ path: resolvedPath, record });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function lifecycleError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function statusForError(err) {
  const code = err?.code || 'lifecycle_failed';
  if (['gateway_already_running', 'lifecycle_transition_in_progress', 'port_in_use',
    'supervisor_unavailable', 'supervisor_shutting_down', 'unsupported_lifecycle_route'].includes(code)) {
    return 409;
  }
  if (['invalid_lifecycle_request', 'missing_lifecycle_header',
    'invalid_lifecycle_header', 'unsupported_media_type', 'invalid_json', 'unexpected_field',
    'confirmation_required', 'invalid_confirm'].includes(code)) {
    return 400;
  }
  if (code === 'lifecycle_body_too_large') return 413;
  if (code === 'lifecycle_start_failed' || code === 'native_child_not_ready') return 503;
  return 500;
}

function routeKey(method, pathname) {
  if (pathname === '/lifecycle/status') return method === 'GET' ? 'status' : null;
  const match = pathname.match(/^\/lifecycle\/(start|stop|restart|full-restart|shutdown|tunnel-start|tunnel-stop)$/);
  if (!match) return null;
  return method === 'POST' ? match[1] : null;
}

function createSupervisorControlServer({
  host = '127.0.0.1',
  port = DEFAULT_LIFECYCLE_PORT,
  token,
  expectedOrigin,
  actions = {},
  audit = null,
  onLog = () => {},
  onShutdown = null,
  onFullRestart = null,
  maxBodyBytes = MAX_BODY_BYTES,
  now = Date.now,
  createServer = http.createServer
} = {}) {
  if (typeof token !== 'string' || !TOKEN_HEX_RE.test(token)) {
    throw new Error('lifecycle_token_required');
  }
  if (typeof expectedOrigin !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(expectedOrigin)) {
    throw new Error('lifecycle_expected_origin_required');
  }
  if (host !== '127.0.0.1') {
    throw new Error('lifecycle_loopback_bind_required');
  }

  let boundPort = port;
  let expectedHost = `127.0.0.1:${port}`;
  let closing = false;

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  function auditRecord(event) {
    if (!audit) return;
    const result = audit.record(event);
    if (result && result.ok === false) onLog(`[Maple Lifecycle] audit write failed: ${result.reason}`);
  }

  function stateSnapshot() {
    try {
      return typeof actions.getState === 'function' ? actions.getState() : {};
    } catch {
      return {};
    }
  }

  // Remediation A.1 (F1): shutdown finalization must not depend on the client receiving the
  // response. The hook is armed only after the shutdown action resolved, and fires on the first of
  // 'finish' (response delivered) or 'close' (client aborted / connection dropped). An already
  // finished or destroyed response fires immediately. A shared flag plus listener cleanup keeps
  // finalization at exactly one invocation even if both events are emitted.
  function armResponseHook(res, result, hookFn, label) {
    let fired = false;
    function cleanup() {
      res.removeListener('finish', fire);
      res.removeListener('close', fire);
    }
    function fire() {
      if (fired) return;
      fired = true;
      cleanup();
      try {
        const pending = hookFn(result);
        if (pending && typeof pending.then === 'function') {
          pending.catch(err => onLog(`[Maple Lifecycle] ${label} hook failed: ${err?.message || 'unknown'}`));
        }
      } catch (err) {
        onLog(`[Maple Lifecycle] ${label} hook failed: ${err?.message || 'unknown'}`);
      }
    }
    if (res.writableFinished === true || res.destroyed === true) {
      fire();
      return;
    }
    res.once('finish', fire);
    res.once('close', fire);
  }

  function recordDecision({ req, action, decision, code, httpStatus, transitionId, detail }) {
    const state = stateSnapshot();
    auditRecord({
      action: action || null,
      route: req?.url ? String(req.url).split('?')[0] : null,
      decision,
      code: code || null,
      httpStatus,
      transitionId: transitionId || null,
      supervisorPid: process.pid,
      gatewayPid: state?.gateway?.pid ?? null,
      nativeChildPid: state?.nativeChild?.pid ?? null,
      gatewayState: state?.gateway?.state ?? null,
      supervisorState: state?.supervisor?.state ?? null,
      detail: detail || null
    });
  }

  function deny(req, res, status, code, action = null) {
    sendJson(res, status, { ok: false, action, decision: 'denied', code });
    recordDecision({ req, action, decision: 'denied', code, httpStatus: status });
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let total = 0;
      let rejected = false;
      const chunks = [];
      req.on('data', chunk => {
        total += chunk.length;
        if (rejected) return;
        if (total > maxBodyBytes) {
          rejected = true;
          reject(lifecycleError('lifecycle_body_too_large', `body_limit_${maxBodyBytes}`));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (rejected) return;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', () => {
        if (rejected) return;
        rejected = true;
        reject(lifecycleError('invalid_lifecycle_request', 'request_stream_error'));
      });
    });
  }

  function validateEnvelope(req) {
    if (req.headers.host !== expectedHost) {
      return { ok: false, status: 403, code: 'invalid_host_header' };
    }
    if (req.headers.origin !== expectedOrigin) {
      return { ok: false, status: 403, code: 'invalid_origin_header' };
    }
    const provided = bearerToken(req.headers.authorization);
    if (!provided || !constantTimeEquals(provided, token)) {
      return { ok: false, status: 401, code: 'unauthorized' };
    }
    return { ok: true };
  }

  async function handleRequest(req, res) {
    const pathname = String(req.url || '').split('?')[0];
    const key = routeKey(req.method, pathname);

    if (!pathname.startsWith('/lifecycle/')) {
      deny(req, res, 404, 'unsupported_lifecycle_route');
      return;
    }
    if (!key) {
      const unsupportedMethod = ['/lifecycle/status'].includes(pathname) ||
        /^\/lifecycle\/(start|stop|restart|full-restart|shutdown|tunnel-start|tunnel-stop)$/.test(pathname);
      deny(req, res, unsupportedMethod ? 405 : 404, unsupportedMethod ? 'method_not_allowed' : 'unsupported_lifecycle_route');
      return;
    }

    const envelope = validateEnvelope(req);
    if (!envelope.ok) {
      deny(req, res, envelope.status, envelope.code, key === 'status' ? 'status' : key);
      return;
    }

    let body = {};
    if (req.method === 'POST') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.startsWith('application/json')) {
        deny(req, res, 415, 'unsupported_media_type', key);
        return;
      }
      if (String(req.headers['x-maple-lifecycle'] || '') !== '1') {
        deny(req, res, 400, 'missing_lifecycle_header', key);
        return;
      }
      let raw;
      try {
        raw = await readBody(req);
      } catch (err) {
        deny(req, res, err.code === 'lifecycle_body_too_large' ? 413 : 400, err.code || 'invalid_lifecycle_request', key);
        return;
      }
      raw = raw.trim();
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw);
        } catch {
          deny(req, res, 400, 'invalid_json', key);
          return;
        }
      } else {
        body = {};
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        deny(req, res, 400, 'invalid_lifecycle_request', key);
        return;
      }
      const keys = Object.keys(body);
      if (keys.some(field => field !== 'confirm')) {
        deny(req, res, 400, 'unexpected_field', key);
        return;
      }
      if ('confirm' in body && typeof body.confirm !== 'boolean') {
        deny(req, res, 400, 'invalid_confirm', key);
        return;
      }
      if (key !== 'start' && body.confirm !== true) {
        deny(req, res, 400, 'confirmation_required', key);
        return;
      }
    }

    if (key === 'status') {
      try {
        const state = typeof actions.status === 'function' ? actions.status() : stateSnapshot();
        sendJson(res, 200, { ok: true, action: 'status', decision: 'reported', state });
        recordDecision({ req, action: 'status', decision: 'reported', httpStatus: 200 });
      } catch (err) {
        sendJson(res, 503, { ok: false, action: 'status', code: 'status_unavailable' });
        recordDecision({ req, action: 'status', decision: 'failed', code: 'status_unavailable', httpStatus: 503 });
      }
      return;
    }

    const actionFn = actions[key];
    if (typeof actionFn !== 'function') {
      deny(req, res, 409, 'supervisor_unavailable', key);
      return;
    }

    try {
      const result = await actionFn();
      const state = result?.state || stateSnapshot();
      const outcome = result?.outcome && typeof result.outcome === 'object' ? result.outcome : null;
      const payload = {
        ok: true,
        action: key,
        decision: result?.decision || 'completed',
        transitionId: result?.transitionId || crypto.randomUUID(),
        state,
        ...(outcome ? { outcome } : {}),
        ...(result?.reauthenticationRequired === true ? { reauthenticationRequired: true } : {})
      };
      // Arm before writing the response so an abort between action completion and response
      // delivery still reaches finalization; the hook itself cannot run before the action resolved.
      if (key === 'shutdown' && typeof onShutdown === 'function') {
        armResponseHook(res, result, onShutdown, 'shutdown');
      } else if (key === 'full-restart' && typeof onFullRestart === 'function') {
        armResponseHook(res, result, onFullRestart, 'full-restart');
      }
      // A destroyed response has nobody to deliver to; the hook above already fired (or will fire
      // on 'close'). Avoid writing to a dead socket.
      if (!res.destroyed) sendJson(res, 200, payload);
      recordDecision({
        req,
        action: key,
        decision: payload.decision,
        httpStatus: 200,
        transitionId: payload.transitionId,
        // F3: audit detail follows the decision, not an always-false legacy flag.
        detail: outcome
          ? String(payload.decision === 'stop_unconfirmed' || outcome.graceful === false ? 'outcome_unconfirmed' : 'outcome_confirmed')
          : null
      });
    } catch (err) {
      const code = err?.code || 'lifecycle_failed';
      const status = statusForError(err);
      sendJson(res, status, {
        ok: false,
        action: key,
        decision: 'failed',
        code,
        ...(code === 'lifecycle_transition_in_progress' || code === 'gateway_already_running'
          ? { state: stateSnapshot() }
          : {})
      });
      recordDecision({
        req,
        action: key,
        decision: 'failed',
        code,
        httpStatus: status,
        detail: String(err?.message || '').slice(0, 200) || null
      });
    }
  }

  function start() {
    if (closing) return Promise.reject(lifecycleError('supervisor_shutting_down'));
    return new Promise((resolve, reject) => {
      const onError = err => {
        server.removeListener('listening', onListening);
        const code = err?.code || 'listen_failed';
        reject(lifecycleError(
          'port_in_use',
          `lifecycle_port_in_use:${host}:${port}:${code}`
        ));
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const address = server.address();
        boundPort = address && typeof address === 'object' ? address.port : port;
        expectedHost = `127.0.0.1:${boundPort}`;
        resolve({ host, port: boundPort });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      try {
        server.listen({ host, port, exclusive: true });
      } catch (err) {
        server.removeListener('error', onError);
        reject(lifecycleError('port_in_use', `lifecycle_port_in_use:${host}:${port}:${err?.code || 'listen_threw'}`));
      }
    });
  }

  // Remediation A.1 (F2): always resolves and is bounded. Graceful close is attempted first; at the
  // deadline any remaining connections are force-closed through closeAllConnections() (Node >= 18.2)
  // so finalization cannot be held open indefinitely. When the API is unavailable the promise still
  // settles, it just cannot force the drain.
  function close({ timeoutMs = DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS } = {}) {
    closing = true;
    return new Promise(resolve => {
      if (!server.listening) {
        resolve({ closed: true, alreadyClosed: true });
        return;
      }
      const requested = Number(timeoutMs);
      const deadline = Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS;
      let settled = false;
      let timer = null;
      const settle = value => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(value);
      };
      const forceCloseConnections = () => {
        if (typeof server.closeAllConnections !== 'function') return false;
        try {
          server.closeAllConnections();
          return true;
        } catch {
          return false;
        }
      };
      timer = setTimeout(() => {
        settle({ closed: false, timedOut: true, forced: forceCloseConnections() });
      }, deadline);
      try {
        server.close(() => settle({ closed: true }));
      } catch (err) {
        forceCloseConnections();
        settle({ closed: false, error: err?.code || 'close_failed' });
        return;
      }
      try { server.closeIdleConnections?.(); } catch {}
    });
  }

  return Object.freeze({
    start,
    close,
    handler: (req, res) => { void handleRequest(req, res); },
    server,
    get port() { return boundPort; }
  });
}

module.exports = {
  DEFAULT_LIFECYCLE_PORT,
  DEFAULT_LIFECYCLE_CLOSE_TIMEOUT_MS,
  TOKEN_FILE_NAME,
  TOKEN_HEX_RE,
  MAX_BODY_BYTES,
  defaultLifecycleTokenPath,
  createLifecycleTokenStore,
  createLifecycleAuditLog,
  createSupervisorControlServer
};
