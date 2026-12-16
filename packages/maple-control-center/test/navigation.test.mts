import test from 'node:test';
import assert from 'node:assert/strict';
import { PRIMARY_NAV_ITEMS, normalizeTabId } from '../src/navigation.ts';

test('Control Center navigation is consolidated to 4 primary tabs', () => {
  assert.deepEqual(
    PRIMARY_NAV_ITEMS.map(item => item.id),
    ['agent', 'permissions', 'connect', 'system']
  );
  assert.equal(PRIMARY_NAV_ITEMS[0].label, 'Agent');
});

test('normalizeTabId maps legacy tab IDs cleanly to the 4-tab architecture', () => {
  assert.equal(normalizeTabId('agent'), 'agent');
  assert.equal(normalizeTabId('permissions'), 'permissions');
  assert.equal(normalizeTabId('activity'), 'permissions');
  assert.equal(normalizeTabId('connect'), 'connect');
  assert.equal(normalizeTabId('mcp'), 'connect');
  assert.equal(normalizeTabId('providers'), 'connect');
  assert.equal(normalizeTabId('overview'), 'system');
  assert.equal(normalizeTabId('tasks'), 'system');
  assert.equal(normalizeTabId('system'), 'system');
});
