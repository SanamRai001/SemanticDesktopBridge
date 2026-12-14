'use strict';
// Fail-closed local process identity verification for Maple lifecycle management.
//
// Prevents Windows PID reuse from fooling lock recovery, registry ownership checks,
// or launcher reuse into adopting or blocking on an unrelated foreign process.
//
// Security & safety invariants:
// - Read-only process inspection only. Never kills or signals any process.
// - Never logs or persists raw command-line arguments or secrets; callers receive
//   only structured identity verification results.
// - Fails closed when inspection is unavailable or times out: unknown liveness is
//   never treated as dead (for lock stealing) and never treated as Maple-owned.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');

const ROLE_MARKERS = Object.freeze({
  supervisor: Object.freeze({
    exeNames: ['node.exe', 'node'],
    cmdTokens: ['unified-local-supervisor.cjs']
  }),
  hub: Object.freeze({
    exeNames: ['node.exe', 'node'],
    cmdTokens: ['hub-server.cjs']
  }),
  ui: Object.freeze({
    exeNames: ['node.exe', 'node'],
    cmdTokens: ['vite.js', 'maple-control-center']
  }),
  'native-child': Object.freeze({
    exeNames: ['node.exe', 'node'],
    cmdTokens: ['child\\server.cjs', 'child/server.cjs', 'server.cjs']
  }),
  tunnel: Object.freeze({
    exeNames: ['tunnel-client.exe', 'tunnel-client'],
    cmdTokens: ['tunnel-client']
  })
});

function basicPidState(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'invalid';
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (err) {
    if (err && err.code === 'ESRCH') return 'dead';
    if (err && err.code === 'EPERM') return 'alive';
    return 'unknown';
  }
}

function queryWindowsProcess(pid, { timeoutMs = 4000, spawnSyncImpl = spawnSync } = {}) {
  const batch = queryWindowsProcesses([pid], { timeoutMs, spawnSyncImpl });
  if (!batch.ok) return { ok: false, reason: batch.reason };
  const entry = batch.byPid.get(pid);
  if (!entry) return { ok: true, found: false };
  return { ok: true, found: true, ...entry };
}

function queryWindowsProcesses(pids, { timeoutMs = 4000, spawnSyncImpl = spawnSync } = {}) {
  const validPids = [...new Set((Array.isArray(pids) ? pids : []).filter(p => Number.isSafeInteger(p) && p > 0))];
  if (validPids.length === 0) return { ok: true, byPid: new Map() };
  const filter = validPids.map(p => `ProcessId=${p}`).join(' OR ');
  const script = [
    `$ps = @(Get-CimInstance Win32_Process -Filter "${filter}" -ErrorAction Stop)`,
    'if ($ps.Count -eq 0) { Write-Output "[]"; exit 0 }',
    '$out = @($ps | ForEach-Object { @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; cmd = [string]$_.CommandLine } })',
    'Write-Output (ConvertTo-Json -InputObject $out -Compress)'
  ].join('; ');
  try {
    const res = spawnSyncImpl(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: timeoutMs }
    );
    if (res.error) return { ok: false, reason: res.error.code || 'query_error' };
    if (res.status !== 0) return { ok: false, reason: `query_exit_${res.status}` };
    const text = String(res.stdout || '').trim();
    const byPid = new Map();
    if (!text || text === '[]') return { ok: true, byPid };
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const p = Number(item.pid);
      if (!Number.isSafeInteger(p) || p <= 0) continue;
      byPid.set(p, {
        pid: p,
        ppid: Number.isSafeInteger(Number(item.ppid)) ? Number(item.ppid) : null,
        name: typeof item.name === 'string' ? item.name : '',
        commandLine: typeof item.cmd === 'string' ? item.cmd : ''
      });
    }
    return { ok: true, byPid };
  } catch (err) {
    return { ok: false, reason: err?.code || 'query_exception' };
  }
}

function queryPosixProcess(pid, { fsImpl = fs } = {}) {
  try {
    const raw = fsImpl.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const cmd = raw.replace(/\0+/g, ' ').trim();
    let name = '';
    try {
      name = fsImpl.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
    } catch {}
    return { ok: true, found: true, pid, ppid: null, name, commandLine: cmd };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: true, found: false };
    return { ok: false, reason: err?.code || 'proc_read_failed' };
  }
}

