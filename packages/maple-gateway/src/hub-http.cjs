'use strict';
// Loopback-only (127.0.0.1) MCP Streamable HTTP transport for the Single Maple Hub.
// Enforces Host/Origin DNS-rebinding checks, per-client Bearer authentication,
// session ownership binding, protocol-version negotiation, request-size limits,
// optional SSE GET streams, and clean shutdown.
const crypto = require('node:crypto');
const http = require('node:http');



const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2026-07-28',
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

function decodeMcpNameHeader(value) {
  if (typeof value !== 'string' || !value) return { ok: false };
  const prefix = '=?base64?';
  const suffix = '?=';
  const hasPrefix = value.startsWith(prefix);
  const hasSuffix = value.endsWith(suffix);
  if (hasPrefix || hasSuffix) {
    if (!hasPrefix || !hasSuffix) return { ok: false };
    const encoded = value.slice(prefix.length, -suffix.length);
    if (!encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      return { ok: false };
    }
    try {
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) return { ok: false };
      return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      return { ok: false };
    }
  }
  if (!/^[\x20-\x7E\t]+$/.test(value) || value.trim() !== value) return { ok: false };
  return { ok: true, value };
}

function validateModernMcpRequest(req, msg) {
  const protocolHeader = typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'].trim() : '';
  if (protocolHeader !== '2026-07-28') return { ok: false, reason: 'protocol_version_header_missing_or_mismatched' };
  const accept = String(req.headers.accept || '').split(',').map(part => {
    const [mediaType, ...params] = part.trim().split(';');
    const qParam = params.map(p => p.trim()).find(p => /^q=/i.test(p));
    const quality = qParam ? Number(qParam.slice(2)) : 1;
    return mediaType && Number.isFinite(quality) && quality > 0 && quality <= 1
      ? mediaType.trim().toLowerCase()
      : null;
  }).filter(Boolean);
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    return { ok: false, reason: 'accept_header_must_support_json_and_sse' };
  }

  const meta = msg?.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
    ? msg.params._meta
    : null;
  if (!meta || meta['io.modelcontextprotocol/protocolVersion'] !== '2026-07-28') {
    return { ok: false, reason: 'protocol_version_metadata_mismatch' };
  }

  const clientCapabilities = meta['io.modelcontextprotocol/clientCapabilities'];
  if (!clientCapabilities || typeof clientCapabilities !== 'object' || Array.isArray(clientCapabilities)) {
    return { ok: false, reason: 'client_capabilities_missing_or_invalid' };
  }
  const clientInfo = meta['io.modelcontextprotocol/clientInfo'];
  if (clientInfo !== undefined && (!clientInfo || typeof clientInfo !== 'object' || Array.isArray(clientInfo))) {
    return { ok: false, reason: 'client_info_invalid' };
  }

  const methodHeader = req.headers['mcp-method'];
  if (typeof methodHeader !== 'string' || methodHeader !== msg.method || !/^[\x21-\x7E]+$/.test(methodHeader)) {
    return { ok: false, reason: 'method_header_mismatch' };
  }

  if (['tools/call', 'resources/read', 'prompts/get'].includes(msg.method)) {
    const bodyName = msg.method === 'resources/read' ? msg.params?.uri : msg.params?.name;
    const headerName = decodeMcpNameHeader(req.headers['mcp-name']);
    if (typeof bodyName !== 'string' || !headerName.ok || headerName.value !== bodyName) {
      return { ok: false, reason: 'name_header_mismatch' };
    }
  }

  return {
    ok: true,
    metadata: {
      clientInfo: meta['io.modelcontextprotocol/clientInfo'] ?? null,
      clientCapabilities: meta['io.modelcontextprotocol/clientCapabilities'] ?? null
    }
  };
}

