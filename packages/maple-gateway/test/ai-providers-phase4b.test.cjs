'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createSafeLookup, safeJsonRequest } = require('../src/safe-http-transport.cjs');
const {
  createOllamaAdapter,
  createLmStudioAdapter,
  createOpenRouterAdapter,
  createLiveProviderAdapterRegistry
} = require('../src/ai-provider-adapters.cjs');
const { createProviderRouter } = require('../src/provider-router.cjs');
const { createProviderCredentialStore } = require('../src/provider-credential-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createOAuthStore } = require('../src/oauth-store.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createControlApiServer, SESSION_COOKIE_NAME } = require('../src/control-api.cjs');
const { createRemoteOAuthGateway } = require('../src/remote-oauth-gateway.cjs');
const { createTestCredentialResolver } = require('./remote-oauth-credential-fixture.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  return fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), `tmp-${prefix}-`));
}

function makeMockDpapi() {
  const key = crypto.randomBytes(32);
  return {
    kind: 'mock_dpapi',
    protect(buf) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
    },
    unprotect(buf) {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(buf.length - 16);
      const enc = buf.subarray(12, buf.length - 16);
      const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(enc), d.final()]);
    }
  };
}

function startLocalStubServer(handler) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        let bodyJson = null;
        try { bodyJson = bodyText ? JSON.parse(bodyText) : null; } catch {}
        handler(req, res, bodyJson);
      });
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(r => srv.close(() => r()))
      });
    });
  });
}

function httpReq(port, { method = 'GET', urlPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function extractCookie(setCookie, name) {
  const arr = Array.isArray(setCookie) ? setCookie : (setCookie ? [setCookie] : []);
  for (const h of arr) {
    const m = h.match(new RegExp(`^${name}=([^;]+)`));
    if (m) return m[1];
  }
  return null;
}

test('Phase 4.1B Transport Security: connection-level DNS rebinding guard, redirect rejection, timeout, and cancellation', async () => {
  // 1. Mocked DNS lookup returning private/metadata/loopback IPs for remote HTTPS host must fail at socket lookup boundary
  const badIps = [
    ['169.254.169.254', /dns_rebinding_private_or_metadata_ip_blocked/],
    ['10.0.0.5', /dns_rebinding_private_or_metadata_ip_blocked/],
    ['192.168.1.9', /dns_rebinding_private_or_metadata_ip_blocked/],
    ['127.0.0.1', /dns_rebinding_loopback_ip_blocked/],
    ['::ffff:169.254.169.254', /dns_rebinding_private_or_metadata_ip_blocked/]
  ];
  for (const [ip, pattern] of badIps) {
    const lookup = createSafeLookup({
      expectLoopback: false,
      dnsLookup: (_host, _opts, cb) => cb(null, [{ address: ip, family: ip.includes(':') ? 6 : 4 }])
    });
    await new Promise(resolve => {
      lookup('rebind.example.com', { all: false }, err => {
        assert.ok(err && pattern.test(err.code), `expected ${ip} blocked with ${pattern}, got ${err?.code}`);
        resolve();
      });
    });
  }

  // Local loopback provider resolving to non-loopback IP must also be rejected
  const localLookup = createSafeLookup({
    expectLoopback: true,
    dnsLookup: (_host, _opts, cb) => cb(null, [{ address: '192.168.1.50', family: 4 }])
  });
  await new Promise(resolve => {
    localLookup('localhost', { all: false }, err => {
      assert.equal(err?.code, 'dns_rebinding_non_loopback_ip_blocked');
      resolve();
    });
  });

  // 2. Real loopback HTTP server returning 302 redirect -> strictly blocked without following
  let redirectedHit = false;
  const stub = await startLocalStubServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(302, { Location: `http://127.0.0.1:${stub.port}/stolen` });
      res.end();
      return;
    }
    if (req.url === '/stolen') {
      redirectedHit = true;
      res.writeHead(200);
      res.end('{}');
      return;
    }
    if (req.url === '/slow') {
      // intentionally hang for timeout/cancel test
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await assert.rejects(
      () => safeJsonRequest({ kind: 'ollama', baseUrl: stub.baseUrl, pathSuffix: 'api/tags', timeoutMs: 3000 }),
      err => err.code === 'redirect_blocked'
    );
    assert.equal(redirectedHit, false, 'redirect target must never be contacted');

    // Timeout
    await assert.rejects(
      () => safeJsonRequest({ kind: 'ollama', baseUrl: stub.baseUrl, pathSuffix: 'slow', timeoutMs: 150 }),
      err => err.code === 'timeout'
    );

    // AbortSignal cancellation
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 60);
    await assert.rejects(
      () => safeJsonRequest({ kind: 'ollama', baseUrl: stub.baseUrl, pathSuffix: 'slow', timeoutMs: 5000, signal: ac.signal }),
      err => err.code === 'request_cancelled'
    );
  } finally {
    await stub.close();
  }
});

