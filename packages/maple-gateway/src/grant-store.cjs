'use strict';
// Persistent per-client authorization grant store (schema: maple.grants/1).
//
// AUTHORIZATION LINEARIZATION POINT & EXECUTION SEMANTICS (Milestone 2.1 Foundation):
// 1. Not-yet-started operations: MUST pass verifyGrantForExecution() immediately before
//    dispatch; if a client or global revocation took effect before this point, the
//    operation MUST NOT begin.
// 2. Already-executing operations: Follow explicit safe-completion or cancellation
//    semantics (e.g., process-tree stop for finite jobs/services; completed file writes
//    cannot be atomically rolled back and are audit-logged).
// 3. Multi-step operations: MUST call verifyGrantForExecution() before each
//    security-sensitive step.
//
// NOTE: Milestone 2.1 establishes and tests this store and its verification contracts
// in isolation; live runtime enforcement is integrated in Milestones 2.2–2.3.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  CLIENT_ID_RE,
  writeAtomicProtectedFile
} = require('./hub-tokens.cjs');
const {
  LOCK_RANK,
  isPidDead,
  admissionLockPathForDir,
  readLockInfo: readRawLockInfo,
  withFileLock
} = require('./file-lock.cjs');
const volumePolicy = require('./volume-policy.cjs');
const { computeTestRecipeHash, RISK_RANK, ALLOWED_BOUNDED_NPM_SCRIPTS } = require('./authz-catalog.cjs');

const SCHEMA = 'maple.grants/1';
const MAX_STORE_BYTES = 512 * 1024;
const VALID_LIFETIMES = new Set(['temporary', 'persistent']);
const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release']);
function isProtectedBranch(branch) {
  if (typeof branch !== 'string' || !branch.trim()) return true;
  const lower = branch.trim().toLowerCase();
  return PROTECTED_BRANCHES.has(lower) || lower.startsWith('release/');
}
const GRANT_ID_RE = /^grt_[a-f0-9]{16,64}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

// --- Windows-aware canonical path helpers (never compare lowercased strings to raw native paths) ---

function normalizeNativePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('invalid_canonical_path');
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error('network_or_unc_path_blocked');
  }
  if (process.platform === 'win32') {
    const norm = path.win32.normalize(trimmed);
    const parsed = path.win32.parse(norm);
    if (!parsed.root || !/^[A-Za-z]:\\$/.test(parsed.root)) {
      throw new Error('invalid_canonical_path');
    }
    return norm.length > 3 ? norm.replace(/\\+$/, '') : norm;
  }
  const norm = path.posix.normalize(trimmed);
  return norm.length > 1 ? norm.replace(/\/+$/, '') : norm;
}

function sameCanonicalPath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  try {
    const na = normalizeNativePath(a);
    const nb = normalizeNativePath(b);
    return process.platform === 'win32'
      ? na.toLowerCase() === nb.toLowerCase()
      : na === nb;
  } catch {
    return false;
  }
}

function isPathWithinRoot(childPath, rootPath) {
  if (typeof childPath !== 'string' || typeof rootPath !== 'string') return false;
  try {
    const normChild = normalizeNativePath(childPath);
    const normRoot = normalizeNativePath(rootPath);
    if (process.platform === 'win32') {
      const lcChild = normChild.toLowerCase();
      const lcRoot = normRoot.toLowerCase();
      if (lcChild === lcRoot) return true;
      const rel = path.win32.relative(lcRoot, lcChild);
      return Boolean(rel) && !rel.startsWith('..') && !path.win32.isAbsolute(rel);
    }
    if (normChild === normRoot) return true;
    const rel = path.posix.relative(normRoot, normChild);
    return Boolean(rel) && !rel.startsWith('..') && !path.posix.isAbsolute(rel);
  } catch {
    return false;
  }
}

