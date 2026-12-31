'use strict';
// Secure AI provider & multi-credential pool store.
// Phase 4.1A:
// - Windows DPAPI (DataProtectionScope.CurrentUser) protects a 256-bit local master key.
// - Individual provider credentials are encrypted with AES-256-GCM (unique 96-bit nonce
//   per encryption) with AAD strictly bound to schema + providerId + credentialId + keyVersion.
// - Atomic owner-only NTFS ACL persistence via hub-tokens.cjs:writeAtomicProtectedFile.
// - Strict lock-order integration via file-lock.cjs (LOCK_RANK.PROVIDER_STORE = 5).
// - Safe metadata APIs NEVER return plaintext credentials or ciphertext blobs.
// - Fail-closed on missing/corrupted master key when credentials exist (never silently regenerates).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LOCK_RANK, defaultCoordinationDir, withFileLock } = require('./file-lock.cjs');
const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const {
  PROVIDER_KIND_SET,
  PROVIDER_DEFINITIONS,
  SELECTION_STRATEGY_SET,
  validateProviderEndpoint
} = require('./ai-provider-contract.cjs');

const SCHEMA = 'maple.ai-providers/1';
const MASTER_KEY_SCHEMA = 'maple.ai-provider-master/1';
const DPAPI_ENTROPY = MASTER_KEY_SCHEMA;
const MASTER_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const MAX_STORE_BYTES = 512 * 1024;
const MAX_PROVIDERS = 32;
const MAX_CREDENTIALS_PER_PROVIDER = 16;
const MAX_SECRET_BYTES = 4096;

const PROVIDER_ID_RE = /^prv_[a-f0-9]{16,32}$/;
const CREDENTIAL_ID_RE = /^crd_[a-f0-9]{16,32}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultProviderStorePath(env = process.env) {
  return path.join(defaultCoordinationDir(env), 'ai-providers.json');
}

function system32PowerShell() {
  return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const PS_DPAPI_PROTECT = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$rawB64 = [Console]::In.ReadToEnd().Trim()
if ([string]::IsNullOrWhiteSpace($rawB64)) { exit 2 }
$plain = [Convert]::FromBase64String($rawB64)
$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')
$enc = [Security.Cryptography.ProtectedData]::Protect($plain, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($enc))
`, 'utf16le').toString('base64');

const PS_DPAPI_UNPROTECT = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$encB64 = [Console]::In.ReadToEnd().Trim()
if ([string]::IsNullOrWhiteSpace($encB64)) { exit 2 }
$enc = [Convert]::FromBase64String($encB64)
$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')
$plain = [Security.Cryptography.ProtectedData]::Unprotect($enc, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($plain))
`, 'utf16le').toString('base64');

function createWindowsDpapiProvider({ runner = spawnSync } = {}) {
  function runDpapi(encodedScript, inputBuf, errCode) {
    if (process.platform !== 'win32') {
      throw new Error('dpapi_windows_only');
    }
    if (!Buffer.isBuffer(inputBuf) || inputBuf.length === 0) {
      throw new Error(errCode);
    }
    const res = runner(system32PowerShell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedScript], {
      input: inputBuf.toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 15000,
      maxBuffer: 65536
    });
    if (res.error || res.status !== 0 || typeof res.stdout !== 'string' || !res.stdout.trim()) {
      throw new Error(errCode);
    }
    try {
      const out = Buffer.from(res.stdout.trim(), 'base64');
      if (out.length === 0) throw new Error(errCode);
      return out;
    } catch {
      throw new Error(errCode);
    }
  }

  return Object.freeze({
    kind: 'windows_dpapi_current_user',
    protect: plainBuf => runDpapi(PS_DPAPI_PROTECT, plainBuf, 'dpapi_protect_failed'),
    unprotect: encBuf => runDpapi(PS_DPAPI_UNPROTECT, encBuf, 'dpapi_unprotect_failed')
  });
}

function buildCredentialAad({ providerId, credentialId, keyVersion }) {
  return Buffer.from(`${SCHEMA}:${providerId}:${credentialId}:v${keyVersion}`, 'utf8');
}

function encryptCredentialSecret(masterKey, plaintext, { providerId, credentialId, keyVersion }) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new Error('invalid_master_key_buffer');
  }
  if (typeof plaintext !== 'string' || !plaintext.trim() || Buffer.byteLength(plaintext, 'utf8') > MAX_SECRET_BYTES) {
    throw new Error('invalid_credential_secret');
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error('invalid_key_version');
  }
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const aad = buildCredentialAad({ providerId, credentialId, keyVersion });
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Object.freeze({
    alg: 'aes-256-gcm',
    keyVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  });
}

