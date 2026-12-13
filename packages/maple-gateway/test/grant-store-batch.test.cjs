'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGrantStore } = require('../src/grant-store.cjs');

function makeSafeDir(prefix) {
  const dir = path.join(path.resolve(__dirname, '..'), `${prefix}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function grant(capability) {
  return {
    clientId: 'chatgpt-tunnel',
    clientGeneration: 1,
    rank: 2,
    capability,
    target: { kind: 'repository', canonicalPath: process.cwd(), branch: 'feat/grant-batch-test' },
    lifetime: 'temporary',
    ttlMs: 60_000,
    createdBy: 'owner_control_api',
    expectedGlobalEpoch: 1,
    expectedClientGeneration: 1,
    dedupe: true
  };
}

test('grant-store batch writes are atomic, validate all inputs before persistence, and increment storeVersion once', () => {
  const dir = makeSafeDir('tmp-grant-batch');
  const storePath = path.join(dir, 'grants.json');
  try {
    const store = createGrantStore({ storePath });
    const added = store.addGrants([grant('source.edit'), grant('tests.run')]);
    assert.equal(added.length, 2);
    assert.equal(added.every(x => x.storeVersion === 1), true);
    assert.equal(store.getStoreHealth().storeVersion, 1);
    assert.equal(store.listGrants().grants.length, 2);

    const invalidStorePath = path.join(dir, 'invalid-grants.json');
    const invalidStore = createGrantStore({ storePath: invalidStorePath });
    assert.throws(() => invalidStore.addGrants([grant('source.edit'), { ...grant('git.commit'), rank: 3 }]), /rank3_never_reusable/);
    assert.equal(invalidStore.getStoreHealth().grantCount, 0);
    assert.equal(fs.existsSync(invalidStorePath), false, 'validation failure must not persist a partial first grant');

    const failingStorePath = path.join(dir, 'failing-grants.json');
    const failingStore = createGrantStore({
      storePath: failingStorePath,
      injectRename: () => { throw new Error('injected_batch_write_failure'); }
    });
    assert.throws(() => failingStore.addGrants([grant('source.edit'), grant('tests.run')]), /injected_batch_write_failure/);
    assert.equal(failingStore.getStoreHealth().grantCount, 0);
    assert.equal(fs.existsSync(failingStorePath), false, 'failed atomic replacement must leave no partial batch on disk');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('grant-store dedupe refresh keeps lifetime and expiry consistent when switching temporary and persistent', () => {
  const dir = makeSafeDir('tmp-grant-lifetime');
  const storePath = path.join(dir, 'grants.json');
  try {
    const store = createGrantStore({ storePath });
    const persistent = store.addGrant({ ...grant('source.edit'), lifetime: 'persistent', ttlMs: null });
    assert.equal(persistent.grant.lifetime, 'persistent');
    assert.equal(persistent.grant.expiresAt, null);

    const temporary = store.addGrant(grant('source.edit'));
    assert.equal(temporary.refreshed, true);
    assert.equal(temporary.grant.lifetime, 'temporary');
    assert.equal(typeof temporary.grant.expiresAt, 'string');

    const persistentAgain = store.addGrant({ ...grant('source.edit'), lifetime: 'persistent', ttlMs: null });
    assert.equal(persistentAgain.refreshed, true);
    assert.equal(persistentAgain.grant.lifetime, 'persistent');
    assert.equal(persistentAgain.grant.expiresAt, null);
    assert.equal(store.listGrants().grants.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});