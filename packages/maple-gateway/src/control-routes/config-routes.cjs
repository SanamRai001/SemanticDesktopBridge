'use strict';
// Modular Control API route handlers for /api/v1/config/*
const { scrubSecrets } = require('../provider-credential-store.cjs');

function statusForConfigError(code) {
  if (code.endsWith('_not_found')) return 404;
  if (code.startsWith('unknown_field:') || code.startsWith('invalid_') || code.endsWith('_required') || code.endsWith('_forbidden')) {
    return 400;
  }
  return 500;
}

function createConfigRouteHandler({
  configStore,
  tunnelCredentialStore = null,
  outboundMcpManager = null,
  readBoundedJson,
  maxBodyBytes,
  sendJson,
  recordControlAudit
}) {
  return async function handleConfigRoutes(req, res, p, method) {
    if (p !== '/api/v1/config' && !p.startsWith('/api/v1/config/')) {
      return false;
    }
    if (!configStore) {
      sendJson(res, 501, { error: 'config_store_not_configured' });
      return true;
    }

    const sendErr = err => {
      const code = scrubSecrets(typeof err?.message === 'string' ? err.message : 'config_operation_failed');
      sendJson(res, statusForConfigError(code), { error: code });
    };

    if (p === '/api/v1/config') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      sendJson(res, 200, { ok: true, config: configStore.getConfig() });
      return true;
    }

    if (p === '/api/v1/config/runtime') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, runtime: configStore.getRuntime() });
        return true;
      }
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const runtime = configStore.updateRuntime(body);
          recordControlAudit({ action: 'config_runtime_update', decision: 'ALLOW', targetSummary: Object.keys(body).join(',') || 'runtime' });
          sendJson(res, 200, { ok: true, runtime });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
      return true;
    }

    if (p === '/api/v1/config/ai') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, ai: configStore.getAi() });
        return true;
      }
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const ai = configStore.updateAi(body);
          recordControlAudit({ action: 'config_ai_update', decision: 'ALLOW', targetSummary: ai.defaultProviderId || 'ai_defaults' });
          sendJson(res, 200, { ok: true, ai });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
      return true;
    }

    if (p === '/api/v1/config/tunnels/legacy-credential') {
      if (!tunnelCredentialStore) {
        sendJson(res, 501, { error: 'tunnel_credential_store_not_configured' });
        return true;
      }
      if (method === 'GET') {
        const st = tunnelCredentialStore.status();
        sendJson(res, 200, {
          ok: true,
          configured: Boolean(st.configured),
          updatedAt: st.updatedAt || null,
          reason: st.configured ? null : (st.reason || 'not_configured')
        });
        return true;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        const secret = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!secret) {
          sendJson(res, 400, { error: 'invalid_tunnel_secret' });
          return true;
        }
        try {
          const saved = tunnelCredentialStore.set(secret);
          recordControlAudit({ action: 'config_legacy_tunnel_key_set', decision: 'ALLOW', targetSummary: 'chatgpt-tunnel' });
          sendJson(res, 200, { ok: true, configured: true, updatedAt: saved.updatedAt });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      if (method === 'DELETE') {
        const cleared = tunnelCredentialStore.clear();
        recordControlAudit({ action: 'config_legacy_tunnel_key_clear', decision: 'ALLOW', targetSummary: 'chatgpt-tunnel' });
        sendJson(res, cleared.ok ? 200 : 500, {
          ok: Boolean(cleared.ok),
          configured: false,
          cleared: Boolean(cleared.cleared),
          reason: cleared.reason || null
        });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST, DELETE' });
      return true;
    }

    if (p === '/api/v1/config/tunnels') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, tunnels: configStore.getTunnels() });
        return true;
      }
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const tunnels = configStore.updateTunnels(body);
          recordControlAudit({ action: 'config_tunnels_update', decision: 'ALLOW', targetSummary: tunnels.primary });
          sendJson(res, 200, { ok: true, tunnels });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
      return true;
    }

    if (p === '/api/v1/config/workspaces') {
      if (method === 'GET') {
        const ws = configStore.getWorkspaces();
        sendJson(res, 200, { ok: true, ...ws });
        return true;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const resUpsert = configStore.upsertWorkspace(body);
          recordControlAudit({ action: 'config_workspace_upsert', decision: 'ALLOW', targetSummary: resUpsert.workspace.workspaceId });
          sendJson(res, 201, { ok: true, ...resUpsert });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    if (p === '/api/v1/config/workspaces/active') {
      if (method !== 'PATCH') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'PATCH' });
        return true;
      }
      let body;
      try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
        sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
        return true;
      }
      try {
        const resActive = configStore.setActiveWorkspace(body.workspaceId ?? null);
        recordControlAudit({ action: 'config_workspace_activate', decision: 'ALLOW', targetSummary: resActive.activeWorkspaceId || 'none' });
        sendJson(res, 200, { ok: true, ...resActive });
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    const wsMatch = p.match(/^\/api\/v1\/config\/workspaces\/([a-z0-9][a-z0-9._-]{1,47})$/i);
    if (wsMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
        return true;
      }
      try {
        const removed = configStore.removeWorkspace(wsMatch[1]);
        recordControlAudit({ action: 'config_workspace_remove', decision: 'ALLOW', targetSummary: wsMatch[1] });
        sendJson(res, 200, { ok: true, ...removed });
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    if (p === '/api/v1/config/mcp/inbound') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, links: configStore.listInboundLinks() });
        return true;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const link = configStore.upsertInboundLink(body);
          recordControlAudit({ action: 'config_mcp_inbound_upsert', decision: 'ALLOW', targetSummary: link.linkId });
          sendJson(res, 201, { ok: true, link, links: configStore.listInboundLinks() });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    const inboundMatch = p.match(/^\/api\/v1\/config\/mcp\/inbound\/([a-z0-9][a-z0-9._-]{1,47})$/i);
    if (inboundMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'DELETE' });
        return true;
      }
      try {
        const removed = configStore.removeInboundLink(inboundMatch[1]);
        recordControlAudit({ action: 'config_mcp_inbound_remove', decision: 'ALLOW', targetSummary: inboundMatch[1] });
        sendJson(res, 200, { ok: true, removed, links: configStore.listInboundLinks() });
      } catch (err) {
        sendErr(err);
      }
      return true;
    }

    if (p === '/api/v1/config/mcp/outbound') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, servers: configStore.listOutboundServers() });
        return true;
      }
      if (method === 'POST') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const server = configStore.upsertOutboundServer(body);
          recordControlAudit({ action: 'config_mcp_outbound_upsert', decision: 'ALLOW', targetSummary: server.serverId });
          sendJson(res, 201, { ok: true, server, servers: configStore.listOutboundServers() });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    const outboundMatch = p.match(/^\/api\/v1\/config\/mcp\/outbound\/([a-z0-9][a-z0-9._-]{1,47})$/i);
    if (outboundMatch) {
      const serverId = outboundMatch[1];
      if (method === 'PATCH') {
        let body;
        try { body = await readBoundedJson(req, maxBodyBytes); } catch (err) {
          sendJson(res, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err.message });
          return true;
        }
        try {
          const server = configStore.updateOutboundServer(serverId, body);
          if (!server.enabled && outboundMcpManager) {
            try { outboundMcpManager.disconnectServer(serverId); } catch {}
          }
          recordControlAudit({ action: 'config_mcp_outbound_update', decision: 'ALLOW', targetSummary: serverId });
          sendJson(res, 200, { ok: true, server, servers: configStore.listOutboundServers() });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      if (method === 'DELETE') {
        try {
          if (outboundMcpManager) {
            try { outboundMcpManager.disconnectServer(serverId); } catch {}
          }
          const removed = configStore.removeOutboundServer(serverId);
          recordControlAudit({ action: 'config_mcp_outbound_remove', decision: 'ALLOW', targetSummary: serverId });
          sendJson(res, 200, { ok: true, removed, servers: configStore.listOutboundServers() });
        } catch (err) {
          sendErr(err);
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'PATCH, DELETE' });
      return true;
    }

    if (p === '/api/v1/config/secrets') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      sendJson(res, 200, { ok: true, secrets: configStore.listSecretsMetadata() });
      return true;
    }

    sendJson(res, 404, { error: 'not_found' });
    return true;
  };
}

module.exports = {
  createConfigRouteHandler
};
