'use strict';
// One disposable localhost fixture action. No caller-chosen URL, command, grant or profile.
// Fixture-only precursor for a future authenticated executor; not host isolation.
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const repoRoot = path.resolve(__dirname, '../../../../..');
const script = path.join(repoRoot, 'scripts', 'maple-owned-browser-task.cjs');
const SCHEMA = 'maple.owned-browser-task/0.1';
const DEADLINE_MS = 11000;
const MAX_OUTPUT_BYTES = 8192;

let active = false;

function response(status, reason, fields = {}) {
  return {
    content: [{ type: 'text', text: JSON.stringify({
      schema: 'maple.browser-tool/0.2', status, reason,
      execution: status === 'VERIFIED' ? 'OWNED_FIXTURE_ONLY' : 'NONE',
      hostEnforced: false, generalActEnabled: false, ...fields
    }) }],
    isError: status !== 'VERIFIED'
  };
}

// Non-blocking subprocess. A timeout or transport loss cannot prove the absence
// of an already executed side effect, even if child termination was requested.
function runBoundedChild(node, args, options = {}) {
  return new Promise(resolve => {
    let child, settled = false, timer, graceTimer, stdout = '', count = 0;
    let overflow = false, timedOut = false;
    const settle = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      resolve(value);
    };
    try {
      child = spawn(node, args, {
        cwd: options.cwd ?? root,
        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch {
      settle({ launched: false });
      return;
    }
    child.stdout.on('data', chunk => {
      count += chunk.length;
      if (count > MAX_OUTPUT_BYTES) {
        overflow = true;
        child.kill();
        return;
      }
      stdout += chunk.toString('utf8');
    });
    child.once('error', () => settle({ launched: false }));
    child.once('close', (code, signal) => {
      settle({ launched: true, status: code, signal, stdout, timedOut, overflow });
    });
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      graceTimer = setTimeout(() =>
        settle({ launched: true, status: null, timedOut: true, overflow, stdout: '' }), 750);
      graceTimer.unref?.();
    }, options.timeout ?? DEADLINE_MS);
    timer.unref?.();
  });
}

function validateReceipt(outcome) {
  if (outcome.error || outcome.timedOut || outcome.overflow || outcome.signal ||
    outcome.status !== 0 || typeof outcome.stdout !== 'string' ||
    Buffer.byteLength(outcome.stdout, 'utf8') > MAX_OUTPUT_BYTES)
    return response('UNKNOWN', 'fixture_effect_cannot_be_excluded');

  let receipt;
  try { receipt = JSON.parse(outcome.stdout.trim()); }
  catch { return response('UNKNOWN', 'fixture_receipt_invalid'); }
  if (!receipt || receipt.schema !== SCHEMA || receipt.status !== 'VERIFIED' ||
    receipt.variant !== 'normal' || receipt.execution !== 'OWNED_FIXTURE_ONLY' ||
    receipt.target !== 'TEMPORARY_LOOPBACK_ONLY' ||
    receipt.trustedGrant !== false || receipt.generalActEnabled !== false ||
    receipt.actionAttempted !== true || receipt.serverAttempts !== 1 ||
    receipt.serverEffects !== 1 || receipt.unexpectedRequests !== 0 ||
    receipt.requestBlocked !== 0 || receipt.unexpectedPages !== 0 ||
    receipt.cleanupVerified !== true || receipt.testExpectationMet !== true ||
    !Number.isFinite(receipt.localElapsedMs) || receipt.localElapsedMs < 0 ||
    receipt.localElapsedMs > DEADLINE_MS)
    return response('UNKNOWN', 'fixture_postcondition_not_proven');

  return response('VERIFIED', null, {
    target: 'TEMPORARY_LOOPBACK_ONLY',
    result: 'ONE_SYNTHETIC_SERVER_EFFECT',
    serverAttempts: 1, serverEffects: 1,
    localElapsedMs: receipt.localElapsedMs,
    cleanupVerified: true
  });
}

async function invokeBrowserFixture(args, {node=process.execPath, run=runBoundedChild} = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
    Object.getPrototypeOf(args) !== Object.prototype || Object.keys(args).length !== 0)
    return response('BLOCKED', 'arguments_not_allowed');

  if (active) return response('BLOCKED', 'fixture_action_busy');
  active = true;
  try {
    const result = await run(node, [script, '--permit-owned-loopback-task', '--case=normal'], {
      cwd: root, timeout: DEADLINE_MS
    });
    if (!result || result.launched === false) return response('BLOCKED', 'fixture_process_not_started');
    return validateReceipt(result);
  } catch {
    return response('UNKNOWN', 'fixture_effect_cannot_be_excluded');
  } finally {
    active = false;
  }
}

module.exports = { invokeBrowserFixture, runBoundedChild };
