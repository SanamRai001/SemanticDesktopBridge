'use strict';
// Persistent, NTFS owner-only ACL-hardened OAuth 2.1 store (schema: maple.oauth/1).
// Stores ONLY SHA-256 hashes of client secrets, authorization codes, access tokens,
// and refresh tokens. Supports refresh-token rotation with family replay detection.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { LOCK_RANK, withFileLock } = require('./file-lock.cjs');
const { sameCanonicalPath } = require('./grant-store.cjs');
const { verifyPkceS256 } = require('./oauth-validation.cjs');

const SCHEMA = 'maple.oauth/1';
const MAX_STORE_BYTES = 512 * 1024;
const DEFAULT_MAX_REGISTRATIONS = 16;
const DEFAULT_CLIENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_CODE_TTL_MS = 60 * 1000;
const DEFAULT_ACCESS_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function defaultOAuthStorePath(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'oauth-store.json');
}

function isValidClientBinding(binding) {
  return !!binding &&
    typeof binding === 'object' &&
    !Array.isArray(binding) &&
    typeof binding.oauthClientId === 'string' &&
    /^moa_[a-f0-9]{24}$/.test(binding.oauthClientId) &&
    typeof binding.mapleClientId === 'string' &&
    /^[a-z0-9][a-z0-9._-]{1,63}$/.test(binding.mapleClientId) &&
    Number.isSafeInteger(binding.mapleClientGeneration) &&
    binding.mapleClientGeneration >= 1 &&
    Number.isFinite(binding.boundAt) &&
    binding.boundAt >= 0;
}
function emptyStore() {
  return {
    schema: SCHEMA,
    storeVersion: 0,
    updatedAt: null,
    clients: [],
    bindings: [],
    authCodes: [],
    accessTokens: [],
    refreshTokens: []
  };
}

