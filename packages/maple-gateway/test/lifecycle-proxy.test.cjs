'use strict';
// Phase 4: narrow Vite /supervisor lifecycle proxy.
// The proxy is exercised directly with fake req/res objects and a capturing upstream, so no
// browser, Vite instance or real HTTP listener is required. The tests pin the security-relevant
// behavior: route allowlist, Host/Origin checks, credential stripping and token injection.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const {
  ALLOWED_ROUTES,
  LIFECYCLE_UPSTREAM_TIMEOUT_MS,
  createLifecycleProxyMiddleware
} = require('../src/lifecycle-proxy.cjs');

const UI_PORT = 55173;
const EXPECTED_HOST = `127.0.0.1:${UI_PORT}`;
const EXPECTED_ORIGIN = `http://127.0.0.1:${UI_PORT}`;
const TOKEN = 'a1'.repeat(32);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(__dirname, `tmp-${prefix}-`));
}

function writeTokenFile(dir, value = TOKEN) {
  const file = path.join(dir, 'supervisor-control.token');
  fs.writeFileSync(file, value + '\n');
  return file;
}

function makeReq({ method = 'GET', url = '/supervisor/lifecycle/status', headers = {} } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = headers;
  return req;
}

function makeRes() {
  const res = new EventEmitter();
  res.statusCode = 0;
  res.headers = {};
  res.body = '';
  res.headersSent = false;
  res.setHeader = (key, value) => { res.headers[String(key).toLowerCase()] = value; };
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status;
    res.headersSent = true;
    for (const [key, value] of Object.entries(headers)) res.headers[key.toLowerCase()] = value;
  };
  res.write = chunk => {
    if (chunk) res.body += chunk.toString();
    return true;
  };
  res.end = chunk => {
    if (chunk) res.body += chunk.toString();
    return res;
  };
  res.destroy = () => {};
  return res;
}

function makeCapturingUpstream() {
  const calls = [];
  const requestImpl = (options, onResponse) => {
    const upstreamReq = new EventEmitter();
    upstreamReq.chunks = [];
    upstreamReq.write = chunk => { upstreamReq.chunks.push(Buffer.from(chunk)); return true; };
    upstreamReq.destroy = () => {};
    upstreamReq.end = chunk => {
      if (chunk) upstreamReq.chunks.push(Buffer.from(chunk));
      calls.push({ options, body: Buffer.concat(upstreamReq.chunks).toString('utf8') });
      const upstreamRes = new EventEmitter();
      upstreamRes.statusCode = 200;
      upstreamRes.headers = { 'content-type': 'application/json', 'set-cookie': 'nope=1' };
      upstreamRes.pipe = dest => {
        dest.end(JSON.stringify({ ok: true, state: { gateway: { state: 'RUNNING' } } }));
      };
      onResponse(upstreamRes);
    };
    return upstreamReq;
  };
  return { calls, requestImpl };
}

function fixture({ token = TOKEN, tokenFile = null, upstream = null } = {}) {
  const dir = makeTempDir('lifecycle-proxy');
  if (token !== null && !tokenFile) tokenFile = writeTokenFile(dir, token);
  const capture = upstream || makeCapturingUpstream();
  const middleware = createLifecycleProxyMiddleware({
    lifecyclePort: 47824,
    lifecycleHost: '127.0.0.1',
    uiPort: UI_PORT,
    tokenPath: tokenFile,
    requestImpl: capture.requestImpl
  });
  return {
    dir,
    tokenFile,
    calls: capture.calls,
    middleware,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    }
  };
}

async function dispatch(middleware, spec, waitMs = 25) {
  const req = makeReq(spec);
  const res = makeRes();
  let nextCalled = false;
  middleware(req, res, () => { nextCalled = true; });
  if (spec.body !== undefined) {
    setImmediate(() => {
      req.emit('data', Buffer.from(spec.body));
      req.emit('end');
    });
  }
  await new Promise(resolve => setTimeout(resolve, waitMs));
  return { res, nextCalled, json: res.body ? JSON.parse(res.body) : null };
}

