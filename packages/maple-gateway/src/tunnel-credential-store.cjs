'use strict';
// Secure persistence for the optional remote tunnel credential (CONTROL_PLANE_API_KEY).
//
// Design:
// - Windows DPAPI (CurrentUser) protects the opaque credential bytes. The blob is bound to the
//   current Windows user; another user cannot unprotect it even with the file.
// - The file is written atomically with an owner-only NTFS ACL (hub-tokens.cjs helpers).
// - No plaintext, no password-derived key, no masked fragments on disk.
// - Reads fail closed on missing/oversized/symlinked/corrupted/permissive files. Corrupt data is
//   never silently deleted or regenerated.
// - This store does NOT provision, rotate or reactivate tunnel credentials. It only round-trips
//   a value the owner supplied explicitly.
//
// This is intentionally separate from provider-credential-store.cjs: that store binds AES-GCM
// ciphertext to providerId/credentialId/keyVersion, which do not exist for a single tunnel key.
const fs = require('node:fs');
const path = require('node:path');

const { createWindowsDpapiProvider } = require('./provider-credential-store.cjs');
const { verifyOwnerOnlyAcl, writeAtomicProtectedFile } = require('./hub-tokens.cjs');

const SCHEMA = 'maple.control-plane-tunnel/1';
const ALG = 'windows-dpapi-current-user';
const LABEL = 'maple.control-plane.tunnel.v1';
const MAX_FILE_BYTES = 16 * 1024;
const MAX_SECRET_BYTES = 4096;

function defaultTunnelCredentialPath(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(require('node:os').homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'control-plane-tunnel.dpapi');
}

function validateSecret(secret) {
  if (typeof secret !== 'string') {
    throw new Error('invalid_tunnel_secret');
  }
  const trimmed = secret.trim();
  if (!trimmed) throw new Error('invalid_tunnel_secret');
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_SECRET_BYTES) throw new Error('tunnel_secret_too_long');
  // Credentials are single-line tokens. Reject control characters rather than "fixing" them.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('invalid_tunnel_secret_characters');
  return trimmed;
}

function readEnvelope(filePath, { verifyAcl = verifyOwnerOnlyAcl } = {}) {
  try {
    if (!fs.existsSync(filePath)) return { ok: false, reason: 'not_configured' };
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_rejected' };
    if (!st.isFile()) return { ok: false, reason: 'invalid_type' };
    if (st.size <= 0) return { ok: false, reason: 'corrupted_empty' };
    if (st.size > MAX_FILE_BYTES) return { ok: false, reason: 'corrupted_oversized' };

    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return { ok: false, reason: 'corrupted_json' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'corrupted_structure' };
    }
    if (parsed.schema !== SCHEMA || parsed.alg !== ALG || parsed.label !== LABEL) {
      return { ok: false, reason: 'unsupported_schema' };
    }
    if (typeof parsed.protected !== 'string' || parsed.protected.length === 0) {
      return { ok: false, reason: 'corrupted_structure' };
    }
    if (!Number.isFinite(parsed.updatedAt)) {
      return { ok: false, reason: 'corrupted_structure' };
    }

    const acl = verifyAcl(filePath);
    if (!acl || acl.ok !== true) {
      return { ok: false, reason: `acl_${acl?.reason || 'unverified'}` };
    }
    return { ok: true, envelope: parsed };
  } catch (err) {
    return { ok: false, reason: `read_failed_${err?.code || 'unknown'}` };
  }
}

function createTunnelCredentialStore({
  storePath = null,
  protector = null,
  verifyAcl = verifyOwnerOnlyAcl,
  env = process.env
} = {}) {
  const resolvedPath = path.resolve(storePath || defaultTunnelCredentialPath(env));
  const activeProtector = protector || createWindowsDpapiProvider();

  function status() {
    const res = readEnvelope(resolvedPath, { verifyAcl });
    if (!res.ok) {
      return {
        ok: false,
        configured: false,
        path: resolvedPath,
        updatedAt: null,
        reason: res.reason
      };
    }
    return {
      ok: true,
      configured: true,
      path: resolvedPath,
      updatedAt: res.envelope.updatedAt,
      schema: res.envelope.schema
    };
  }

  function read() {
    const res = readEnvelope(resolvedPath, { verifyAcl });
    if (!res.ok) return { ok: false, reason: res.reason };
    let plain;
    try {
      const protectedBuf = Buffer.from(res.envelope.protected, 'base64');
      if (protectedBuf.length === 0) return { ok: false, reason: 'corrupted_protected_blob' };
      plain = activeProtector.unprotect(protectedBuf);
    } catch (err) {
      return { ok: false, reason: `unprotect_failed:${err?.message || 'unknown'}` };
    }
    try {
      if (!Buffer.isBuffer(plain) || plain.length === 0 || plain.length > MAX_SECRET_BYTES) {
        return { ok: false, reason: 'corrupted_plaintext_length' };
      }
      const secret = validateSecret(plain.toString('utf8'));
      return { ok: true, secret, updatedAt: res.envelope.updatedAt };
    } catch (err) {
      return { ok: false, reason: `corrupted_plaintext:${err?.message || 'unknown'}` };
    } finally {
      if (Buffer.isBuffer(plain)) plain.fill(0);
    }
  }

  function set(secret) {
    const normalized = validateSecret(secret);
    const protectedBuf = activeProtector.protect(Buffer.from(normalized, 'utf8'));
    if (!Buffer.isBuffer(protectedBuf) || protectedBuf.length === 0) {
      throw new Error('dpapi_protect_failed');
    }
    const updatedAt = Date.now();
    const envelope = {
      schema: SCHEMA,
      alg: ALG,
      label: LABEL,
      protected: protectedBuf.toString('base64'),
      byteLength: Buffer.byteLength(normalized, 'utf8'),
      updatedAt
    };
    writeAtomicProtectedFile(resolvedPath, `${JSON.stringify(envelope, null, 2)}\n`);
    return { ok: true, path: resolvedPath, updatedAt };
  }

  function clear() {
    try {
      if (!fs.existsSync(resolvedPath)) return { ok: true, cleared: false, reason: 'not_configured', path: resolvedPath };
      fs.unlinkSync(resolvedPath);
      return { ok: true, cleared: true, path: resolvedPath };
    } catch (err) {
      return { ok: false, cleared: false, reason: err?.code || 'unlink_failed', path: resolvedPath };
    }
  }

  return Object.freeze({ path: resolvedPath, status, read, set, clear });
}

module.exports = {
  SCHEMA,
  ALG,
  LABEL,
  MAX_SECRET_BYTES,
  defaultTunnelCredentialPath,
  validateSecret,
  createTunnelCredentialStore
};
