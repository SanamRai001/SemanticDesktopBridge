'use strict';
// Cross-process file-lock coordinator for Maple authorization admission and grant persistence.
//
// Safeguard A (Partially initialized lock files):
// - Never interprets incomplete or malformed lock metadata as proof of a stale lock.
// - Retries within lockTimeoutMs; recovers ONLY when valid metadata establishes
//   (age > staleLockMs && isPidDead(pid)) under serialized recoverLockPath.
// - Fails closed on indeterminate ownership, symlinked lock paths, or recovery failure.
//
// Safeguard B (Global lock ordering):
// - Enforces strict hierarchy: ADMISSION (rank 1) BEFORE GRANT_STORE (rank 2).
// - Attempting to acquire a lower-rank lock while holding a higher-rank lock
//   throws Error('lock_order_violation') immediately.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LOCK_RANK = Object.freeze({
  // Rank 0 is the outermost process-lifetime admission lock. It must be acquired before any
  // other Maple lock and is never taken by short-lived critical sections.
  SUPERVISOR: 0,
  ADMISSION: 1,
  GRANT_STORE: 2,
  OAUTH_STORE: 3,
  POLICY_STORE: 4,
  PROVIDER_STORE: 5,
  TASK_STORE: 6,
  RUNTIME_REGISTRY: 7,
  CONFIG_STORE: 8,
  MEMORY_STORE: 9,
  RECEIPT_STORE: 10,
  CATALOG_STORE: 11,
  PLUGINS_STORE: 12,
  EXTENSION_BRIDGE: 13,
  WORKSPACE_STORE: 14,
  WORKFLOW_STORE: 15,
  DEVICE_REGISTRY: 16,
  CAPABILITY_PACKAGES: 17,
  AGENT_SESSIONS: 18
});

// Process-local held-lock tracker for lock-order enforcement and same-turn reentrancy.
const heldLocks = new Map(); // normalizedLockPath -> { rank, depth, lockToken }

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

function isPidDead(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === 'ESRCH';
  }
}

function defaultCoordinationDir(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple');
}

function admissionLockPathForDir(dir) {
  return path.join(dir, 'authz-admission.lock');
}

// Process-lifetime admission lock owned by the unified supervisor. One supervisor per state dir.
function supervisorLockPathForDir(dir) {
  return path.join(dir, 'supervisor.lock');
}

function lockKey(lockPath) {
  const resolved = path.resolve(lockPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function tryCreateLockFile(filePath, payload) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'wx', 0o600);
    const data = JSON.stringify(payload);
    const buf = Buffer.from(data, 'utf8');
    const written = fs.writeSync(fd, buf, 0, buf.length);
    if (written !== buf.length) {
      throw new Error('partial_lock_write');
    }
    return true;
  } catch (err) {
    if (err?.code === 'EEXIST') return false;
    throw err;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function readLockInfo(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { ok: false, reason: 'missing', info: null };
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink', info: null };
    if (!st.isFile() || st.size > 4096) return { ok: false, reason: 'invalid_type_or_size', info: null };
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) return { ok: false, reason: 'malformed_or_partial', info: null };
    const parsed = JSON.parse(raw);
    if (
      !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      typeof parsed.lockToken !== 'string' || parsed.lockToken.length < 8 ||
      !Number.isInteger(parsed.pid) || parsed.pid <= 0 ||
      !Number.isFinite(parsed.createdAt)
    ) {
      return { ok: false, reason: 'malformed_or_partial', info: null };
    }
    return { ok: true, reason: null, info: parsed };
  } catch {
    // Safeguard A: JSON parse errors may indicate a partially written lock file.
    return { ok: false, reason: 'malformed_or_partial', info: null };
  }
}

const TRANSIENT_UNLINK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DEFAULT_RELEASE_MAX_ATTEMPTS = 5;
const DEFAULT_RELEASE_RETRY_DELAY_MS = 15;