test('allowed routes are exactly the eight supported lifecycle routes', () => {
  assert.deepEqual(ALLOWED_ROUTES.map(route => `${route.method} ${route.path}`), [
    'GET /supervisor/lifecycle/status',
    'POST /supervisor/lifecycle/start',
    'POST /supervisor/lifecycle/stop',
    'POST /supervisor/lifecycle/restart',
    'POST /supervisor/lifecycle/full-restart',
    'POST /supervisor/lifecycle/shutdown',
    'POST /supervisor/lifecycle/tunnel-start',
    'POST /supervisor/lifecycle/tunnel-stop'
  ]);
});

test('non-supervisor paths fall through and unsupported supervisor routes are rejected', async () => {
  const f = fixture();
  try {
    let { nextCalled } = await dispatch(f.middleware, { url: '/api/v1/status' });
    assert.equal(nextCalled, true, 'unrelated paths must not be intercepted');

    const unsupported = await dispatch(f.middleware, { url: '/supervisor/lifecycle/exec' });
    assert.equal(unsupported.res.statusCode, 404);
    assert.equal(unsupported.json.error, 'lifecycle_route_not_supported');

    const wrongMethod = await dispatch(f.middleware, { url: '/supervisor/lifecycle/restart' });
    assert.equal(wrongMethod.res.statusCode, 405);
    assert.equal(wrongMethod.res.headers.allow, 'POST');
    assert.equal(f.calls.length, 0, 'rejected requests never reach the upstream');
  } finally {
    f.cleanup();
  }
});

