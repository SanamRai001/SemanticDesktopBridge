'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createHubTokenStore,
  writeNoOverwriteProtectedTokenFile,
  verifyOwnerOnlyAcl
} = require('../src/hub-tokens.cjs');
const { createOAuthMapleCredentialResolver } = require('../src/oauth-maple-credentials.cjs');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'maple-oauth-credential-resolver-'));
}

test('remote OAuth credential resolver isolates identities, validates protected files, and follows token generations', () => {
  const root = makeTempDir();
  const coordinationDir = path.join(root, 'coord');
  const tokenDirectory = path.join(coordinationDir, 'oauth-client-tokens');
  const tokenStore = createHubTokenStore({
    storePath: path.join(coordinationDir, 'hub-clients.json'),
    coordinationDir
  });

  try {
    const claude = tokenStore.provisionClient({ clientId: 'claude-web', name: 'Claude Web' });
    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });

    writeNoOverwriteProtectedTokenFile(path.join(tokenDirectory, 'claude-web.g1.token'), claude.token);
    writeNoOverwriteProtectedTokenFile(path.join(tokenDirectory, 'gemini-web.g1.token'), gemini.token);

    const resolver = createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory });
    assert.equal(verifyOwnerOnlyAcl(tokenDirectory).ok, true);
    assert.equal(resolver.listAvailable().length, 2);

    const claudeCredential = resolver.resolve('claude-web', 1);
    const geminiCredential = resolver.resolve('gemini-web', 1);
    assert.equal(claudeCredential.ok, true);
    assert.equal(geminiCredential.ok, true);
    assert.notEqual(claudeCredential.token, geminiCredential.token);
    assert.equal(tokenStore.authenticateClient('Bearer ' + claudeCredential.token).clientId, 'claude-web');
    assert.equal(tokenStore.authenticateClient('Bearer ' + geminiCredential.token).clientId, 'gemini-web');

    // A token copied under another identity's filename must never authenticate as that identity.
    const wrongIdentityDir = path.join(root, 'wrong-identity');
    fs.mkdirSync(wrongIdentityDir, { recursive: true });
    writeNoOverwriteProtectedTokenFile(path.join(wrongIdentityDir, 'claude-web.g1.token'), gemini.token);
    const wrongResolver = createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory: wrongIdentityDir });
    assert.equal(wrongResolver.resolve('claude-web', 1).ok, false);

    // Rotation uses a new generation-specific file; old credentials are not silently reused.
    const rotated = tokenStore.reactivateClient('claude-web');
    assert.equal(rotated.generation, 2);
    writeNoOverwriteProtectedTokenFile(path.join(tokenDirectory, 'claude-web.g2.token'), rotated.token);
    const nextCredential = resolver.resolve('claude-web', 2);
    assert.equal(nextCredential.ok, true);
    assert.notEqual(nextCredential.token, claudeCredential.token);
    assert.equal(resolver.resolve('claude-web', 1).ok, false);
    assert.deepEqual(
      resolver.listAvailable().map(item => [item.clientId, item.generation]).sort(),
      [['claude-web', 2], ['gemini-web', 1]]
    );

    tokenStore.revokeClient('gemini-web');
    assert.equal(resolver.resolve('gemini-web', 1).ok, false);
    assert.equal(resolver.listAvailable().some(item => item.clientId === 'gemini-web'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
