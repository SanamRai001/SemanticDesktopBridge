'use strict';
// Outbound MCP Client Manager for Maple.
// Connects to configured external MCP servers over stdio (shell: false) or Streamable HTTP,
// namespaces discovered tools as `mcp.<serverId>.<toolName>`, gates every tool call through
// Maple's centralized policy evaluator, scrubs secrets from outputs, and cleans up processes.
const { spawn } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const { scrubSecrets } = require('./provider-credential-store.cjs');

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const BASELINE_ENV_KEYS = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'TEMP', 'TMP', 'NODE_ENV'];
const PROTOCOL_VERSION = '2024-11-05';

function buildMinimalEnv(envVarNames = [], secretEnv = null) {
  const out = {};
  for (const key of BASELINE_ENV_KEYS) {
    if (typeof process.env[key] === 'string') {
      out[key] = process.env[key];
    }
  }
  for (const key of envVarNames) {
    if (typeof key === 'string' && typeof process.env[key] === 'string') {
      out[key] = process.env[key];
    }
  }
  if (secretEnv && typeof secretEnv === 'object') {
    for (const [k, v] of Object.entries(secretEnv)) {
      if (/^[A-Z_][A-Z0-9_]{0,63}$/i.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = v;
      }
    }
  }
  return out;
}

function buildAuthHeaderFromSecrets(secretEnv = null) {
  if (!secretEnv || typeof secretEnv !== 'object') return null;
  if (typeof secretEnv.AUTHORIZATION === 'string' && secretEnv.AUTHORIZATION.trim()) {
    return secretEnv.AUTHORIZATION.trim();
  }
  if (typeof secretEnv.AUTH_HEADER === 'string' && secretEnv.AUTH_HEADER.trim()) {
    return secretEnv.AUTH_HEADER.trim();
  }
  const bearer = secretEnv.BEARER_TOKEN || secretEnv.ACCESS_TOKEN || secretEnv.API_KEY;
  if (typeof bearer === 'string' && bearer.trim()) {
    const trimmed = bearer.trim();
    return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
  }
  return null;
}

function secretValuesList(secretEnv = null) {
  if (!secretEnv || typeof secretEnv !== 'object') return [];
  return Object.values(secretEnv).filter(v => typeof v === 'string' && v.length >= 6);
}

function sanitizeToolList(serverId, rawTools) {
  if (!Array.isArray(rawTools)) return [];
  const out = [];
  for (const t of rawTools) {
    if (!t || typeof t !== 'object' || typeof t.name !== 'string' || !t.name.trim()) continue;
    const originalName = t.name.trim();
    out.push({
      namespacedName: `mcp.${serverId}.${originalName}`,
      originalName,
      serverId,
      description: typeof t.description === 'string' ? scrubSecrets(t.description).slice(0, 400) : '',
      inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} }
    });
  }
  return out;
}

