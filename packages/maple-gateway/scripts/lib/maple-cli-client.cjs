'use strict';
// Loopback-only HTTP client and formatting utilities for the unified Maple CLI.
// Authenticates with Maple Control API (HttpOnly cookie + X-Maple-Csrf) and
// Supervisor Lifecycle API (Bearer supervisor-control.token). Never transmits tokens off loopback.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const EXIT = Object.freeze({
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  CONFIRM_OR_POLICY: 3,
  UNREACHABLE: 4
});

function defaultStateDir() {
  if (process.env.MAPLE_STATE_DIR) return path.resolve(process.env.MAPLE_STATE_DIR);
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) return path.join(localAppData, 'Maple');
  return path.join(os.homedir(), '.maple');
}

function defaultBootstrapPath() {
  if (process.env.MAPLE_CONTROL_BOOTSTRAP_FILE) return path.resolve(process.env.MAPLE_CONTROL_BOOTSTRAP_FILE);
  return path.join(defaultStateDir(), 'maple-control-bootstrap.token');
}

function defaultSupervisorTokenPath() {
  if (process.env.MAPLE_SUPERVISOR_TOKEN_FILE) return path.resolve(process.env.MAPLE_SUPERVISOR_TOKEN_FILE);
  return path.join(defaultStateDir(), 'supervisor-control.token');
}

function assertLoopbackUrl(rawUrl, fallback) {
  const value = (rawUrl || fallback || '').trim();
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Object.assign(new Error(`Invalid URL: ${value}`), { exitCode: EXIT.USAGE });
  }
  if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(u.hostname.toLowerCase())) {
    throw Object.assign(new Error('Refusing non-loopback endpoint; Maple CLI only talks to 127.0.0.1/localhost.'), { exitCode: EXIT.USAGE });
  }
  return u;
}

function readProtectedToken(filePath, label) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    throw Object.assign(new Error(`${label} token file not found at ${filePath}. Is Maple Hub running?`), { exitCode: EXIT.UNREACHABLE });
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    throw Object.assign(new Error(`Refusing unsafe ${label} token file at ${filePath}`), { exitCode: EXIT.ERROR });
  }
  const token = fs.readFileSync(filePath, 'utf8').trim();
  if (!token) {
    throw Object.assign(new Error(`${label} token file at ${filePath} is empty`), { exitCode: EXIT.ERROR });
  }
  return token;
}