function decryptCredentialSecret(masterKey, encrypted, { providerId, credentialId }) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new Error('invalid_master_key_buffer');
  }
  if (
    !isPlainObject(encrypted) ||
    encrypted.alg !== 'aes-256-gcm' ||
    !Number.isInteger(encrypted.keyVersion) || encrypted.keyVersion < 1 ||
    typeof encrypted.iv !== 'string' ||
    typeof encrypted.tag !== 'string' ||
    typeof encrypted.ciphertext !== 'string'
  ) {
    throw new Error('corrupted_credential_envelope');
  }
  const iv = Buffer.from(encrypted.iv, 'base64');
  const tag = Buffer.from(encrypted.tag, 'base64');
  const ciphertext = Buffer.from(encrypted.ciphertext, 'base64');
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES || ciphertext.length === 0) {
    throw new Error('corrupted_credential_envelope');
  }
  const aad = buildCredentialAad({ providerId, credentialId, keyVersion: encrypted.keyVersion });
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv, { authTagLength: GCM_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('credential_authentication_failed');
  }
}

function maskSecret(rawSecret) {
  if (typeof rawSecret !== 'string') return 'configured';
  const trimmed = rawSecret.trim();
  if (trimmed.length < 12) return 'configured';
  const prefix = trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
}

function scrubSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('<redacted>');
    }
  }
  out = out.replace(/(?:sk-[a-zA-Z0-9_-]{8,}|AIza[0-9A-Za-z_-]{12,}|ya29\.[A-Za-z0-9\-_]+|GOCSPX-[A-Za-z0-9\-_]+|1\/\/[A-Za-z0-9\-_]+|mhub_[a-f0-9]{16,}|mctl_[a-f0-9]{16,})/g, '<redacted>');
  return out;
}

function createEmptyStore(ts) {
  return {
    schema: SCHEMA,
    storeVersion: 0,
    updatedAt: ts,
    costPolicy: {
      paidUsageEnabled: false,
      monetaryBudgetUsd: 0,
      spentUsd: 0,
      allowPaidFallback: false,
      reservations: [],
      updatedAt: ts
    },
    providers: []
  };
}

function normalizeCostPolicy(raw, fallbackTs) {
  const c = isPlainObject(raw) ? raw : {};
  const monetaryBudgetUsd = typeof c.monetaryBudgetUsd === 'number' && Number.isFinite(c.monetaryBudgetUsd) && c.monetaryBudgetUsd >= 0
    ? Number(c.monetaryBudgetUsd.toFixed(6))
    : 0;
  const spentUsd = typeof c.spentUsd === 'number' && Number.isFinite(c.spentUsd) && c.spentUsd >= 0
    ? Number(c.spentUsd.toFixed(6))
    : 0;
  const reservations = Array.isArray(c.reservations)
    ? c.reservations
      .filter(r => isPlainObject(r) && typeof r.reservationId === 'string' && typeof r.amountUsd === 'number' && Number.isFinite(r.amountUsd) && r.amountUsd > 0)
      .map(r => Object.freeze({
        reservationId: r.reservationId,
        providerId: typeof r.providerId === 'string' ? r.providerId : null,
        amountUsd: Number(r.amountUsd.toFixed(6)),
        createdAt: Number.isFinite(r.createdAt) ? r.createdAt : fallbackTs
      }))
    : [];
  const reservedUsd = Number(reservations.reduce((sum, r) => sum + r.amountUsd, 0).toFixed(6));
  const remainingBudgetUsd = Number(Math.max(0, monetaryBudgetUsd - spentUsd - reservedUsd).toFixed(6));
  return Object.freeze({
    paidUsageEnabled: c.paidUsageEnabled === true,
    monetaryBudgetUsd,
    spentUsd,
    reservedUsd,
    remainingBudgetUsd,
    activeReservationCount: reservations.length,
    reservations: Object.freeze(reservations),
    allowPaidFallback: c.allowPaidFallback === true,
    updatedAt: Number.isFinite(c.updatedAt) ? c.updatedAt : fallbackTs
  });
}

function safeCredentialView(c) {
  return Object.freeze({
    credentialId: c.credentialId,
    label: c.label,
    priority: c.priority,
    enabled: c.enabled,
    status: c.status,
    maskedPreview: c.maskedPreview,
    keyVersion: c.encrypted?.keyVersion ?? 1,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    lastUsedAt: c.lastUsedAt ?? null,
    lastErrorCode: c.lastErrorCode ?? null,
    cooldownUntil: c.cooldownUntil ?? null,
    stats: Object.freeze({
      requests: c.stats?.requests ?? 0,
      successes: c.stats?.successes ?? 0,
      failures: c.stats?.failures ?? 0,
      rateLimits: c.stats?.rateLimits ?? 0
    })
  });
}