function releaseLockIfOwned(filePath, expectedToken, {
  unlinkFn = fs.unlinkSync,
  maxAttempts = DEFAULT_RELEASE_MAX_ATTEMPTS,
  retryDelayMs = DEFAULT_RELEASE_RETRY_DELAY_MS
} = {}) {
  const attempts = Math.max(1, Math.min(20, Number.isInteger(maxAttempts) ? maxAttempts : DEFAULT_RELEASE_MAX_ATTEMPTS));
  const delayMs = Math.max(0, Math.min(100, Number.isInteger(retryDelayMs) ? retryDelayMs : DEFAULT_RELEASE_RETRY_DELAY_MS));

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const res = readLockInfo(filePath);
    if (res.reason === 'missing') {
      return { released: true, reason: 'already_absent', attempts: attempt };
    }
    if (!res.ok) {
      // Never remove a lock whose ownership cannot be confirmed (symlink / malformed / unreadable).
      return { released: false, reason: res.reason || 'ownership_unverified', attempts: attempt };
    }
    if (res.info.lockToken !== expectedToken) {
      // Never remove a lock owned by another process/holder.
      return { released: false, reason: 'ownership_mismatch', attempts: attempt };
    }
    try {
      unlinkFn(filePath);
      return { released: true, reason: 'released', attempts: attempt };
    } catch (err) {
      const code = err && err.code;
      if (code === 'ENOENT') {
        return { released: true, reason: 'already_absent', attempts: attempt };
      }
      if (attempt < attempts && TRANSIENT_UNLINK_CODES.has(code)) {
        if (delayMs > 0) sleepSync(delayMs);
        continue;
      }
      return {
        released: false,
        reason: TRANSIENT_UNLINK_CODES.has(code) ? `transient_unlink_exhausted:${code}` : (code || 'unlink_failed'),
        code: code || null,
        attempts: attempt
      };
    }
  }
  return { released: false, reason: 'release_exhausted', attempts };
}

function getHeldLockState(lockPath) {
  const entry = heldLocks.get(lockKey(lockPath));
  return entry ? { ...entry } : null;
}

function assertLockDirectorySafe(lockPath) {
  const dir = path.dirname(lockPath);
  if (fs.existsSync(dir)) {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error('lock_directory_invalid_or_symlink');
    }
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (fs.existsSync(lockPath) && fs.lstatSync(lockPath).isSymbolicLink()) {
    throw new Error('symlink_lock_path_rejected');
  }
}

