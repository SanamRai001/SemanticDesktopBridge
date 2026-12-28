#!/usr/bin/env node
'use strict';
// Minimal stdio-to-Streamable-HTTP bridge for MCP clients that only speak stdio
// (e.g., Claude Desktop) to connect to the Single Maple Hub on 127.0.0.1.
// Strictly refuses non-loopback URLs and never logs Bearer tokens.
const fs = require('node:fs');
const http = require('node:http');
const readline = require('node:readline');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function validateLoopbackUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('invalid_hub_url');
  }
  if (u.protocol !== 'http:' || !LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
    throw new Error('non_loopback_hub_url_rejected');
  }
  return u;
}

function loadToken({ tokenFile, envToken }) {
  if (tokenFile) {
    const st = fs.lstatSync(tokenFile);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) {
      throw new Error('invalid_token_file');
    }
    const token = fs.readFileSync(tokenFile, 'utf8').trim();
    if (!token) throw new Error('empty_token_file');
    return token;
  }
  if (typeof envToken === 'string' && envToken.trim()) {
    return envToken.trim();
  }
  throw new Error('missing_hub_token');
}

function httpRequest(urlObj, { method, headers, body = null, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port || 80,
      path: urlObj.pathname + urlObj.search,
      method,
      headers,
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('hub_request_timeout'));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function createStdioHttpProxy({
  url,
  token,
  input = process.stdin,
  output = process.stdout
} = {}) {
  const urlObj = validateLoopbackUrl(url);
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('missing_hub_token');
  }
  const authHeader = `Bearer ${token.trim()}`;

  let sessionId = null;
  let protocolVersion = null;
  let lastInitializeMsg = null;
  let queue = Promise.resolve();
  let closed = false;

  const writeOut = msg => {
    if (!msg || output.destroyed || !output.writable) return;
    try {
      output.write(JSON.stringify(msg) + '\n');
    } catch {}
  };

  async function postToHub(msg) {
    const isInit = msg.method === 'initialize';
    if (isInit) {
      sessionId = null;
      protocolVersion = null;
      lastInitializeMsg = msg;
    }
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Authorization': authHeader
    };
    if (!isInit && sessionId) headers['Mcp-Session-Id'] = sessionId;
    if (!isInit && protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;

    const payload = JSON.stringify(msg);
    headers['Content-Length'] = Buffer.byteLength(payload);

    const res = await httpRequest(urlObj, { method: 'POST', headers, body: payload });
    if (typeof res.headers['mcp-session-id'] === 'string' && res.headers['mcp-session-id']) {
      sessionId = res.headers['mcp-session-id'];
    }
    if (typeof res.headers['mcp-protocol-version'] === 'string' && res.headers['mcp-protocol-version']) {
      protocolVersion = res.headers['mcp-protocol-version'];
    }
    return res;
  }

  async function forwardOne(msg, { retried = false } = {}) {
    try {
      const res = await postToHub(msg);
      if (res.statusCode === 404 && !retried && msg.method !== 'initialize' && lastInitializeMsg) {
        // Session expired (e.g. 30m idle TTL or Hub restart): transparently re-initialize once and retry.
        sessionId = null;
        protocolVersion = null;
        const initRes = await postToHub(lastInitializeMsg);
        if (initRes.statusCode >= 200 && initRes.statusCode < 300 && sessionId) {
          await postToHub({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
          return forwardOne(msg, { retried: true });
        }
      }
      if (res.statusCode === 202 || !Object.hasOwn(msg, 'id')) {
        return;
      }
      if (res.statusCode >= 200 && res.statusCode < 300) {
        try {
          writeOut(JSON.parse(res.body));
        } catch {
          writeOut({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'invalid_hub_json_response' } });
        }
        return;
      }
      writeOut({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: `hub_http_error:${res.statusCode}` } });
    } catch (err) {
      if (Object.hasOwn(msg, 'id')) {
        writeOut({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: err?.message || 'hub_connection_failed' } });
      }
    }
  }

  async function terminateSession() {
    if (!sessionId) return;
    const sid = sessionId;
    sessionId = null;
    try {
      await httpRequest(urlObj, {
        method: 'DELETE',
        headers: {
          'Authorization': authHeader,
          'Mcp-Session-Id': sid
        },
        timeoutMs: 3000
      });
    } catch {}
  }

  function start() {
    if (output.on) output.on('error', () => {});
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', line => {
      if (closed || Buffer.byteLength(line) > 1024 * 1024) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      queue = queue.then(() => forwardOne(msg));
    });
    const done = new Promise(resolve => {
      rl.on('close', () => {
        closed = true;
        void queue.finally(() => terminateSession()).finally(resolve);
      });
    });
    return { rl, done, terminateSession };
  }

  return Object.freeze({ start, terminateSession, getSessionId: () => sessionId });
}

if (require.main === module) {
  const parseArg = flag => {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : null;
  };
  const url = parseArg('--url') || process.env.MAPLE_HUB_URL || 'http://127.0.0.1:47821/mcp';
  const tokenFile = parseArg('--token-file') || process.env.MAPLE_HUB_TOKEN_FILE || null;
  const envToken = process.env.MAPLE_HUB_TOKEN || null;
  delete process.env.MAPLE_HUB_TOKEN;

  try {
    const token = loadToken({ tokenFile, envToken });
    const proxy = createStdioHttpProxy({ url, token });
    const { done } = proxy.start();
    const stop = () => { void proxy.terminateSession().finally(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    void done.then(() => process.exit(0));
  } catch (err) {
    process.stderr.write(`[Maple Hub Proxy] ${err?.message || 'startup_failed'}\n`);
    process.exit(2);
  }
}

module.exports = { createStdioHttpProxy, validateLoopbackUrl, loadToken };
