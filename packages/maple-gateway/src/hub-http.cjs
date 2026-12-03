'use strict';
// Loopback-only (127.0.0.1) MCP Streamable HTTP transport for the Single Maple Hub.
// Enforces Host/Origin DNS-rebinding checks, per-client Bearer authentication,
// session ownership binding, protocol-version negotiation, request-size limits,
// optional SSE GET streams, and clean shutdown.
const crypto = require('node:crypto');
const http = require('node:http');

const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05'
]);
const DEFAULT_PROTOCOL_VERSION = '2025-11-25';
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_MAX_SESSIONS = 64;
const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/i;
const LOOPBACK_ORIGIN_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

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
    if (!LOOPBACK_ORIGIN_HOSTS.has(u.hostname.toLowerCase())) return false;
    const originPort = u.port ? Number(u.port) : 80;
    if (boundPort && originPort !== boundPort) return false;
    return true;
  } catch {
    return false;
  }
}

function negotiateProtocolVersion(requested) {
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

function sendJson(res, statusCode, payload, extraHeaders = {}, onFinished = null) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  if (typeof onFinished === 'function') {
    res.end(body, onFinished);
  } else {
    res.end(body);
  }
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('payload_too_large');
        err.code = 'PAYLOAD_TOO_LARGE';
        // M2: Stop reading immediately instead of draining an unbounded chunked stream.
        req.pause();
        fail(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', err => fail(err));
  });
}