function withFileLock({
  lockPath,
  recoverLockPath = `${lockPath}.recover`,
  rank = LOCK_RANK.GRANT_STORE,
  lockTimeoutMs = 2000,
  staleLockMs = 10000,
  timeoutError = 'file_lock_timeout',
  isPidDeadFn = isPidDead,
  unlinkFn = fs.unlinkSync,
  releaseMaxAttempts = DEFAULT_RELEASE_MAX_ATTEMPTS,
  releaseRetryDelayMs = DEFAULT_RELEASE_RETRY_DELAY_MS
}, fn) {
  const key = lockKey(lockPath);

  // Same-turn reentrancy for the exact same lockPath (e.g., admission lock wrapping a revocation commit).
  const alreadyHeld = heldLocks.get(key);
  if (alreadyHeld) {
    if (alreadyHeld.releaseFailed) {
      // Attempt recovery of prior failed release before deciding whether to fail closed.
      const retryRel = releaseLockIfOwned(lockPath, alreadyHeld.lockToken, {
        unlinkFn,
        maxAttempts: releaseMaxAttempts,
        retryDelayMs: releaseRetryDelayMs
      });
      if (retryRel.released) {
        heldLocks.delete(key);
      } else {
        const err = new Error(`lock_release_failed:${retryRel.reason}`);
        err.code = retryRel.code || 'LOCK_RELEASE_FAILED';
        throw err;
      }
    } else {
      alreadyHeld.depth += 1;
      try {
        return fn(alreadyHeld.lockToken);
      } finally {
        alreadyHeld.depth -= 1;
      }
    }
  }

  // Safeguard B: Enforce strict global lock ordering (ADMISSION=1 BEFORE GRANT_STORE=2).
  for (const [, held] of heldLocks) {
    if (held.rank > rank) {
      throw new Error('lock_order_violation');
    }
  }

  assertLockDirectorySafe(lockPath);

  const lockToken = crypto.randomBytes(16).toString('hex');
  const payload = { lockToken, pid: process.pid, createdAt: Date.now() };
  const deadline = Date.now() + lockTimeoutMs;
  let acquired = false;

  function tryAcquireRecoverLock() {
    const recToken = crypto.randomBytes(16).toString('hex');
    const recPayload = { lockToken: recToken, pid: process.pid, createdAt: Date.now() };
    if (tryCreateLockFile(recoverLockPath, recPayload)) {
      return recToken;
    }
    // MEDIUM-4: Safe non-recursive stale recovery for crashed recoverLockPath holders.
    // Never reclaim malformed/partial/ambiguous recovery lock metadata (Safeguard A).
    const recInfo = readLockInfo(recoverLockPath);
    if (recInfo.reason === 'symlink') {
      throw new Error('symlink_lock_path_rejected');
    }
    if (!recInfo.ok) {
      return null;
    }
    if ((Date.now() - recInfo.info.createdAt) <= staleLockMs || !isPidDeadFn(recInfo.info.pid)) {
      return null;
    }
    // Re-verify exact token & dead PID before unlinking crashed recover lock.
    const recInfo2 = readLockInfo(recoverLockPath);
    if (!recInfo2.ok || recInfo2.info.lockToken !== recInfo.info.lockToken || !isPidDeadFn(recInfo2.info.pid)) {
      return null;
    }
    try { fs.unlinkSync(recoverLockPath); } catch { return null; }
    return tryCreateLockFile(recoverLockPath, recPayload) ? recToken : null;
  }

  function attemptSerializedStaleRecovery() {
    const recToken = tryAcquireRecoverLock();
    if (!recToken) {
      return false;
    }
    try {
      const read1 = readLockInfo(lockPath);
      if (read1.reason === 'missing') {
        return tryCreateLockFile(lockPath, payload);
      }
      // Safeguard A: NEVER reclaim a lock with malformed/partial/symlink metadata!
      if (!read1.ok) {
        return false;
      }
      if ((Date.now() - read1.info.createdAt) <= staleLockMs || !isPidDeadFn(read1.info.pid)) {
        return false;
      }
      // Re-verify exact token & dead PID while serialized under recoverLockPath.
      const read2 = readLockInfo(lockPath);
      if (!read2.ok || read2.info.lockToken !== read1.info.lockToken || !isPidDeadFn(read2.info.pid)) {
        return false;
      }
      try { fs.unlinkSync(lockPath); } catch { return false; }
      return tryCreateLockFile(lockPath, payload);
    } finally {
      releaseLockIfOwned(recoverLockPath, recToken);
    }
  }

  while (!acquired) {
    if (fs.existsSync(lockPath)) {
      try {
        if (fs.lstatSync(lockPath).isSymbolicLink()) {
          throw new Error('symlink_lock_path_rejected');
        }
      } catch (err) {
        if (err?.message === 'symlink_lock_path_rejected') throw err;
      }
    }
    if (tryCreateLockFile(lockPath, payload)) {
      acquired = true;
      break;
    }
    const existing = readLockInfo(lockPath);
    if (existing.reason === 'symlink') {
      throw new Error('symlink_lock_path_rejected');
    }
    // Only attempt recovery if metadata is COMPLETE/VALID, older than staleLockMs, and PID is dead.
    if (existing.ok && (Date.now() - existing.info.createdAt > staleLockMs) && isPidDeadFn(existing.info.pid)) {
      if (attemptSerializedStaleRecovery()) {
        acquired = true;
        break;
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(timeoutError);
    }
    sleepSync(15);
  }

  heldLocks.set(key, { rank, depth: 1, lockToken, releaseFailed: false });
  let result;
  let fnError = null;
  let hasFnError = false;
  try {
    result = fn(lockToken);
  } catch (err) {
    fnError = err;
    hasFnError = true;
  }

  const rel = releaseLockIfOwned(lockPath, lockToken, {
    unlinkFn,
    maxAttempts: releaseMaxAttempts,
    retryDelayMs: releaseRetryDelayMs
  });
  if (rel.released) {
    heldLocks.delete(key);
  } else {
    const cur = heldLocks.get(key);
    if (cur) {
      heldLocks.set(key, { ...cur, depth: 0, releaseFailed: true, releaseError: rel.reason });
    }
  }

  if (hasFnError) {
    throw fnError;
  }
  if (!rel.released) {
    const err = new Error(`lock_release_failed:${rel.reason}`);
    err.code = rel.code || 'LOCK_RELEASE_FAILED';
    throw err;
  }
  return result;
}

function getHeldLockRanks() {
  return [...heldLocks.values()].map(v => v.rank);
}

// Acquires an exclusive, process-lifetime lock that stays held until release() is called.
// Used for single-instance admission (the unified supervisor), not for critical sections.
// - Never reclaims malformed/partial/symlink metadata (fails closed).
// - Reclaims only complete metadata whose recorded PID is dead.
// - Returns { ok, reason, pid, lockToken, release } instead of retrying/throwing on contention.
function acquireLifetimeLock({
  lockPath,
  rank = LOCK_RANK.SUPERVISOR,
  isPidDeadFn = isPidDead,
  payloadExtra = null
} = {}) {
  if (typeof lockPath !== 'string' || !lockPath.trim()) {
    throw new TypeError('lock_path_required');
  }
  const resolved = path.resolve(lockPath);
  const key = lockKey(resolved);
  if (heldLocks.has(key)) {
    return { ok: false, reason: 'already_held_by_this_process', pid: process.pid, lockToken: null, release: () => ({ released: true, reason: 'already_released' }) };
  }
  for (const [, held] of heldLocks) {
    if (held.rank > rank) {
      throw new Error('lock_order_violation');
    }
  }

  assertLockDirectorySafe(resolved);

  const lockToken = crypto.randomBytes(16).toString('hex');
  const payload = {
    ...(payloadExtra && typeof payloadExtra === 'object' ? payloadExtra : {}),
    lockToken,
    pid: process.pid,
    createdAt: Date.now()
  };
  const create = () => tryCreateLockFile(resolved, payload);

  if (!create()) {
    const existing = readLockInfo(resolved);
    if (existing.reason === 'symlink') {
      throw new Error('symlink_lock_path_rejected');
    }
    if (!existing.ok) {
      // Ambiguous metadata is never reclaimed: a human must inspect the lock file.
      return { ok: false, reason: `existing_lock_${existing.reason || 'unreadable'}`, pid: null, lockToken: null, release: () => ({ released: true, reason: 'already_released' }) };
    }
    if (!isPidDeadFn(existing.info.pid)) {
      return { ok: false, reason: 'already_running', pid: existing.info.pid, lockToken: null, release: () => ({ released: true, reason: 'already_released' }) };
    }
    const recovered = withFileLock({
      lockPath: `${resolved}.recover`,
      rank,
      lockTimeoutMs: 2000
    }, () => {
      const again = readLockInfo(resolved);
      if (again.reason === 'missing') return create();
      if (!again.ok) return false;
      if (!isPidDeadFn(again.info.pid)) return false;
      try { fs.unlinkSync(resolved); } catch { return false; }
      return create();
    });
    if (recovered !== true) {
      const after = readLockInfo(resolved);
      return {
        ok: false,
        reason: after.ok ? 'already_running' : `lock_recovery_failed_${after.reason || 'unknown'}`,
        pid: after.ok ? after.info.pid : null,
        lockToken: null,
        release: () => ({ released: true, reason: 'already_released' })
      };
    }
  }

  heldLocks.set(key, { rank, depth: 1, lockToken, releaseFailed: false });
  let released = false;
  const release = () => {
    if (released) return { released: true, reason: 'already_released' };
    const rel = releaseLockIfOwned(resolved, lockToken);
    if (rel.released) {
      released = true;
      heldLocks.delete(key);
    }
    return rel;
  };
  return { ok: true, reason: null, pid: process.pid, lockToken, release };
}

module.exports = {
  LOCK_RANK,
  isPidDead,
  defaultCoordinationDir,
  admissionLockPathForDir,
  supervisorLockPathForDir,
  readLockInfo,
  releaseLockIfOwned,
  getHeldLockState,
  acquireLifetimeLock,
  withFileLock,
  getHeldLockRanks
};