function canonicalizeTargetPath(rawPath, kind, { driveProbe } = {}) {
  const norm = normalizeNativePath(rawPath);
  if (kind === 'repository') {
    return volumePolicy.validateRepositoryPath(norm, { ...(driveProbe ? { driveProbe } : {}) });
  }
  if (kind === 'directory' || kind === 'file') {
    const root = process.platform === 'win32' ? path.win32.parse(norm).root : '/';
    if (process.platform === 'win32') {
      const vol = volumePolicy.checkVolumeAllowed(root, { ...(driveProbe ? { driveProbe } : {}) });
      if (!vol.allowed) throw new Error(vol.reason);
    }
    const st = fs.lstatSync(norm);
    if (st.isSymbolicLink()) throw new Error('symlink_target_rejected');
    if (kind === 'directory' && !st.isDirectory()) throw new Error('target_not_directory');
    if (kind === 'file' && !st.isFile()) throw new Error('target_not_file');
    if (!volumePolicy.verifyNoSymlinkAncestors(norm)) {
      throw new Error('symlink_ancestor_rejected');
    }
    const real = normalizeNativePath(fs.realpathSync.native(norm));
    if (!sameCanonicalPath(real, norm)) {
      throw new Error('reparse_point_mismatch');
    }
    return real;
  }
  return norm;
}

function defaultGitRead(repoPath, args) {
  const res = spawnSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 5000,
    maxBuffer: 16384
  });
  if (res.status !== 0) return null;
  return String(res.stdout || '').trim();
}

function defaultGrantStorePath(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'grants.json');
}

function validateTarget(target) {
  if (!isPlainObject(target) || typeof target.kind !== 'string' || !target.kind) return false;
  if (target.kind === 'repository') {
    if (typeof target.canonicalPath !== 'string' || !target.canonicalPath.trim()) return false;
    try { normalizeNativePath(target.canonicalPath); } catch { return false; }
    if (typeof target.branch !== 'string' || !target.branch.trim()) return false;
    if (isProtectedBranch(target.branch)) return false;
    return true;
  }
  if (target.kind === 'directory' || target.kind === 'file') {
    if (typeof target.canonicalPath !== 'string' || !target.canonicalPath.trim()) return false;
    try { normalizeNativePath(target.canonicalPath); } catch { return false; }
    return true;
  }
  return typeof target.id === 'string' && target.id.length > 0 && target.id.length <= 160;
}

function validateGrantRecord(g) {
  if (!isPlainObject(g)) return false;
  if (typeof g.grantId !== 'string' || !GRANT_ID_RE.test(g.grantId)) return false;
  if (typeof g.clientId !== 'string' || !CLIENT_ID_RE.test(g.clientId)) return false;
  if (!Number.isInteger(g.clientGeneration) || g.clientGeneration < 1) return false;
  if (!Number.isInteger(g.globalEpoch) || g.globalEpoch < 1) return false;
  // Rank 3 grants are NEVER reusable and must be rejected on both write and read.
  if (!Number.isInteger(g.rank) || g.rank < RISK_RANK.LOW || g.rank >= RISK_RANK.CRITICAL) return false;
  if (typeof g.capability !== 'string' || !g.capability.trim() || g.capability.length > 80) return false;
  if (!validateTarget(g.target)) return false;
  if (g.constraints !== null && !isPlainObject(g.constraints)) return false;
  if (g.constraints?.recipeManifestHash !== undefined && !Array.isArray(g.constraints.recipeHashes)) return false;
  if (Array.isArray(g.constraints?.recipeHashes)) {
    const hashes = g.constraints.recipeHashes;
    const sortedHashes = [...hashes].sort();
    if (g.capability !== 'tests.run' || g.constraints.recipeManifestVersion !== 1 ||
        g.constraints.recipeHash !== undefined || hashes.length < 1 || hashes.length > 256 ||
        !hashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash)) ||
        new Set(hashes).size !== hashes.length ||
        hashes.some((hash, index) => hash !== sortedHashes[index]) ||
        typeof g.constraints.recipeManifestHash !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(g.constraints.recipeManifestHash) ||
        crypto.createHash('sha256').update(hashes.join('|'), 'utf8').digest('hex') !== g.constraints.recipeManifestHash ||
        g.constraints.recipeCount !== hashes.length ||
        !Array.isArray(g.constraints.allowedTestOps) || g.constraints.allowedTestOps.length < 1 ||
        !g.constraints.allowedTestOps.every(op => ['node_test', 'npm_script'].includes(op)) ||
        new Set(g.constraints.allowedTestOps).size !== g.constraints.allowedTestOps.length ||
        !Array.isArray(g.constraints.allowedNpmScripts) ||
        !g.constraints.allowedNpmScripts.every(script => ALLOWED_BOUNDED_NPM_SCRIPTS.includes(script)) ||
        new Set(g.constraints.allowedNpmScripts).size !== g.constraints.allowedNpmScripts.length ||
        g.constraints.allowedTestOps.includes('npm_script') !== (g.constraints.allowedNpmScripts.length > 0)) return false;
  }
  if (!VALID_LIFETIMES.has(g.lifetime)) return false;
  if (typeof g.createdAt !== 'string') return false;
  if (g.expiresAt !== null && typeof g.expiresAt !== 'string') return false;
  if (g.maxUses !== null && (!Number.isInteger(g.maxUses) || g.maxUses < 1)) return false;
  if (g.usesRemaining !== null && (!Number.isInteger(g.usesRemaining) || g.usesRemaining < 0)) return false;
  if (g.revokedAt !== null && typeof g.revokedAt !== 'string') return false;
  return true;
}

