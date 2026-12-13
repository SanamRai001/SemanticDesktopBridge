import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LifecycleApiError,
  lifecycleFailureNotice,
  lifecycleOutcomeNotice,
  supervisorApi
} from '../src/supervisorApi.ts';

test('confirmed outcomes produce informational success notices', () => {
  const cases = [
    ['start', 'started', 'Gateway started.'],
    ['stop', 'stopped', 'Gateway stopped.'],
    ['restart', 'restarted', 'Gateway restarted.'],
    ['shutdown', 'stopped', 'Maple is shutting down.']
  ] as const;
  for (const [action, decision, message] of cases) {
    const notice = lifecycleOutcomeNotice(action, decision, message);
    assert.deepEqual(notice, { kind: 'info', message }, `${action}/${decision}`);
  }
});

test('an already-stopped Gateway is informational, not a fresh success', () => {
  const notice = lifecycleOutcomeNotice('stop', 'already_stopped', 'Gateway stopped.');
  assert.deepEqual(notice, { kind: 'info', message: 'The Gateway was already stopped.' });
});

test('a degraded start is a warning and never the success text', () => {
  const byDecision = lifecycleOutcomeNotice('start', 'degraded', 'Gateway started.');
  assert.equal(byDecision.kind, 'warn');
  assert.notEqual(byDecision.message, 'Gateway started.');
  assert.match(byDecision.message, /degraded/i);

  const byState = lifecycleOutcomeNotice('start', 'started', 'Gateway started.', 'DEGRADED');
  assert.equal(byState.kind, 'warn');
  assert.notEqual(byState.message, 'Gateway started.');

  const failedState = lifecycleOutcomeNotice('start', 'started', 'Gateway started.', 'FAILED');
  assert.equal(failedState.kind, 'warn');
});

test('a degraded restart is a warning even though the server says restarted', () => {
  const notice = lifecycleOutcomeNotice('restart', 'restarted', 'Gateway restarted.', 'DEGRADED');
  assert.equal(notice.kind, 'warn');
  assert.notEqual(notice.message, 'Gateway restarted.');
  assert.match(notice.message, /degraded/i);
});

test('an unconfirmed stop warns and never claims success', () => {
  const notice = lifecycleOutcomeNotice('stop', 'stop_unconfirmed', 'Gateway stopped.');
  assert.equal(notice.kind, 'warn');
  assert.notEqual(notice.message, 'Gateway stopped.');
  assert.match(notice.message, /could not be confirmed/i);
});

test('an unconfirmed shutdown is an error, not a success', () => {
  const notice = lifecycleOutcomeNotice('shutdown', 'stop_unconfirmed', 'Maple is shutting down.');
  assert.equal(notice.kind, 'error');
  assert.notEqual(notice.message, 'Maple is shutting down.');
  assert.match(notice.message, /could not be confirmed/i);
});

test('unknown decisions are warnings and never success', () => {
  const notice = lifecycleOutcomeNotice('stop', 'something_new', 'Gateway stopped.');
  assert.equal(notice.kind, 'warn');
  assert.notEqual(notice.message, 'Gateway stopped.');
  assert.match(notice.message, /unrecognised outcome/i);
});

test('failures are errors carrying the mapped lifecycle message', () => {
  const notice = lifecycleFailureNotice(new LifecycleApiError(409, 'lifecycle_transition_in_progress'));
  assert.equal(notice.kind, 'error');
  assert.match(notice.message, /still in progress/i);

  const generic = lifecycleFailureNotice(new Error('boom'));
  assert.deepEqual(generic, { kind: 'error', message: 'boom' });
});

test('a Control Center timeout says the supervisor may still be working', () => {
  const notice = lifecycleFailureNotice(new LifecycleApiError(504, 'lifecycle_upstream_timeout'));
  assert.equal(notice.kind, 'error');
  assert.match(notice.message, /may still be completing/i);
  assert.doesNotMatch(notice.message, /unavailable/i);
});

test('Start extracts a proxy 504 lifecycle_upstream_timeout instead of degrading to http_504', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // The real Start path calls fetch and parses ok/status/text, so mocking fetch exercises it.
    globalThis.fetch = async () => new Response(
      JSON.stringify({ ok: false, error: 'lifecycle_upstream_timeout' }),
      { status: 504, headers: { 'content-type': 'application/json' } }
    );

    let caught: unknown;
    try {
      await supervisorApi.start();
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof LifecycleApiError);
    assert.equal(caught.status, 504);
    assert.equal(caught.code, 'lifecycle_upstream_timeout');
    assert.notEqual(caught.code, 'http_504');

    const notice = lifecycleFailureNotice(caught);
    assert.equal(notice.kind, 'error');
    assert.equal(
      notice.message,
      'The supervisor may still be completing the operation. Check the current runtime state before retrying.'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Start still reports a supervisor error code from the response body', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(
      JSON.stringify({ ok: false, code: 'gateway_already_running' }),
      { status: 409, headers: { 'content-type': 'application/json' } }
    );

    let caught: unknown;
    try {
      await supervisorApi.start();
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof LifecycleApiError);
    assert.equal(caught.status, 409);
    assert.equal(caught.code, 'gateway_already_running');
    const notice = lifecycleFailureNotice(caught);
    assert.equal(notice.message, 'The Gateway is already running.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