function createOAuthStore({
  storePath = defaultOAuthStorePath(),
  maxRegistrations = DEFAULT_MAX_REGISTRATIONS,
  clientTtlMs = DEFAULT_CLIENT_TTL_MS,
  codeTtlMs = DEFAULT_CODE_TTL_MS,
  accessTtlMs = DEFAULT_ACCESS_TTL_MS,
  refreshTtlMs = DEFAULT_REFRESH_TTL_MS,
  lockTimeoutMs = 2000,
  staleLockMs = 10000,
  injectRename = null,
  now = () => Date.now()
} = {}) {
  const lockPath = `${storePath}.lock`;
  const recoverLockPath = `${storePath}.recover.lock`;

  function withStoreLock(fn) {
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.OAUTH_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'oauth_store_lock_timeout'
    }, fn);
  }

  function readStoreAuthoritative() {
    if (!fs.existsSync(storePath)) {
      return { ok: true, exists: false, store: emptyStore() };
    }
    const MAX_TRANSIENT_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt++) {
      try {
        const st = fs.lstatSync(storePath);
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_STORE_BYTES) {
          return { ok: false, reason: 'invalid_oauth_store_file' };
        }
        const real = fs.realpathSync.native(storePath);
        if (!sameCanonicalPath(real, path.resolve(storePath))) {
          return { ok: false, reason: 'reparse_point_oauth_store_rejected' };
        }
        const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
        if (
          !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          parsed.schema !== SCHEMA ||
          !Number.isInteger(parsed.storeVersion) ||
          !Array.isArray(parsed.clients) ||
          (parsed.bindings !== undefined && (!Array.isArray(parsed.bindings) || parsed.bindings.some(binding => !isValidClientBinding(binding)))) ||
          !Array.isArray(parsed.authCodes) ||
          !Array.isArray(parsed.accessTokens) ||
          !Array.isArray(parsed.refreshTokens)
        ) {
          return { ok: false, reason: 'malformed_oauth_store' };
        }
        if (!Array.isArray(parsed.bindings)) parsed.bindings = [];
        const seenOAuthIds = new Set();
        for (const binding of parsed.bindings) {
          if (seenOAuthIds.has(binding.oauthClientId)) {
            return { ok: false, reason: 'duplicate_oauth_client_binding' };
          }
          seenOAuthIds.add(binding.oauthClientId);
        }
        return { ok: true, exists: true, store: parsed };
      } catch (err) {
        const code = err && err.code;
        if (attempt < MAX_TRANSIENT_ATTEMPTS && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) {
          continue;
        }
        return { ok: false, reason: 'oauth_store_corrupted_or_unavailable' };
      }
    }
    return { ok: false, reason: 'oauth_store_corrupted_or_unavailable' };
  }

  function pruneExpired(store, ts) {
    // Keep used/revoked refresh tokens within their family expiry window so replay detection still works!
    return {
      ...store,
      clients: store.clients.filter(c => c.revokedAt === null && ts < c.expiresAt),
      bindings: (store.bindings || []).filter(binding => store.clients.some(c => c.clientId === binding.oauthClientId && c.revokedAt === null && ts < c.expiresAt)),
      authCodes: store.authCodes.filter(c => ts < c.expiresAt),
      accessTokens: store.accessTokens.filter(t => ts < t.expiresAt && t.revokedAt === null),
      refreshTokens: store.refreshTokens.filter(t => ts < t.expiresAt)
    };
  }

  function writeStoreLocked(store) {
    const next = {
      schema: SCHEMA,
      storeVersion: store.storeVersion + 1,
      updatedAt: new Date(now()).toISOString(),
      clients: store.clients,
      bindings: store.bindings || [],
      authCodes: store.authCodes,
      accessTokens: store.accessTokens,
      refreshTokens: store.refreshTokens
    };
    const body = JSON.stringify(next, null, 2) + '\n';
    writeAtomicProtectedFile(storePath, body, { injectRename });
    return next;
  }

  function getClientBinding(oauthClientId) {
    if (typeof oauthClientId !== 'string' || !oauthClientId) return null;
    const res = readStoreAuthoritative();
    if (!res.ok) return null;
    const ts = now();
    const activeClient = res.store.clients.some(c => c.clientId === oauthClientId && c.revokedAt === null && ts < c.expiresAt);
    if (!activeClient) return null;
    const found = (res.store.bindings || []).find(b => b.oauthClientId === oauthClientId);
    return found ? Object.freeze({ ...found }) : null;
  }

  function listClientBindings() {
    const res = readStoreAuthoritative();
    if (!res.ok) return [];
    const ts = now();
    return (res.store.bindings || []).filter(binding => res.store.clients.some(c => c.clientId === binding.oauthClientId && c.revokedAt === null && ts < c.expiresAt)).map(binding => Object.freeze({ ...binding }));
  }

  function bindClient({ oauthClientId, mapleClientId, mapleClientGeneration }) {
    if (typeof oauthClientId !== 'string' || !oauthClientId ||
        typeof mapleClientId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(mapleClientId) ||
        !Number.isSafeInteger(mapleClientGeneration) || mapleClientGeneration < 1) {
      return { ok: false, reason: 'invalid_client_binding' };
    }
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      const client = res.store.clients.find(c => c.clientId === oauthClientId && c.revokedAt === null && ts < c.expiresAt);
      if (!client) return { ok: false, reason: 'oauth_client_not_active' };
      const activeOAuthIds = new Set(res.store.clients.filter(c => c.revokedAt === null && ts < c.expiresAt).map(c => c.clientId));
      const bindings = (res.store.bindings || []).filter(binding => activeOAuthIds.has(binding.oauthClientId));
      res.store.bindings = bindings;
      const existing = bindings.find(b => b.oauthClientId === oauthClientId);
      if (existing && existing.mapleClientId === mapleClientId &&
          existing.mapleClientGeneration === mapleClientGeneration) {
        return { ok: true, binding: Object.freeze({ ...existing }), changed: false };
      }
      if (existing) {
        for (const token of res.store.accessTokens) {
          if (token.oauthClientId === oauthClientId && token.revokedAt === null) token.revokedAt = ts;
        }
        for (const token of res.store.refreshTokens) {
          if (token.oauthClientId === oauthClientId && token.revokedAt === null) token.revokedAt = ts;
        }
        res.store.authCodes = res.store.authCodes.filter(code => code.oauthClientId !== oauthClientId);
      }
      const binding = { oauthClientId, mapleClientId, mapleClientGeneration, boundAt: ts };
      const index = bindings.findIndex(b => b.oauthClientId === oauthClientId);
      if (index >= 0) bindings[index] = binding;
      else bindings.push(binding);
      writeStoreLocked(res.store);
      return { ok: true, binding: Object.freeze({ ...binding }), changed: true };
    });
  }
  function registerClient(metadata) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      const ts = now();
      const store = pruneExpired(res.store, ts);
      if (store.clients.length >= maxRegistrations) {
        throw new Error('oauth_registration_limit_reached');
      }
      const clientId = `moa_${crypto.randomBytes(12).toString('hex')}`;
      const clientSecret = metadata.token_endpoint_auth_method === 'none'
        ? null
        : `mos_${crypto.randomBytes(24).toString('hex')}`;
      const record = {
        clientId,
        clientSecretHash: clientSecret ? sha256Hex(clientSecret) : null,
        clientName: metadata.client_name,
        redirectUris: [...metadata.redirect_uris],
        grantTypes: [...metadata.grant_types],
        responseTypes: [...metadata.response_types],
        tokenEndpointAuthMethod: metadata.token_endpoint_auth_method,
        issuedAt: Math.floor(ts / 1000),
        expiresAt: ts + clientTtlMs,
        revokedAt: null
      };
      store.clients.push(record);
      writeStoreLocked(store);
      return Object.freeze({
        client_id: clientId,
        ...(clientSecret ? {
          client_secret: clientSecret,
          client_secret_expires_at: Math.floor(record.expiresAt / 1000)
        } : {}),
        client_id_issued_at: record.issuedAt,
        client_name: record.clientName,
        redirect_uris: record.redirectUris,
        grant_types: record.grantTypes,
        response_types: record.responseTypes,
        token_endpoint_auth_method: record.tokenEndpointAuthMethod
      });
    });
  }

  function getClient(clientId) {
    if (typeof clientId !== 'string' || !clientId) return null;
    const res = readStoreAuthoritative();
    if (!res.ok) return null;
    const ts = now();
    const found = res.store.clients.find(c => c.clientId === clientId && c.revokedAt === null && ts < c.expiresAt);
    return found ? Object.freeze({ ...found, redirectUris: Object.freeze([...found.redirectUris]) }) : null;
  }

  function verifyClientCredentials({ clientId, clientSecret, method }) {
    const client = getClient(clientId);
    if (!client) return { ok: false, reason: 'invalid_client' };
    if (client.tokenEndpointAuthMethod && method && client.tokenEndpointAuthMethod !== method) {
      return { ok: false, reason: 'client_auth_method_mismatch' };
    }
    if (client.tokenEndpointAuthMethod === 'none') {
      return method === 'none' && !clientSecret
        ? { ok: true, client }
        : { ok: false, reason: 'invalid_client_secret' };
    }
    if (typeof clientSecret !== 'string' || !clientSecret) {
      return { ok: false, reason: 'missing_client_secret' };
    }
    const candidateHash = sha256Hex(clientSecret);
    if (!timingSafeHexEqual(candidateHash, client.clientSecretHash)) {
      return { ok: false, reason: 'invalid_client_secret' };
    }
    return { ok: true, client };
  }

  function issueAuthorizationCode({
    oauthClientId,
    mapleClientId,
    mapleClientGeneration,
    redirectUri,
    codeChallenge,
    resource,
    scope = 'maple:mcp'
  }) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) throw new Error(res.reason);
      const ts = now();
      const store = pruneExpired(res.store, ts);
      const binding = (store.bindings || []).find(b => b.oauthClientId === oauthClientId && b.mapleClientId === mapleClientId && b.mapleClientGeneration === mapleClientGeneration);
      if (!binding) throw new Error('oauth_maple_identity_not_bound');
      const rawCode = `mac_${crypto.randomBytes(24).toString('hex')}`;
      store.authCodes.push({
        codeHash: sha256Hex(rawCode),
        oauthClientId,
        mapleClientId,
        mapleClientGeneration,
        redirectUri,
        codeChallenge,
        resource,
        scope,
        createdAt: ts,
        expiresAt: ts + codeTtlMs
      });
      writeStoreLocked(store);
      return rawCode;
    });
  }

  function exchangeAuthorizationCode({
    rawCode,
    oauthClientId,
    redirectUri,
    codeVerifier,
    expectedResource
  }) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      const store = pruneExpired(res.store, ts);
      const codeHash = sha256Hex(rawCode || '');
      const idx = store.authCodes.findIndex(c => timingSafeHexEqual(c.codeHash, codeHash));
      if (idx === -1) {
        return { ok: false, reason: 'invalid_or_expired_code' };
      }
      // Single-use: remove authorization code immediately regardless of subsequent validation outcome.
      const rec = store.authCodes[idx];
      store.authCodes.splice(idx, 1);

      const valid =
        ts < rec.expiresAt &&
        rec.oauthClientId === oauthClientId &&
        rec.redirectUri === redirectUri &&
        rec.resource === expectedResource &&
        (store.bindings || []).some(b => b.oauthClientId === rec.oauthClientId && b.mapleClientId === rec.mapleClientId && b.mapleClientGeneration === rec.mapleClientGeneration) &&
        verifyPkceS256(codeVerifier, rec.codeChallenge);

      if (!valid) {
        writeStoreLocked(store);
        return { ok: false, reason: 'authorization_code_validation_failed' };
      }

      const familyId = `fam_${crypto.randomBytes(12).toString('hex')}`;
      const rawAccessToken = `mat_${crypto.randomBytes(24).toString('hex')}`;
      const rawRefreshToken = `mrt_${crypto.randomBytes(24).toString('hex')}`;
      const accessExpiresAt = ts + accessTtlMs;
      const refreshExpiresAt = ts + refreshTtlMs;

      store.accessTokens.push({
        tokenHash: sha256Hex(rawAccessToken),
        oauthClientId: rec.oauthClientId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration,
        resource: rec.resource,
        scope: rec.scope,
        familyId,
        createdAt: ts,
        expiresAt: accessExpiresAt,
        revokedAt: null
      });
      store.refreshTokens.push({
        tokenHash: sha256Hex(rawRefreshToken),
        oauthClientId: rec.oauthClientId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration,
        resource: rec.resource,
        scope: rec.scope,
        familyId,
        createdAt: ts,
        expiresAt: refreshExpiresAt,
        usedAt: null,
        revokedAt: null
      });
      writeStoreLocked(store);

      return {
        ok: true,
        accessToken: rawAccessToken,
        refreshToken: rawRefreshToken,
        expiresIn: Math.floor(accessTtlMs / 1000),
        scope: rec.scope,
        familyId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration
      };
    });
  }

  function rotateRefreshToken({
    rawRefreshToken,
    oauthClientId,
    expectedResource,
    getActiveMapleClient
  }) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      const store = pruneExpired(res.store, ts);
      const tokenHash = sha256Hex(rawRefreshToken || '');
      const idx = store.refreshTokens.findIndex(t => timingSafeHexEqual(t.tokenHash, tokenHash));
      if (idx === -1) {
        return { ok: false, reason: 'invalid_refresh_token' };
      }
      const rec = store.refreshTokens[idx];

      // Refresh-token replay detection: any reuse of an already-used or revoked refresh token
      // immediately revokes the ENTIRE refresh-token family and all associated access tokens!
      if (rec.usedAt !== null || rec.revokedAt !== null) {
        for (const rt of store.refreshTokens) {
          if (rt.familyId === rec.familyId && rt.revokedAt === null) rt.revokedAt = ts;
        }
        for (const at of store.accessTokens) {
          if (at.familyId === rec.familyId && at.revokedAt === null) at.revokedAt = ts;
        }
        writeStoreLocked(store);
        return {
          ok: false,
          reason: 'refresh_token_reuse_detected',
          familyId: rec.familyId,
          mapleClientId: rec.mapleClientId,
          oauthClientId: rec.oauthClientId
        };
      }

      if (ts >= rec.expiresAt || rec.oauthClientId !== oauthClientId || rec.resource !== expectedResource ||
          !(store.bindings || []).some(b => b.oauthClientId === rec.oauthClientId && b.mapleClientId === rec.mapleClientId && b.mapleClientGeneration === rec.mapleClientGeneration)) {
        return { ok: false, reason: 'invalid_refresh_token' };
      }

      // Check live Maple client activity & generation before issuing rotated tokens.
      if (typeof getActiveMapleClient === 'function') {
        const live = getActiveMapleClient(rec.mapleClientId);
        if (!live?.ok || live.generation !== rec.mapleClientGeneration) {
          for (const rt of store.refreshTokens) {
            if (rt.familyId === rec.familyId && rt.revokedAt === null) rt.revokedAt = ts;
          }
          for (const at of store.accessTokens) {
            if (at.familyId === rec.familyId && at.revokedAt === null) at.revokedAt = ts;
          }
          writeStoreLocked(store);
          return {
            ok: false,
            reason: 'maple_client_revoked_or_generation_mismatch',
            familyId: rec.familyId,
            mapleClientId: rec.mapleClientId
          };
        }
      }

      // Mark old refresh token as used (retain record until expiry for replay detection).
      rec.usedAt = ts;

      const rawAccessToken = `mat_${crypto.randomBytes(24).toString('hex')}`;
      const rawNextRefresh = `mrt_${crypto.randomBytes(24).toString('hex')}`;
      store.accessTokens.push({
        tokenHash: sha256Hex(rawAccessToken),
        oauthClientId: rec.oauthClientId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration,
        resource: rec.resource,
        scope: rec.scope,
        familyId: rec.familyId,
        createdAt: ts,
        expiresAt: ts + accessTtlMs,
        revokedAt: null
      });
      store.refreshTokens.push({
        tokenHash: sha256Hex(rawNextRefresh),
        oauthClientId: rec.oauthClientId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration,
        resource: rec.resource,
        scope: rec.scope,
        familyId: rec.familyId,
        createdAt: ts,
        expiresAt: ts + refreshTtlMs,
        usedAt: null,
        revokedAt: null
      });
      writeStoreLocked(store);

      return {
        ok: true,
        accessToken: rawAccessToken,
        refreshToken: rawNextRefresh,
        expiresIn: Math.floor(accessTtlMs / 1000),
        scope: rec.scope,
        familyId: rec.familyId,
        mapleClientId: rec.mapleClientId,
        mapleClientGeneration: rec.mapleClientGeneration
      };
    });
  }

  function validateAccessToken({ rawAccessToken, expectedResource }) {
    if (typeof rawAccessToken !== 'string' || !rawAccessToken) {
      return { ok: false, reason: 'missing_access_token' };
    }
    const res = readStoreAuthoritative();
    if (!res.ok) return { ok: false, reason: res.reason };
    const ts = now();
    const hash = sha256Hex(rawAccessToken);
    const rec = res.store.accessTokens.find(t => timingSafeHexEqual(t.tokenHash, hash));
    if (!rec) return { ok: false, reason: 'invalid_access_token' };
    if (rec.revokedAt !== null) return { ok: false, reason: 'access_token_revoked' };
    if (ts >= rec.expiresAt) return { ok: false, reason: 'access_token_expired' };
    if (rec.resource !== expectedResource) return { ok: false, reason: 'invalid_token_resource' };
    if (!(res.store.bindings || []).some(b => b.oauthClientId === rec.oauthClientId && b.mapleClientId === rec.mapleClientId && b.mapleClientGeneration === rec.mapleClientGeneration)) return { ok: false, reason: 'oauth_maple_binding_changed' };
    const client = res.store.clients.find(c => c.clientId === rec.oauthClientId && c.revokedAt === null && ts < c.expiresAt);
    if (!client) return { ok: false, reason: 'oauth_client_revoked' };
    return {
      ok: true,
      oauthClientId: rec.oauthClientId,
      mapleClientId: rec.mapleClientId,
      mapleClientGeneration: rec.mapleClientGeneration,
      familyId: rec.familyId,
      scope: rec.scope,
      resource: rec.resource
    };
  }

  function revokeAccessToken(rawAccessToken) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      const hash = sha256Hex(rawAccessToken || '');
      const rec = res.store.accessTokens.find(t => timingSafeHexEqual(t.tokenHash, hash));
      if (!rec) return { ok: false, reason: 'token_not_found' };
      rec.revokedAt = ts;
      writeStoreLocked(res.store);
      return { ok: true, familyId: rec.familyId, oauthClientId: rec.oauthClientId, mapleClientId: rec.mapleClientId };
    });
  }

  function revokeTokenFamily(familyId) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      let count = 0;
      for (const t of res.store.accessTokens) {
        if (t.familyId === familyId && t.revokedAt === null) { t.revokedAt = ts; count += 1; }
      }
      for (const t of res.store.refreshTokens) {
        if (t.familyId === familyId && t.revokedAt === null) { t.revokedAt = ts; count += 1; }
      }
      writeStoreLocked(res.store);
      return { ok: true, familyId, revokedCount: count };
    });
  }

  function revokeOAuthClient(oauthClientId) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      let clientRevoked = false;
      for (const c of res.store.clients) {
        if (c.clientId === oauthClientId && c.revokedAt === null) { c.revokedAt = ts; clientRevoked = true; }
      }
      for (const t of res.store.accessTokens) {
        if (t.oauthClientId === oauthClientId && t.revokedAt === null) t.revokedAt = ts;
      }
      for (const t of res.store.refreshTokens) {
        if (t.oauthClientId === oauthClientId && t.revokedAt === null) t.revokedAt = ts;
      }
      res.store.authCodes = res.store.authCodes.filter(c => c.oauthClientId !== oauthClientId);
      res.store.bindings = (res.store.bindings || []).filter(b => b.oauthClientId !== oauthClientId);
      writeStoreLocked(res.store);
      return { ok: true, oauthClientId, clientRevoked };
    });
  }

  function revokeByMapleClient(mapleClientId, { releaseBinding = false } = {}) {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      let revokedCount = 0;
      for (const t of res.store.accessTokens) {
        if (t.mapleClientId === mapleClientId && t.revokedAt === null) { t.revokedAt = ts; revokedCount += 1; }
      }
      for (const t of res.store.refreshTokens) {
        if (t.mapleClientId === mapleClientId && t.revokedAt === null) { t.revokedAt = ts; revokedCount += 1; }
      }
      res.store.authCodes = res.store.authCodes.filter(c => c.mapleClientId !== mapleClientId);
      if (releaseBinding) {
        res.store.bindings = (res.store.bindings || []).filter(binding => binding.mapleClientId !== mapleClientId);
      }
      writeStoreLocked(res.store);
      return { ok: true, mapleClientId, revokedCount };
    });
  }

  function revokeAll() {
    return withStoreLock(() => {
      const res = readStoreAuthoritative();
      if (!res.ok) return { ok: false, reason: res.reason };
      const ts = now();
      for (const t of res.store.accessTokens) if (t.revokedAt === null) t.revokedAt = ts;
      for (const t of res.store.refreshTokens) if (t.revokedAt === null) t.revokedAt = ts;
      res.store.authCodes = [];
      writeStoreLocked(res.store);
      return { ok: true };
    });
  }

  function getStats() {
    const res = readStoreAuthoritative();
    if (!res.ok) return { ok: false, reason: res.reason };
    const ts = now();
    return {
      ok: true,
      activeClients: res.store.clients.filter(c => c.revokedAt === null && ts < c.expiresAt).length,
      activeAccessTokens: res.store.accessTokens.filter(t => t.revokedAt === null && ts < t.expiresAt).length,
      activeRefreshTokens: res.store.refreshTokens.filter(t => t.revokedAt === null && t.usedAt === null && ts < t.expiresAt).length
    };
  }

  return Object.freeze({
    storePath,
    lockPath,
    registerClient,
    getClient,
    getClientBinding,
    listClientBindings,
    bindClient,
    verifyClientCredentials,
    issueAuthorizationCode,
    exchangeAuthorizationCode,
    rotateRefreshToken,
    validateAccessToken,
    revokeAccessToken,
    revokeTokenFamily,
    revokeOAuthClient,
    revokeByMapleClient,
    revokeAll,
    getStats
  });
}

module.exports = {
  SCHEMA,
  MAX_STORE_BYTES,
  DEFAULT_MAX_REGISTRATIONS,
  DEFAULT_ACCESS_TTL_MS,
  DEFAULT_REFRESH_TTL_MS,
  defaultOAuthStorePath,
  createOAuthStore
};