function sameGrantTargetIdentity(a, b) {
  if (!isPlainObject(a) || !isPlainObject(b) || a.kind !== b.kind) return false;
  if (a.kind === 'repository') {
    return sameCanonicalPath(a.canonicalPath, b.canonicalPath) && a.branch === b.branch;
  }
  if (a.kind === 'directory' || a.kind === 'file') {
    return sameCanonicalPath(a.canonicalPath, b.canonicalPath);
  }
  return a.id === b.id;
}

function sameGrantConstraintsIdentity(a, b) {
  const na = a ? { ...a } : null;
  const nb = b ? { ...b } : null;
  if (na === nb) return true;
  if (!na || !nb) return false;
  // For tests.run, the exact recipe or bounded repository recipe manifest is the definitive identity.
  if (na.recipeManifestHash !== undefined || nb.recipeManifestHash !== undefined) {
    return na.recipeManifestHash === nb.recipeManifestHash;
  }
  if (na.recipeHash !== undefined || nb.recipeHash !== undefined) {
    return na.recipeHash === nb.recipeHash;
  }
  const keys = new Set([...Object.keys(na), ...Object.keys(nb)]);
  for (const k of keys) {
    if (JSON.stringify(na[k]) !== JSON.stringify(nb[k])) return false;
  }
  return true;
}

