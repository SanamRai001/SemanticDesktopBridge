'use strict';
// Broker lifecycle invariants for the reusable workspace grant collection.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRankWideBroker } = require('../src/rank-wide-broker.cjs');

function makeBroker({ now = () => 0, maxGrants, maxGrantsPerPrincipal, approve, resolveRequester = () => 'a'.repeat(64) } = {}) {
  return createRankWideBroker({
    approve: approve || (async () => ({ status: 'ALLOW_RANK' })),
    authorizeTarget: () => true,
    eligibleActions: ['source.edit', 'git.stage', 'tests.run'],
    resolveRequester,
    now,
    // Repo-only scope, matching mintWorkspaceGrant()'s repositoryScopeKey.
    scopeForRequest: req => req.resource?.kind === 'repository'
      ? JSON.stringify({ kind: 'repository', id: req.resource.id })
      : JSON.stringify(req.resource),
    ...(maxGrants ? { maxGrants } : {}),
    ...(maxGrantsPerPrincipal ? { maxGrantsPerPrincipal } : {})
  });
}
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

test('grant expires after TTL and requires a fresh approval', async () => {
  let now = 0;
  const broker = makeBroker({ now: () => now });
  const mint = broker.mintWorkspaceGrant({ principal: A, repoId: 'repo', ttlMs: 1000 });
  assert.equal(mint.status, 'ALLOW');
  const req = { action: 'source.edit', resource: { kind: 'repository', id: 'repo', branch: 'feat/x' }, path: 'a.cjs' };
  assert.equal((await broker.check(req)).status, 'ALLOW');
  now = 1001;
  assert.equal((await broker.check(req)).status, 'ASK_RANK');
  broker.shutdown();
});

test('revokeAll clears every grant and revokePrincipal/revokeRepository are targeted', async () => {
  const broker = makeBroker();
  broker.mintWorkspaceGrant({ principal: A, repoId: 'repo1' });
  broker.mintWorkspaceGrant({ principal: A, repoId: 'repo2' });
  broker.mintWorkspaceGrant({ principal: B, repoId: 'repo1' });
  assert.equal(broker.status().grantCount, 3);

  // Target repo1 for principal A only.
  const rev = broker.revokeRepository(A, 'repo1');
  assert.equal(rev.hadGrant, true);
  assert.equal(broker.status().grantCount, 2);
  broker.revokePrincipal(B);
  assert.equal(broker.status().grantCount, 1);

  broker.revokeAll();
  assert.equal(broker.status().active, false);
  assert.equal(broker.status().grantCount, 0);
  broker.shutdown();
});

test('grant storage is bounded; a live grant is never evicted to make room', async () => {
  const broker = makeBroker({ maxGrants: 2 });
  assert.equal(broker.mintWorkspaceGrant({ principal: A, repoId: 'repo1' }).status, 'ALLOW');
  assert.equal(broker.mintWorkspaceGrant({ principal: A, repoId: 'repo2' }).status, 'ALLOW');
  const third = broker.mintWorkspaceGrant({ principal: A, repoId: 'repo3' });
  assert.equal(third.status, 'BLOCKED');
  assert.equal(third.reason, 'grant_budget_exhausted');
  // Live grant untouched.
  assert.equal(broker.status().grantCount, 2);
  broker.shutdown();
});

test('per-principal grant cap is enforced', async () => {
  const broker = makeBroker({ maxGrantsPerPrincipal: 2 });
  assert.equal(broker.mintWorkspaceGrant({ principal: A, repoId: 'repo1' }).status, 'ALLOW');
  assert.equal(broker.mintWorkspaceGrant({ principal: A, repoId: 'repo2' }).status, 'ALLOW');
  const third = broker.mintWorkspaceGrant({ principal: A, repoId: 'repo3' });
  assert.equal(third.status, 'BLOCKED');
  assert.equal(third.reason, 'grant_budget_exhausted');
  // A different principal is unaffected.
  assert.equal(broker.mintWorkspaceGrant({ principal: B, repoId: 'repo3' }).status, 'ALLOW');
  broker.shutdown();
});

test('identical concurrent approvals are serialized; independent principals both approve', async () => {
  const gate = {};
  const approve = () => new Promise(resolve => { gate.resolve = resolve; });
  const broker = makeBroker({ approve });
  const req = { action: 'source.edit', resource: { kind: 'repository', id: 'repo', branch: 'feat/x' }, path: 'a.cjs' };

  const p1 = broker.authorize(req);
  const p2 = broker.authorize(req); // same pending key -> must be busy
  // Let both reach the pending reservation.
  await new Promise(r => setImmediate(r));
  gate.resolve({ status: 'ALLOW_RANK' });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 'ALLOW');
  assert.equal(r2.status, 'BLOCKED');
  assert.equal(r2.reason, 'approval_busy');

  // Different principal: independent approval, no busy rejection.
  const broker2 = makeBroker({ approve: async () => ({ status: 'ALLOW_RANK' }), resolveRequester: () => B });  const reqB = { ...req, path: 'b.cjs' };
  assert.equal((await broker2.authorize(reqB)).status, 'ALLOW');
  broker.shutdown();
  broker2.shutdown();
});

test('revocation during an open approval dialog fails closed', async () => {
  let broker;
  const approve = async () => { broker.revokeAll(); return { status: 'ALLOW_RANK' }; };
  broker = makeBroker({ approve });
  const req = { action: 'source.edit', resource: { kind: 'repository', id: 'repo', branch: 'feat/x' }, path: 'a.cjs' };
  const r = await broker.authorize(req);
  assert.equal(r.status, 'BLOCKED');
  assert.equal(r.reason, 'revoked_during_approval');
  assert.equal(broker.status().grantCount, 0);
  broker.shutdown();
});

test('missing requester identity cannot mint or reuse', async () => {
  const broker = createRankWideBroker({
    approve: async () => ({ status: 'ALLOW_RANK' }),
    authorizeTarget: () => true,
    eligibleActions: ['source.edit'],
    resolveRequester: null
  });
  const mint = broker.mintWorkspaceGrant({ principal: 'x'.repeat(64), repoId: 'repo' });
  assert.equal(mint.status, 'ALLOW', 'mint carries an explicit verified principal');
  const req = { action: 'source.edit', resource: { kind: 'repository', id: 'repo', branch: 'feat/x' }, path: 'a.cjs' };
  // check() cannot resolve a requester -> fail closed, never silent allow.
  assert.equal((await broker.check(req)).status, 'ASK_RANK');
  // authorize() refuses to open a dialog without identity.
  const authz = await broker.authorize(req);
  assert.equal(authz.status, 'BLOCKED');
  assert.equal(authz.reason, 'trusted_requester_binding_required');
  broker.shutdown();
});