test('Host and Origin are validated against the local Control Center', async () => {
  const f = fixture();
  try {
    const badHost = await dispatch(f.middleware, {
      headers: { host: 'evil.example:55173', origin: EXPECTED_ORIGIN }
    });
    assert.equal(badHost.res.statusCode, 403);
    assert.equal(badHost.json.error, 'invalid_host_header');

    const badOrigin = await dispatch(f.middleware, {
      headers: { host: EXPECTED_HOST, origin: 'http://127.0.0.1:9999' }
    });
    assert.equal(badOrigin.res.statusCode, 403);
    assert.equal(badOrigin.json.error, 'invalid_origin_header');

    const missingOrigin = await dispatch(f.middleware, {
      method: 'POST',
      url: '/supervisor/lifecycle/start',
      headers: { host: EXPECTED_HOST, 'content-length': '2' },
      body: '{}'
    });
    assert.equal(missingOrigin.res.statusCode, 403);
    assert.equal(missingOrigin.json.error, 'invalid_origin_header');
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('missing or malformed token reports supervisor_unavailable without leaking a token', async () => {
  const missing = fixture({ token: null });
  try {
    const res = await dispatch(missing.middleware, {
      headers: { host: EXPECTED_HOST, origin: EXPECTED_ORIGIN }
    });
    assert.equal(res.res.statusCode, 503);
    assert.equal(res.json.error, 'supervisor_unavailable');
    assert.equal(res.res.body.includes(TOKEN), false);
    assert.equal(missing.calls.length, 0);
  } finally {
    missing.cleanup();
  }

  const malformed = fixture({ token: 'not-a-valid-token' });
  try {
    const res = await dispatch(malformed.middleware, {
      headers: { host: EXPECTED_HOST, origin: EXPECTED_ORIGIN }
    });
    assert.equal(res.res.statusCode, 503);
    assert.equal(res.json.error, 'supervisor_unavailable');
  } finally {
    malformed.cleanup();
  }
});

test('POST strips client credentials, injects the server token and forwards the body', async () => {
  const f = fixture();
  try {
    const res = await dispatch(f.middleware, {
      method: 'POST',
      url: '/supervisor/lifecycle/restart',
      headers: {
        host: EXPECTED_HOST,
        origin: EXPECTED_ORIGIN,
        authorization: 'Bearer client-supplied-value',
        'x-maple-lifecycle': '0',
        'x-maple-anything': 'spoofed',
        cookie: 'hub_session=secret',
        'content-length': '16',
        'content-type': 'text/plain'
      },
      body: '{"confirm":true}'
    });

    assert.equal(res.res.statusCode, 200);
    assert.equal(f.calls.length, 1);
    const { options, body } = f.calls[0];
    assert.equal(options.method, 'POST');
    assert.equal(options.path, '/lifecycle/restart');
    assert.equal(options.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(options.headers['x-maple-lifecycle'], '1');
    assert.equal(options.headers['x-maple-anything'], undefined, 'client X-Maple-* headers must be stripped');
    assert.equal(options.headers.cookie, undefined, 'cookies must not be forwarded');
    assert.equal(options.headers.host, '127.0.0.1:47824');
    assert.equal(options.headers.origin, EXPECTED_ORIGIN);
    assert.equal(options.headers['content-type'], 'application/json');
    assert.equal(body, '{"confirm":true}');
    assert.equal(res.res.body.includes(TOKEN), false, 'the token must never appear in a browser response');
    assert.equal(res.res.headers['set-cookie'], undefined, 'upstream cookies must not be relayed');
  } finally {
    f.cleanup();
  }
});

test('GET status forwards a token-bearing request with no body', async () => {
  const f = fixture();
  try {
    const res = await dispatch(f.middleware, {
      headers: {
        host: EXPECTED_HOST,
        origin: EXPECTED_ORIGIN,
        authorization: 'Bearer client-supplied-value'
      }
    });
    assert.equal(res.res.statusCode, 200);
    assert.equal(f.calls.length, 1);
    const { options, body } = f.calls[0];
    assert.equal(options.method, 'GET');
    assert.equal(options.path, '/lifecycle/status');
    assert.equal(options.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(body, '');
  } finally {
    f.cleanup();
  }
});

test('declared oversize bodies are rejected before forwarding', async () => {
  const f = fixture();
  try {
    const res = await dispatch(f.middleware, {
      method: 'POST',
      url: '/supervisor/lifecycle/start',
      headers: {
        host: EXPECTED_HOST,
        origin: EXPECTED_ORIGIN,
        'content-length': '5000'
      },
      body: '{}'
    });
    assert.equal(res.res.statusCode, 413);
    assert.equal(res.json.error, 'lifecycle_body_too_large');
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('F10.2: a delayed successful upstream response is forwarded with the extended timeout', async () => {
  const calls = [];
  const requestImpl = (options, onResponse) => {
    const upstreamReq = new EventEmitter();
    upstreamReq.destroy = () => {};
    upstreamReq.end = () => {
      calls.push(options);
      setTimeout(() => {
        const upstreamRes = new EventEmitter();
        upstreamRes.statusCode = 200;
        upstreamRes.headers = { 'content-type': 'application/json' };
        upstreamRes.pipe = dest => dest.end(JSON.stringify({ ok: true, action: 'restart', decision: 'restarted' }));
        onResponse(upstreamRes);
      }, 60);
    };
    return upstreamReq;
  };
  const f = fixture({ upstream: { requestImpl, calls } });
  try {
    const res = await dispatch(f.middleware, {
      method: 'POST',
      url: '/supervisor/lifecycle/restart',
      headers: {
        host: EXPECTED_HOST,
        origin: EXPECTED_ORIGIN,
        'content-length': '16',
        'content-type': 'application/json'
      },
      body: '{"confirm":true}'
    }, 150);
    assert.equal(res.res.statusCode, 200);
    assert.equal(JSON.parse(res.res.body).decision, 'restarted');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].timeout, LIFECYCLE_UPSTREAM_TIMEOUT_MS);
    assert.equal(LIFECYCLE_UPSTREAM_TIMEOUT_MS, 45000);
  } finally {
    f.cleanup();
  }
});

test('F10.2: an upstream timeout returns a distinct 504 instead of claiming unavailable or cancelled', async () => {
  const calls = [];
  const requestImpl = options => {
    const upstreamReq = new EventEmitter();
    upstreamReq.destroy = () => {};
    upstreamReq.end = () => {
      calls.push(options);
      setImmediate(() => {
        upstreamReq.emit('timeout');
        upstreamReq.emit('error', new Error('lifecycle_upstream_timeout'));
      });
    };
    return upstreamReq;
  };
  const f = fixture({ upstream: { requestImpl, calls } });
  try {
    const res = await dispatch(f.middleware, {
      method: 'POST',
      url: '/supervisor/lifecycle/start',
      headers: {
        host: EXPECTED_HOST,
        origin: EXPECTED_ORIGIN,
        'content-length': '2',
        'content-type': 'application/json'
      },
      body: '{}'
    });
    assert.equal(res.res.statusCode, 504);
    assert.equal(res.json.error, 'lifecycle_upstream_timeout');
    assert.equal(res.res.body.includes(TOKEN), false);
    assert.equal(f.calls[0].timeout, LIFECYCLE_UPSTREAM_TIMEOUT_MS);
  } finally {
    f.cleanup();
  }
});