function createGrantStore({
  storePath = defaultGrantStorePath(),
  coordinationDir = null,
  lockTimeoutMs = 2000,
  staleLockMs = 10000,
  injectRename = null,
  isPidDeadFn = isPidDead
} = {}) {
  const effectiveCoordDir = coordinationDir || path.dirname(storePath);
  const admissionLockPath = admissionLockPathForDir(effectiveCoordDir);
  const lockPath = `${storePath}.lock`;
  const recoverLockPath = `${storePath}.recover.lock`;

  function readLockInfo(filePath) {
    const res = readRawLockInfo(filePath);
    return res.ok ? res.info : null;
  }

  function withAdmissionLock(fn) {
    return withFileLock({
      lockPath: admissionLockPath,
      recoverLockPath: `${admissionLockPath}.recover.lock`,
      rank: LOCK_RANK.ADMISSION,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'admission_lock_timeout',
      isPidDeadFn
    }, fn);
  }

  function withStoreLock(fn) {
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.GRANT_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'grant_store_lock_timeout',
      isPidDeadFn
    }, fn);
  }

  // Authoritative disk read (never relies solely on mtimeMs/size).
  // Fails closed on symlinks, reparse points, non-regular files, >MAX_STORE_BYTES, or malformed JSON.
  function readStoreAuthoritative() {
    if (!fs.existsSync(storePath)) {
      return {
        ok: true,
        exists: false,
        store: {
          schema: SCHEMA,
          storeVersion: 0,
          globalEpoch: 1,
          updatedAt: null,
          grants: []
        }
      };
    }
    try {
      const st = fs.lstatSync(storePath);
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_STORE_BYTES) {
        return { ok: false, reason: 'invalid_grant_store_file' };
      }
      const real = fs.realpathSync.native(storePath);
      if (!sameCanonicalPath(real, path.resolve(storePath))) {
        return { ok: false, reason: 'reparse_point_grant_store_rejected' };
      }
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      if (
        !isPlainObject(parsed) ||
        parsed.schema !== SCHEMA ||
        !Number.isInteger(parsed.storeVersion) || parsed.storeVersion < 0 ||
        !Number.isInteger(parsed.globalEpoch) || parsed.globalEpoch < 1 ||
        !Array.isArray(parsed.grants)
      ) {
        return { ok: false, reason: 'malformed_grant_store' };
      }
      return { ok: true, exists: true, store: parsed };
    } catch {
      return { ok: false, reason: 'grant_store_corrupted_or_unavailable' };
    }
  }

  function writeStoreLocked(store) {
    const next = {
      schema: SCHEMA,
      storeVersion: store.storeVersion + 1,
      globalEpoch: store.globalEpoch,
      updatedAt: new Date().toISOString(),
      grants: store.grants
    };
    const body = JSON.stringify(next, null, 2) + '\n';
    writeAtomicProtectedFile(storePath, body, { injectRename });
    return next;
  }

  function getStoreHealth() {
    const res = readStoreAuthoritative();
    if (!res.ok) {
      return Object.freeze({
        status: 'CORRUPTED_FAIL_CLOSED',
        reason: res.reason,
        storeVersion: null,
        globalEpoch: null
      });
    }
    return Object.freeze({
      status: 'OK',
      reason: null,
      storeVersion: res.store.storeVersion,
      globalEpoch: res.store.globalEpoch,
      grantCount: res.store.grants.length
    });
  }

  function normalizeGrantInput(input = {}) {
    if (!isPlainObject(input)) throw new Error('invalid_grant_input');
    const {
      clientId, clientGeneration, rank, capability, target, constraints = null,
      lifetime = 'temporary', ttlMs = 2 * 60 * 60 * 1000, maxUses = null,
      createdBy = 'owner_dialog', approvalDigest = null,
      expectedGlobalEpoch = null, expectedClientGeneration = null,
      tokenStore = null, dedupe = false
    } = input;
    if (!Number.isInteger(rank) || rank < RISK_RANK.LOW || rank >= RISK_RANK.CRITICAL) throw new Error('rank3_never_reusable');
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) throw new Error('invalid_client_id');
    if (!Number.isInteger(clientGeneration) || clientGeneration < 1) throw new Error('invalid_client_generation');
    if (typeof capability !== 'string' || !capability.trim()) throw new Error('invalid_capability');
    if (!validateTarget(target)) throw new Error('invalid_grant_target');
    if (!VALID_LIFETIMES.has(lifetime)) throw new Error('invalid_grant_lifetime');
    if (lifetime === 'temporary' && (!Number.isInteger(ttlMs) || ttlMs < 1000)) throw new Error('invalid_grant_ttl');
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) throw new Error('invalid_grant_max_uses');
    if (expectedGlobalEpoch !== null && (!Number.isInteger(expectedGlobalEpoch) || expectedGlobalEpoch < 1)) throw new Error('invalid_expected_global_epoch');
    if (expectedClientGeneration !== null && (!Number.isInteger(expectedClientGeneration) || expectedClientGeneration < 1)) throw new Error('invalid_expected_client_generation');
    const normalizedTarget = target.canonicalPath
      ? { ...target, canonicalPath: normalizeNativePath(target.canonicalPath) }
      : { ...target };
    return {
      clientId, clientGeneration, rank, capability, target: normalizedTarget,
      constraints, lifetime, ttlMs, maxUses, createdBy, approvalDigest,
      expectedGlobalEpoch, expectedClientGeneration, tokenStore, dedupe: dedupe === true
    };
  }

  // Persist a group of related grants in one atomic store replacement. This is used
  // by owner profiles so a failed second capability can never leave a partial grant.
  function addGrants(inputs = []) {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 16) {
      throw new Error('invalid_grant_batch_size');
    }
    const normalizedInputs = inputs.map(normalizeGrantInput);
    return withAdmissionLock(() => withStoreLock(() => {
      const current = readStoreAuthoritative();
      if (!current.ok) throw new Error(current.reason);
      let grants = [...current.store.grants];
      const results = [];

      for (const item of normalizedInputs) {
        const {
          clientId, clientGeneration, rank, capability, target, constraints,
          lifetime, ttlMs, maxUses, createdBy, approvalDigest,
          expectedGlobalEpoch, expectedClientGeneration, tokenStore, dedupe
        } = item;
        if (expectedGlobalEpoch !== null && current.store.globalEpoch !== expectedGlobalEpoch) {
          throw new Error('global_epoch_changed_during_approval');
        }
        if (expectedClientGeneration !== null && clientGeneration !== expectedClientGeneration) {
          throw new Error('revoked_during_approval');
        }
        if (tokenStore && typeof tokenStore.getActiveClient === 'function') {
          const active = tokenStore.getActiveClient(clientId);
          if (!active.ok || active.generation !== clientGeneration) throw new Error('revoked_during_approval');
        }

        const nowMs = Date.now();
        let result = null;
        if (dedupe) {
          const index = grants.findIndex(g => g && g.revokedAt === null &&
            g.clientId === clientId && g.clientGeneration === clientGeneration &&
            g.globalEpoch === current.store.globalEpoch && g.capability === capability &&
            sameGrantTargetIdentity(g.target, target) && sameGrantConstraintsIdentity(g.constraints, constraints));
          if (index >= 0) {
            const existing = grants[index];
            const updated = {
              ...existing,
              lifetime,
              expiresAt: lifetime === 'temporary' ? new Date(nowMs + ttlMs).toISOString() : null,
              maxUses,
              usesRemaining: maxUses !== null ? maxUses : existing.usesRemaining,
              constraints: constraints ? { ...constraints } : existing.constraints,
              createdBy: typeof createdBy === 'string' ? createdBy : existing.createdBy,
              approvalDigest: typeof approvalDigest === 'string' ? approvalDigest : existing.approvalDigest
            };
            if (!validateGrantRecord(updated)) throw new Error('invalid_grant_record');
            grants[index] = updated;
            result = { refreshed: true, grant: updated };
          }
        }

        if (!result) {
          const record = {
            grantId: `grt_${crypto.randomBytes(16).toString('hex')}`,
            clientId,
            clientGeneration,
            globalEpoch: current.store.globalEpoch,
            rank,
            capability,
            target,
            constraints: constraints ? { ...constraints } : null,
            lifetime,
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: lifetime === 'temporary' ? new Date(nowMs + ttlMs).toISOString() : null,
            maxUses,
            usesRemaining: maxUses,
            revokedAt: null,
            revokedReason: null,
            createdBy: typeof createdBy === 'string' ? createdBy : 'owner_dialog',
            approvalDigest: typeof approvalDigest === 'string' ? approvalDigest : null
          };
          if (!validateGrantRecord(record)) throw new Error('invalid_grant_record');
          grants.push(record);
          result = { refreshed: false, grant: record };
        }
        results.push(result);
      }

      const nextStore = writeStoreLocked({ ...current.store, grants });
      return results.map(result => Object.freeze({
        refreshed: result.refreshed,
        grant: Object.freeze(result.grant),
        storeVersion: nextStore.storeVersion,
        globalEpoch: nextStore.globalEpoch
      }));
    }));
  }

  function addGrant(input = {}) {
    return addGrants([input])[0];
  }
  function grantMatchesRequest(g, storeEpoch, { clientId, clientGeneration, capability, target, constraints = null, now = Date.now() }) {
    if (!validateGrantRecord(g)) return false;
    if (g.rank >= RISK_RANK.CRITICAL) return false;
    if (g.globalEpoch !== storeEpoch) return false;
    if (g.clientId !== clientId) return false;
    if (g.clientGeneration !== clientGeneration) return false;
    if (g.revokedAt !== null) return false;
    if (g.expiresAt !== null && now >= Date.parse(g.expiresAt)) return false;
    if (g.usesRemaining !== null && g.usesRemaining <= 0) return false;
    if (g.capability !== capability) return false;

    // Target matching (Windows-aware canonical native path identity)
    if (!isPlainObject(target) || g.target.kind !== target.kind) return false;
    if (g.target.kind === 'repository') {
      if (!sameCanonicalPath(g.target.canonicalPath, target.canonicalPath)) return false;
      if (g.target.branch !== target.branch) return false;
      if (isProtectedBranch(String(target.branch || ''))) return false;
    } else if (g.target.kind === 'directory' || g.target.kind === 'file') {
      if (!sameCanonicalPath(g.target.canonicalPath, target.canonicalPath)) return false;
    } else if (g.target.id !== target.id) {
      return false;
    }

    // Operation-specific constraint matching
    if (g.capability === 'tests.run') {
      const gc = g.constraints;
      const rc = constraints;
      if (!isPlainObject(gc) || !isPlainObject(rc)) return false;
      const recipeAllowed = Array.isArray(gc.recipeHashes)
        ? gc.recipeHashes.includes(rc.recipeHash)
        : (typeof gc.recipeHash === 'string' && gc.recipeHash === rc.recipeHash);
      if (!recipeAllowed) return false;
      if (Array.isArray(gc.allowedTestOps) && gc.allowedTestOps.length > 0 && !gc.allowedTestOps.includes(rc.testOp)) return false;
      if (rc.testOp === 'npm_script' && Array.isArray(gc.allowedNpmScripts) && !gc.allowedNpmScripts.includes(rc.script)) return false;
    } else if (isPlainObject(g.constraints) && Array.isArray(g.constraints.pathPrefixes) && g.constraints.pathPrefixes.length > 0) {
      const reqPath = constraints?.targetPath;
      if (typeof reqPath !== 'string' || !g.constraints.pathPrefixes.some(prefix => isPathWithinRoot(reqPath, prefix))) {
        return false;
      }
    }

    return true;
  }

  function findMatchingGrant({ clientId, clientGeneration, capability, target, constraints = null, now = Date.now() } = {}) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) return null;
    if (!Number.isInteger(clientGeneration) || clientGeneration < 1) return null;
    const res = readStoreAuthoritative();
    if (!res.ok) return null;
    for (const g of res.store.grants) {
      if (grantMatchesRequest(g, res.store.globalEpoch, { clientId, clientGeneration, capability, target, constraints, now })) {
        return Object.freeze({ ...g });
      }
    }
    return null;
  }

  function revokeGrant({ grantId, clientId = null, ownerAuthorized = false, reason = 'revoked' } = {}) {
    if (typeof grantId !== 'string' || !GRANT_ID_RE.test(grantId)) {
      return { status: 'BLOCKED', reason: 'invalid_grant_id' };
    }
    return withAdmissionLock(() => withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { status: 'BLOCKED', reason: res.reason };
      const idx = res.store.grants.findIndex(g => g.grantId === grantId);
      if (idx === -1) return { status: 'NOT_FOUND', grantId };
      const target = res.store.grants[idx];
      if (!ownerAuthorized && target.clientId !== clientId) {
        return { status: 'BLOCKED', reason: 'cross_client_revocation_denied' };
      }
      const revokedAt = new Date().toISOString();
      const updated = [...res.store.grants];
      updated[idx] = { ...target, revokedAt, revokedReason: reason };
      const next = writeStoreLocked({ ...res.store, grants: updated });
      return { status: 'REVOKED', grantId, storeVersion: next.storeVersion, globalEpoch: next.globalEpoch };
    }));
  }

  function revokeClientGrants(clientId, reason = 'client_revoked') {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
      return { status: 'BLOCKED', reason: 'invalid_client_id' };
    }
    return withAdmissionLock(() => withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { status: 'BLOCKED', reason: res.reason };
      const revokedAt = new Date().toISOString();
      let count = 0;
      const updated = res.store.grants.map(g => {
        if (g.clientId === clientId && g.revokedAt === null) {
          count += 1;
          return { ...g, revokedAt, revokedReason: reason };
        }
        return g;
      });
      const next = writeStoreLocked({ ...res.store, grants: updated });
      return { status: 'REVOKED', clientId, revokedCount: count, storeVersion: next.storeVersion, globalEpoch: next.globalEpoch };
    }));
  }

  function revokeAllGlobal({ ownerAuthorized = false, reason = 'global_emergency_revocation' } = {}) {
    if (ownerAuthorized !== true) {
      return { status: 'BLOCKED', reason: 'global_revocation_requires_owner_authorization' };
    }
    return withAdmissionLock(() => withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { status: 'BLOCKED', reason: res.reason };
      const revokedAt = new Date().toISOString();
      let count = 0;
      const updated = res.store.grants.map(g => {
        if (g.revokedAt === null) {
          count += 1;
          return { ...g, revokedAt, revokedReason: reason };
        }
        return g;
      });
      // Increment globalEpoch so EVERY older grant is invalidated even if stale records remain.
      const next = writeStoreLocked({
        ...res.store,
        globalEpoch: res.store.globalEpoch + 1,
        grants: updated
      });
      return {
        status: 'REVOKED',
        scope: 'GLOBAL_OWNER_AUTHORIZED',
        revokedCount: count,
        storeVersion: next.storeVersion,
        globalEpoch: next.globalEpoch
      };
    }));
  }

  function listGrants({ clientId = null } = {}) {
    const res = readStoreAuthoritative();
    if (!res.ok) return { ok: false, reason: res.reason, grants: [] };
    const grants = res.store.grants
      .filter(g => !clientId || g.clientId === clientId)
      .map(g => Object.freeze({ ...g }));
    return {
      ok: true,
      storeVersion: res.store.storeVersion,
      globalEpoch: res.store.globalEpoch,
      grants
    };
  }

  /**
   * Execution-time authorization revalidation contract.
   * Authoritatively revalidates client generation, global epoch, grant state,
   * live canonical target identity, live repository root/branch, and live recipe hash.
   */
  function verifyGrantForExecution({
    grantId,
    clientId,
    capability,
    target,
    constraints = null,
    tokenStore,
    gitRead = defaultGitRead,
    driveProbe = null,
    recipeInput = null,
    now = Date.now()
  } = {}) {
    if (!tokenStore || typeof tokenStore.getActiveClient !== 'function') {
      return Object.freeze({ allowed: false, reason: 'trusted_token_store_required' });
    }
    // 1. Authoritative authenticated client & generation check (never caller-supplied).
    const activeClient = tokenStore.getActiveClient(clientId);
    if (!activeClient.ok) {
      return Object.freeze({ allowed: false, reason: activeClient.reason || 'client_not_active' });
    }

    // 2. Authoritative grant-store read & global epoch check.
    const storeRes = readStoreAuthoritative();
    if (!storeRes.ok) {
      return Object.freeze({ allowed: false, reason: storeRes.reason });
    }
    const grant = storeRes.store.grants.find(g => g.grantId === grantId);
    if (!grant || !validateGrantRecord(grant)) {
      return Object.freeze({ allowed: false, reason: 'grant_not_found_or_invalid' });
    }
    if (grant.rank >= RISK_RANK.CRITICAL) {
      return Object.freeze({ allowed: false, reason: 'rank3_never_reusable' });
    }
    if (grant.clientId !== activeClient.clientId) {
      return Object.freeze({ allowed: false, reason: 'grant_client_mismatch' });
    }
    if (grant.clientGeneration !== activeClient.generation) {
      return Object.freeze({ allowed: false, reason: 'client_generation_mismatch' });
    }
    if (grant.globalEpoch !== storeRes.store.globalEpoch) {
      return Object.freeze({ allowed: false, reason: 'global_epoch_mismatch' });
    }
    if (grant.revokedAt !== null) {
      return Object.freeze({ allowed: false, reason: 'grant_revoked' });
    }
    if (grant.expiresAt !== null && now >= Date.parse(grant.expiresAt)) {
      return Object.freeze({ allowed: false, reason: 'grant_expired' });
    }
    if (grant.usesRemaining !== null && grant.usesRemaining <= 0) {
      return Object.freeze({ allowed: false, reason: 'grant_uses_exhausted' });
    }
    if (grant.capability !== capability) {
      return Object.freeze({ allowed: false, reason: 'grant_capability_mismatch' });
    }

    // 3. Live canonical target & repository/branch identity check.
    if (!isPlainObject(target) || target.kind !== grant.target.kind) {
      return Object.freeze({ allowed: false, reason: 'target_kind_mismatch' });
    }
    let liveCanonical = null;
    if (target.kind === 'repository' || target.kind === 'directory' || target.kind === 'file') {
      try {
        liveCanonical = canonicalizeTargetPath(target.canonicalPath, target.kind, { driveProbe });
      } catch (err) {
        return Object.freeze({ allowed: false, reason: err?.message || 'target_canonicalization_failed' });
      }
      if (!sameCanonicalPath(liveCanonical, grant.target.canonicalPath)) {
        return Object.freeze({ allowed: false, reason: 'target_path_mismatch' });
      }
    }
    if (target.kind === 'repository') {
      const top = gitRead(liveCanonical, ['rev-parse', '--show-toplevel']);
      const liveBranch = gitRead(liveCanonical, ['branch', '--show-current']);
      if (!top || !sameCanonicalPath(top, liveCanonical)) {
        return Object.freeze({ allowed: false, reason: 'repository_root_mismatch' });
      }
      if (!liveBranch || isProtectedBranch(liveBranch)) {
        return Object.freeze({ allowed: false, reason: 'protected_or_detached_branch' });
      }
      if (liveBranch !== grant.target.branch) {
        return Object.freeze({ allowed: false, reason: 'repository_branch_mismatch' });
      }
    }

    // 4. Live recipe hash revalidation for bounded tests.run grants.
    if (grant.capability === 'tests.run') {
      if (!recipeInput) {
        return Object.freeze({ allowed: false, reason: 'recipe_input_required' });
      }
      let liveRecipe;
      try {
        liveRecipe = computeTestRecipeHash({
          ...recipeInput,
          repoPath: liveCanonical || recipeInput.repoPath,
          branch: grant.target.branch
        });
      } catch (err) {
        return Object.freeze({ allowed: false, reason: err?.message || 'recipe_hash_failed' });
      }
      if (Array.isArray(grant.constraints?.recipeHashes)) {
        if (!grant.constraints.recipeHashes.includes(liveRecipe.recipeHash) || constraints?.recipeHash !== liveRecipe.recipeHash) {
          return Object.freeze({ allowed: false, reason: 'recipe_changed_or_not_in_approved_manifest' });
        }
      } else if (!grant.constraints?.recipeHash || liveRecipe.recipeHash !== grant.constraints.recipeHash) {
        return Object.freeze({ allowed: false, reason: 'recipe_changed' });
      }
    }

    // 5. Path prefix containment check when present.
    if (isPlainObject(grant.constraints) && Array.isArray(grant.constraints.pathPrefixes) && grant.constraints.pathPrefixes.length > 0) {
      const reqPath = constraints?.targetPath;
      if (typeof reqPath !== 'string' || !grant.constraints.pathPrefixes.some(prefix => isPathWithinRoot(reqPath, prefix))) {
        return Object.freeze({ allowed: false, reason: 'path_outside_grant_prefix' });
      }
    }

    return Object.freeze({
      allowed: true,
      reason: 'grant_verified',
      grantId: grant.grantId,
      clientId: activeClient.clientId,
      clientGeneration: activeClient.generation,
      globalEpoch: storeRes.store.globalEpoch
    });
  }

  return Object.freeze({
    storePath,
    coordinationDir: effectiveCoordDir,
    admissionLockPath,
    lockPath,
    recoverLockPath,
    withAdmissionLock,
    withStoreLock,
    getStoreHealth,
    addGrant,
    addGrants,
    findMatchingGrant,
    revokeGrant,
    revokeClientGrants,
    revokeAllGlobal,
    listGrants,
    verifyGrantForExecution,
    readLockInfo
  });
}

module.exports = {
  SCHEMA,
  MAX_STORE_BYTES,
  PROTECTED_BRANCHES,
  isProtectedBranch,
  defaultGrantStorePath,
  normalizeNativePath,
  sameCanonicalPath,
  isPathWithinRoot,
  canonicalizeTargetPath,
  defaultGitRead,
  createGrantStore
};
