'use strict';
// Centralized, NTFS owner-only ACL-hardened, cross-process locked Policy Store (schema: maple.policy/1).
// Stores durable Global Policy (feature toggles, blocked resources, autonomy defaults) and
// Project/Folder Policy (per-capability read/write/create/delete/execute/list rules + inheritance).
//
// Lock ordering: acquires LOCK_RANK.POLICY_STORE (4) ONLY — never acquires ADMISSION (1),
// GRANT_STORE (2), or OAUTH_STORE (3), guaranteeing deadlock freedom under Safeguard B.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { LOCK_RANK, withFileLock } = require('./file-lock.cjs');
const { sameCanonicalPath } = require('./grant-store.cjs');
const volumePolicy = require('./volume-policy.cjs');

const SCHEMA = 'maple.policy/1';
const MAX_STORE_BYTES = 512 * 1024;
const MAX_FOLDER_RULES = 256;
const MAX_BLOCKED_RESOURCES = 512;

const FOLDER_CAPABILITIES = Object.freeze([
  'read',
  'write',
  'create',
  'delete',
  'execute',
  'list'
]);

const CAPABILITY_DECISIONS = Object.freeze(['allow', 'ask', 'deny']);

const FEATURE_NAMES = Object.freeze([
  'filesystem',
  'terminal',
  'browser',
  'apps',
  'screen',
  'processes',
  'network',
  'jobs',
  'automation'
]);

const FEATURE_STATES = Object.freeze(['enabled', 'ask_only', 'disabled']);

const BLOCK_KINDS = Object.freeze([
  'path',
  'app',
  'command',
  'domain',
  'tool'
]);

const AUTONOMY_PROFILES = Object.freeze(['strict', 'balanced', 'maximum']);

function defaultPolicyStorePath(env = process.env) {
  if (env.MAPLE_POLICY_STORE) return env.MAPLE_POLICY_STORE;
  if (env.MAPLE_HOME) return path.join(env.MAPLE_HOME, 'policy-store.json');
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'policy-store.json');
}

function defaultFeatures() {
  const out = {};
  for (const f of FEATURE_NAMES) out[f] = 'enabled';
  return out;
}

function emptyPolicyStore() {
  return {
    schema: SCHEMA,
    policyVersion: 0,
    updatedAt: null,
    // false = compatibility migration mode (explicit blocks, disabled features, protected paths,
    // and configured folder rules are strictly enforced; unconfigured folders fall back to
    // existing Rank 1/2/3 authorization). true = strict allowlist default-deny for all paths.
    strictFolderDefaultDeny: false,
    autonomy: {
      globalDefault: 'balanced',
      projectOverrides: {}
    },
    features: defaultFeatures(),
    folderRules: [],
    blockedResources: []
  };
}

function isPlainObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
}

function normalizeFolderRulePath(rawPath, { driveProbe } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
    throw new Error('invalid_folder_path');
  }
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error('unc_path_rejected');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('absolute_folder_path_required');
  }
  // Reject protected OS/sensitive locations and symlink/junction ancestors via volume-policy.cjs.
  return volumePolicy.validateRepositoryPath(trimmed, {
    ...(driveProbe ? { driveProbe } : {})
  });
}

function normalizeCapabilities(rawCaps) {
  if (!isPlainObject(rawCaps)) throw new Error('invalid_capabilities_object');
  const normalized = {};
  for (const key of Object.keys(rawCaps)) {
    if (!FOLDER_CAPABILITIES.includes(key)) {
      throw new Error(`unknown_folder_capability:${key}`);
    }
    const val = rawCaps[key];
    if (!CAPABILITY_DECISIONS.includes(val)) {
      throw new Error(`invalid_capability_decision:${key}`);
    }
    normalized[key] = val;
  }
  // Any omitted capability defaults strictly to 'deny' (read NEVER implies write/delete/execute).
  for (const cap of FOLDER_CAPABILITIES) {
    if (!Object.hasOwn(normalized, cap)) {
      normalized[cap] = 'deny';
    }
  }
  return normalized;
}

