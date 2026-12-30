'use strict';
// Read-only Windows media observation through Maple's existing safe entry.
// No caller-controlled executable, player, window, path, or media metadata.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const GATEWAY_ROOT = path.resolve(__dirname, '../../..');
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const REPO_ENTRY = path.join(REPO_ROOT, 'scripts', 'maple-safe-entry.cjs');
const GATEWAY_ENTRY = path.join(GATEWAY_ROOT, 'scripts', 'maple-safe-entry.cjs');
const ENTRY = fs.existsSync(REPO_ENTRY) ? REPO_ENTRY : GATEWAY_ENTRY;
const ROOT = ENTRY === REPO_ENTRY ? REPO_ROOT : GATEWAY_ROOT;
const VALID_STATUS = new Set([
  'NO_FIREFOX_SESSION', 'FIREFOX_SESSION_FOUND', 'AMBIGUOUS', 'UNKNOWN', 'UNSUPPORTED'
]);
const VALID_PLAYBACK = new Set([
  'Playing', 'Paused', 'Stopped', 'Changing', 'Closed', 'Opened', 'UNKNOWN'
]);
const TIMEOUT_MS = 11500;
const MAX_OUTPUT = 3072;

function result(status, reason, fields = {}) {
  return {
    schema: 'maple.media-observation/0.1', status, reason,
    execution: status === 'BLOCKED' ? 'NONE' : 'READONLY_MEDIA_STATUS',
    generalActEnabled: false, hostEnforcement: 'NOT_ATTESTED',
    enforcement: {
      mode: 'GATEWAY_POLICY',
      loopbackOnly: true,
      rank3Denylist: true,
      dpapiSecrets: true,
      osSandbox: false
    },
    ...fields
  };
}
function runProbe() {
  return new Promise(resolve => {
    let child, ended = false, bytes = 0, stdout = '', timedOut = false;
    const finish = value => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      resolve(value);
    };
    try {
      child = spawn(process.execPath, [ENTRY], {
        cwd: ROOT, shell: false, windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      });
    } catch {
      resolve({started: false}); return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish({started: true, timedOut: true});
    }, TIMEOUT_MS);
    child.once('error', () => finish({started: false}));
    child.stdout.on('data', data => {
      bytes += data.length;
      if (bytes > MAX_OUTPUT) {
        child.kill();
        finish({started: true, overflow: true});
      } else stdout += data.toString('utf8');
    });
    child.once('close', (code, signal) => {
      finish({started: true, code, signal, stdout, timedOut});
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({version: 1, operation: 'media_status'}) + '\n');
    timer.unref?.();
  });
}
function parseProbe(proc) {
  if (!proc || proc.started === false) return result('UNKNOWN', 'media_probe_unavailable');
  if (proc.timedOut || proc.overflow || proc.signal || proc.code !== 0 ||
    typeof proc.stdout !== 'string' ||
    Buffer.byteLength(proc.stdout, 'utf8') > MAX_OUTPUT)
    return result('UNKNOWN', 'media_probe_incomplete');
  try {
    const data = JSON.parse(proc.stdout.trim());
    if (!data || data.schema !== 'maple.safe-entry/0.1' ||
      !VALID_STATUS.has(data.status) ||
      data.execution !== 'READONLY_MEDIA_STATUS' ||
      data.source !== 'windows-gsmtc' ||
      data.trustedGrant !== false || data.generalActEnabled !== false ||
      data.autoplayVerified !== false ||
      !Number.isInteger(data.firefoxSessionCount) ||
      data.firefoxSessionCount < 0 || data.firefoxSessionCount > 100 ||
      !VALID_PLAYBACK.has(data.playbackStatus))
      return result('UNKNOWN', 'invalid_media_receipt');
    const count = data.firefoxSessionCount;
    if ((data.status === 'FIREFOX_SESSION_FOUND' && count !== 1) ||
      (data.status === 'AMBIGUOUS' && count < 2) ||
      (data.status === 'NO_FIREFOX_SESSION' && count !== 0) ||
      (data.status !== 'FIREFOX_SESSION_FOUND' && data.playbackStatus !== 'UNKNOWN'))
      return result('UNKNOWN', 'invalid_media_consistency');
    return result(data.status, null, {
      source: 'windows-gsmtc',
      firefoxSessionCount: count,
      playbackStatus: data.playbackStatus,
      metadataRead: false,
      appActionExecuted: false,
      autoplayVerified: false,
      mediaIdentityVerified: false,
      physicalAudioVerified: false
    });
  } catch {
    return result('UNKNOWN', 'invalid_media_receipt');
  }
}
async function observeMediaStatus(args, {run = runProbe} = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
    Object.getPrototypeOf(args) !== Object.prototype ||
    Object.keys(args).length !== 0)
    return result('BLOCKED', 'arguments_not_allowed');
  try {return parseProbe(await run());}
  catch {return result('UNKNOWN', 'media_probe_failed');}
}
module.exports = {observeMediaStatus, parseProbe};
