import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  grantGroup,
  groupGrants,
  isLifetimeGrant,
  lifetimeLabel
} from '../src/grantPresentation.ts';

test('grantGroup maps backend statuses to UI groups', () => {
  assert.equal(grantGroup('ACTIVE'), 'active');
  assert.equal(grantGroup('EXPIRED'), 'expired');
  assert.equal(grantGroup('REVOKED'), 'history');
  assert.equal(grantGroup('STALE_EPOCH'), 'history');
  assert.equal(grantGroup('CLIENT_REVOKED'), 'history');
  assert.equal(grantGroup('STALE_CLIENT'), 'history');
  assert.equal(grantGroup('INVALID_EXPIRY'), 'history');
  // Unknown/absent status must never imply active access.
  assert.equal(grantGroup(undefined), 'history');
  assert.equal(grantGroup(null), 'history');
  assert.equal(grantGroup('something_else'), 'history');
});

test('groupGrants separates active, expired and history, each sorted newest-first', () => {
  const grants = [
    { grantId: 'a1', status: 'ACTIVE', createdAt: '2026-12-01T00:00:00.000Z' },
    { grantId: 'a2', status: 'ACTIVE', createdAt: '2026-12-03T00:00:00.000Z' },
    { grantId: 'e1', status: 'EXPIRED', createdAt: '2026-12-02T00:00:00.000Z' },
    { grantId: 'r1', status: 'REVOKED', createdAt: '2026-12-01T00:00:00.000Z' },
    { grantId: 'r2', status: 'REVOKED', createdAt: '2026-12-04T00:00:00.000Z' }
  ];
  const { active, expired, history } = groupGrants(grants);
  assert.deepEqual(active.map(g => g.grantId), ['a2', 'a1']);
  assert.deepEqual(expired.map(g => g.grantId), ['e1']);
  assert.deepEqual(history.map(g => g.grantId), ['r2', 'r1']);
});

test('re-grant after revocation: new ACTIVE goes to active group, old REVOKED to history', () => {
  const grants = [
    { grantId: 'old', status: 'REVOKED', createdAt: '2026-12-01T00:00:00.000Z' },
    { grantId: 'new', status: 'ACTIVE', createdAt: '2026-12-05T00:00:00.000Z' }
  ];
  const { active, history } = groupGrants(grants);
  assert.deepEqual(active.map(g => g.grantId), ['new']);
  assert.deepEqual(history.map(g => g.grantId), ['old']);
});

test('isLifetimeGrant treats null/undefined expiry as lifetime', () => {
  assert.equal(isLifetimeGrant(null), true);
  assert.equal(isLifetimeGrant(undefined), true);
  assert.equal(isLifetimeGrant('2026-12-31T00:00:00.000Z'), false);
});

test('lifetimeLabel never labels a lifetime grant as expired and always labels temporary grants', () => {
  const fmt = (v: string | number | null | undefined) => (typeof v === 'string' ? v : String(v));
  assert.equal(lifetimeLabel(null, fmt), 'Persistent · no expiry');
  assert.equal(lifetimeLabel(undefined, fmt), 'Persistent · no expiry');
  assert.equal(
    lifetimeLabel('2026-12-31T00:00:00.000Z', fmt),
    'Temporary · expires 2026-12-31T00:00:00.000Z'
  );
  // A null-expiry record must never produce an expiry/expired label.
  assert.ok(!lifetimeLabel(null, fmt).includes('expires'));
  assert.ok(!lifetimeLabel(null, fmt).includes('Expired'));
});

test('workspace grant view distinguishes loading, unavailable, empty and populated states', async () => {
  const { workspaceGrantViewState } = await import('../src/grantPresentation.ts');
  assert.equal(workspaceGrantViewState({ loading: true, unavailable: false, count: 0 }), 'loading');
  assert.equal(workspaceGrantViewState({ loading: false, unavailable: true, count: 0 }), 'unavailable');
  assert.equal(workspaceGrantViewState({ loading: false, unavailable: false, count: 0 }), 'ready');
  assert.equal(workspaceGrantViewState({ loading: false, unavailable: false, count: 1 }), 'ready');
});

test('workspace grant remaining time uses readable hours and minutes', async () => {
  const { workspaceGrantRemainingLabel } = await import('../src/grantPresentation.ts');
  assert.equal(workspaceGrantRemainingLabel(0), 'Expiring');
  assert.equal(workspaceGrantRemainingLabel(60_000), '~1 min');
  assert.equal(workspaceGrantRemainingLabel(7 * 60 * 60_000 + 42 * 60_000), '~7h 42m');
  assert.equal(workspaceGrantRemainingLabel(2 * 60 * 60_000), '~2h');
});
