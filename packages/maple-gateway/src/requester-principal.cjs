'use strict';
// Derivation of an opaque, authenticated requester principal.
//
// The principal is the identity key for reusable workspace grants. It is derived
// exclusively from SERVER-SIDE authenticated state (Maple client id + credential
// generation, and where applicable OAuth client id + token family). It is never
// derived from caller-supplied identity headers, clientInfo, MCP metadata, or
// session ids. The same requester sees the SAME principal across requests while
// its credentials are unchanged; any credential or family rotation yields a
// different principal, which silently invalidates grants (fail closed).
//
// Format: 64 lowercase hex chars (sha256), matching the `HEX` requirement used by
// reviewed-service-boundary and the 16-128 char rule of rank-wide-broker.

const { createHash } = require('node:crypto');

const SCHEMA = 'maple.requester-principal/0.1';

// Stable domain strings. Never derived from input; they namespace the identity
// source so that the same clientId cannot collide across transports.
const SOURCE = Object.freeze({
  HUB_DIRECT: 'hub-direct',                 // authenticated by the Hub itself (Bearer)
  OAUTH_GATEWAY: 'oauth-gateway',           // authenticated by the remote OAuth gateway
  LOCAL_STDIO: 'local-stdio'                // local stdio transport (no remote identity)
});

const CLIENT_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const OAUTH_CLIENT_ID_RE = /^moa_[a-f0-9]{24}$/;
const FAMILY_ID_RE = /^[a-f0-9]{32}$/;

function sha256hex(s) {
  return createHash('sha256').update(s).digest('hex');
}

/**
 * Derive the requester principal from authenticated server-side state.
 *
 * @param {object} input
 * @param {'hub-direct'|'oauth-gateway'|'local-stdio'} input.source
 * @param {string} [input.clientId]   Maple client id (required except local-stdio)
 * @param {number} [input.generation]  Maple credential generation >= 1
 * @param {string} [input.oauthClientId] OAuth client id (oauth-gateway only)
 * @param {string} [input.familyId]      OAuth token family id (oauth-gateway only)
 * @returns {string|null} 64-hex principal, or null if the input is invalid.
 */
function derivePrincipal({ source, clientId, generation, oauthClientId, familyId } = {}) {
  if (source === SOURCE.LOCAL_STDIO) {
    // Local stdio has no remote identity. It is still a distinct requester, and
    // it is never conflated with any HTTP client.
    return sha256hex('maple-principal-v1\0' + SOURCE.LOCAL_STDIO + '\0local-stdio\0' + '1');
  }
  if (source !== SOURCE.HUB_DIRECT && source !== SOURCE.OAUTH_GATEWAY) return null;
  if (typeof clientId !== 'string' || !CLIENT_ID_RE.test(clientId)) return null;
  if (!Number.isSafeInteger(generation) || generation < 1) return null;
  if (source === SOURCE.OAUTH_GATEWAY) {
    if (typeof oauthClientId !== 'string' || !OAUTH_CLIENT_ID_RE.test(oauthClientId)) return null;
    if (typeof familyId !== 'string' || !FAMILY_ID_RE.test(familyId)) return null;
    return sha256hex(
      'maple-principal-v1\0' + source + '\0' + clientId + '\0' + generation +
      '\0' + oauthClientId + '\0' + familyId
    );
  }
  return sha256hex('maple-principal-v1\0' + source + '\0' + clientId + '\0' + generation);
}

/**
 * Strict validator for a derived principal. Every consumer (broker, service
 * boundary, gateway) accepts only this shape.
 */
function isValidPrincipal(p) {
  return typeof p === 'string' && /^[a-f0-9]{64}$/.test(p);
}

module.exports = { derivePrincipal, isValidPrincipal, SOURCE, SCHEMA };