function createHubHttpServer({
  runtime,
  tokenStore,
  host = '127.0.0.1',
  port = 0,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  maxSessions = DEFAULT_MAX_SESSIONS,
  sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  revocationCheckMs = 5000,
  allowedOrigins = []
} = {}) {
  if (!runtime || typeof runtime.handleMessage !== 'function') {
    throw new TypeError('gateway_runtime_required');
  }
  if (!tokenStore || typeof tokenStore.authenticateHeader !== 'function') {
    throw new TypeError('hub_token_store_required');
  }
  if (host !== '127.0.0.1') {
    throw new Error('loopback_only_binding_required');
  }

  const sessions = new Map();
  let pendingInitializes = 0;
  let boundPort = port;
  let closed = false;

  function destroySession(id, session) {
    for (const stream of session.sseStreams) {
      try { stream.end(); } catch {}
    }
    session.sseStreams.clear();
    sessions.delete(id);
  }

  function evictRevokedSessions() {
    if (typeof tokenStore.isClientActive !== 'function') return 0;
    let evicted = 0;
    for (const [id, session] of sessions) {
      if (!tokenStore.isClientActive(session.clientId)) {
        destroySession(id, session);
        // MEDIUM-5: Clear revoked client's overlay immediately on eviction.
        runtime.overlayManager?.clearClient?.(session.clientId);
        evicted += 1;
      }
    }
    // Also prune any revoked client overlays that had zero open sessions at eviction time.
    runtime.overlayManager?.pruneInactiveClients?.(cid => tokenStore.isClientActive(cid));
    return evicted;
  }

  function pruneExpiredSessions(now = Date.now()) {
    for (const [id, session] of sessions) {
      if (now - session.lastSeenAt > sessionTtlMs) {
        destroySession(id, session);
      }
    }
    evictRevokedSessions();
  }

  const sweepIntervalMs = Math.max(50, Math.min(60000, Number.isInteger(revocationCheckMs) ? revocationCheckMs : 5000, sessionTtlMs));
  const sweepTimer = setInterval(() => pruneExpiredSessions(), sweepIntervalMs);
  sweepTimer.unref();

  async function handleRequest(req, res) {
    if (closed) {
      sendJson(res, 503, { error: 'hub_shutting_down' });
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

    let pathname;
    try {
      pathname = new URL(req.url || '/', `http://127.0.0.1:${boundPort || 80}`).pathname;
    } catch {
      sendJson(res, 400, { error: 'invalid_request_url' });
      return;
    }

    if (pathname === '/health') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      pruneExpiredSessions();
      sendJson(res, 200, {
        status: 'ok',
        transport: 'streamable-http',
        version: runtime.gatewayVersion,
        autonomyMode: runtime.autonomyMode || 'balanced',
        activeSessions: sessions.size
      });
      return;
    }

    if (pathname !== '/mcp') {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    // Authenticate every /mcp request at the transport layer.
    const auth = tokenStore.authenticateHeader(req.headers.authorization);
    if (!auth.ok) {
      sendJson(res, 401, { error: 'unauthorized', reason: auth.reason }, {
        'WWW-Authenticate': 'Bearer realm="maple-hub"'
      });
      return;
    }

    // Validate optional MCP-Protocol-Version header when supplied.
    const headerProtocol = req.headers['mcp-protocol-version'];
    if (headerProtocol !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(String(headerProtocol))) {
      sendJson(res, 400, { error: 'unsupported_protocol_version', supported: SUPPORTED_PROTOCOL_VERSIONS });
      return;
    }

    if (req.method === 'DELETE') {
      const sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
      if (!sessionId) {
        sendJson(res, 400, { error: 'missing_session_id' });
        return;
      }
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'session_not_found' });
        return;
      }
      if (session.clientId !== auth.clientId) {
        sendJson(res, 403, { error: 'session_client_mismatch' });
        return;
      }
      for (const stream of session.sseStreams) {
        try { stream.end(); } catch {}
      }
      session.sseStreams.clear();
      sessions.delete(sessionId);
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'GET') {
      const accept = String(req.headers.accept || '').toLowerCase();
      if (!accept.includes('text/event-stream')) {
        sendJson(res, 406, { error: 'not_acceptable', required: 'text/event-stream' });
        return;
      }
      const sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
      if (!sessionId) {
        sendJson(res, 400, { error: 'missing_session_id' });
        return;
      }
      pruneExpiredSessions();
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, { error: 'session_not_found' });
        return;
      }
      if (session.clientId !== auth.clientId) {
        sendJson(res, 403, { error: 'session_client_mismatch' });
        return;
      }
      session.lastSeenAt = Date.now();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Mcp-Session-Id': session.sessionId,
        'MCP-Protocol-Version': session.protocolVersion
      });
      res.write(': maple-hub-connected\n\n');
      session.sseStreams.add(res);
      req.on('close', () => {
        session.sseStreams.delete(res);
      });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST, GET, DELETE' });
      return;
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      sendJson(res, 415, { error: 'unsupported_media_type', required: 'application/json' });
      return;
    }

    const rejectOversized = () => {
      sendJson(res, 413, { error: 'payload_too_large', maxBodyBytes }, { Connection: 'close' }, () => {
        try { req.destroy(); } catch {}
      });
    };

    const declaredLength = req.headers['content-length'] ? Number(req.headers['content-length']) : 0;
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      rejectOversized();
      return;
    }

    let rawBody;
    try {
      rawBody = await readBoundedBody(req, maxBodyBytes);
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        rejectOversized();
        return;
      }
      sendJson(res, 400, { error: 'request_read_failed' });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }

    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      return;
    }

    pruneExpiredSessions();

    // Initialize creates a new client-bound MCP session ONLY after runtime initialization succeeds (M4).
    if (msg.method === 'initialize') {
      if (!Object.hasOwn(msg, 'id')) {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'initialize requires id' } });
        return;
      }
      if (sessions.size + pendingInitializes >= maxSessions) {
        sendJson(res, 503, { error: 'max_sessions_reached' });
        return;
      }
      const negotiatedVersion = negotiateProtocolVersion(msg.params?.protocolVersion);
      const sessionId = crypto.randomUUID();
      const ctx = Object.freeze({
        transport: 'http',
        clientId: auth.clientId,
        clientName: auth.name,
        sessionId,
        authenticated: true
      });
      pendingInitializes += 1;
      let reply;
      try {
        reply = await runtime.handleMessage(msg, ctx);
      } catch {
        sendJson(res, 500, { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'initialize_failed' } });
        return;
      } finally {
        pendingInitializes -= 1;
      }
      if (!reply || reply.error || !reply.result || typeof reply.result !== 'object') {
        sendJson(res, 200, reply || { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'initialize_failed' } });
        return;
      }
      const session = {
        sessionId,
        clientId: auth.clientId,
        clientName: auth.name,
        protocolVersion: negotiatedVersion,
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        sseStreams: new Set()
      };
      sessions.set(sessionId, session);
      reply.result.protocolVersion = negotiatedVersion;
      sendJson(res, 200, reply, {
        'Mcp-Session-Id': sessionId,
        'MCP-Protocol-Version': negotiatedVersion
      });
      return;
    }

    // All non-initialize requests require an active session owned by this authenticated client.
    const sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'].trim() : '';
    if (!sessionId) {
      sendJson(res, 400, { error: 'missing_session_id' });
      return;
    }
    const session = sessions.get(sessionId);
    if (!session) {
      sendJson(res, 404, { error: 'session_not_found' });
      return;
    }
    if (session.clientId !== auth.clientId) {
      sendJson(res, 403, { error: 'session_client_mismatch' });
      return;
    }
    session.lastSeenAt = Date.now();

    const ctx = Object.freeze({
      transport: 'http',
      clientId: auth.clientId,
      clientName: auth.name,
      sessionId,
      authenticated: true
    });

    // Notifications (no id) return 202 Accepted.
    if (!Object.hasOwn(msg, 'id')) {
      await runtime.handleMessage(msg, ctx);
      res.writeHead(202, {
        'Cache-Control': 'no-store',
        'Mcp-Session-Id': sessionId,
        'MCP-Protocol-Version': session.protocolVersion
      });
      res.end();
      return;
    }

    const reply = await runtime.handleMessage(msg, ctx);
    sendJson(res, 200, reply || { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'empty_gateway_reply' } }, {
      'Mcp-Session-Id': sessionId,
      'MCP-Protocol-Version': session.protocolVersion
    });
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_hub_error' });
      } else {
        try { res.end(); } catch {}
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
        resolve({ host: '127.0.0.1', port: boundPort, url: `http://127.0.0.1:${boundPort}/mcp` });
      });
    });
  }

  async function close({ shutdownRuntime = false } = {}) {
    if (closed) return;
    closed = true;
    clearInterval(sweepTimer);
    for (const [, session] of sessions) {
      for (const stream of session.sseStreams) {
        try { stream.end(); } catch {}
      }
      session.sseStreams.clear();
    }
    sessions.clear();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise(resolve => server.close(() => resolve()));
    if (shutdownRuntime) {
      await runtime.shutdown({ killChild: true });
    }
  }

  return Object.freeze({
    listen,
    close,
    evictRevokedSessions,
    getAddress: () => ({ host: '127.0.0.1', port: boundPort, url: `http://127.0.0.1:${boundPort}/mcp` }),
    getSessionCount: () => sessions.size,
    SUPPORTED_PROTOCOL_VERSIONS
  });
}

module.exports = {
  createHubHttpServer,
  isValidLoopbackHost,
  isValidLoopbackOrigin,
  negotiateProtocolVersion,
  SUPPORTED_PROTOCOL_VERSIONS,
  DEFAULT_PROTOCOL_VERSION,
  DEFAULT_MAX_BODY_BYTES
};
