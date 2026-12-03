'use strict';
// Per-client Bearer token provisioning, Windows NTFS ACL hardening, atomic storage,
// constant-time authentication, and revocation for the Maple Local Hub.
// Never persists plaintext tokens in the client registry; never logs tokens.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LOCK_RANK, admissionLockPathForDir, withFileLock } = require('./file-lock.cjs');
const volumePolicy = require('./volume-policy.cjs');

const SCHEMA = 'maple.hub-clients/1';
const CLIENT_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]{20,200})$/;
const TOKEN_PREFIX = 'maple_hub_';
const MAX_STORE_BYTES = 512 * 1024;
const ALLOWED_SYSTEM_PRINCIPALS = new Set([
  'nt authority\\system',
  'builtin\\administrators'
]);

let cachedUserIdentity = null;

function system32Tool(exe) {
  return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);
}

function getCurrentUserIdentity() {
  if (cachedUserIdentity) return cachedUserIdentity;
  if (process.platform !== 'win32') return null;
  const res = spawnSync(system32Tool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 5000,
    maxBuffer: 4096
  });
  if (res.status !== 0 || typeof res.stdout !== 'string') {
    throw new Error('windows_user_sid_unavailable');
  }
  const match = res.stdout.trim().match(/^"([^"]+)","(S-1-[0-9-]+)"/);
  if (!match) {
    throw new Error('windows_user_sid_parse_failed');
  }
  cachedUserIdentity = Object.freeze({ account: match[1].toLowerCase(), sid: match[2] });
  return cachedUserIdentity;
}

function getCurrentUserSid() {
  return getCurrentUserIdentity()?.sid ?? null;
}

function applyOwnerOnlyAcl(targetPath, { isDirectory = false } = {}) {
  const st = fs.lstatSync(targetPath);
  if (st.isSymbolicLink()) {
    throw new Error('symlink_token_path_rejected');
  }
  if (process.platform === 'win32') {
    const sid = getCurrentUserSid();
    const grant = isDirectory ? `*${sid}:(OI)(CI)(F)` : `*${sid}:(F)`;
    const res = spawnSync(system32Tool('icacls.exe'), [targetPath, '/inheritance:r', '/grant:r', grant], {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 5000,
      maxBuffer: 16384
    });
    if (res.status !== 0) {
      throw new Error(`windows_acl_enforcement_failed:${res.status}`);
    }
    return { platform: 'win32', ownerSid: sid };
  }
  fs.chmodSync(targetPath, isDirectory ? 0o700 : 0o600);
  return { platform: process.platform, mode: isDirectory ? 0o700 : 0o600 };
}

function verifyOwnerOnlyAcl(targetPath) {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink_token_path_rejected' };
    if (process.platform !== 'win32') {
      const mode = st.mode & 0o777;
      return (mode & 0o077) === 0 ? { ok: true, mode } : { ok: false, reason: 'overly_permissive_mode' };
    }
    const identity = getCurrentUserIdentity();
    const res = spawnSync(system32Tool('icacls.exe'), [targetPath], {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 5000,
      maxBuffer: 16384
    });
    if (res.status !== 0 || typeof res.stdout !== 'string') {
      return { ok: false, reason: 'icacls_read_failed' };
    }
    // L2: Explicit principal allowlist verification (owner + deliberately supported system principals only).
    const allowedOwners = new Set([identity.account, identity.sid.toLowerCase(), `*${identity.sid.toLowerCase()}`]);
    const lines = res.stdout.split(/\r?\n/);
    const principals = [];
    for (let i = 0; i < lines.length; i += 1) {
      let line = lines[i];
      if (!line || !line.trim() || /Successfully processed/i.test(line)) continue;
      if (i === 0) {
        const idx = line.toLowerCase().indexOf(targetPath.toLowerCase());
        if (idx >= 0) line = line.slice(idx + targetPath.length);
      }
      const m = line.trim().match(/^([^:]+):(?:\([^)]*\))+/);
      if (!m) continue;
      principals.push(m[1].trim().toLowerCase());
    }
    if (principals.length === 0) {
      return { ok: false, reason: 'icacls_no_aces_parsed' };
    }
    let ownerFound = false;
    for (const p of principals) {
      if (allowedOwners.has(p)) {
        ownerFound = true;
        continue;
      }
      if (!ALLOWED_SYSTEM_PRINCIPALS.has(p)) {
        return { ok: false, reason: `unexpected_acl_principal:${p}` };
      }
    }
    if (!ownerFound) {
      return { ok: false, reason: 'owner_acl_missing' };
    }
    return { ok: true, ownerSid: identity.sid, principals };
  } catch (err) {
    return { ok: false, reason: err?.message || 'acl_verify_failed' };
  }
}

