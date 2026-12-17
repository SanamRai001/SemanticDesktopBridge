'use strict';
// Strict OAuth 2.1, PKCE S256, RFC 7591 DCR, and RFC 8707 Resource Indicator validators.
const crypto = require('node:crypto');

const ALLOWED_GOOGLE_REDIRECT_HOSTS = Object.freeze([
  'oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com',
  'oauth-redirect-test.googleusercontent.com'
]);
const CLAUDE_REDIRECT_HOST = 'claude.ai';
const CLAUDE_REDIRECT_PATH = '/api/mcp/auth_callback';
const CHATGPT_REDIRECT_HOST = 'chatgpt.com';
const CHATGPT_REDIRECT_PATH = '/connector_platform_oauth_redirect';
const CHATGPT_REDIRECT_PREFIX = '/connector/oauth/';
const ALLOWED_REMOTE_REDIRECT_HOSTS = Object.freeze([
  ...ALLOWED_GOOGLE_REDIRECT_HOSTS,
  CLAUDE_REDIRECT_HOST,
  CHATGPT_REDIRECT_HOST
]);

const SUPPORTED_TOKEN_AUTH_METHODS = Object.freeze([
  'client_secret_post',
  'client_secret_basic',
  'none'
]);

const MAX_STATE_BYTES = 4096;
const BASE64URL_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function validatePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('invalid_public_url');
  }
  let u;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new Error('invalid_public_url');
  }
  if (u.protocol !== 'https:') {
    throw new Error('public_url_must_be_https');
  }
  if (!u.hostname || u.username || u.password || u.search || u.hash) {
    throw new Error('invalid_public_url');
  }
  if (u.pathname && u.pathname !== '/') {
    throw new Error('public_url_must_not_include_path');
  }
  const issuer = u.origin;
  const resource = `${issuer}/mcp`;
  return Object.freeze({ issuer, resource, hostname: u.hostname.toLowerCase() });
}

function validateRedirectUri(rawUri, allowedHosts = ALLOWED_REMOTE_REDIRECT_HOSTS) {
  if (typeof rawUri !== 'string' || !rawUri.trim() || rawUri.length > 512) {
    return { ok: false, reason: 'invalid_redirect_uri' };
  }
  let u;
  try {
    u = new URL(rawUri);
  } catch {
    return { ok: false, reason: 'invalid_redirect_uri' };
  }
  if (u.protocol !== 'https:') {
    return { ok: false, reason: 'redirect_uri_must_be_https' };
  }
  if (u.username || u.password || u.port !== '' || u.hash !== '') {
    return { ok: false, reason: 'unsafe_redirect_uri' };
  }
  const host = u.hostname.toLowerCase();
  // Exact host allowlist match ONLY (no substring or suffix matching).
  if (!Array.isArray(allowedHosts) || !allowedHosts.includes(host)) {
    return { ok: false, reason: 'redirect_uri_host_not_allowed' };
  }
  if (host === CLAUDE_REDIRECT_HOST && (u.pathname !== CLAUDE_REDIRECT_PATH || u.search || u.hash)) {
    return { ok: false, reason: 'claude_redirect_uri_must_match_exact_callback' };
  }
  if (
    host === CHATGPT_REDIRECT_HOST
    && (u.search || u.hash || (u.pathname !== CHATGPT_REDIRECT_PATH && !u.pathname.startsWith(CHATGPT_REDIRECT_PREFIX)))
  ) {
    return { ok: false, reason: 'chatgpt_redirect_uri_must_match_callback' };
  }
  if (!u.pathname || u.pathname === '/' || u.pathname.includes('..')) {
    return { ok: false, reason: 'invalid_redirect_uri_path' };
  }
  return { ok: true, uri: rawUri, host };
}

function validateDcrPayload(body, { allowedRedirectHosts = ALLOWED_REMOTE_REDIRECT_HOSTS } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'invalid_client_metadata', reason: 'body_must_be_object' };
  }
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (redirectUris.length === 0 || redirectUris.length > 16) {
    return { ok: false, error: 'invalid_redirect_uri', reason: 'redirect_uris_count_invalid' };
  }
  const seen = new Set();
  for (const uri of redirectUris) {
    const check = validateRedirectUri(uri, allowedRedirectHosts);
    if (!check.ok) {
      return { ok: false, error: 'invalid_redirect_uri', reason: check.reason };
    }
    seen.add(uri);
  }

  const responseTypes = body.response_types === undefined ? ['code'] : body.response_types;
  if (!Array.isArray(responseTypes) || responseTypes.length !== 1 || responseTypes[0] !== 'code') {
    return { ok: false, error: 'invalid_client_metadata', reason: 'unsupported_response_types' };
  }

  const grantTypes = body.grant_types === undefined ? ['authorization_code', 'refresh_token'] : body.grant_types;
  if (
    !Array.isArray(grantTypes) ||
    grantTypes.length === 0 ||
    !grantTypes.includes('authorization_code') ||
    !grantTypes.every(g => g === 'authorization_code' || g === 'refresh_token')
  ) {
    return { ok: false, error: 'invalid_client_metadata', reason: 'unsupported_grant_types' };
  }

  const authMethod = body.token_endpoint_auth_method === undefined ? 'client_secret_post' : body.token_endpoint_auth_method;
  if (typeof authMethod !== 'string' || !SUPPORTED_TOKEN_AUTH_METHODS.includes(authMethod)) {
    return { ok: false, error: 'invalid_client_metadata', reason: 'unsupported_token_endpoint_auth_method' };
  }

  const clientName = typeof body.client_name === 'string' && body.client_name.trim()
    ? body.client_name.trim().replace(/[\0\x01-\x1f\x7f]/g, '').slice(0, 80)
    : 'OAuth MCP Client';

  return {
    ok: true,
    metadata: Object.freeze({
      client_name: clientName,
      redirect_uris: [...seen],
      response_types: ['code'],
      grant_types: [...new Set(grantTypes)],
      token_endpoint_auth_method: authMethod
    })
  };
}

