'use strict';
// Regression tests for Defect B: requester attestation on status/preflight.
//
// The HTTP rank-session handler must report requesterIdentityAttested only when a
// VALID authenticated requester principal is actually present in the request's
// AsyncLocalStorage context. Missing/invalid identity must fail closed (false).
// Status and preflight must agree, and ALS must never leak one request's identity
// into another concurrent/adjacent request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');

const clientId = 'chatgpt-tunnel';
const clientIdB = 'chatgpt-tunnel-2';

function httpCtx(overrides = {}) {
  return { transport: 'http', sessionId: 'ses-test', authenticated: true, ...overrides };
}

async function rankStatus(runtime, ctx, id) {
  const reply = await runtime.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'maple_rank_session', arguments: { action: 'status' } }
  }, ctx);
  assert.ok(reply && reply.result, `no result for id=${id}`);
  return JSON.parse(reply.result.content[0].text);
}

async function rankPreflight(runtime, ctx, id, repo = 'maple') {
  const reply = await runtime.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'maple_rank_session', arguments: { action: 'preflight', repo } }
  }, ctx);
  assert.ok(reply && reply.result, `no result for id=${id}`);
  return JSON.parse(reply.result.content[0].text);
}

test('requester attestation: valid HTTP identity reports true; status and preflight agree', async t => {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-rankatt-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  tokenStore.provisionClient({ clientId, name: 'ChatGPT Tunnel' });

  const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore });
  t.after(async () => { try { await runtime.shutdown({ killChild: true }); } catch {} });

  const validCtx = httpCtx({ clientId, clientGeneration: 1 });
  const status = await rankStatus(runtime, validCtx, 1);
  assert.equal(status.requesterIdentityAttested, true, JSON.stringify(status));
  assert.equal(status.grantBinding, 'VERIFIED_REQUESTER');
  assert.equal(status.criticalActionsIncluded, false);

  const preflight = await rankPreflight(runtime, validCtx, 2);
  assert.equal(preflight.requesterIdentityAttested, true, JSON.stringify(preflight));
  assert.equal(preflight.grantBinding, 'VERIFIED_REQUESTER');
  assert.equal(preflight.criticalActionsIncluded, false);
  // Preflight is strictly observational regardless of grant readiness.
  assert.equal(preflight.observationOnly, true);
  assert.equal(preflight.mutationPerformed, false);
  // Status and preflight agree.
  assert.equal(preflight.requesterIdentityAttested, status.requesterIdentityAttested);
  assert.equal(preflight.grantBinding, status.grantBinding);
});

test('requester attestation: missing identity reports false and cannot authorize an operation', async t => {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-rankatt-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  tokenStore.provisionClient({ clientId, name: 'ChatGPT Tunnel' });

  const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore });
  t.after(async () => { try { await runtime.shutdown({ killChild: true }); } catch {} });

  // No clientId at all -> no requester identity -> the gateway fails closed
  // (canonical admission denies) before any rank authorization can occur.
  const missingCtx = httpCtx();
  const status = await rankStatus(runtime, missingCtx, 3);
  assert.ok(['BLOCKED', 'DENIED'].includes(status.status), JSON.stringify(status));
  assert.notEqual(status.grantBinding, 'VERIFIED_REQUESTER');
  assert.equal(status.requesterIdentityAttested, undefined, 'no attestation claim is made for an unauthorized caller');

  const preflight = await rankPreflight(runtime, missingCtx, 4);
  assert.ok(['BLOCKED', 'DENIED'].includes(preflight.status), JSON.stringify(preflight));
  assert.notEqual(preflight.grantBinding, 'VERIFIED_REQUESTER');
  assert.notEqual(preflight.status, 'READY');
  assert.equal(preflight.mutationPerformed, undefined);
  // Missing identity fails the same way on status and preflight.
  assert.equal(preflight.status, status.status);
});

test('requester attestation: invalid identity reports false and fails closed', async t => {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-rankatt-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  tokenStore.provisionClient({ clientId, name: 'ChatGPT Tunnel' });

  const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore });
  t.after(async () => { try { await runtime.shutdown({ killChild: true }); } catch {} });

  // Malformed client id is rejected by the canonical client validation -> fails
  // closed before any rank status/preflight is served.
  const invalidCtx = httpCtx({ clientId: 'Not A Valid Client!', clientGeneration: 1 });
  const status = await rankStatus(runtime, invalidCtx, 5);
  assert.ok(['BLOCKED', 'DENIED'].includes(status.status), JSON.stringify(status));
  assert.equal(status.reason, 'invalid_client_id');
  assert.notEqual(status.grantBinding, 'VERIFIED_REQUESTER');

  const preflight = await rankPreflight(runtime, invalidCtx, 6);
  assert.ok(['BLOCKED', 'DENIED'].includes(preflight.status), JSON.stringify(preflight));
  assert.equal(preflight.reason, 'invalid_client_id');
  assert.equal(preflight.status, status.status);
});

test('requester attestation: no cross-request AsyncLocalStorage leakage', async t => {
  const dir = fs.mkdtempSync(path.join(path.resolve(__dirname, '..'), 'tmp-rankatt-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'clients.json'), coordinationDir: dir });
  const grantStore = createGrantStore({ storePath: path.join(dir, 'grants.json'), coordinationDir: dir });
  tokenStore.provisionClient({ clientId, name: 'ChatGPT Tunnel' });
  tokenStore.provisionClient({ clientId: clientIdB, name: 'ChatGPT Tunnel 2' });

  const runtime = createGatewayRuntime({ onStderr: () => {}, tokenStore, grantStore });
  t.after(async () => { try { await runtime.shutdown({ killChild: true }); } catch {} });

  const validA = httpCtx({ clientId, clientGeneration: 1 });
  const validB = httpCtx({ clientId: clientIdB, clientGeneration: 1 });
  const missing = httpCtx();

  // Interleaved concurrent requests: each runs in its own ALS context.
  const [a, m, b] = await Promise.all([
    rankStatus(runtime, validA, 7),
    rankStatus(runtime, missing, 8),
    rankStatus(runtime, validB, 9)
  ]);
  assert.equal(a.requesterIdentityAttested, true, JSON.stringify(a));
  assert.ok(['BLOCKED', 'DENIED'].includes(m.status), 'missing identity must not inherit any attested principal: ' + JSON.stringify(m));
  assert.equal(m.requesterIdentityAttested, undefined);
  assert.equal(b.requesterIdentityAttested, true, JSON.stringify(b));

  // Sequential: a valid request followed by a missing-identity request must not
  // leak the previous principal into the next call.
  await rankStatus(runtime, validA, 10);
  const after = await rankStatus(runtime, missing, 11);
  assert.ok(['BLOCKED', 'DENIED'].includes(after.status), 'adjacent request leaked identity through ALS: ' + JSON.stringify(after));
  assert.equal(after.requesterIdentityAttested, undefined);
});