function defaultTokenStorePath(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'hub-clients.json');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

function renameWithWindowsRetry(src, dest, maxAttempts = 5) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      lastErr = err;
      if (process.platform === 'win32' && (err?.code === 'EPERM' || err?.code === 'EBUSY') && attempt < maxAttempts) {
        sleepSync(20 * attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function writeAtomicProtectedFile(filePath, content, { injectRename = null } = {}) {
  const dir = path.dirname(filePath);
  const dirExisted = fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!dirExisted) {
    applyOwnerOnlyAcl(dir, { isDirectory: true });
  }
  if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
    throw new Error('symlink_token_path_rejected');
  }
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    applyOwnerOnlyAcl(tmp, { isDirectory: false });
    if (typeof injectRename === 'function') {
      injectRename(tmp, filePath);
    } else {
      renameWithWindowsRetry(tmp, filePath);
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function writeProtectedTokenFile(filePath, token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) {
    throw new Error('invalid_token_format');
  }
  writeAtomicProtectedFile(filePath, token + '\n');
}

function validateTokenOutputPath(destPath) {
  if (typeof destPath !== 'string' || !destPath.trim()) {
    throw new Error('invalid_token_output_path');
  }
  const trimmed = destPath.trim();
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error('network_or_unc_token_path_blocked');
  }
  const resolved = path.resolve(trimmed);
  const dir = path.dirname(resolved);
  // LOW-1: Use lstatSync so only genuine ENOENT is accepted; reject broken symlinks and existing entries before token rotation.
  try {
    const existingSt = fs.lstatSync(resolved);
    if (existingSt.isSymbolicLink()) {
      throw new Error('symlink_token_path_rejected');
    }
    throw new Error('token_output_file_exists');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (fs.existsSync(dir)) {
    const dst = fs.lstatSync(dir);
    if (!dst.isDirectory() || dst.isSymbolicLink()) {
      throw new Error('symlink_or_invalid_token_dir_rejected');
    }
    if (!volumePolicy.verifyNoSymlinkAncestors(dir)) {
      throw new Error('symlink_ancestor_token_path_rejected');
    }
  }
  return resolved;
}

// Race-resistant atomic token-file delivery (no overwrite):
// 1. Validate path (no UNC, no symlinks/junctions, destination does not exist).
// 2. Write sibling tmp with openSync('wx', 0o600), apply & verify owner-only NTFS ACL.
// 3. Atomically linkSync(tmp, dest) (fails EEXIST if created concurrently), unlink tmp,
//    and verify owner-only NTFS ACL on dest. Never leaks raw token in error messages.
function writeNoOverwriteProtectedTokenFile(destPath, token, { injectLinkSync = null, injectVerifyAcl = null } = {}) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) {
    throw new Error('invalid_token_format');
  }
  const resolved = validateTokenOutputPath(destPath);
  const dir = path.dirname(resolved);
  const dirExisted = fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!dirExisted) {
    applyOwnerOnlyAcl(dir, { isDirectory: true });
  }
  if (!volumePolicy.verifyNoSymlinkAncestors(dir)) {
    throw new Error('symlink_ancestor_token_path_rejected');
  }
  const verifyFn = typeof injectVerifyAcl === 'function' ? injectVerifyAcl : verifyOwnerOnlyAcl;
  const linkFn = typeof injectLinkSync === 'function' ? injectLinkSync : fs.linkSync;
  const tmp = `${resolved}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    const buf = Buffer.from(token + '\n', 'utf8');
    const written = fs.writeSync(fd, buf, 0, buf.length);
    fs.closeSync(fd);
    fd = null;
    if (written !== buf.length) {
      throw new Error('token_file_partial_write');
    }
    applyOwnerOnlyAcl(tmp, { isDirectory: false });
    const tmpAcl = verifyFn(tmp);
    if (!tmpAcl?.ok) {
      throw new Error(`token_file_acl_verification_failed:${tmpAcl?.reason || 'unknown'}`);
    }
    try {
      linkFn(tmp, resolved);
    } catch (err) {
      if (err?.code === 'EEXIST') throw new Error('token_output_file_exists');
      throw new Error(`token_file_finalize_failed:${err?.code || 'link_error'}`);
    }
    try { fs.unlinkSync(tmp); } catch {}
    const destAcl = verifyFn(resolved);
    if (!destAcl?.ok) {
      try { fs.unlinkSync(resolved); } catch {}
      throw new Error(`token_dest_acl_verification_failed:${destAcl?.reason || 'unknown'}`);
    }
    return { path: resolved, aclVerified: true };
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function createHubTokenStore({ storePath = defaultTokenStorePath(), coordinationDir = null, injectRename = null } = {}) {
  const effectiveCoordDir = coordinationDir || path.dirname(storePath);
  const admissionLockPath = admissionLockPathForDir(effectiveCoordDir);

  function withAdmissionLock(fn) {
    return withFileLock({
      lockPath: admissionLockPath,
      recoverLockPath: `${admissionLockPath}.recover.lock`,
      rank: LOCK_RANK.ADMISSION,
      lockTimeoutMs: 2000,
      staleLockMs: 10000,
      timeoutError: 'admission_lock_timeout'
    }, fn);
  }
  // Authoritative non-symlink disk read (never relies solely on mtimeMs/size).
  function loadFromDisk() {
    if (!fs.existsSync(storePath)) {
      return [];
    }
    const st = fs.lstatSync(storePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_STORE_BYTES) {
      throw new Error('invalid_token_store_file');
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (parsed?.schema !== SCHEMA || !Array.isArray(parsed.clients)) {
      throw new Error('malformed_token_store');
    }
    return parsed.clients
      .filter(c => c && typeof c.clientId === 'string' && CLIENT_ID_RE.test(c.clientId) && typeof c.tokenHash === 'string' && /^[a-f0-9]{64}$/.test(c.tokenHash))
      .map(c => ({
        clientId: c.clientId,
        name: typeof c.name === 'string' && c.name.trim() ? c.name.trim().slice(0, 80) : c.clientId,
        tokenHash: c.tokenHash,
        // Backward-compatible default: legacy records without generation load as generation 1.
        generation: Number.isInteger(c.generation) && c.generation >= 1 ? c.generation : 1,
        createdAt: typeof c.createdAt === 'string' ? c.createdAt : null,
        revokedAt: typeof c.revokedAt === 'string' ? c.revokedAt : null
      }));
  }

  function saveToDisk(clients) {
    const payload = JSON.stringify({
      schema: SCHEMA,
      updatedAt: new Date().toISOString(),
      clients
    }, null, 2) + '\n';
    writeAtomicProtectedFile(storePath, payload, { injectRename });
  }

  function provisionClient({ clientId, name = null, replace = false } = {}) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
      throw new Error('invalid_client_id');
    }
    const displayName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : clientId;
    // HIGH-2: Serialize provisioning under shared authz-admission.lock so stale snapshots
    // cannot overwrite concurrent revocations; always increment generation on replace.
    return withAdmissionLock(() => {
      const clients = [...loadFromDisk()];
      const existingIdx = clients.findIndex(c => c.clientId === clientId);
      if (existingIdx !== -1 && !replace) {
        throw new Error('client_already_exists');
      }
      const existing = existingIdx !== -1 ? clients[existingIdx] : null;
      const nextGeneration = existing ? existing.generation + 1 : 1;
      const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('hex');
      const record = {
        clientId,
        name: displayName,
        tokenHash: hashToken(token),
        generation: nextGeneration,
        createdAt: new Date().toISOString(),
        revokedAt: null
      };
      if (existingIdx !== -1) {
        clients[existingIdx] = record;
      } else {
        clients.push(record);
      }
      saveToDisk(clients);
      return {
        clientId: record.clientId,
        name: record.name,
        generation: record.generation,
        createdAt: record.createdAt,
        token
      };
    });
  }

  function revokeClient(clientId) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
      throw new Error('invalid_client_id');
    }
    return withAdmissionLock(() => {
      const clients = [...loadFromDisk()];
      const idx = clients.findIndex(c => c.clientId === clientId);
      if (idx === -1) {
        return { status: 'NOT_FOUND', clientId };
      }
      const nextGeneration = clients[idx].generation + 1;
      clients[idx] = {
        ...clients[idx],
        generation: nextGeneration,
        revokedAt: new Date().toISOString()
      };
      saveToDisk(clients);
      return { status: 'REVOKED', clientId, generation: nextGeneration, revokedAt: clients[idx].revokedAt };
    });
  }

  function reactivateClient(clientId) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
      throw new Error('invalid_client_id');
    }
    return withAdmissionLock(() => {
      const clients = [...loadFromDisk()];
      const idx = clients.findIndex(c => c.clientId === clientId);
      if (idx === -1) {
        return { status: 'NOT_FOUND', clientId };
      }
      const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('hex');
      const nextGeneration = clients[idx].generation + 1;
      const createdAt = new Date().toISOString();
      clients[idx] = {
        ...clients[idx],
        tokenHash: hashToken(token),
        generation: nextGeneration,
        createdAt,
        revokedAt: null
      };
      saveToDisk(clients);
      return {
        status: 'REACTIVATED',
        clientId: clients[idx].clientId,
        name: clients[idx].name,
        generation: nextGeneration,
        createdAt,
        token
      };
    });
  }

  function listClients() {
    return loadFromDisk().map(c => ({
      clientId: c.clientId,
      name: c.name,
      generation: c.generation,
      createdAt: c.createdAt,
      revokedAt: c.revokedAt,
      active: c.revokedAt === null
    }));
  }

  function authenticateClient(authHeader) {
    if (typeof authHeader !== 'string') {
      return { ok: false, reason: 'missing_authorization' };
    }
    const match = authHeader.match(BEARER_RE);
    if (!match) {
      return { ok: false, reason: 'invalid_authorization_format' };
    }
    let clients;
    try {
      clients = loadFromDisk();
    } catch {
      return { ok: false, reason: 'token_store_unavailable' };
    }
    const candidateBuf = Buffer.from(hashToken(match[1]), 'hex');
    let matched = null;
    for (const c of clients) {
      if (c.revokedAt !== null) continue;
      const storedBuf = Buffer.from(c.tokenHash, 'hex');
      if (storedBuf.length === candidateBuf.length && crypto.timingSafeEqual(storedBuf, candidateBuf)) {
        matched = c;
      }
    }
    if (!matched) {
      return { ok: false, reason: 'invalid_or_revoked_token' };
    }
    return { ok: true, clientId: matched.clientId, name: matched.name, generation: matched.generation };
  }

  function authenticateHeader(authHeader) {
    const res = authenticateClient(authHeader);
    if (!res.ok) return res;
    return { ok: true, clientId: res.clientId, name: res.name };
  }

  function getActiveClient(clientId) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) {
      return { ok: false, reason: 'invalid_client_id' };
    }
    let clients;
    try {
      clients = loadFromDisk();
    } catch {
      return { ok: false, reason: 'token_store_unavailable' };
    }
    const found = clients.find(c => c.clientId === clientId && c.revokedAt === null);
    if (!found) {
      return { ok: false, reason: 'client_not_active' };
    }
    return { ok: true, clientId: found.clientId, name: found.name, generation: found.generation };
  }

  function isClientActive(clientId) {
    return getActiveClient(clientId).ok;
  }

  return Object.freeze({
    storePath,
    provisionClient,
    revokeClient,
    reactivateClient,
    listClients,
    getActiveClient,
    isClientActive,
    authenticateClient,
    authenticateHeader
  });
}

module.exports = {
  SCHEMA,
  CLIENT_ID_RE,
  TOKEN_PREFIX,
  defaultTokenStorePath,
  getCurrentUserSid,
  applyOwnerOnlyAcl,
  verifyOwnerOnlyAcl,
  writeAtomicProtectedFile,
  renameWithWindowsRetry,
  writeProtectedTokenFile,
  validateTokenOutputPath,
  writeNoOverwriteProtectedTokenFile,
  createHubTokenStore
};