function validateResourceIndicator(resource, expectedResource) {
  if (typeof resource !== 'string' || !resource) {
    return { ok: false, reason: 'missing_resource_indicator' };
  }
  if (resource !== expectedResource) {
    return { ok: false, reason: 'invalid_target_resource' };
  }
  return { ok: true, resource };
}

function validateAuthorizeParams(searchParams, { expectedResource, client, allowedRedirectHosts = ALLOWED_REMOTE_REDIRECT_HOSTS } = {}) {
  const responseType = searchParams.get('response_type') || '';
  const clientId = searchParams.get('client_id') || '';
  const redirectUri = searchParams.get('redirect_uri') || '';
  const state = searchParams.get('state') || '';
  const codeChallenge = searchParams.get('code_challenge') || '';
  const codeChallengeMethod = searchParams.get('code_challenge_method') || '';
  const scope = searchParams.get('scope') || 'maple:mcp';
  const resource = searchParams.get('resource') || '';

  if (!client || client.clientId !== clientId) {
    return { ok: false, reason: 'unknown_client_id', safeToRedirect: false };
  }
  const redirCheck = validateRedirectUri(redirectUri, allowedRedirectHosts);
  if (!redirCheck.ok || !Array.isArray(client.redirectUris) || !client.redirectUris.includes(redirectUri)) {
    return { ok: false, reason: 'redirect_uri_mismatch', safeToRedirect: false };
  }
  if (responseType !== 'code') {
    return { ok: false, reason: 'unsupported_response_type', safeToRedirect: true, redirectUri, state };
  }
  if (!state || Buffer.byteLength(state, 'utf8') > MAX_STATE_BYTES || /[\0\r\n]/.test(state)) {
    return { ok: false, reason: 'invalid_state_parameter', safeToRedirect: false };
  }
  if (codeChallengeMethod !== 'S256' || !BASE64URL_RE.test(codeChallenge)) {
    return { ok: false, reason: 'pkce_s256_required', safeToRedirect: true, redirectUri, state };
  }
  const resCheck = validateResourceIndicator(resource, expectedResource);
  if (!resCheck.ok) {
    return { ok: false, reason: resCheck.reason, safeToRedirect: true, redirectUri, state };
  }
  return {
    ok: true,
    params: Object.freeze({
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scope: typeof scope === 'string' && scope.trim() ? scope.trim().slice(0, 120) : 'maple:mcp',
      resource
    })
  };
}

function verifyPkceS256(codeVerifier, expectedChallenge) {
  if (typeof codeVerifier !== 'string' || !PKCE_VERIFIER_RE.test(codeVerifier)) return false;
  if (typeof expectedChallenge !== 'string' || !BASE64URL_RE.test(expectedChallenge)) return false;
  const computed = crypto.createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
  const a = Buffer.from(computed, 'utf8');
  const b = Buffer.from(expectedChallenge, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function extractClientAuth(headers, formParams) {
  const authHeader = typeof headers?.authorization === 'string' ? headers.authorization : '';
  const hasBasic = authHeader.startsWith('Basic ');
  const postClientId = formParams.get('client_id') || '';
  const postClientSecret = formParams.get('client_secret') || '';

  if (hasBasic && postClientSecret) {
    return { ok: false, reason: 'multiple_client_auth_methods' };
  }
  if (hasBasic) {
    let decoded;
    try {
      decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
    } catch {
      return { ok: false, reason: 'invalid_basic_auth_header' };
    }
    const idx = decoded.indexOf(':');
    if (idx <= 0) return { ok: false, reason: 'invalid_basic_auth_header' };
    try {
      const clientId = decodeURIComponent(decoded.slice(0, idx));
      const clientSecret = decodeURIComponent(decoded.slice(idx + 1));
      if (!clientId || !clientSecret) return { ok: false, reason: 'missing_client_credentials' };
      return { ok: true, method: 'client_secret_basic', clientId, clientSecret };
    } catch {
      return { ok: false, reason: 'invalid_basic_auth_encoding' };
    }
  }
  if (postClientId && postClientSecret) {
    return { ok: true, method: 'client_secret_post', clientId: postClientId, clientSecret: postClientSecret };
  }
  if (postClientId && !formParams.has('client_secret') && !authHeader) {
    return { ok: true, method: 'none', clientId: postClientId, clientSecret: '' };
  }
  return { ok: false, reason: 'missing_client_credentials' };
}

module.exports = {
  ALLOWED_GOOGLE_REDIRECT_HOSTS,
  ALLOWED_REMOTE_REDIRECT_HOSTS,
  CLAUDE_REDIRECT_HOST,
  CLAUDE_REDIRECT_PATH,
  CHATGPT_REDIRECT_HOST,
  CHATGPT_REDIRECT_PATH,
  SUPPORTED_TOKEN_AUTH_METHODS,
  MAX_STATE_BYTES,
  validatePublicUrl,
  validateRedirectUri,
  validateDcrPayload,
  validateResourceIndicator,
  validateAuthorizeParams,
  verifyPkceS256,
  extractClientAuth
};
