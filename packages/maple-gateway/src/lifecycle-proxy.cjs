'use strict';
// Narrow, testable Vite middleware that fronts the supervisor lifecycle endpoint.
//
// The browser never receives the lifecycle token. This proxy:
// - serves only the five supported lifecycle routes;
// - validates the intended local Control Center Host/Origin;
// - strips every client Authorization and X-Maple-* header;
// - injects the server-side bearer token and X-Maple-Lifecycle header;
// - forwards to 127.0.0.1 only, with a 4 KiB body limit;
// - never returns the token in a response.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { TOKEN_HEX_RE, defaultLifecycleTokenPath, MAX_BODY_BYTES } = require('./supervisor-control-server.cjs');

// F10.2: serialized Restart worst case:
//   recovery-idle wait 4_000 + Hub graceful shutdown 8_000 + native-child wait 2_000
//   + Hub readiness 15_000 = 29_000, plus port preflight/registry/HTTP scheduling.
// 45_000 matches the launcher/supervisor readiness budget and leaves ~16 s margin.
const LIFECYCLE_UPSTREAM_TIMEOUT_MS = 45000;

const ALLOWED_ROUTES = Object.freeze([
  { method: 'GET', path: '/supervisor/lifecycle/status' },
  { method: 'POST', path: '/supervisor/lifecycle/start' },
  { method: 'POST', path: '/supervisor/lifecycle/stop' },
  { method: 'POST', path: '/supervisor/lifecycle/restart' },
  { method: 'POST', path: '/supervisor/lifecycle/full-restart' },
  { method: 'POST', path: '/supervisor/lifecycle/shutdown' },
  { method: 'POST', path: '/supervisor/lifecycle/tunnel-start' },
  { method: 'POST', path: '/supervisor/lifecycle/tunnel-stop' }
]);

function stripHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (lower === 'authorization') continue;
    if (lower.startsWith('x-maple-')) continue;
    if (lower === 'cookie' || lower === 'proxy-authorization') continue;
    if (value === undefined) continue;
    out[key] = value;
  }
  return out;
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

