'use strict';

// Test-only adapter for gateway suites that exercise routing without duplicating
// the protected credential-file resolver's dedicated tests.
function createTestCredentialResolver({ tokenStore, clientId, token }) {
  const resolve = (requestedClientId, generation) => {
    if (requestedClientId !== clientId) return { ok: false, reason: 'test_identity_mismatch' };
    const active = tokenStore.getActiveClient(clientId);
    if (!active.ok || active.generation !== generation) return { ok: false, reason: 'test_identity_inactive' };
    const authenticated = tokenStore.authenticateClient('Bearer ' + token);
    if (!authenticated.ok || authenticated.clientId !== clientId || authenticated.generation !== generation) {
      return { ok: false, reason: 'test_credential_mismatch' };
    }
    return { ok: true, clientId, generation, token };
  };
  resolve.listAvailable = () => {
    const active = tokenStore.getActiveClient(clientId);
    return active.ok && resolve(clientId, active.generation).ok
      ? [{ clientId, name: active.name, generation: active.generation }]
      : [];
  };
  return resolve;
}

module.exports = { createTestCredentialResolver };