function createStdioTransport(server, { requestTimeoutMs = DEFAULT_TIMEOUT_MS, secretEnv = null, onUnexpectedExit = null } = {}) {
  const secretValues = secretValuesList(secretEnv);
  let child = null;
  let nextId = 1;
  let stdoutBuf = '';
  let stderrTail = '';
  let closed = false;
  const pending = new Map();

  function rejectAll(reason) {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  }

  function handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const errMsg = typeof msg.error.message === 'string' ? msg.error.message : 'mcp_rpc_error';
        entry.reject(new Error(scrubSecrets(errMsg, secretValues)));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  function start() {
    if (child) return;
    child = spawn(server.command, Array.isArray(server.args) ? server.args : [], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildMinimalEnv(server.envVarNames || [], secretEnv)
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdoutBuf += chunk;
      if (stdoutBuf.length > MAX_RESPONSE_BYTES) {
        stdoutBuf = '';
        rejectAll('mcp_stdout_overflow');
        close();
        return;
      }
      let idx = stdoutBuf.indexOf('\n');
      while (idx >= 0) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        handleLine(line);
        idx = stdoutBuf.indexOf('\n');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderrTail = (stderrTail + chunk).slice(-MAX_STDERR_BYTES);
    });
    child.on('error', err => {
      const msg = scrubSecrets(err?.message || 'mcp_spawn_error');
      rejectAll(msg);
      if (!closed && typeof onUnexpectedExit === 'function') {
        onUnexpectedExit(msg);
      }
    });
    child.on('exit', (code, signal) => {
      const reason = `mcp_process_exited:${code ?? signal ?? 'unknown'}`;
      rejectAll(reason);
      child = null;
      if (!closed && typeof onUnexpectedExit === 'function') {
        onUnexpectedExit(reason);
      }
    });
  }

  function request(method, params = {}, timeoutMs = requestTimeoutMs) {
    if (!child || !child.stdin || child.killed) {
      return Promise.reject(new Error('mcp_transport_not_connected'));
    }
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`mcp_request_timeout:${method}`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(payload, 'utf8');
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(scrubSecrets(err?.message || 'mcp_stdin_write_failed')));
      }
    });
  }

  function notify(method, params = {}) {
    if (!child || !child.stdin || child.killed) return;
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n', 'utf8');
    } catch {}
  }

  function close() {
    closed = true;
    rejectAll('mcp_disconnected');
    if (child) {
      const proc = child;
      child = null;
      try { proc.stdin?.end(); } catch {}
      try { proc.kill('SIGTERM'); } catch {}
      const killTimer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
      }, 600);
      killTimer.unref?.();
    }
  }

  return {
    start,
    request,
    notify,
    close,
    getStderrTail: () => scrubSecrets(stderrTail, secretValues)
  };
}

function createHttpTransport(server, { requestTimeoutMs = DEFAULT_TIMEOUT_MS, secretEnv = null } = {}) {
  const secretValues = secretValuesList(secretEnv);
  const authHeader = buildAuthHeaderFromSecrets(secretEnv);
  let nextId = 1;
  let sessionId = null;

  function parseBody(raw, contentType) {
    const text = raw.trim();
    if (!text) return null;
    if (contentType.includes('text/event-stream')) {
      const lines = text.split(/\r?\n/);
      let lastJson = null;
      for (const line of lines) {
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data && data !== '[DONE]') {
            try { lastJson = JSON.parse(data); } catch {}
          }
        }
      }
      return lastJson;
    }
    return JSON.parse(text);
  }

  function postJsonRpc(payloadObj, timeoutMs = requestTimeoutMs, expectResponse = true) {
    let urlObj;
    try {
      urlObj = new URL(server.endpointUrl);
    } catch {
      return Promise.reject(new Error('invalid_mcp_endpoint_url'));
    }
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      return Promise.reject(new Error('invalid_mcp_endpoint_protocol'));
    }
    if (urlObj.username || urlObj.password) {
      return Promise.reject(new Error('url_embedded_credentials_forbidden'));
    }
    const body = JSON.stringify(payloadObj);
    const mod = urlObj.protocol === 'https:' ? https : http;
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(body)
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    if (authHeader) headers['Authorization'] = authHeader;

    return new Promise((resolve, reject) => {
      const req = mod.request({
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
        path: `${urlObj.pathname}${urlObj.search}`,
        method: 'POST',
        headers,
        timeout: timeoutMs
      }, res => {
        if (typeof res.headers['mcp-session-id'] === 'string') {
          sessionId = res.headers['mcp-session-id'];
        }
        const chunks = [];
        let total = 0;
        res.on('data', c => {
          total += c.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('mcp_http_response_too_large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const status = res.statusCode || 500;
          const raw = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(new Error(`mcp_http_status_${status}`));
            return;
          }
          if (!expectResponse || status === 202 || !raw.trim()) {
            resolve(null);
            return;
          }
          try {
            const parsed = parseBody(raw, String(res.headers['content-type'] || '').toLowerCase());
            if (!parsed || typeof parsed !== 'object') {
              reject(new Error('mcp_invalid_json_response'));
              return;
            }
            if (parsed.error) {
              reject(new Error(scrubSecrets(parsed.error.message || 'mcp_rpc_error', secretValues)));
              return;
            }
            resolve(parsed.result);
          } catch {
            reject(new Error('mcp_invalid_json_response'));
          }
        });
      });
      req.on('timeout', () => {
        req.destroy(new Error('mcp_http_timeout'));
      });
      req.on('error', err => {
        reject(new Error(scrubSecrets(err?.message || 'mcp_http_error', secretValues)));
      });
      req.write(body);
      req.end();
    });
  }

  return {
    start() {},
    request(method, params = {}, timeoutMs = requestTimeoutMs) {
      const id = nextId++;
      return postJsonRpc({ jsonrpc: '2.0', id, method, params }, timeoutMs, true);
    },
    notify(method, params = {}) {
      void postJsonRpc({ jsonrpc: '2.0', method, params }, Math.min(requestTimeoutMs, 3000), false).catch(() => {});
    },
    close() {
      sessionId = null;
    },
    getStderrTail: () => ''
  };
}