function createLifecycleProxyMiddleware({
  lifecyclePort = 47824,
  lifecycleHost = '127.0.0.1',
  uiPort = 5173,
  extraAllowedHosts = [],
  extraAllowedOrigins = [],
  tokenPath = null,
  stateDir = null,
  readFile = fs.readFileSync,
  lstat = fs.lstatSync,
  requestImpl = http.request
} = {}) {
  const resolvedTokenPath = tokenPath || defaultLifecycleTokenPath(stateDir || '');
  const expectedHost = `127.0.0.1:${uiPort}`;
  const expectedOrigin = `http://127.0.0.1:${uiPort}`;
  const allowedHostSet = new Set([expectedHost, `localhost:${uiPort}`, ...(Array.isArray(extraAllowedHosts) ? extraAllowedHosts.filter(Boolean) : [])]);
  const allowedOriginSet = new Set([expectedOrigin, `http://localhost:${uiPort}`, ...(Array.isArray(extraAllowedOrigins) ? extraAllowedOrigins.filter(Boolean) : [])]);
  const upstreamHost = `${lifecycleHost}:${lifecyclePort}`;

  function readToken() {
    try {
      const st = lstat(resolvedTokenPath);
      if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > 256) {
        return { ok: false, reason: 'invalid_token_file' };
      }
      const token = String(readFile(resolvedTokenPath, 'utf8')).trim();
      if (!TOKEN_HEX_RE.test(token)) return { ok: false, reason: 'invalid_token' };
      return { ok: true, token };
    } catch (err) {
      return { ok: false, reason: err?.code === 'ENOENT' ? 'token_missing' : 'token_unreadable' };
    }
  }

  function reject(res, status, code) {
    sendJson(res, status, { ok: false, error: code });
  }

  function middleware(req, res, next) {
    const pathname = String(req.url || '').split('?')[0];
    if (!pathname.startsWith('/supervisor/')) {
      if (typeof next === 'function') next();
      return;
    }

    const route = ALLOWED_ROUTES.find(item => item.path === pathname);
    if (!route) {
      reject(res, 404, 'lifecycle_route_not_supported');
      return;
    }
    if (req.method !== route.method) {
      res.setHeader('Allow', route.method);
      reject(res, 405, 'method_not_allowed');
      return;
    }

    // Host and Origin are validated against the intended local Control Center (or explicitly configured preview host).
    if (!allowedHostSet.has(String(req.headers.host || ''))) {
      reject(res, 403, 'invalid_host_header');
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOriginSet.has(String(origin))) {
      reject(res, 403, 'invalid_origin_header');
      return;
    }
    if (route.method === 'POST' && origin === undefined) {
      reject(res, 403, 'invalid_origin_header');
      return;
    }

    const tokenResult = readToken();
    if (!tokenResult.ok) {
      // Never reveal the token path or contents.
      reject(res, 503, 'supervisor_unavailable');
      return;
    }

    if (route.method === 'POST' && req.headers['content-length'] !== undefined) {
      const declared = Number.parseInt(String(req.headers['content-length']), 10);
      if (!Number.isFinite(declared) || declared < 0) {
        reject(res, 400, 'invalid_content_length');
        return;
      }
      if (declared > MAX_BODY_BYTES) {
        reject(res, 413, 'lifecycle_body_too_large');
        return;
      }
    }

    const forwardedPath = pathname.slice('/supervisor'.length) || '/';

    const forward = bodyBuffer => {
      const headers = stripHeaders(req.headers);
      headers.host = upstreamHost;
      headers.origin = expectedOrigin;
      headers.authorization = `Bearer ${tokenResult.token}`;
      headers['x-maple-lifecycle'] = '1';
      headers.connection = 'close';
      if (route.method === 'POST') {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(bodyBuffer.length);
      }

      let timedOut = false;
      const upstreamReq = requestImpl({
        host: lifecycleHost,
        port: lifecyclePort,
        method: route.method,
        path: forwardedPath,
        headers,
        timeout: LIFECYCLE_UPSTREAM_TIMEOUT_MS
      }, upstreamRes => {
        if (timedOut) return;
        res.statusCode = upstreamRes.statusCode || 502;
        for (const [key, value] of Object.entries(upstreamRes.headers || {})) {
          const lower = key.toLowerCase();
          if (lower === 'content-security-policy' || lower === 'set-cookie') continue;
          res.setHeader(key, value);
        }
        upstreamRes.pipe(res);
      });

      upstreamReq.on('timeout', () => {
        timedOut = true;
        upstreamReq.destroy(new Error('lifecycle_upstream_timeout'));
      });
      upstreamReq.on('error', () => {
        if (!res.headersSent) {
          if (timedOut) reject(res, 504, 'lifecycle_upstream_timeout');
          else reject(res, 503, 'supervisor_unavailable');
        } else {
          res.destroy();
        }
      });
      upstreamReq.end(bodyBuffer);
    };

    if (route.method === 'POST') {
      const chunks = [];
      let received = 0;
      let rejectedBody = false;
      req.on('data', chunk => {
        if (rejectedBody) return;
        received += chunk.length;
        if (received > MAX_BODY_BYTES) {
          rejectedBody = true;
          reject(res, 413, 'lifecycle_body_too_large');
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!rejectedBody) forward(Buffer.concat(chunks));
      });
      req.on('error', () => {
        if (!rejectedBody) reject(res, 400, 'lifecycle_request_error');
      });
    } else {
      forward(Buffer.alloc(0));
    }
  }

  return middleware;
}

module.exports = {
  ALLOWED_ROUTES,
  LIFECYCLE_UPSTREAM_TIMEOUT_MS,
  createLifecycleProxyMiddleware
};
