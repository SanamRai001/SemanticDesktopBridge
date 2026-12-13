'use strict';
// RFC 9728 Protected Resource Metadata & RFC 8414 Authorization Server Metadata
// for Maple's local OAuth 2.1 front-door gateway.
const { validatePublicUrl } = require('./oauth-validation.cjs');

const DEFAULT_SCOPE = 'maple:mcp';

function buildProtectedResourceMetadata(publicUrl, { scopes = [DEFAULT_SCOPE] } = {}) {
  const { issuer, resource } = validatePublicUrl(publicUrl);
  return Object.freeze({
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [...scopes]
  });
}

function buildAuthorizationServerMetadata(publicUrl, { scopes = [DEFAULT_SCOPE] } = {}) {
  const { issuer } = validatePublicUrl(publicUrl);
  return Object.freeze({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
    scopes_supported: [...scopes]
  });
}

function buildWwwAuthenticateHeader(publicUrl, { error = null, errorDescription = null } = {}) {
  const { issuer } = validatePublicUrl(publicUrl);
  const parts = [`resource_metadata="${issuer}/.well-known/oauth-protected-resource"`];
  if (typeof error === 'string' && /^[a-z_]+$/.test(error)) {
    parts.push(`error="${error}"`);
  }
  if (typeof errorDescription === 'string' && errorDescription && !/["\r\n]/.test(errorDescription)) {
    parts.push(`error_description="${errorDescription.slice(0, 120)}"`);
  }
  return `Bearer ${parts.join(', ')}`;
}

module.exports = {
  DEFAULT_SCOPE,
  buildProtectedResourceMetadata,
  buildAuthorizationServerMetadata,
  buildWwwAuthenticateHeader
};
