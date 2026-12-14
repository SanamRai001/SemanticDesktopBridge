'use strict';
// Resolves owner-provisioned, per-Maple-client Hub credentials for remote OAuth identities.
// Credential files are named <clientId>.g<generation>.token and are never exposed to clients.
const fs = require('node:fs');
const path = require('node:path');
const { CLIENT_ID_RE, TOKEN_PREFIX, verifyOwnerOnlyAcl } = require('./hub-tokens.cjs');
const volumePolicy = require('./volume-policy.cjs');

function createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory } = {}) {
  if (!tokenStore || typeof tokenStore.authenticateClient !== 'function' ||
      typeof tokenStore.getActiveClient !== 'function' || typeof tokenStore.listClients !== 'function') {
    throw new TypeError('hub_token_store_required');
  }
  if (typeof tokenDirectory !== 'string' || !tokenDirectory.trim()) {
    throw new TypeError('oauth_token_directory_required');
  }
  const directory = path.resolve(tokenDirectory);
  const aclCache = new Map();

  function verifyAclCached(targetPath, stat) {
    const fingerprint = [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const cached = aclCache.get(targetPath);
    if (cached && cached.fingerprint === fingerprint) return cached.result;
    const result = verifyOwnerOnlyAcl(targetPath);
    if (aclCache.size > 256) aclCache.clear();
    aclCache.set(targetPath, { fingerprint, result });
    return result;
  }

  function credentialPath(clientId, generation) {
    if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId) ||
        !Number.isSafeInteger(generation) || generation < 1) return null;
    return path.join(directory, `${clientId}.g${generation}.token`);
  }

  function readCredential(clientId, expectedGeneration) {
    const active = tokenStore.getActiveClient(clientId);
    if (!active.ok || (expectedGeneration !== undefined && active.generation !== expectedGeneration)) {
      return { ok: false, reason: 'maple_client_inactive_or_generation_changed' };
    }
    const filePath = credentialPath(clientId, active.generation);
    if (!filePath) return { ok: false, reason: 'invalid_maple_client_id' };
    try {
      const dirStat = fs.lstatSync(directory);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink() ||
          !volumePolicy.verifyNoSymlinkAncestors(directory) ||
          !verifyAclCached(directory, dirStat).ok) {
        return { ok: false, reason: 'credential_directory_not_protected' };
      }
      const stat = fs.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 20 || stat.size > 4096 ||
          !volumePolicy.verifyNoSymlinkAncestors(filePath) ||
          !verifyAclCached(filePath, stat).ok) {
        return { ok: false, reason: 'credential_file_not_protected' };
      }
      const real = fs.realpathSync.native(filePath);
      const canonical = path.resolve(filePath);
      if (process.platform === 'win32'
        ? real.toLowerCase() !== canonical.toLowerCase()
        : real !== canonical) {
        return { ok: false, reason: 'credential_reparse_point_rejected' };
      }
      const token = fs.readFileSync(filePath, 'utf8').trim();
      if (!token.startsWith(TOKEN_PREFIX) || !/^maple_hub_[A-Za-z0-9_-]{20,200}$/.test(token)) {
        return { ok: false, reason: 'credential_format_invalid' };
      }
      const authenticated = tokenStore.authenticateClient(`Bearer ${token}`);
      if (!authenticated.ok || authenticated.clientId !== clientId ||
          authenticated.generation !== active.generation) {
        return { ok: false, reason: 'credential_identity_mismatch' };
      }
      return { ok: true, clientId, generation: active.generation, token };
    } catch (err) {
      return { ok: false, reason: err?.code === 'ENOENT' ? 'credential_not_provisioned' : 'credential_unavailable' };
    }
  }

  function listAvailable() {
    let clients;
    try { clients = tokenStore.listClients(); } catch { return []; }
    return clients
      .filter(client => client.active)
      .map(client => {
        const resolved = readCredential(client.clientId, client.generation);
        return resolved.ok
          ? Object.freeze({ clientId: client.clientId, name: client.name, generation: client.generation })
          : null;
      })
      .filter(Boolean);
  }

  return Object.freeze({
    tokenDirectory: directory,
    credentialPath,
    resolve: readCredential,
    listAvailable
  });
}

module.exports = { createOAuthMapleCredentialResolver };