function rawHttpRequest(baseUrlObj, method, routePath, { headers = {}, body = null, timeoutMs = 15000 } = {}) {
  const payload = body === null || body === undefined ? null : JSON.stringify(body);
  const reqHeaders = {
    'Host': `${baseUrlObj.hostname}:${baseUrlObj.port || 80}`,
    'Accept': 'application/json',
    ...headers
  };
  if (payload !== null) {
    reqHeaders['Content-Type'] = 'application/json';
    reqHeaders['Content-Length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: baseUrlObj.hostname,
      port: Number(baseUrlObj.port || 80),
      path: routePath,
      method,
      headers: reqHeaders,
      timeout: timeoutMs
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: res.statusCode || 0, headers: res.headers, raw, json });
      });
    });
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error(`Request timed out: ${method} ${routePath}`), { exitCode: EXIT.UNREACHABLE }));
    });
    req.on('error', err => {
      const code = err?.code === 'ECONNREFUSED' || err?.code === 'ECONNRESET' ? EXIT.UNREACHABLE : EXIT.ERROR;
      reject(Object.assign(new Error(`Cannot reach ${baseUrlObj.origin}: ${err?.message || 'connection_failed'}`), { exitCode: code }));
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function createControlClient({ url, bootstrapFile, bootstrapToken = null } = {}) {
  const baseUrl = assertLoopbackUrl(url || process.env.MAPLE_CONTROL_URL, 'http://127.0.0.1:47823');
  const tokenPath = bootstrapFile || defaultBootstrapPath();
  let cookieHeader = null;
  let csrfToken = null;

  async function login() {
    const token = bootstrapToken || readProtectedToken(tokenPath, 'Control API bootstrap');
    const res = await rawHttpRequest(baseUrl, 'POST', '/api/v1/auth/session', {
      body: { bootstrapToken: token }
    });
    if (res.status !== 200 || !res.json?.csrfToken) {
      throw Object.assign(
        new Error(`Control API login failed (${res.status}): ${res.json?.error || res.raw || 'unauthorized'}`),
        { exitCode: EXIT.ERROR }
      );
    }
    const setCookies = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie']
      : (res.headers['set-cookie'] ? [res.headers['set-cookie']] : []);
    const sidCookie = setCookies.map(c => c.split(';')[0].trim()).find(Boolean);
    if (!sidCookie) {
      throw Object.assign(new Error('Control API did not issue a session cookie'), { exitCode: EXIT.ERROR });
    }
    cookieHeader = sidCookie;
    csrfToken = res.json.csrfToken;
  }

  async function request(method, routePath, body = null, { retryAuth = true, timeoutMs = 15000 } = {}) {
    if (!cookieHeader || !csrfToken) {
      await login();
    }
    const headers = { Cookie: cookieHeader };
    if (['POST', 'PATCH', 'DELETE'].includes(method.toUpperCase())) {
      headers['X-Maple-Csrf'] = csrfToken;
    }
    const res = await rawHttpRequest(baseUrl, method.toUpperCase(), routePath, { headers, body, timeoutMs });
    if (res.status === 401 && retryAuth) {
      cookieHeader = null;
      csrfToken = null;
      return request(method, routePath, body, { retryAuth: false, timeoutMs });
    }
    if (res.status < 200 || res.status >= 300) {
      const errCode = res.json?.error || res.json?.message || res.raw || `HTTP ${res.status}`;
      const exitCode = res.status === 403 || res.status === 409 ? EXIT.CONFIRM_OR_POLICY : EXIT.ERROR;
      const err = new Error(`${errCode} (HTTP ${res.status})`);
      err.status = res.status;
      err.payload = res.json;
      err.exitCode = exitCode;
      throw err;
    }
    return res.json;
  }

  async function logout() {
    if (!cookieHeader || !csrfToken) return;
    try {
      await rawHttpRequest(baseUrl, 'POST', '/api/v1/auth/logout', {
        headers: { Cookie: cookieHeader, 'X-Maple-Csrf': csrfToken },
        body: {}
      });
    } catch {}
    cookieHeader = null;
    csrfToken = null;
  }

  async function streamSse(routePath, onEvent, { signal = null } = {}) {
    if (!cookieHeader || !csrfToken) {
      await login();
    }
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: baseUrl.hostname,
        port: Number(baseUrl.port || 80),
        path: routePath,
        method: 'GET',
        headers: {
          Host: `${baseUrl.hostname}:${baseUrl.port || 80}`,
          Accept: 'text/event-stream',
          Cookie: cookieHeader
        }
      }, res => {
        if ((res.statusCode || 0) !== 200) {
          reject(Object.assign(new Error(`SSE stream failed (HTTP ${res.statusCode})`), { exitCode: EXIT.ERROR }));
          return;
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buf += chunk;
          let idx = buf.indexOf('\n\n');
          while (idx >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let eventType = 'message';
            const dataLines = [];
            for (const line of frame.split(/\r?\n/)) {
              if (line.startsWith('event:')) eventType = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              const rawData = dataLines.join('\n');
              let parsed = rawData;
              try { parsed = JSON.parse(rawData); } catch {}
              onEvent({ event: eventType, data: parsed });
            }
            idx = buf.indexOf('\n\n');
          }
        });
        res.on('end', () => resolve());
      });
      req.on('error', err => reject(Object.assign(err, { exitCode: EXIT.UNREACHABLE })));
      if (signal) {
        signal.addEventListener('abort', () => {
          req.destroy();
          resolve();
        }, { once: true });
      }
      req.end();
    });
  }

  return {
    baseUrl,
    request,
    logout,
    streamSse
  };
}