function createOutboundMcpManager({
  configStore,
  authzEngine = null,
  auditLogger = null,
  resolveServerSecrets = null,
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now()
} = {}) {
  if (!configStore || typeof configStore.listOutboundServers !== 'function') {
    throw new TypeError('config_store_required');
  }

  let secretResolver = typeof resolveServerSecrets === 'function' ? resolveServerSecrets : null;

  function setSecretResolver(fn) {
    secretResolver = typeof fn === 'function' ? fn : null;
  }

  function resolveSecretsSafe(serverId) {
    if (!secretResolver) return null;
    try {
      const res = secretResolver(serverId);
      return res && typeof res === 'object' && !Array.isArray(res) ? res : null;
    } catch {
      return null;
    }
  }

  // serverId -> { status, transport, serverInfo, tools, lastError, connectedAt, lastCheckedAt }
  const connections = new Map();

  function auditEvent({ action, serverId, tool = null, decision = 'ALLOW', reason = null }) {
    if (!auditLogger || typeof auditLogger.recordAuthzDecision !== 'function') return;
    try {
      auditLogger.recordAuthzDecision({
        clientId: 'owner-control-center',
        clientGeneration: 1,
        transport: 'outbound-mcp',
        sessionId: null,
        tool: tool || action,
        capability: 'mcp.outbound.call',
        riskRank: 2,
        autonomyMode: null,
        decision,
        approvalMode: 'OWNER_CONTROL_API',
        reason,
        targetSummary: serverId
      });
    } catch {}
  }

  function getServerStatusView(server) {
    const conn = connections.get(server.serverId);
    return {
      serverId: server.serverId,
      name: server.name,
      transport: server.transport,
      enabled: server.enabled,
      status: conn ? conn.status : 'disconnected',
      serverInfo: conn?.serverInfo || null,
      toolCount: conn ? conn.tools.length : 0,
      tools: conn ? conn.tools : [],
      lastError: conn?.lastError || null,
      connectedAt: conn?.connectedAt || null,
      lastCheckedAt: conn?.lastCheckedAt || null
    };
  }

  function listStatus() {
    const servers = configStore.listOutboundServers();
    return servers.map(getServerStatusView);
  }

  function disconnectServer(serverId) {
    const conn = connections.get(serverId);
    if (conn) {
      try { conn.transport?.close(); } catch {}
      connections.delete(serverId);
      auditEvent({ action: 'mcp_outbound_disconnect', serverId, decision: 'ALLOW', reason: 'owner_disconnected' });
    }
    const server = configStore.getOutboundServer(serverId);
    return server ? getServerStatusView(server) : { serverId, status: 'disconnected', toolCount: 0, tools: [] };
  }

  async function connectServer(serverId) {
    const server = configStore.getOutboundServer(serverId);
    if (!server) throw new Error('outbound_server_not_found');
    if (!server.enabled) throw new Error('outbound_server_disabled');

    disconnectServer(serverId);
    const state = {
      status: 'connecting',
      transport: null,
      serverInfo: null,
      tools: [],
      lastError: null,
      connectedAt: null,
      lastCheckedAt: now()
    };
    connections.set(serverId, state);

    const secretEnv = resolveSecretsSafe(serverId);
    const secretValues = secretValuesList(secretEnv);
    const transport = server.transport === 'stdio'
      ? createStdioTransport(server, {
        requestTimeoutMs,
        secretEnv,
        onUnexpectedExit: reason => {
          const cur = connections.get(serverId);
          if (cur && cur === state) {
            cur.status = 'error';
            cur.lastError = scrubSecrets(reason, secretValues);
            cur.transport = null;
          }
        }
      })
      : createHttpTransport(server, { requestTimeoutMs, secretEnv });

    state.transport = transport;
    try {
      transport.start();
      const initResult = await transport.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'maple-gateway', version: '1.0.0' }
      });
      transport.notify('notifications/initialized', {});
      let tools = [];
      try {
        const listed = await transport.request('tools/list', {});
        tools = sanitizeToolList(serverId, listed?.tools);
      } catch {
        tools = [];
      }
      state.status = 'connected';
      state.serverInfo = initResult?.serverInfo && typeof initResult.serverInfo === 'object'
        ? {
          name: typeof initResult.serverInfo.name === 'string' ? initResult.serverInfo.name.slice(0, 128) : server.name,
          version: typeof initResult.serverInfo.version === 'string' ? initResult.serverInfo.version.slice(0, 64) : null
        }
        : { name: server.name, version: null };
      state.tools = tools;
      state.connectedAt = now();
      state.lastCheckedAt = state.connectedAt;
      state.lastError = null;
      auditEvent({ action: 'mcp_outbound_connect', serverId, decision: 'ALLOW', reason: `connected:${tools.length}_tools` });
      return getServerStatusView(server);
    } catch (err) {
      try { transport.close(); } catch {}
      state.transport = null;
      state.status = 'error';
      state.lastError = scrubSecrets(err?.message || 'mcp_connect_failed', secretValues);
      state.lastCheckedAt = now();
      auditEvent({ action: 'mcp_outbound_connect', serverId, decision: 'DENIED', reason: state.lastError });
      throw new Error(state.lastError);
    }
  }

  async function autoConnectEnabledServers() {
    const servers = configStore.listOutboundServers().filter(s => s.enabled);
    const results = [];
    for (const server of servers) {
      try {
        const status = await connectServer(server.serverId);
        results.push({ serverId: server.serverId, ok: true, toolCount: status.toolCount });
      } catch (err) {
        results.push({ serverId: server.serverId, ok: false, error: scrubSecrets(err?.message || 'mcp_connect_failed') });
      }
    }
    return results;
  }

  async function testServer(serverId) {
    const server = configStore.getOutboundServer(serverId);
    if (!server) throw new Error('outbound_server_not_found');
    const existing = connections.get(serverId);
    if (existing && existing.status === 'connected' && existing.transport) {
      const started = now();
      const listed = await existing.transport.request('tools/list', {});
      existing.tools = sanitizeToolList(serverId, listed?.tools);
      existing.lastCheckedAt = now();
      return {
        ok: true,
        latencyMs: Math.max(0, existing.lastCheckedAt - started),
        status: getServerStatusView(server)
      };
    }
    const started = now();
    const secretEnv = resolveSecretsSafe(serverId);
    const transport = server.transport === 'stdio'
      ? createStdioTransport(server, { requestTimeoutMs, secretEnv })
      : createHttpTransport(server, { requestTimeoutMs, secretEnv });
    try {
      transport.start();
      const initRes = await transport.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'maple-gateway', version: '1.0.0' }
      });
      transport.notify('notifications/initialized', {});
      const listed = await transport.request('tools/list', {});
      const tools = sanitizeToolList(serverId, listed?.tools);
      const latencyMs = Math.max(0, now() - started);
      return {
        ok: true,
        latencyMs,
        serverInfo: initRes?.serverInfo || null,
        toolCount: tools.length,
        tools
      };
    } finally {
      try { transport.close(); } catch {}
    }
  }

  function listTools(serverId = null) {
    if (serverId) {
      const conn = connections.get(serverId);
      return conn ? conn.tools : [];
    }
    const all = [];
    for (const conn of connections.values()) {
      if (conn.status === 'connected') {
        all.push(...conn.tools);
      }
    }
    return all;
  }

  async function callTool(serverId, toolName, args = {}, { ownerConfirmed = false } = {}) {
    const server = configStore.getOutboundServer(serverId);
    if (!server) throw new Error('outbound_server_not_found');
    const conn = connections.get(serverId);
    if (!conn || conn.status !== 'connected' || !conn.transport) {
      throw new Error('outbound_server_not_connected');
    }
    const cleanTool = typeof toolName === 'string' ? toolName.trim() : '';
    if (!cleanTool) throw new Error('invalid_tool_name');
    const namespacedTool = `mcp.${serverId}.${cleanTool}`;
    let domain = null;
    if (server.transport === 'http' && server.endpointUrl) {
      try { domain = new URL(server.endpointUrl).hostname; } catch {}
    }

    if (authzEngine && typeof authzEngine.evaluateCentralPolicy === 'function') {
      const evalRes = authzEngine.evaluateCentralPolicy({
        tool: namespacedTool,
        capability: 'mcp.outbound.call',
        domain,
        args: args && typeof args === 'object' ? args : {}
      });
      if (evalRes?.decision === 'DENY') {
        auditEvent({ action: 'mcp_outbound_call', serverId, tool: namespacedTool, decision: 'DENIED', reason: evalRes.reason || 'policy_denied' });
        return {
          ok: false,
          status: 'DENIED',
          decision: 'DENY',
          reason: evalRes.reason || 'policy_denied',
          tool: namespacedTool
        };
      }
      if (evalRes?.decision !== 'ALLOW' && !ownerConfirmed) {
        auditEvent({ action: 'mcp_outbound_call', serverId, tool: namespacedTool, decision: 'ASK', reason: evalRes?.reason || 'owner_confirmation_required' });
        return {
          ok: false,
          status: 'APPROVAL_REQUIRED',
          decision: 'ASK',
          reason: evalRes?.reason || 'owner_confirmation_required',
          tool: namespacedTool
        };
      }
    } else if (!ownerConfirmed) {
      return {
        ok: false,
        status: 'APPROVAL_REQUIRED',
        decision: 'ASK',
        reason: 'owner_confirmation_required',
        tool: namespacedTool
      };
    }

    const result = await conn.transport.request('tools/call', {
      name: cleanTool,
      arguments: args && typeof args === 'object' ? args : {}
    });
    auditEvent({ action: 'mcp_outbound_call', serverId, tool: namespacedTool, decision: 'ALLOW', reason: 'executed' });
    const secretValues = secretValuesList(resolveSecretsSafe(serverId));
    const scrubbed = JSON.parse(scrubSecrets(JSON.stringify(result ?? null), secretValues));
    return {
      ok: true,
      status: 'EXECUTED',
      tool: namespacedTool,
      result: scrubbed
    };
  }

  function shutdown() {
    for (const serverId of [...connections.keys()]) {
      disconnectServer(serverId);
    }
  }

  return Object.freeze({
    setSecretResolver,
    listStatus,
    connectServer,
    autoConnectEnabledServers,
    disconnectServer,
    testServer,
    listTools,
    callTool,
    shutdown
  });
}

module.exports = {
  createOutboundMcpManager
};