function matchesRoleIdentity(info, role, { expectedParentPid = null } = {}) {
  const spec = ROLE_MARKERS[role];
  if (!spec) return { verified: false, reason: 'unknown_role' };
  const lowerName = String(info?.name || '').toLowerCase();
  const lowerCmd = String(info?.commandLine || '').toLowerCase();
  const exeMatch = spec.exeNames.some(exe => lowerName === exe);
  if (!exeMatch) {
    return { verified: false, reason: 'executable_mismatch' };
  }
  if (!lowerCmd) {
    return { verified: false, reason: 'command_line_unavailable' };
  }
  const tokenMatch = spec.cmdTokens.some(tok => lowerCmd.includes(tok));
  if (!tokenMatch) {
    return { verified: false, reason: 'command_line_mismatch' };
  }
  if (
    Number.isSafeInteger(expectedParentPid) &&
    expectedParentPid > 0 &&
    Number.isSafeInteger(info?.ppid) &&
    info.ppid !== expectedParentPid
  ) {
    return { verified: false, reason: 'parent_pid_mismatch' };
  }
  return { verified: true, reason: 'verified' };
}

/**
 * Inspect whether `pid` is alive and matches the expected Maple `role`.
 * Returns:
 * - { status: 'dead', alive: false, verified: false, reason: 'not_running' }
 * - { status: 'verified', alive: true, verified: true, reason: 'verified', ppid }
 * - { status: 'foreign', alive: true, verified: false, reason: '<mismatch>' }
 * - { status: 'unknown', alive: null|true, verified: false, reason: '<query_error>' }
 */
function verifyProcessRole(pid, role, {
  expectedParentPid = null,
  timeoutMs = 2000,
  platform = process.platform,
  queryProcess = null,
  basicPidStateFn = basicPidState
} = {}) {
  const basic = basicPidStateFn(pid);
  if (basic === 'invalid') {
    return Object.freeze({ status: 'dead', alive: false, verified: false, reason: 'invalid_pid', ppid: null });
  }
  if (basic === 'dead') {
    return Object.freeze({ status: 'dead', alive: false, verified: false, reason: 'not_running', ppid: null });
  }

  // Fast path: when verifying our own parent process as supervisor (e.g. Hub forked by supervisor),
  // a live parent PID is positively verified as our owning supervisor.
  if (role === 'supervisor' && Number.isSafeInteger(process.ppid) && pid === process.ppid && typeof queryProcess !== 'function') {
    return Object.freeze({
      status: 'verified',
      alive: true,
      verified: true,
      reason: 'verified_parent_process',
      ppid: null
    });
  }

  // Fast path for the current process itself when verifying our own supervisor/hub role.
  if (pid === process.pid && typeof queryProcess !== 'function') {
    const selfCmd = Array.isArray(process.argv) ? process.argv.join(' ') : '';
    const selfName = platform === 'win32' ? 'node.exe' : 'node';
    const match = matchesRoleIdentity({ name: selfName, commandLine: selfCmd, ppid: process.ppid }, role, { expectedParentPid });
    return Object.freeze({
      status: match.verified ? 'verified' : 'foreign',
      alive: true,
      verified: match.verified,
      reason: match.reason,
      ppid: Number.isSafeInteger(process.ppid) ? process.ppid : null
    });
  }

  const queried = typeof queryProcess === 'function'
    ? queryProcess(pid)
    : (platform === 'win32' ? queryWindowsProcess(pid, { timeoutMs }) : queryPosixProcess(pid));

  if (!queried || queried.ok !== true) {
    return Object.freeze({
      status: 'unknown',
      alive: basic === 'alive' ? true : null,
      verified: false,
      reason: queried?.reason || 'inspection_unavailable',
      ppid: null
    });
  }
  if (queried.found === false) {
    return Object.freeze({ status: 'dead', alive: false, verified: false, reason: 'not_running', ppid: null });
  }

  const match = matchesRoleIdentity(queried, role, { expectedParentPid });
  return Object.freeze({
    status: match.verified ? 'verified' : 'foreign',
    alive: true,
    verified: match.verified,
    reason: match.reason,
    ppid: Number.isSafeInteger(queried.ppid) ? queried.ppid : null
  });
}

/**
 * Helper for lock/registry stale-owner checks: returns true ONLY when the recorded
 * supervisor PID is positively confirmed dead OR positively confirmed to be a foreign
 * (reused) process that is NOT Maple's unified-local-supervisor.cjs.
 * Fails closed (returns false) whenever inspection is unavailable/unknown.
 */
function isSupervisorOwnerGone(pid, opts = {}) {
  const res = verifyProcessRole(pid, 'supervisor', opts);
  return res.status === 'dead' || res.status === 'foreign';
}

module.exports = {
  ROLE_MARKERS,
  basicPidState,
  queryWindowsProcess,
  queryWindowsProcesses,
  matchesRoleIdentity,
  verifyProcessRole,
  isSupervisorOwnerGone
};
