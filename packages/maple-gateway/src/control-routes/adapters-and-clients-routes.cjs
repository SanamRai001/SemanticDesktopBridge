'use strict';
// Modular Control API route handlers for /api/v1/adapters and owner-authenticated client provisioning.
const { scrubSecrets } = require('../provider-credential-store.cjs');

function createAdaptersRouteHandler({
  adapterRegistry,
  sendJson
}) {
  return async function handleAdapterRoutes(req, res, p, method) {
    if (p !== '/api/v1/adapters') return false;
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
      return true;
    }
    if (!adapterRegistry || typeof adapterRegistry.getSummary !== 'function') {
      sendJson(res, 200, { ok: true, total: 0, ready: 0, degraded: 0, disabled: 0, unavailable: 0, adapters: [] });
      return true;
    }
    sendJson(res, 200, { ok: true, ...adapterRegistry.getSummary() });
    return true;
  };
}

function createClientProvisionHandler({
  tokenStore,
  readBoundedJson,
  maxBodyBytes,
  assertAllowedKeys,
  sendJson,
  recordControlAudit
}) {
  return async function handleClientProvision(req, res) {
    let body;
    try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
      sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
      return;
    }
    const extra = assertAllowedKeys(body, ['clientId', 'name', 'replace']);
    if (extra) {
      sendJson(res, 400, { error: `unknown_field:${extra}` });
      return;
    }
    const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : clientId;
    if (!clientId) {
      sendJson(res, 400, { error: 'client_id_required' });
      return;
    }
    if (typeof tokenStore.provisionClient !== 'function') {
      sendJson(res, 501, { error: 'client_provisioning_not_supported' });
      return;
    }
    try {
      const created = tokenStore.provisionClient({
        clientId,
        name,
        replace: body.replace === true
      });
      recordControlAudit({
        action: 'control_client_provision',
        decision: 'ALLOW',
        reason: body.replace === true ? 'owner_client_rotated' : 'owner_client_provisioned',
        targetSummary: created.clientId
      });
      // One-time delivery of the provisioned client bearer token to the authenticated loopback owner.
      sendJson(res, 201, {
        ok: true,
        client: {
          clientId: created.clientId,
          name: created.name,
          generation: created.generation,
          createdAt: created.createdAt
        },
        oneTimeToken: created.token
      });
    } catch (err) {
      const msg = scrubSecrets(typeof err?.message === 'string' ? err.message : 'client_provision_failed');
      const status = msg.includes('already_exists') ? 409 : 400;
      sendJson(res, status, { error: msg });
    }
  };
}

module.exports = {
  createAdaptersRouteHandler,
  createClientProvisionHandler
};