test('Phase 4.1B Adapters: Ollama, LM Studio, and OpenRouter connection test, discovery, completion, and error classification', async () => {
  // Real local loopback stub for Ollama
  let ollamaMode = 'ok';
  const ollamaStub = await startLocalStubServer((req, res, body) => {
    if (req.url === '/api/tags') {
      if (ollamaMode === 'empty') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      if (ollamaMode === 'malformed') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('not-json');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b', size: 4200000000 }] }));
      return;
    }
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        message: { role: 'assistant', content: `Hello from ${body.model}` },
        done_reason: 'stop',
        prompt_eval_count: 12,
        eval_count: 8
      }));
      return;
    }
    res.writeHead(404); res.end();
  });

  // Real local loopback stub for LM Studio
  const lmStub = await startLocalStubServer((req, res, body) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'llama-3.2-3b-instruct' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `LMStudio:${body.model}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      }));
      return;
    }
    res.writeHead(404); res.end();
  });

  try {
    const ollama = createOllamaAdapter();
    const tOk = await ollama.testConnection({ baseUrl: ollamaStub.baseUrl });
    assert.equal(tOk.ok, true);
    assert.equal(tOk.status, 'connected');
    assert.equal(tOk.modelCount, 1);

    const comp = await ollama.completeTurn({ baseUrl: ollamaStub.baseUrl, model: 'qwen2.5:7b', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(comp.ok, true);
    assert.equal(comp.assistantText, 'Hello from qwen2.5:7b');
    assert.equal(comp.costUsd, 0);

    ollamaMode = 'empty';
    const tEmpty = await ollama.testConnection({ baseUrl: ollamaStub.baseUrl });
    assert.equal(tEmpty.status, 'connected_no_models');
    assert.equal(tEmpty.errorCode, 'no_models_installed');

    ollamaMode = 'malformed';
    const tBad = await ollama.listModels({ baseUrl: ollamaStub.baseUrl });
    assert.equal(tBad.ok, false);
    assert.equal(tBad.errorCode, 'malformed_response');

    // Connection refused on closed port
    const closedPort = ollamaStub.port;
    await ollamaStub.close();
    const tRefused = await ollama.testConnection({ baseUrl: `http://127.0.0.1:${closedPort}` });
    assert.equal(tRefused.ok, false);
    assert.equal(tRefused.status, 'unavailable');
    assert.equal(tRefused.errorCode, 'connection_refused');

    // LM Studio
    const lms = createLmStudioAdapter();
    const lmTest = await lms.testConnection({ baseUrl: `${lmStub.baseUrl}/v1` });
    assert.equal(lmTest.ok, true);
    assert.equal(lmTest.modelCount, 1);
    const lmComp = await lms.completeTurn({ baseUrl: `${lmStub.baseUrl}/v1`, model: 'llama-3.2-3b-instruct', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(lmComp.ok, true);
    assert.equal(lmComp.assistantText, 'LMStudio:llama-3.2-3b-instruct');
    assert.equal(lmComp.costUsd, 0);

    // OpenRouter (mocked transport, zero real network calls, zero secret leaks)
    const fakeOrKey = 'sk-or-v1-fake-secret-999988887777';
    let orStatus = 401;
    const orAdapter = createOpenRouterAdapter({
      requestFn: async ({ pathSuffix }) => {
        if (orStatus === 401) return { status: 401, headers: {}, text: '', json: null };
        if (orStatus === 429) return { status: 429, headers: { 'retry-after': '12' }, text: '', json: null };
        if (pathSuffix === 'models') {
          return {
            status: 200,
            headers: {},
            json: {
              data: [
                { id: 'meta-llama/llama-3.3-70b:free', name: 'Llama 3.3 Free', pricing: { prompt: '0', completion: '0' } },
                { id: 'openai/gpt-4.1', name: 'GPT-4.1' } // missing pricing -> must stay null, never invented
              ]
            }
          };
        }
        return {
          status: 200,
          headers: {},
          json: {
            choices: [{ message: { content: 'OR reply' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.0015 }
          }
        };
      }
    });

    const orAuthFail = await orAdapter.testConnection({ apiKey: fakeOrKey });
    assert.equal(orAuthFail.ok, false);
    assert.equal(orAuthFail.errorCode, 'auth_failed');
    assert.equal(JSON.stringify(orAuthFail).includes(fakeOrKey), false);

    orStatus = 429;
    const orRate = await orAdapter.completeTurn({ apiKey: fakeOrKey, model: 'openai/gpt-4.1', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(orRate.errorCode, 'rate_limited');
    assert.equal(orRate.retryAfterMs, 12000);

    orStatus = 200;
    const orModels = await orAdapter.listModels({ apiKey: fakeOrKey });
    assert.equal(orModels.ok, true);
    assert.equal(orModels.models[0].isFree, true);
    assert.equal(orModels.models[1].pricing, null, 'missing pricing must remain null, never invented');
    const orComp = await orAdapter.completeTurn({ apiKey: fakeOrKey, model: 'openai/gpt-4.1', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(orComp.ok, true);
    assert.equal(orComp.costUsd, 0.0015);
  } finally {
    await lmStub.close();
  }
});

test('Phase 4.1B Router & Cost Policy: priority, local failover, no unauthorized paid fallback, budget cap, and rate-limit cooldown', async () => {
  const dir = makeSafeDir('p4b-router');
  try {
    let clock = 1_700_000_000_000;
    const store = createProviderCredentialStore({
      storePath: path.join(dir, 'ai-providers.json'),
      masterKeyPath: path.join(dir, 'provider-master.dpapi'),
      coordinationDir: dir,
      dpapiProvider: makeMockDpapi(),
      now: () => clock
    });

    // Default cost policy must be $0 and paid usage disabled
    const initPolicy = store.getCostPolicy();
    assert.equal(initPolicy.paidUsageEnabled, false);
    assert.equal(initPolicy.monetaryBudgetUsd, 0);
    assert.equal(initPolicy.allowPaidFallback, false);

    const pOllama = store.addProvider({ kind: 'ollama', name: 'Local Ollama', defaultModel: 'qwen2.5', priority: 1 }).provider;
    const pLmStudio = store.addProvider({ kind: 'lmstudio', name: 'Local LM Studio', defaultModel: 'llama3', priority: 2 }).provider;
    const pOpenRouter = store.addProvider({ kind: 'openrouter', name: 'OpenRouter Cloud', defaultModel: 'openai/gpt-4.1', priority: 3 }).provider;
    const orKey1 = store.addCredential(pOpenRouter.providerId, { apiKey: 'sk-or-fake-router-key-11111111', label: 'K1', priority: 1 }).credential;
    const orKey2 = store.addCredential(pOpenRouter.providerId, { apiKey: 'sk-or-fake-router-key-22222222', label: 'K2', priority: 2 }).credential;

    let ollamaShouldFail = true;
    let lmStudioShouldFail = false;
    let orKey1Mode = 'rate_limit';
    let orCalls = 0;

    const registry = createLiveProviderAdapterRegistry();
    registry.registerAdapter({
      kind: 'ollama',
      capabilities: { nativeToolCalling: true, structuredJsonOutput: true, modelDiscovery: true, streaming: true },
      validateEndpoint: () => ({ ok: true }),
      testConnection: async () => ({ ok: !ollamaShouldFail }),
      listModels: async () => ({ ok: true, models: [] }),
      completeTurn: async () => ollamaShouldFail
        ? { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, errorCode: 'connection_refused', safeMessage: 'Ollama down' }
        : { ok: true, assistantText: 'from-ollama', toolCalls: [], finishReason: 'stop', usage: null, costUsd: 0 }
    });
    registry.registerAdapter({
      kind: 'lmstudio',
      capabilities: { nativeToolCalling: false, structuredJsonOutput: true, modelDiscovery: true, streaming: true },
      validateEndpoint: () => ({ ok: true }),
      testConnection: async () => ({ ok: !lmStudioShouldFail }),
      listModels: async () => ({ ok: true, models: [] }),
      completeTurn: async () => lmStudioShouldFail
        ? { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: 0, errorCode: 'connection_refused', safeMessage: 'LM Studio down' }
        : { ok: true, assistantText: 'from-lmstudio', toolCalls: [], finishReason: 'stop', usage: null, costUsd: 0 }
    });
    registry.registerAdapter({
      kind: 'openrouter',
      capabilities: { nativeToolCalling: true, structuredJsonOutput: true, modelDiscovery: true, streaming: true },
      validateEndpoint: () => ({ ok: true }),
      testConnection: async () => ({ ok: true }),
      listModels: async () => ({ ok: true, models: [] }),
      completeTurn: async ({ apiKey }) => {
        orCalls += 1;
        if (apiKey.includes('11111111') && orKey1Mode === 'rate_limit') {
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: null, errorCode: 'rate_limited', retryAfterMs: 20_000, safeMessage: '429' };
        }
        return { ok: true, assistantText: 'from-openrouter-k2', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 }, costUsd: 0.25 };
      }
    });

    const router = createProviderRouter({ providerStore: store, adapterRegistry: registry, now: () => clock });

    // 1. Local Ollama fails -> fails over cleanly to Local LM Studio (free!)
    const r1 = await router.executeCompletion({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r1.ok, true);
    assert.equal(r1.providerId, pLmStudio.providerId);
    assert.equal(r1.assistantText, 'from-lmstudio');
    assert.equal(r1.failoverHistory.length, 1);
    assert.equal(r1.failoverHistory[0].providerId, pOllama.providerId);
    assert.equal(orCalls, 0, 'paid provider must never be called when local succeeds or paid usage is disabled');

    // 2. Capability mismatch: require nativeToolCalling (LM Studio lacks it) -> Ollama fails -> MUST NOT fall back to paid OpenRouter!
    const r2 = await router.executeCompletion({ messages: [{ role: 'user', content: 'hi' }], requiredCapabilities: ['nativeToolCalling'] });
    assert.equal(r2.ok, false);
    assert.equal(orCalls, 0, 'paid fallback must be blocked when paidUsageEnabled is false even if API key is stored');
    assert.ok(r2.blockedReasons.some(b => b.includes('paid_usage_disabled')));

    // 3. Explicit paid request while paidUsageEnabled=false -> BLOCKED
    const r3 = await router.executeCompletion({ providerId: pOpenRouter.providerId, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r3.ok, false);
    assert.equal(r3.errorCode, 'paid_usage_disabled');
    assert.equal(orCalls, 0);

    // 4. Owner explicitly enables paid usage with $0.25 budget (still allowPaidFallback=false)
    store.updateCostPolicy({ paidUsageEnabled: true, monetaryBudgetUsd: 0.25, allowPaidFallback: false });
    lmStudioShouldFail = true;

    // Local failure STILL does not trigger paid fallback until allowPaidFallback=true
    const rNoPaidFb = await router.executeCompletion({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(rNoPaidFb.ok, false);
    assert.equal(orCalls, 0);
    assert.ok(rNoPaidFb.blockedReasons.some(b => b.includes('paid_fallback_not_authorized')));

    // Explicit OpenRouter call: K1 gets 429 (cooled down 20s) -> automatically fails over to K2 -> succeeds ($0.25 spent)
    const rPaid = await router.executeCompletion({ providerId: pOpenRouter.providerId, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(rPaid.ok, true);
    assert.equal(rPaid.credentialId, orKey2.credentialId);
    assert.equal(rPaid.assistantText, 'from-openrouter-k2');
    const updatedOr = store.getProvider(pOpenRouter.providerId);
    const k1State = updatedOr.credentials.find(c => c.credentialId === orKey1.credentialId);
    assert.equal(k1State.status, 'cooling_down');
    assert.equal(k1State.cooldownUntil, clock + 20_000);

    // 5. Budget is now exhausted ($0.25 / $0.25) -> next paid call MUST BE BLOCKED!
    const callsBeforeExhausted = orCalls;
    const rExhausted = await router.executeCompletion({ providerId: pOpenRouter.providerId, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(rExhausted.ok, false);
    assert.equal(rExhausted.errorCode, 'paid_budget_exhausted');
    assert.equal(orCalls, callsBeforeExhausted);

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('Phase 4.1B Control API: live local test/models endpoints, 409 cost-policy confirmation, and remote-oauth 404', async () => {
  const dir = makeSafeDir('p4b-api');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  const ollamaStub = await startLocalStubServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'phi4-mini:latest' }] }));
      return;
    }
    res.writeHead(404); res.end();
  });

  let controlApi;
  let remoteGw;
  let providerStore;
  try {
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const oauthStore = createOAuthStore({ storePath: path.join(coordDir, 'oauth-store.json') });
    const auditLogger = createAuditLogger({ dir: auditDir, enabled: true });
    const authzEngine = createAuthzEngine({ grantStore, tokenStore, policyStore, auditLogger, driveProbe: mockDrives });
    providerStore = createProviderCredentialStore({
      storePath: path.join(coordDir, 'ai-providers.json'),
      masterKeyPath: path.join(coordDir, 'provider-master.dpapi'),
      coordinationDir: coordDir,
      dpapiProvider: makeMockDpapi()
    });
    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });
    const resolveMapleCredential = createTestCredentialResolver({ tokenStore, clientId: 'gemini-web', token: gemini.token });

    controlApi = createControlApiServer({
      policyStore, grantStore, tokenStore, authzEngine, auditLogger, oauthStore, providerStore,
      host: '127.0.0.1', port: 0
    });
    const addr = await controlApi.listen();

    const login = await httpReq(addr.port, { method: 'POST', urlPath: '/api/v1/auth/session', body: { bootstrapToken: controlApi.getBootstrapToken() } });
    const sid = extractCookie(login.headers['set-cookie'], SESSION_COOKIE_NAME);
    const csrf = JSON.parse(login.body).csrfToken;
    const authHeaders = { Cookie: `${SESSION_COOKIE_NAME}=${sid}`, 'X-Maple-Csrf': csrf };

    // Add local Ollama pointing to local stub
    const added = await httpReq(addr.port, {
      method: 'POST', urlPath: '/api/v1/providers', headers: authHeaders,
      body: { kind: 'ollama', name: 'Stub Ollama', baseUrl: ollamaStub.baseUrl, priority: 1 }
    });
    assert.equal(added.statusCode, 201);
    const providerId = JSON.parse(added.body).provider.providerId;

    // Test connection -> connected + persisted lastTest
    const tested = await httpReq(addr.port, { method: 'POST', urlPath: `/api/v1/providers/${providerId}/test`, headers: authHeaders, body: {} });
    assert.equal(tested.statusCode, 200);
    const testedJson = JSON.parse(tested.body);
    assert.equal(testedJson.ok, true);
    assert.equal(testedJson.test.status, 'connected');
    assert.equal(testedJson.provider.lastTest.modelCount, 1);

    // Discover models
    const modelsRes = await httpReq(addr.port, { method: 'GET', urlPath: `/api/v1/providers/${providerId}/models`, headers: authHeaders });
    assert.equal(modelsRes.statusCode, 200);
    assert.equal(JSON.parse(modelsRes.body).models[0].id, 'phi4-mini:latest');

    // Enabling paid usage without confirmation -> 409 confirmation_required
    const unconf = await httpReq(addr.port, {
      method: 'PATCH', urlPath: '/api/v1/providers/cost-policy', headers: authHeaders,
      body: { paidUsageEnabled: true, monetaryBudgetUsd: 5 }
    });
    assert.equal(unconf.statusCode, 409);
    assert.equal(JSON.parse(unconf.body).error, 'confirmation_required');

    // With explicit confirmRelaxation: true -> 200
    const conf = await httpReq(addr.port, {
      method: 'PATCH', urlPath: '/api/v1/providers/cost-policy', headers: authHeaders,
      body: { paidUsageEnabled: true, monetaryBudgetUsd: 5, confirmRelaxation: true }
    });
    assert.equal(conf.statusCode, 200);
    assert.equal(JSON.parse(conf.body).costPolicy.paidUsageEnabled, true);
    assert.equal(JSON.parse(conf.body).costPolicy.monetaryBudgetUsd, 5);

    // Remote OAuth gateway returns 404
    remoteGw = createRemoteOAuthGateway({
      publicUrl: 'https://maple-p4b-test.example.com',
      hubUrl: 'http://127.0.0.1:47821/mcp',
      mapleClientId: 'gemini-web',
      resolveMapleCredential,
      oauthStore, tokenStore, auditLogger,
      host: '127.0.0.1', port: 0,
      allowLoopbackHost: true,
      approveConsent: async () => ({ status: 'DENIED' })
    });
    const gwAddr = await remoteGw.listen();
    assert.equal((await httpReq(gwAddr.port, { method: 'GET', urlPath: '/api/v1/providers/cost-policy' })).statusCode, 404);
  } finally {
    if (remoteGw) await remoteGw.close();
    if (controlApi) await controlApi.close();
    if (providerStore) providerStore.close();
    await ollamaStub.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.1 Stabilization: atomic monetary budget concurrency, conservative timeout/missing-cost accounting, crash-persisted reservation, and accounting failure', async () => {
  const dir = makeSafeDir('p4-budget-stab');
  try {
    const storePath = path.join(dir, 'ai-providers.json');
    const masterKeyPath = path.join(dir, 'provider-master.dpapi');
    const dpapi = makeMockDpapi();
    const store = createProviderCredentialStore({ storePath, masterKeyPath, coordinationDir: dir, dpapiProvider: dpapi });

    const pOr = store.addProvider({ kind: 'openrouter', name: 'OpenRouter Paid', defaultModel: 'openai/gpt-4.1', priority: 1 }).provider;
    store.addCredential(pOr.providerId, { apiKey: 'sk-or-fake-budget-key-11111111', label: 'K1', priority: 1 });
    store.addCredential(pOr.providerId, { apiKey: 'sk-or-fake-budget-key-22222222', label: 'K2', priority: 2 });
    store.updateCostPolicy({ paidUsageEnabled: true, monetaryBudgetUsd: 0.10, allowPaidFallback: false });

    let mode = 'concurrent_slow';
    let callsSent = 0;
    const registry = createLiveProviderAdapterRegistry();
    registry.registerAdapter({
      kind: 'openrouter',
      capabilities: { nativeToolCalling: true, structuredJsonOutput: true, modelDiscovery: true, streaming: true },
      validateEndpoint: () => ({ ok: true }),
      testConnection: async () => ({ ok: true }),
      listModels: async () => ({ ok: true, models: [] }),
      completeTurn: async () => {
        callsSent += 1;
        if (mode === 'concurrent_slow') {
          await new Promise(r => setTimeout(r, 40));
          return { ok: true, assistantText: 'ok', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 }, costUsd: 0.08 };
        }
        if (mode === 'missing_cost') {
          return { ok: true, assistantText: 'ok-no-cost', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 }, costUsd: null };
        }
        if (mode === 'negative_cost') {
          return { ok: true, assistantText: 'ok-neg', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 }, costUsd: -5 };
        }
        if (mode === 'timeout') {
          return { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: null, errorCode: 'timeout', safeMessage: 'timed out' };
        }
        return { ok: true, assistantText: 'ok', toolCalls: [], finishReason: 'stop', usage: null, costUsd: 0.01 };
      }
    });

    const router = createProviderRouter({ providerStore: store, adapterRegistry: registry });

    // 1. Two concurrent requests competing for the final $0.10 budget (each reserving $0.08):
    // ONLY ONE may execute; the second MUST fail with paid_budget_exhausted!
    const [resA, resB] = await Promise.all([
      router.executeCompletion({ providerId: pOr.providerId, maxCallCostUsd: 0.08, messages: [{ role: 'user', content: 'A' }] }),
      router.executeCompletion({ providerId: pOr.providerId, maxCallCostUsd: 0.08, messages: [{ role: 'user', content: 'B' }] })
    ]);
    assert.equal(callsSent, 1, 'only one concurrent request may proceed when remaining budget allows only one reservation');
    const outcomes = [resA, resB].sort((x, y) => Number(y.ok) - Number(x.ok));
    assert.equal(outcomes[0].ok, true);
    assert.equal(outcomes[1].ok, false);
    assert.equal(outcomes[1].errorCode, 'paid_budget_exhausted');
    assert.equal(store.getCostPolicy().spentUsd, 0.08);
    assert.equal(store.getCostPolicy().remainingBudgetUsd, 0.02);

    // 2. Missing cost data -> conservatively charges full reservation ($0.02)
    mode = 'missing_cost';
    const rMissing = await router.executeCompletion({ providerId: pOr.providerId, maxCallCostUsd: 0.02, messages: [{ role: 'user', content: 'M' }] });
    assert.equal(rMissing.ok, true);
    assert.equal(rMissing.accountingMode, 'conservative_reservation_charged');
    assert.equal(store.getCostPolicy().spentUsd, 0.10);
    assert.equal(store.getCostPolicy().remainingBudgetUsd, 0);

    // 3. Negative/malformed cost data -> conservatively charges full reservation
    store.updateCostPolicy({ monetaryBudgetUsd: 0.20, resetSpent: true });
    mode = 'negative_cost';
    const rNeg = await router.executeCompletion({ providerId: pOr.providerId, maxCallCostUsd: 0.05, messages: [{ role: 'user', content: 'N' }] });
    assert.equal(rNeg.ok, true);
    assert.equal(rNeg.accountingMode, 'conservative_reservation_charged');
    assert.equal(store.getCostPolicy().spentUsd, 0.05);

    // 4. Timeout after send -> charges full reservation conservatively AND does NOT blindly retry K2!
    const callsBeforeTimeout = callsSent;
    mode = 'timeout';
    const rTimeout = await router.executeCompletion({ providerId: pOr.providerId, maxCallCostUsd: 0.05, messages: [{ role: 'user', content: 'T' }] });
    assert.equal(rTimeout.ok, false);
    assert.equal(rTimeout.errorCode, 'timeout');
    assert.equal(callsSent, callsBeforeTimeout + 1, 'must NOT blindly retry potentially billed timed-out paid request');
    assert.equal(store.getCostPolicy().spentUsd, 0.10);

    // 5. Simulated process exit between reservation and reconciliation -> reservation persists on disk holding balance!
    const crashRes = store.reservePaidBudget({ providerId: pOr.providerId, reserveAmountUsd: 0.07 });
    assert.equal(crashRes.ok, true);
    store.close();
    const reopened = createProviderCredentialStore({ storePath, masterKeyPath, coordinationDir: dir, dpapiProvider: dpapi });
    assert.equal(reopened.getCostPolicy().reservedUsd, 0.07);
    assert.equal(reopened.getCostPolicy().remainingBudgetUsd, 0.03);
    // Idempotent duplicate reconciliation must not double-charge
    const rec1 = reopened.reconcilePaidReservation(crashRes.reservationId, { outcome: 'succeeded', reportedCostUsd: 0.02 });
    const rec2 = reopened.reconcilePaidReservation(crashRes.reservationId, { outcome: 'succeeded', reportedCostUsd: 0.02 });
    assert.equal(rec1.alreadyReconciled, false);
    assert.equal(rec2.alreadyReconciled, true);
    assert.equal(reopened.getCostPolicy().spentUsd, 0.12);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
});

test('Phase 4.1 Stabilization Transport Security: exhaustive IPv4/IPv6/mixed-DNS/rebinding, TLS SNI, response size cap, and secret scrubbing', async () => {
  // 1. Exhaustive blocked IP matrix for remote endpoints (IPv4/IPv6 loopback, link-local, ULA, RFC1918, multicast, reserved, metadata, IPv4-mapped IPv6)
  const blockedRemote = [
    '127.0.0.1', '::1', '::ffff:127.0.0.1',
    '169.254.169.254', 'fe80::1', '::ffff:169.254.169.254',
    'fc00::1', 'fd12::1',
    '10.1.2.3', '172.16.0.1', '192.168.0.1', '100.64.0.1',
    '0.0.0.0', '::', '224.0.0.1', 'ff02::1'
  ];
  for (const ip of blockedRemote) {
    const lookup = createSafeLookup({
      expectLoopback: false,
      dnsLookup: (_h, _o, cb) => cb(null, [{ address: ip, family: ip.includes(':') ? 6 : 4 }])
    });
    await new Promise(resolve => {
      lookup('remote.example.com', { all: false }, err => {
        assert.ok(err && /^dns_rebinding_/.test(err.code), `expected ${ip} blocked, got ${err?.code}`);
        resolve();
      });
    });
  }

  // 2. Mixed DNS response (one public IP + one metadata IP) MUST be rejected completely
  const mixedLookup = createSafeLookup({
    expectLoopback: false,
    dnsLookup: (_h, _o, cb) => cb(null, [
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 }
    ])
  });
  await new Promise(resolve => {
    mixedLookup('mixed.example.com', { all: false }, err => {
      assert.equal(err?.code, 'dns_rebinding_private_or_metadata_ip_blocked');
      resolve();
    });
  });

  // 3. Successive DNS rebinding (1st lookup public, 2nd lookup private) -> 2nd connection is blocked at socket boundary
  let dnsStep = 0;
  const rebindLookup = createSafeLookup({
    expectLoopback: false,
    dnsLookup: (_h, _o, cb) => {
      dnsStep += 1;
      cb(null, [{ address: dnsStep === 1 ? '93.184.216.34' : '10.0.0.8', family: 4 }]);
    }
  });
  await new Promise(resolve => {
    rebindLookup('flip.example.com', { all: false }, (err, addr) => {
      assert.equal(err, null);
      assert.equal(addr, '93.184.216.34');
      resolve();
    });
  });
  await new Promise(resolve => {
    rebindLookup('flip.example.com', { all: false }, err => {
      assert.equal(err?.code, 'dns_rebinding_private_or_metadata_ip_blocked');
      resolve();
    });
  });

  // 4. Verify HTTPS transport enforces rejectUnauthorized=true, servername=hostname, agent=false, and secret scrubbing on errors
  let capturedOpts = null;
  const fakeSecret = 'sk-or-secret-must-never-leak-7777';
  const mockHttps = {
    request(opts) {
      capturedOpts = opts;
      const ee = new (require('node:events').EventEmitter)();
      ee.write = () => {};
      ee.destroy = () => {};
      ee.end = () => {
        process.nextTick(() => ee.emit('error', new Error(`upstream failed for key ${fakeSecret}`)));
      };
      return ee;
    }
  };
  await assert.rejects(
    () => safeJsonRequest({
      kind: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      pathSuffix: 'models',
      secretsToScrub: [fakeSecret],
      httpsModule: mockHttps
    }),
    err => !err.message.includes(fakeSecret)
  );
  assert.equal(capturedOpts.servername, 'openrouter.ai');
  assert.equal(capturedOpts.rejectUnauthorized, true);
  assert.equal(capturedOpts.agent, false);
  assert.equal(typeof capturedOpts.lookup, 'function');

  // 5. Response size limit enforced on real local loopback server
  const bigStub = await startLocalStubServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('x'.repeat(2048));
  });
  try {
    await assert.rejects(
      () => safeJsonRequest({ kind: 'ollama', baseUrl: bigStub.baseUrl, pathSuffix: 'api/tags', maxResponseBytes: 256 }),
      err => err.code === 'response_too_large'
    );
  } finally {
    await bigStub.close();
  }
});
