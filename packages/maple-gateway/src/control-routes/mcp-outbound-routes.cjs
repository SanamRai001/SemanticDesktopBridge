'use strict';
// Modular Control API route handlers for live Outbound MCP server operations (/api/v1/mcp/outbound/*).
const { scrubSecrets } = require('../provider-credential-store.cjs');

function createOutboundMcpRouteHandler({
  outboundMcpManager,
  pluginsHub = null,
  readBoundedJson,
  maxBodyBytes,
  sendJson,
  assertAllowedKeys
}) {
  return async function handleOutboundMcpRoutes(req, res, p, method) {
    if (!p.startsWith('/api/v1/mcp/outbound')) {
      return false;
    }
    if (!outboundMcpManager) {
      sendJson(res, 501, { error: 'outbound_mcp_not_configured' });
      return true;
    }

    const sendErr = err => {
      const code = scrubSecrets(typeof err?.message === 'string' ? err.message : 'outbound_mcp_error');
      const status = code === 'outbound_server_not_found'
        ? 404
        : (code === 'outbound_server_disabled' || code === 'outbound_server_not_connected'
          ? 409
          : (code.startsWith('invalid_') ? 400 : 502));
      sendJson(res, status, { error: code });
    };

    if (p === '/api/v1/mcp/outbound/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      const servers = outboundMcpManager.listStatus().map(srv => {
        if (!pluginsHub || typeof pluginsHub.getSecretMetadataForServer !== 'function') {
          return { ...srv, hasSecrets: false, secretKeyNames: [] };
        }
        try {
          const meta = pluginsHub.getSecretMetadataForServer(srv.serverId);
          return { ...srv, hasSecrets: Boolean(meta.hasSecrets), secretKeyNames: meta.keyNames || [] };
        } catch {
          return { ...srv, hasSecrets: false, secretKeyNames: [] };
        }
      });
      sendJson(res, 200, { ok: true, servers });
      return true;
    }

    if (p === '/api/v1/mcp/outbound/tools') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      sendJson(res, 200, { ok: true, tools: outboundMcpManager.listTools() });
      return true;
    }

    const actionMatch = p.match(/^\/api\/v1\/mcp\/outbound\/([a-z0-9][a-z0-9._-]{1,47})\/(connect|disconnect|test|tools|call|secrets)$/i);
    if (!actionMatch) {
      sendJson(res, 404, { error: 'not_found' });
      return true;
    }
    const [, serverId, action] = actionMatch;

    if (action === 'secrets') {
      if (!pluginsHub || typeof pluginsHub.setSecretsForServer !== 'function') {
        sendJson(res, 501, { error: 'dpapi_secret_store_unavailable' });
        return true;
      }
      if (method === 'GET') {
        try {
          const meta = pluginsHub.getSecretMetadataForServer(serverId);
          sendJson(res, 200, { ok: true, serverId, hasSecrets: Boolean(meta.hasSecrets), keyNames: meta.keyNames || [] });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      if (method === 'PUT' || method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        const extra = assertAllowedKeys(body, ['secrets']);
        if (extra) {
          sendJson(res, 400, { error: `unknown_field:${extra}` });
          return true;
        }
        try {
          const meta = pluginsHub.setSecretsForServer(serverId, body.secrets);
          sendJson(res, 200, { ok: true, serverId, hasSecrets: Boolean(meta.hasSecrets), keyNames: meta.keyNames || [] });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      if (method === 'DELETE') {
        try {
          const meta = pluginsHub.clearSecretsForServer(serverId);
          sendJson(res, 200, { ok: true, serverId, hasSecrets: Boolean(meta.hasSecrets), keyNames: meta.keyNames || [] });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PUT, POST, DELETE' });
      return true;
    }

    if (action === 'tools') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      sendJson(res, 200, { ok: true, serverId, tools: outboundMcpManager.listTools(serverId) });
      return true;
    }

    if (method !== 'POST') {
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
      return true;
    }

    if (action === 'connect') {
      try {
        const status = await outboundMcpManager.connectServer(serverId);
        sendJson(res, 200, { ok: true, server: status });
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    if (action === 'disconnect') {
      try {
        const status = outboundMcpManager.disconnectServer(serverId);
        sendJson(res, 200, { ok: true, server: status });
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    if (action === 'test') {
      try {
        const result = await outboundMcpManager.testServer(serverId);
        sendJson(res, 200, result);
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    if (action === 'call') {
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return true;
      }
      const extra = assertAllowedKeys(body, ['tool', 'args', 'confirm']);
      if (extra) {
        sendJson(res, 400, { error: `unknown_field:${extra}` });
        return true;
      }
      try {
        const resCall = await outboundMcpManager.callTool(serverId, body.tool, body.args || {}, {
          ownerConfirmed: body.confirm === true
        });
        const status = resCall.ok ? 200 : (resCall.status === 'DENIED' ? 403 : 409);
        sendJson(res, status, resCall);
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    return false;
  };
}

module.exports = {
  createOutboundMcpRouteHandler
};