function decorateModernMcpReply(reply, method) {
  if (!reply || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) return reply;
  const result = {
    ...reply.result,
    resultType: reply.result.resultType || 'complete',
    ...(reply.result._meta && typeof reply.result._meta === 'object' && !Array.isArray(reply.result._meta) ? { _meta: reply.result._meta } : {})
  };
  if (['server/discover', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list', 'resources/read'].includes(method)) {
    result.ttlMs = 0;
    result.cacheScope = 'private';
  }
  return { ...reply, result };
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

  function evictIdleSessionForCapacity() {
    let candidate = null;
    for (const session of sessions.values()) {
      if ((session.activeRequests || 0) !== 0 || session.sseStreams.size !== 0) continue;
      if (!candidate || session.lastSeenAt < candidate.lastSeenAt) candidate = session;
    }
    if (!candidate) return false;
    destroySession(candidate.sessionId, candidate);
    return true;
  }

  function pruneExpiredSessions(now = Date.now()) {
    for (const [id, session] of sessions) {
      if ((session.activeRequests || 0) === 0 && session.sseStreams.size === 0 && now - session.lastSeenAt > sessionTtlMs) {
        destroySession(id, session);
      }
    }
    evictRevokedSessions();
  }

  async function handleSessionMessage(session, msg, ctx) {
    session.activeRequests += 1;
    try {
      return await runtime.handleMessage(msg, ctx);
    } finally {
      session.lastSeenAt = Date.now();
      session.activeRequests = Math.max(0, session.activeRequests - 1);
    }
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
    // Credential generation binds the requester principal; it is server-side state
    // and never client-supplied.
    const activeClient = tokenStore.getActiveClient(auth.clientId);
    const clientGeneration = activeClient.ok ? activeClient.generation : undefined;

    // Validate optional MCP-Protocol-Version header when supplied.
    const headerProtocol = req.headers['mcp-protocol-version'];
    if (headerProtocol !== undefined && !SUPPORTED_PROTOCOL_VERSIONS.includes(String(headerProtocol))) {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32022, message: 'Unsupported protocol version', data: { supported: SUPPORTED_PROTOCOL_VERSIONS, requested: String(headerProtocol) } }
      });
      return;
    }

    const isModernProtocol = String(headerProtocol || '').trim() === '2026-07-28';
    const hasModernHeaders = headerProtocol === undefined &&
      (typeof req.headers['mcp-method'] === 'string' || typeof req.headers['mcp-name'] === 'string' ||
        Object.keys(req.headers).some(name => name.toLowerCase().startsWith('mcp-param-')));
    if ((isModernProtocol || hasModernHeaders) && req.method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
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
      res.once('close', () => {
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

    const isModernRequest = isModernProtocol || hasModernHeaders ||
      msg.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === '2026-07-28';
    if (isModernRequest) {
      const validation = validateModernMcpRequest(req, msg);
      if (!validation.ok) {
        if (validation.reason === 'accept_header_must_support_json_and_sse') {
          sendJson(res, 406, { error: 'not_acceptable', required: 'application/json, text/event-stream' });
          return;
        }
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: Object.hasOwn(msg, 'id') ? msg.id : null,
          error: { code: -32020, message: 'Header mismatch: ' + validation.reason }
        });
        return;
      }
      if (!Object.hasOwn(msg, 'id')) {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Client notifications are not supported by this Streamable HTTP revision' }
        });
        return;
      }
      if (msg.method === 'initialize' || msg.method === 'notifications/initialized' || msg.method === 'ping') {
        sendJson(res, 404, {
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'method_not_found' }
        });
        return;
      }
      const ctx = Object.freeze({
        transport: 'http',
        clientId: auth.clientId,
        clientName: auth.name,
        sessionId: null,
        authenticated: true,
        clientGeneration,
        protocolVersion: '2026-07-28',
        clientInfo: validation.metadata.clientInfo,
        clientCapabilities: validation.metadata.clientCapabilities
      });
      let reply;
      try {
        if (msg.method === 'server/discover') {
          const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
          if (Object.keys(params).some(key => key !== '_meta')) {
            sendJson(res, 400, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params' } });
            return;
          }
          reply = {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
              capabilities: { tools: {} },
              instructions: 'Maple provides local automation tools. Every request is authenticated and every operation remains subject to Maple authorization.'
            }
          };
        } else {
          reply = await runtime.handleMessage(msg, ctx);
        }
      } catch {
        sendJson(res, 500, { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'request_failed' } });
        return;
      }
      const modernReply = decorateModernMcpReply(reply, msg.method);
      const statusCode = modernReply?.error?.code === -32601 ? 404 : 200;
      sendJson(res, statusCode, modernReply || { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'empty_gateway_reply' } }, {
        'MCP-Protocol-Version': '2026-07-28'
      });
      return;
    }

    pruneExpiredSessions();

    // Initialize creates a new client-bound MCP session ONLY after runtime initialization succeeds (M4).
    if (msg.method === 'initialize') {
      if (!Object.hasOwn(msg, 'id')) {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'initialize requires id' } });
        return;
      }
      if (sessions.size + pendingInitializes >= maxSessions && !evictIdleSessionForCapacity()) {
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
        authenticated: true,
        clientGeneration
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
        activeRequests: 0,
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
      clientGeneration,
      sessionId,
      authenticated: true
    });

    // Notifications (no id) return 202 Accepted.
    if (!Object.hasOwn(msg, 'id')) {
      await handleSessionMessage(session, msg, ctx);
      res.writeHead(202, {
        'Cache-Control': 'no-store',
        'Mcp-Session-Id': sessionId,
        'MCP-Protocol-Version': session.protocolVersion
      });
      res.end();
      return;
    }

    const reply = await handleSessionMessage(session, msg, ctx);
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