function safeProviderView(p) {
  const def = PROVIDER_DEFINITIONS[p.kind];
  const isLocal = def?.deployment === 'local';
  return Object.freeze({
    providerId: p.providerId,
    kind: p.kind,
    name: p.name,
    deployment: def?.deployment || 'custom',
    isLocal,
    requiresApiKey: def?.requiresApiKey !== false,
    pricingTier: p.pricingTier || (isLocal ? 'local_free' : 'cloud_paid'),
    priority: Number.isInteger(p.priority) ? p.priority : 10,
    baseUrl: p.baseUrl,
    defaultModel: p.defaultModel,
    enabled: p.enabled,
    selectionStrategy: p.selectionStrategy,
    lastTest: p.lastTest ? Object.freeze({ ...p.lastTest }) : null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    credentialCount: Array.isArray(p.credentials) ? p.credentials.length : 0,
    activeCredentialCount: Array.isArray(p.credentials) ? p.credentials.filter(c => c.enabled && c.status === 'active').length : 0,
    credentials: Object.freeze((p.credentials || []).map(safeCredentialView))
  });
}

function createProviderCredentialStore({
  storePath = defaultProviderStorePath(),
  coordinationDir = null,
  masterKeyPath = null,
  dpapiProvider = null,
  injectRename = null,
  now = () => Date.now()
} = {}) {
  const resolvedStorePath = path.resolve(storePath);
  const effectiveCoordDir = coordinationDir ? path.resolve(coordinationDir) : path.dirname(resolvedStorePath);
  const effectiveMasterKeyPath = masterKeyPath ? path.resolve(masterKeyPath) : path.join(effectiveCoordDir, 'provider-master.dpapi');
  const lockPath = `${resolvedStorePath}.lock`;
  const dpapi = dpapiProvider || createWindowsDpapiProvider();

  let cachedMasterKey = null;

  function withStoreLock(fn) {
    return withFileLock({ lockPath, rank: LOCK_RANK.PROVIDER_STORE }, fn);
  }

  function hasAnyEncryptedCredentials(store) {
    return Array.isArray(store?.providers) && store.providers.some(p => Array.isArray(p.credentials) && p.credentials.length > 0);
  }

  function readStoreAuthoritative() {
    if (!fs.existsSync(resolvedStorePath)) {
      return createEmptyStore(now());
    }
    const st = fs.lstatSync(resolvedStorePath);
    if (st.isSymbolicLink()) {
      throw new Error('symlink_provider_store_rejected');
    }
    if (!st.isFile() || st.size > MAX_STORE_BYTES) {
      throw new Error('provider_store_invalid_file');
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedStorePath, 'utf8'));
    } catch {
      throw new Error('provider_store_corrupted');
    }
    if (
      !isPlainObject(parsed) ||
      parsed.schema !== SCHEMA ||
      !Number.isInteger(parsed.storeVersion) || parsed.storeVersion < 0 ||
      !Array.isArray(parsed.providers)
    ) {
      throw new Error('provider_store_corrupted');
    }
    return parsed;
  }

  function writeStoreLocked(nextStore) {
    const toWrite = {
      ...nextStore,
      schema: SCHEMA,
      storeVersion: nextStore.storeVersion + 1,
      updatedAt: now()
    };
    writeAtomicProtectedFile(resolvedStorePath, JSON.stringify(toWrite, null, 2) + '\n', { injectRename });
    return toWrite;
  }

  function ensureMasterKeyLocked({ store, allowCreate }) {
    if (cachedMasterKey && cachedMasterKey.length === MASTER_KEY_BYTES) {
      // Verify file still exists on disk if credentials exist; never operate blindly if deleted.
      if (!fs.existsSync(effectiveMasterKeyPath)) {
        cachedMasterKey.fill(0);
        cachedMasterKey = null;
      } else {
        return cachedMasterKey;
      }
    }

    if (fs.existsSync(effectiveMasterKeyPath)) {
      const st = fs.lstatSync(effectiveMasterKeyPath);
      if (st.isSymbolicLink()) {
        throw new Error('symlink_master_key_path_rejected');
      }
      if (!st.isFile() || st.size === 0 || st.size > 16384) {
        throw new Error('master_key_corrupted_or_dpapi_failed');
      }
      let envelope;
      try {
        envelope = JSON.parse(fs.readFileSync(effectiveMasterKeyPath, 'utf8'));
      } catch {
        throw new Error('master_key_corrupted_or_dpapi_failed');
      }
      if (!isPlainObject(envelope) || envelope.schema !== MASTER_KEY_SCHEMA || typeof envelope.protectedKey !== 'string') {
        throw new Error('master_key_corrupted_or_dpapi_failed');
      }
      let rawKey;
      try {
        const encBuf = Buffer.from(envelope.protectedKey, 'base64');
        if (encBuf.length === 0) throw new Error('empty_protected_key');
        rawKey = dpapi.unprotect(encBuf);
      } catch {
        throw new Error('master_key_corrupted_or_dpapi_failed');
      }
      if (!Buffer.isBuffer(rawKey) || rawKey.length !== MASTER_KEY_BYTES) {
        if (Buffer.isBuffer(rawKey)) rawKey.fill(0);
        throw new Error('master_key_corrupted_or_dpapi_failed');
      }
      cachedMasterKey = rawKey;
      return cachedMasterKey;
    }

    // Master key file is missing on disk.
    // NEVER silently regenerate a missing master key if encrypted credentials already exist!
    if (hasAnyEncryptedCredentials(store) || !allowCreate) {
      throw new Error('master_key_missing_with_existing_credentials');
    }

    const freshKey = crypto.randomBytes(MASTER_KEY_BYTES);
    let protectedBuf;
    try {
      protectedBuf = dpapi.protect(freshKey);
    } catch (err) {
      freshKey.fill(0);
      throw new Error(err?.message === 'dpapi_windows_only' ? 'dpapi_windows_only' : 'dpapi_protect_failed');
    }
    const payload = JSON.stringify({
      schema: MASTER_KEY_SCHEMA,
      protection: dpapi.kind || 'windows_dpapi_current_user',
      createdAt: now(),
      protectedKey: protectedBuf.toString('base64')
    }, null, 2) + '\n';
    try {
      writeAtomicProtectedFile(effectiveMasterKeyPath, payload, { injectRename });
    } catch (err) {
      freshKey.fill(0);
      throw err;
    }
    cachedMasterKey = freshKey;
    return cachedMasterKey;
  }

  function listProviders() {
    const store = readStoreAuthoritative();
    return Object.freeze({
      storeVersion: store.storeVersion,
      costPolicy: normalizeCostPolicy(store.costPolicy, store.updatedAt),
      providers: Object.freeze(store.providers.map(safeProviderView))
    });
  }

  function getCostPolicy() {
    const store = readStoreAuthoritative();
    return normalizeCostPolicy(store.costPolicy, store.updatedAt);
  }

  function updateCostPolicy({ paidUsageEnabled, monetaryBudgetUsd, allowPaidFallback, resetSpent = false } = {}) {
    if (paidUsageEnabled !== undefined && typeof paidUsageEnabled !== 'boolean') {
      throw new Error('invalid_paid_usage_flag');
    }
    if (allowPaidFallback !== undefined && typeof allowPaidFallback !== 'boolean') {
      throw new Error('invalid_paid_fallback_flag');
    }
    if (monetaryBudgetUsd !== undefined && (typeof monetaryBudgetUsd !== 'number' || !Number.isFinite(monetaryBudgetUsd) || monetaryBudgetUsd < 0 || monetaryBudgetUsd > 10000)) {
      throw new Error('invalid_monetary_budget');
    }
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const cur = normalizeCostPolicy(store.costPolicy, store.updatedAt);
      const nextPolicy = {
        paidUsageEnabled: paidUsageEnabled !== undefined ? paidUsageEnabled : cur.paidUsageEnabled,
        monetaryBudgetUsd: monetaryBudgetUsd !== undefined ? Number(monetaryBudgetUsd.toFixed(6)) : cur.monetaryBudgetUsd,
        spentUsd: resetSpent === true ? 0 : cur.spentUsd,
        allowPaidFallback: allowPaidFallback !== undefined ? allowPaidFallback : cur.allowPaidFallback,
        reservations: resetSpent === true ? [] : cur.reservations.map(r => ({ ...r })),
        updatedAt: now()
      };
      const next = writeStoreLocked({ ...store, costPolicy: nextPolicy });
      return Object.freeze({ storeVersion: next.storeVersion, costPolicy: normalizeCostPolicy(next.costPolicy, next.updatedAt) });
    });
  }

  function reservePaidBudget({ providerId = null, reserveAmountUsd, isFallbackFromLocal = false } = {}) {
    if (typeof reserveAmountUsd !== 'number' || !Number.isFinite(reserveAmountUsd) || reserveAmountUsd <= 0) {
      return Object.freeze({ ok: false, reason: 'paid_cost_unbounded', reservationId: null, costPolicy: getCostPolicy() });
    }
    const cleanReserve = Number(reserveAmountUsd.toFixed(6));
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const cur = normalizeCostPolicy(store.costPolicy, store.updatedAt);
      if (!cur.paidUsageEnabled) {
        return Object.freeze({ ok: false, reason: 'paid_usage_disabled', reservationId: null, costPolicy: cur });
      }
      if (isFallbackFromLocal && !cur.allowPaidFallback) {
        return Object.freeze({ ok: false, reason: 'paid_fallback_not_authorized', reservationId: null, costPolicy: cur });
      }
      if (cur.monetaryBudgetUsd <= 0 || cur.remainingBudgetUsd + 1e-9 < cleanReserve) {
        return Object.freeze({ ok: false, reason: 'paid_budget_exhausted', reservationId: null, costPolicy: cur });
      }
      const reservationId = `res_${crypto.randomBytes(10).toString('hex')}`;
      const nextReservations = [
        ...cur.reservations.map(r => ({ ...r })),
        { reservationId, providerId, amountUsd: cleanReserve, createdAt: now() }
      ];
      const nextPolicy = {
        paidUsageEnabled: cur.paidUsageEnabled,
        monetaryBudgetUsd: cur.monetaryBudgetUsd,
        spentUsd: cur.spentUsd,
        allowPaidFallback: cur.allowPaidFallback,
        reservations: nextReservations,
        updatedAt: now()
      };
      const next = writeStoreLocked({ ...store, costPolicy: nextPolicy });
      return Object.freeze({
        ok: true,
        reason: null,
        reservationId,
        reservedAmountUsd: cleanReserve,
        costPolicy: normalizeCostPolicy(next.costPolicy, next.updatedAt)
      });
    });
  }

  function reconcilePaidReservation(reservationId, { outcome = 'uncertain', reportedCostUsd = null } = {}) {
    if (typeof reservationId !== 'string' || !reservationId.startsWith('res_')) {
      throw new Error('invalid_reservation_id');
    }
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const cur = normalizeCostPolicy(store.costPolicy, store.updatedAt);
      const found = cur.reservations.find(r => r.reservationId === reservationId);
      if (!found) {
        // Idempotent: already reconciled (prevents duplicate accounting on retries).
        return Object.freeze({ ok: true, alreadyReconciled: true, chargedUsd: 0, accountingMode: 'already_reconciled', costPolicy: cur });
      }
      let chargedUsd = 0;
      let accountingMode = 'released';
      if (outcome === 'not_billed') {
        chargedUsd = 0;
        accountingMode = 'released_not_billed';
      } else if (outcome === 'succeeded') {
        if (typeof reportedCostUsd === 'number' && Number.isFinite(reportedCostUsd) && reportedCostUsd >= 0) {
          chargedUsd = Number(reportedCostUsd.toFixed(6));
          accountingMode = 'reported_cost';
        } else {
          // Conservative accounting when provider omits or sends malformed/negative cost data.
          chargedUsd = found.amountUsd;
          accountingMode = 'conservative_reservation_charged';
        }
      } else {
        // Uncertain outcome (e.g., timeout after send): charge full reservation conservatively.
        chargedUsd = found.amountUsd;
        accountingMode = 'uncertain_outcome_charged';
      }
      const nextReservations = cur.reservations.filter(r => r.reservationId !== reservationId).map(r => ({ ...r }));
      const nextPolicy = {
        paidUsageEnabled: cur.paidUsageEnabled,
        monetaryBudgetUsd: cur.monetaryBudgetUsd,
        spentUsd: Number((cur.spentUsd + chargedUsd).toFixed(6)),
        allowPaidFallback: cur.allowPaidFallback,
        reservations: nextReservations,
        updatedAt: now()
      };
      const next = writeStoreLocked({ ...store, costPolicy: nextPolicy });
      return Object.freeze({
        ok: true,
        alreadyReconciled: false,
        chargedUsd,
        accountingMode,
        costPolicy: normalizeCostPolicy(next.costPolicy, next.updatedAt)
      });
    });
  }

  function recordSpend(deltaUsd) {
    if (typeof deltaUsd !== 'number' || !Number.isFinite(deltaUsd) || deltaUsd <= 0) return getCostPolicy();
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const cur = normalizeCostPolicy(store.costPolicy, store.updatedAt);
      const nextPolicy = {
        ...cur,
        spentUsd: Number((cur.spentUsd + deltaUsd).toFixed(6)),
        updatedAt: now()
      };
      const next = writeStoreLocked({ ...store, costPolicy: nextPolicy });
      return normalizeCostPolicy(next.costPolicy, next.updatedAt);
    });
  }

  function getProvider(providerId) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) return null;
    const store = readStoreAuthoritative();
    const found = store.providers.find(p => p.providerId === providerId);
    return found ? safeProviderView(found) : null;
  }

  function addProvider({ kind, name, baseUrl = null, defaultModel = null, enabled = true, selectionStrategy = 'failover', priority = 10 } = {}) {
    if (!PROVIDER_KIND_SET.has(kind)) {
      throw new Error('invalid_provider_kind');
    }
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
      throw new Error('invalid_provider_name');
    }
    if (!SELECTION_STRATEGY_SET.has(selectionStrategy)) {
      throw new Error('invalid_selection_strategy');
    }
    if (!Number.isInteger(priority) || priority < 1 || priority > 100) {
      throw new Error('invalid_provider_priority');
    }
    const ep = validateProviderEndpoint(kind, baseUrl);
    if (!ep.ok) {
      throw new Error(ep.reason);
    }
    const cleanModel = defaultModel === null || defaultModel === undefined || defaultModel === ''
      ? null
      : (typeof defaultModel === 'string' && defaultModel.trim().length <= 120 ? defaultModel.trim() : null);
    if (defaultModel !== null && defaultModel !== undefined && defaultModel !== '' && cleanModel === null) {
      throw new Error('invalid_default_model');
    }

    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      if (store.providers.length >= MAX_PROVIDERS) {
        throw new Error('max_providers_exceeded');
      }
      const ts = now();
      const isLocal = PROVIDER_DEFINITIONS[kind]?.deployment === 'local';
      const provider = {
        providerId: `prv_${crypto.randomBytes(10).toString('hex')}`,
        kind,
        name: name.trim(),
        pricingTier: isLocal ? 'local_free' : 'cloud_paid',
        priority,
        baseUrl: ep.normalizedUrl,
        defaultModel: cleanModel,
        enabled: Boolean(enabled),
        selectionStrategy,
        lastTest: null,
        createdAt: ts,
        updatedAt: ts,
        credentials: []
      };
      const next = writeStoreLocked({ ...store, providers: [...store.providers, provider] });
      return Object.freeze({ storeVersion: next.storeVersion, provider: safeProviderView(provider) });
    });
  }

  function updateProvider(providerId, patch = {}) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) {
      throw new Error('invalid_provider_id');
    }
    if (!isPlainObject(patch)) {
      throw new Error('invalid_provider_patch');
    }
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const idx = store.providers.findIndex(p => p.providerId === providerId);
      if (idx < 0) throw new Error('provider_not_found');
      const cur = store.providers[idx];
      const nextProv = { ...cur };

      if (patch.name !== undefined) {
        if (typeof patch.name !== 'string' || !patch.name.trim() || patch.name.trim().length > 80) {
          throw new Error('invalid_provider_name');
        }
        nextProv.name = patch.name.trim();
      }
      if (patch.baseUrl !== undefined) {
        const ep = validateProviderEndpoint(cur.kind, patch.baseUrl);
        if (!ep.ok) throw new Error(ep.reason);
        nextProv.baseUrl = ep.normalizedUrl;
      }
      if (patch.defaultModel !== undefined) {
        if (patch.defaultModel === null || patch.defaultModel === '') {
          nextProv.defaultModel = null;
        } else if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim().length <= 120) {
          nextProv.defaultModel = patch.defaultModel.trim();
        } else {
          throw new Error('invalid_default_model');
        }
      }
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new Error('invalid_enabled_flag');
        nextProv.enabled = patch.enabled;
      }
      if (patch.selectionStrategy !== undefined) {
        if (!SELECTION_STRATEGY_SET.has(patch.selectionStrategy)) throw new Error('invalid_selection_strategy');
        nextProv.selectionStrategy = patch.selectionStrategy;
      }
      if (patch.priority !== undefined) {
        if (!Number.isInteger(patch.priority) || patch.priority < 1 || patch.priority > 100) throw new Error('invalid_provider_priority');
        nextProv.priority = patch.priority;
      }
      nextProv.updatedAt = now();

      const updated = [...store.providers];
      updated[idx] = nextProv;
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, provider: safeProviderView(nextProv) });
    });
  }

  function removeProvider(providerId) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) {
      throw new Error('invalid_provider_id');
    }
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const idx = store.providers.findIndex(p => p.providerId === providerId);
      if (idx < 0) throw new Error('provider_not_found');
      const removed = store.providers[idx];
      const updated = store.providers.filter(p => p.providerId !== providerId);
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({
        storeVersion: next.storeVersion,
        providerId: removed.providerId,
        removedCredentialCount: removed.credentials.length
      });
    });
  }

  function addCredential(providerId, { apiKey, label = 'Default Key', priority = 1, enabled = true } = {}) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) {
      throw new Error('invalid_provider_id');
    }
    if (typeof apiKey !== 'string' || !apiKey.trim() || Buffer.byteLength(apiKey, 'utf8') > MAX_SECRET_BYTES) {
      throw new Error('invalid_credential_secret');
    }
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 64) {
      throw new Error('invalid_credential_label');
    }
    if (!Number.isInteger(priority) || priority < 1 || priority > 100) {
      throw new Error('invalid_credential_priority');
    }

    const secret = apiKey.trim();
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const idx = store.providers.findIndex(p => p.providerId === providerId);
      if (idx < 0) throw new Error('provider_not_found');
      const cur = store.providers[idx];
      if (cur.credentials.length >= MAX_CREDENTIALS_PER_PROVIDER) {
        throw new Error('max_credentials_per_provider_exceeded');
      }
      const masterKey = ensureMasterKeyLocked({ store, allowCreate: true });
      const ts = now();
      const credentialId = `crd_${crypto.randomBytes(10).toString('hex')}`;
      const encrypted = encryptCredentialSecret(masterKey, secret, { providerId, credentialId, keyVersion: 1 });
      const entry = {
        credentialId,
        label: label.trim(),
        priority,
        enabled: Boolean(enabled),
        status: enabled ? 'active' : 'disabled',
        maskedPreview: maskSecret(secret),
        encrypted,
        createdAt: ts,
        updatedAt: ts,
        lastUsedAt: null,
        lastErrorCode: null,
        cooldownUntil: null,
        stats: { requests: 0, successes: 0, failures: 0, rateLimits: 0 }
      };
      const updatedProv = { ...cur, updatedAt: ts, credentials: [...cur.credentials, entry] };
      const updated = [...store.providers];
      updated[idx] = updatedProv;
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, credential: safeCredentialView(entry) });
    });
  }

  function listCredentials(providerId) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) {
      throw new Error('invalid_provider_id');
    }
    const store = readStoreAuthoritative();
    const prov = store.providers.find(p => p.providerId === providerId);
    if (!prov) throw new Error('provider_not_found');
    return Object.freeze({
      storeVersion: store.storeVersion,
      providerId: prov.providerId,
      credentials: Object.freeze(prov.credentials.map(safeCredentialView))
    });
  }

  function replaceCredential(providerId, credentialId, { apiKey, label, priority } = {}) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    if (!CREDENTIAL_ID_RE.test(String(credentialId || ''))) throw new Error('invalid_credential_id');
    if (typeof apiKey !== 'string' || !apiKey.trim() || Buffer.byteLength(apiKey, 'utf8') > MAX_SECRET_BYTES) {
      throw new Error('invalid_credential_secret');
    }
    const secret = apiKey.trim();
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const pIdx = store.providers.findIndex(p => p.providerId === providerId);
      if (pIdx < 0) throw new Error('provider_not_found');
      const cur = store.providers[pIdx];
      const cIdx = cur.credentials.findIndex(c => c.credentialId === credentialId);
      if (cIdx < 0) throw new Error('credential_not_found');
      const prev = cur.credentials[cIdx];
      const masterKey = ensureMasterKeyLocked({ store, allowCreate: false });
      const nextVersion = (prev.encrypted?.keyVersion || 1) + 1;
      const encrypted = encryptCredentialSecret(masterKey, secret, { providerId, credentialId, keyVersion: nextVersion });
      const ts = now();
      const nextCred = {
        ...prev,
        label: (typeof label === 'string' && label.trim() && label.trim().length <= 64) ? label.trim() : prev.label,
        priority: (Number.isInteger(priority) && priority >= 1 && priority <= 100) ? priority : prev.priority,
        status: prev.enabled ? 'active' : 'disabled',
        maskedPreview: maskSecret(secret),
        encrypted,
        updatedAt: ts,
        lastErrorCode: null,
        cooldownUntil: null
      };
      const creds = [...cur.credentials];
      creds[cIdx] = nextCred;
      const updated = [...store.providers];
      updated[pIdx] = { ...cur, updatedAt: ts, credentials: creds };
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, credential: safeCredentialView(nextCred) });
    });
  }

  function setCredentialEnabled(providerId, credentialId, enabled, { label, priority } = {}) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    if (!CREDENTIAL_ID_RE.test(String(credentialId || ''))) throw new Error('invalid_credential_id');
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('invalid_enabled_flag');

    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const pIdx = store.providers.findIndex(p => p.providerId === providerId);
      if (pIdx < 0) throw new Error('provider_not_found');
      const cur = store.providers[pIdx];
      const cIdx = cur.credentials.findIndex(c => c.credentialId === credentialId);
      if (cIdx < 0) throw new Error('credential_not_found');
      const prev = cur.credentials[cIdx];
      const ts = now();
      const nextEnabled = enabled !== undefined ? enabled : prev.enabled;
      const nextCred = {
        ...prev,
        label: (typeof label === 'string' && label.trim() && label.trim().length <= 64) ? label.trim() : prev.label,
        priority: (Number.isInteger(priority) && priority >= 1 && priority <= 100) ? priority : prev.priority,
        enabled: nextEnabled,
        status: nextEnabled ? (prev.status === 'disabled' ? 'active' : prev.status) : 'disabled',
        updatedAt: ts
      };
      const creds = [...cur.credentials];
      creds[cIdx] = nextCred;
      const updated = [...store.providers];
      updated[pIdx] = { ...cur, updatedAt: ts, credentials: creds };
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, credential: safeCredentialView(nextCred) });
    });
  }

  function removeCredential(providerId, credentialId) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    if (!CREDENTIAL_ID_RE.test(String(credentialId || ''))) throw new Error('invalid_credential_id');

    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const pIdx = store.providers.findIndex(p => p.providerId === providerId);
      if (pIdx < 0) throw new Error('provider_not_found');
      const cur = store.providers[pIdx];
      const cIdx = cur.credentials.findIndex(c => c.credentialId === credentialId);
      if (cIdx < 0) throw new Error('credential_not_found');
      const ts = now();
      const creds = cur.credentials.filter(c => c.credentialId !== credentialId);
      const updated = [...store.providers];
      updated[pIdx] = { ...cur, updatedAt: ts, credentials: creds };
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, providerId, credentialId });
    });
  }

  /**
   * Server-side ONLY secret resolution for outbound provider adapters.
   * Never exposed through any HTTP API endpoint.
   */
  function resolveCredentialSecret(providerId, credentialId) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    if (!CREDENTIAL_ID_RE.test(String(credentialId || ''))) throw new Error('invalid_credential_id');
    const store = readStoreAuthoritative();
    const prov = store.providers.find(p => p.providerId === providerId);
    if (!prov) throw new Error('provider_not_found');
    const cred = prov.credentials.find(c => c.credentialId === credentialId);
    if (!cred) throw new Error('credential_not_found');
    if (!cred.enabled || cred.status === 'disabled') {
      throw new Error('credential_disabled');
    }
    const masterKey = ensureMasterKeyLocked({ store, allowCreate: false });
    return decryptCredentialSecret(masterKey, cred.encrypted, { providerId, credentialId });
  }

  function recordProviderTestResult(providerId, testResult) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const idx = store.providers.findIndex(p => p.providerId === providerId);
      if (idx < 0) throw new Error('provider_not_found');
      const cur = store.providers[idx];
      const safeTest = {
        ok: Boolean(testResult?.ok),
        status: String(testResult?.status || (testResult?.ok ? 'connected' : 'error')).slice(0, 40),
        testedAt: now(),
        latencyMs: Number.isFinite(testResult?.latencyMs) ? Math.max(0, Math.round(testResult.latencyMs)) : null,
        modelCount: Number.isInteger(testResult?.modelCount) ? testResult.modelCount : null,
        errorCode: testResult?.errorCode ? String(testResult.errorCode).slice(0, 64) : null,
        safeMessage: testResult?.safeMessage ? scrubSecrets(String(testResult.safeMessage)).slice(0, 200) : null
      };
      const nextProv = { ...cur, lastTest: safeTest, updatedAt: now() };
      const updated = [...store.providers];
      updated[idx] = nextProv;
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, provider: safeProviderView(nextProv) });
    });
  }

  function recordCredentialOutcome(providerId, credentialId, { ok, errorCode = null, cooldownUntil = null, markInvalid = false, rateLimited = false } = {}) {
    if (!PROVIDER_ID_RE.test(String(providerId || ''))) throw new Error('invalid_provider_id');
    if (!CREDENTIAL_ID_RE.test(String(credentialId || ''))) throw new Error('invalid_credential_id');
    return withStoreLock(() => {
      const store = readStoreAuthoritative();
      const pIdx = store.providers.findIndex(p => p.providerId === providerId);
      if (pIdx < 0) throw new Error('provider_not_found');
      const cur = store.providers[pIdx];
      const cIdx = cur.credentials.findIndex(c => c.credentialId === credentialId);
      if (cIdx < 0) throw new Error('credential_not_found');
      const prev = cur.credentials[cIdx];
      const ts = now();
      const stats = {
        requests: (prev.stats?.requests ?? 0) + 1,
        successes: (prev.stats?.successes ?? 0) + (ok ? 1 : 0),
        failures: (prev.stats?.failures ?? 0) + (ok ? 0 : 1),
        rateLimits: (prev.stats?.rateLimits ?? 0) + (rateLimited ? 1 : 0)
      };
      let nextStatus = prev.status;
      if (ok) {
        nextStatus = prev.enabled ? 'active' : 'disabled';
      } else if (markInvalid) {
        nextStatus = 'invalid';
      } else if (cooldownUntil && cooldownUntil > ts) {
        nextStatus = 'cooling_down';
      }
      const nextCred = {
        ...prev,
        status: nextStatus,
        lastUsedAt: ts,
        lastErrorCode: ok ? null : (errorCode ? String(errorCode).slice(0, 64) : null),
        cooldownUntil: ok ? null : (cooldownUntil || prev.cooldownUntil || null),
        updatedAt: ts,
        stats
      };
      const creds = [...cur.credentials];
      creds[cIdx] = nextCred;
      const updated = [...store.providers];
      updated[pIdx] = { ...cur, updatedAt: ts, credentials: creds };
      const next = writeStoreLocked({ ...store, providers: updated });
      return Object.freeze({ storeVersion: next.storeVersion, credential: safeCredentialView(nextCred) });
    });
  }

  function close() {
    if (cachedMasterKey) {
      cachedMasterKey.fill(0);
      cachedMasterKey = null;
    }
  }

  return Object.freeze({
    storePath: resolvedStorePath,
    masterKeyPath: effectiveMasterKeyPath,
    lockPath,
    withStoreLock,
    listProviders,
    getProvider,
    getCostPolicy,
    updateCostPolicy,
    reservePaidBudget,
    reconcilePaidReservation,
    recordSpend,
    addProvider,
    updateProvider,
    removeProvider,
    recordProviderTestResult,
    addCredential,
    listCredentials,
    replaceCredential,
    setCredentialEnabled,
    removeCredential,
    recordCredentialOutcome,
    resolveCredentialSecret,
    close
  });
}

module.exports = {
  SCHEMA,
  MASTER_KEY_SCHEMA,
  PROVIDER_ID_RE,
  CREDENTIAL_ID_RE,
  defaultProviderStorePath,
  createWindowsDpapiProvider,
  buildCredentialAad,
  encryptCredentialSecret,
  decryptCredentialSecret,
  maskSecret,
  scrubSecrets,
  createProviderCredentialStore
};