function normalizeBlockPattern(kind, pattern) {
  if (!BLOCK_KINDS.includes(kind)) throw new Error('invalid_block_kind');
  if (typeof pattern !== 'string' || !pattern.trim() || pattern.length > 500 || pattern.includes('\0')) {
    throw new Error('invalid_block_pattern');
  }
  const trimmed = pattern.trim();
  if (kind === 'path') {
    if (!path.isAbsolute(trimmed)) throw new Error('absolute_block_path_required');
    // For blocked paths, resolve canonically if it exists (without rejecting protected OS paths,
    // since users may explicitly block arbitrary existing or future paths).
    try {
      return fs.realpathSync.native(trimmed);
    } catch {
      return path.resolve(trimmed);
    }
  }
  if (kind === 'domain') {
    const cleaned = trimmed.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
    if (!cleaned || !/^[a-z0-9*.-]+$/.test(cleaned)) throw new Error('invalid_block_domain');
    return cleaned;
  }
  return trimmed;
}

function createPolicyStore({
  storePath = defaultPolicyStorePath(),
  coordinationDir = null,
  lockTimeoutMs = 2000,
  staleLockMs = 10000,
  driveProbe = null,
  now = () => Date.now()
} = {}) {
  const effectiveCoordDir = coordinationDir || path.dirname(storePath);
  const lockPath = `${storePath}.lock`;
  const recoverLockPath = `${storePath}.recover.lock`;

  function withStoreLock(fn) {
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.POLICY_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'policy_store_lock_timeout'
    }, fn);
  }

  function readStoreAuthoritative() {
    if (!fs.existsSync(storePath)) {
      return { ok: true, exists: false, store: emptyPolicyStore() };
    }
    const MAX_TRANSIENT_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt++) {
      try {
        const st = fs.lstatSync(storePath);
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_STORE_BYTES) {
          return { ok: false, reason: 'invalid_policy_store_file' };
        }
        const real = fs.realpathSync.native(storePath);
        if (!sameCanonicalPath(real, path.resolve(storePath))) {
          return { ok: false, reason: 'reparse_point_policy_store_rejected' };
        }
        const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        if (
          !isPlainObject(parsed) ||
          parsed.schema !== SCHEMA ||
          !Number.isInteger(parsed.policyVersion) ||
          !isPlainObject(parsed.features) ||
          !Array.isArray(parsed.folderRules) ||
          !Array.isArray(parsed.blockedResources)
        ) {
          return { ok: false, reason: 'malformed_policy_store' };
        }
        const mergedFeatures = { ...defaultFeatures(), ...parsed.features };
        const autonomy = isPlainObject(parsed.autonomy)
          ? {
            globalDefault: AUTONOMY_PROFILES.includes(parsed.autonomy.globalDefault) ? parsed.autonomy.globalDefault : 'balanced',
            projectOverrides: isPlainObject(parsed.autonomy.projectOverrides) ? parsed.autonomy.projectOverrides : {}
          }
          : { globalDefault: 'balanced', projectOverrides: {} };
        return {
          ok: true,
          exists: true,
          store: {
            ...parsed,
            strictFolderDefaultDeny: parsed.strictFolderDefaultDeny === true,
            autonomy,
            features: mergedFeatures
          }
        };
      } catch (err) {
        const code = err && err.code;
        if (attempt < MAX_TRANSIENT_ATTEMPTS && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) {
          continue;
        }
        return { ok: false, reason: 'policy_store_corrupted_or_unavailable' };
      }
    }
    return { ok: false, reason: 'policy_store_corrupted_or_unavailable' };
  }

  function writeStoreLocked(store) {
    const next = {
      ...store,
      schema: SCHEMA,
      policyVersion: (Number.isInteger(store.policyVersion) ? store.policyVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString()
    };
    const serialized = JSON.stringify(next, null, 2) + '\n';
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STORE_BYTES) {
      throw new Error('policy_store_size_limit_exceeded');
    }
    writeAtomicProtectedFile(storePath, serialized);
    return next;
  }

  function getSnapshot() {
    const res = readStoreAuthoritative();
    if (!res.ok) {
      return Object.freeze({ ok: false, reason: res.reason, store: null });
    }
    return Object.freeze({ ok: true, exists: res.exists, store: res.store });
  }

  function setStrictFolderDefaultDeny(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('invalid_boolean');
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      res.store.strictFolderDefaultDeny = enabled;
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, strictFolderDefaultDeny: saved.strictFolderDefaultDeny };
    });
  }

  function setFeatureState(feature, state) {
    if (!FEATURE_NAMES.includes(feature)) throw new Error('invalid_feature_name');
    if (!FEATURE_STATES.includes(state)) throw new Error('invalid_feature_state');
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      res.store.features[feature] = state;
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, feature, state };
    });
  }

  function setAutonomyProfile({ globalDefault = undefined, projectPath = null, projectProfile = undefined } = {}) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      if (globalDefault !== undefined) {
        if (!AUTONOMY_PROFILES.includes(globalDefault)) throw new Error('invalid_autonomy_profile');
        res.store.autonomy.globalDefault = globalDefault;
      }
      if (projectPath !== null) {
        const canonical = normalizeFolderRulePath(projectPath, { driveProbe });
        const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
        if (projectProfile === null) {
          delete res.store.autonomy.projectOverrides[key];
        } else {
          if (!AUTONOMY_PROFILES.includes(projectProfile)) throw new Error('invalid_autonomy_profile');
          res.store.autonomy.projectOverrides[key] = { path: canonical, profile: projectProfile };
        }
      }
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, autonomy: saved.autonomy };
    });
  }

  function addFolderRule({
    folderPath,
    capabilities,
    inherit = true,
    expiresAt = null,
    note = null
  }) {
    const canonicalPath = normalizeFolderRulePath(folderPath, { driveProbe });
    const normalizedCaps = normalizeCapabilities(capabilities);
    if (typeof inherit !== 'boolean') throw new Error('invalid_inherit_flag');
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now())) {
      throw new Error('invalid_expires_at');
    }
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      const existingIdx = res.store.folderRules.findIndex(r => r.revokedAt === null && sameCanonicalPath(r.path, canonicalPath));
      if (existingIdx === -1 && res.store.folderRules.filter(r => r.revokedAt === null).length >= MAX_FOLDER_RULES) {
        throw new Error('folder_rule_limit_exceeded');
      }
      const ts = now();
      const rule = {
        id: existingIdx !== -1 ? res.store.folderRules[existingIdx].id : `fld_${crypto.randomBytes(10).toString('hex')}`,
        path: canonicalPath,
        capabilities: normalizedCaps,
        inherit,
        createdAt: existingIdx !== -1 ? res.store.folderRules[existingIdx].createdAt : ts,
        updatedAt: ts,
        expiresAt,
        revokedAt: null,
        note: typeof note === 'string' ? note.slice(0, 200) : null
      };
      if (existingIdx !== -1) {
        res.store.folderRules[existingIdx] = rule;
      } else {
        res.store.folderRules.push(rule);
      }
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, rule };
    });
  }

  function revokeFolderRule(ruleId) {
    if (typeof ruleId !== 'string' || !ruleId.trim()) throw new Error('invalid_rule_id');
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      const rule = res.store.folderRules.find(r => r.id === ruleId && r.revokedAt === null);
      if (!rule) return { ok: false, reason: 'folder_rule_not_found' };
      rule.revokedAt = now();
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, ruleId };
    });
  }

  function addBlockedResource({ kind, pattern, reason = null, expiresAt = null }) {
    const normalizedPattern = normalizeBlockPattern(kind, pattern);
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now())) {
      throw new Error('invalid_expires_at');
    }
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      if (res.store.blockedResources.filter(b => b.revokedAt === null).length >= MAX_BLOCKED_RESOURCES) {
        throw new Error('blocked_resource_limit_exceeded');
      }
      const ts = now();
      const entry = {
        id: `blk_${crypto.randomBytes(10).toString('hex')}`,
        kind,
        pattern: normalizedPattern,
        reason: typeof reason === 'string' ? reason.slice(0, 200) : null,
        createdAt: ts,
        expiresAt,
        revokedAt: null
      };
      res.store.blockedResources.push(entry);
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, block: entry };
    });
  }

  function removeBlockedResource(blockId) {
    if (typeof blockId !== 'string' || !blockId.trim()) throw new Error('invalid_block_id');
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      const entry = res.store.blockedResources.find(b => b.id === blockId && b.revokedAt === null);
      if (!entry) return { ok: false, reason: 'blocked_resource_not_found' };
      entry.revokedAt = now();
      const saved = writeStoreLocked(res.store);
      return { ok: true, policyVersion: saved.policyVersion, blockId };
    });
  }

  return Object.freeze({
    storePath,
    coordinationDir: effectiveCoordDir,
    getSnapshot,
    setStrictFolderDefaultDeny,
    setFeatureState,
    setAutonomyProfile,
    addFolderRule,
    revokeFolderRule,
    addBlockedResource,
    removeBlockedResource
  });
}

module.exports = {
  SCHEMA,
  FOLDER_CAPABILITIES,
  CAPABILITY_DECISIONS,
  FEATURE_NAMES,
  FEATURE_STATES,
  BLOCK_KINDS,
  AUTONOMY_PROFILES,
  defaultPolicyStorePath,
  emptyPolicyStore,
  createPolicyStore
};