function createLifecycleClient({ url, tokenFile } = {}) {
  const baseUrl = assertLoopbackUrl(url || process.env.MAPLE_LIFECYCLE_URL, 'http://127.0.0.1:47824');
  const resolvedTokenFile = tokenFile || defaultSupervisorTokenPath();

  async function request(method, routePath, body = null) {
    const token = readProtectedToken(resolvedTokenFile, 'Supervisor lifecycle');
    const res = await rawHttpRequest(baseUrl, method.toUpperCase(), routePath, {
      headers: { Authorization: `Bearer ${token}` },
      body
    });
    if (res.status < 200 || res.status >= 300) {
      throw Object.assign(
        new Error(`${res.json?.error || res.raw || `HTTP ${res.status}`} (HTTP ${res.status})`),
        { exitCode: EXIT.ERROR, status: res.status, payload: res.json }
      );
    }
    return res.json;
  }

  return { baseUrl, request };
}

function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq > 2) {
        const key = tok.slice(2, eq);
        const val = tok.slice(eq + 1);
        pushFlag(flags, key, val);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          pushFlag(flags, key, next);
          i++;
        } else {
          pushFlag(flags, key, true);
        }
      }
    } else if (tok === '-h') {
      flags.help = true;
    } else if (tok === '-y') {
      flags.confirm = true;
    } else {
      positionals.push(tok);
    }
  }
  return { positionals, flags };
}

function pushFlag(flags, key, val) {
  if (Object.hasOwn(flags, key)) {
    if (Array.isArray(flags[key])) flags[key].push(val);
    else flags[key] = [flags[key], val];
  } else {
    flags[key] = val;
  }
}

function flagString(flags, key, fallback = null) {
  const v = flags[key];
  if (Array.isArray(v)) return typeof v[v.length - 1] === 'string' ? v[v.length - 1] : fallback;
  return typeof v === 'string' ? v : fallback;
}

function flagList(flags, key) {
  const v = flags[key];
  if (v === undefined || v === null || v === false) return [];
  const raw = Array.isArray(v) ? v : [v];
  return raw
    .filter(x => typeof x === 'string')
    .flatMap(x => x.split(','))
    .map(s => s.trim())
    .filter(Boolean);
}

function flagBool(flags, ...keys) {
  return keys.some(k => flags[k] === true || flags[k] === 'true' || flags[k] === '1');
}

function formatTable(columns, rows) {
  if (!rows.length) return '(none)';
  const widths = columns.map(col => Math.max(
    col.label.length,
    ...rows.map(r => String(col.get(r) ?? '').length)
  ));
  const sep = widths.map(w => '-'.repeat(Math.min(w, 48))).join('  ');
  const fmtRow = vals => vals.map((v, i) => String(v).padEnd(Math.min(widths[i], 48))).join('  ');
  const lines = [
    fmtRow(columns.map(c => c.label)),
    sep,
    ...rows.map(r => fmtRow(columns.map(c => String(c.get(r) ?? ''))))
  ];
  return lines.join('\n');
}

async function ensureConfirmed(promptText, flags, io) {
  if (flagBool(flags, 'confirm', 'yes')) return true;
  const isTty = io.stdin && io.stdin.isTTY;
  if (!isTty) {
    throw Object.assign(
      new Error(`Confirmation required for: ${promptText}. Re-run with --confirm (or --preview to inspect first).`),
      { exitCode: EXIT.CONFIRM_OR_POLICY }
    );
  }
  const rl = readline.createInterface({ input: io.stdin, output: io.stderr });
  const answer = await new Promise(resolve => rl.question(`${promptText} [y/N] `, ans => { rl.close(); resolve(ans); }));
  if (!/^y(es)?$/i.test(String(answer || '').trim())) {
    throw Object.assign(new Error('Cancelled by owner.'), { exitCode: EXIT.CONFIRM_OR_POLICY });
  }
  return true;
}

module.exports = {
  EXIT,
  defaultStateDir,
  defaultBootstrapPath,
  defaultSupervisorTokenPath,
  createControlClient,
  createLifecycleClient,
  parseArgv,
  flagString,
  flagList,
  flagBool,
  formatTable,
  ensureConfirmed
};
