'use strict';
// Modular Control API route handler for Maple's Skillful Hub, Specialist Agents, and Browser Extension Bridge.
// Owner routes (/api/v1/skillful/*, /api/v1/plugins/*, /api/v1/agents/*, /api/v1/extension/*)
// run behind Control API's existing owner session + CSRF gate.
// Extension Bridge routes (/api/v1/extension-bridge/*) use strict chrome-extension:// origin
// validation + paired Bearer session tokens (never wildcard CORS).

function createEcosystemRouteHandler({
  catalogStore,
  hybridSearch,
  pluginsHub,
  skillfulTools,
  agentOrchestrator,
  extensionBridge,
  sendJson,
  readBoundedJson,
  maxBodyBytes = 256 * 1024
} = {}) {
  function parseQueryArray(val) {
    if (!val) return [];
    return String(val).split(',').map(s => s.trim()).filter(Boolean);
  }

  function extensionCorsHeaders(origin) {
    if (!origin) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Maple-Extension-Origin',
      'Vary': 'Origin'
    };
  }

  // Handles unauthenticated-to-owner-cookie extension-bridge endpoints (using extension pairing/session auth)
  async function handleExtensionBridgeRequest(req, res, urlObj) {
    const p = urlObj.pathname;
    if (!p.startsWith('/api/v1/extension-bridge/')) return false;
    if (!extensionBridge) {
      sendJson(res, 503, { error: 'extension_bridge_unavailable' });
      return true;
    }

    let origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!origin && req.method === 'GET') {
      const explicitExtOrigin = typeof req.headers['x-maple-extension-origin'] === 'string'
        ? req.headers['x-maple-extension-origin'].trim()
        : '';
      if (explicitExtOrigin) {
        origin = explicitExtOrigin;
      } else if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
        try {
          const refUrl = new URL(req.headers.referer.trim());
          origin = `${refUrl.protocol}//${refUrl.host}`;
        } catch {
          origin = '';
        }
      }
    }
    const { isValidExtensionOrigin } = require('../modules/extension-bridge/extension-bridge.cjs');
    if (!isValidExtensionOrigin(origin)) {
      sendJson(res, 403, { error: 'invalid_extension_origin' });
      return true;
    }
    const cors = extensionCorsHeaders(origin);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return true;
    }

    // POST /api/v1/extension-bridge/pair — exchange one-time pairing code for revocable session token
    if (p === '/api/v1/extension-bridge/pair') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { ...cors, Allow: 'POST' });
        return true;
      }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const paired = extensionBridge.exchangePairingCode({
          pairingCode: body.pairingCode,
          extensionOrigin: origin,
          browserName: body.browserName || 'Chromium'
        });
        sendJson(res, 200, { ok: true, ...paired }, cors);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || 'pairing_failed' }, cors);
      }
      return true;
    }

    // All remaining extension-bridge routes require paired Bearer token bound to extension origin
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const session = extensionBridge.verifyExtensionSession(token, origin);
    if (!session) {
      sendJson(res, 401, { ok: false, error: 'extension_session_unauthorized' }, cors);
      return true;
    }

    if (p === '/api/v1/extension-bridge/catalog' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        session: { sessionId: session.sessionId, label: session.label },
        folders: catalogStore ? catalogStore.listFolders() : [],
        skills: catalogStore ? catalogStore.listSkills() : [],
        subagents: catalogStore ? catalogStore.listSubagents() : [],
        plugins: pluginsHub ? pluginsHub.listPlugins({ enabledOnly: true }) : [],
        agents: agentOrchestrator ? agentOrchestrator.listAgents() : []
      }, cors);
      return true;
    }

    if (p === '/api/v1/extension-bridge/context-prompt' && req.method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const built = extensionBridge.buildContextPrompt({
          skillSlugs: Array.isArray(body.skillSlugs) ? body.skillSlugs : [],
          subagentSlug: body.subagentSlug || null,
          includeAgents: Array.isArray(body.includeAgents) ? body.includeAgents : ['terminal', 'browser', 'desktop'],
          includePlugins: body.includePlugins !== false
        });
        sendJson(res, 200, { ok: true, ...built }, cors);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, cors);
      }
      return true;
    }

    if (p === '/api/v1/extension-bridge/revoke-self' && req.method === 'POST') {
      const out = extensionBridge.revokeSession(session.sessionId);
      sendJson(res, 200, { ok: Boolean(out?.revoked), ...out }, cors);
      return true;
    }

    if (p === '/api/v1/extension-bridge/execute' && req.method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const result = await extensionBridge.executeToolRequest({
          session,
          tool: body.tool,
          args: body.args || {},
          ownerApproved: body.ownerApproved === true,
          siteId: body.siteId || 'web-ai'
        });
        const code = result.status === 'BLOCKED' ? 403 : 200;
        sendJson(res, code, { ok: result.status !== 'FAILED' && result.status !== 'BLOCKED', result }, cors);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, cors);
      }
      return true;
    }

    sendJson(res, 404, { error: 'not_found' }, cors);
    return true;
  }

  // Handles authenticated owner Control Center routes
  async function handleOwnerRoute(req, res, urlObj) {
    const p = urlObj.pathname;
    const method = req.method;

    // --- 1. Skillful Catalog & Search ---
    if (p === '/api/v1/skillful/folders') {
      if (!catalogStore) { sendJson(res, 503, { error: 'catalog_unavailable' }); return true; }
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, folders: catalogStore.listFolders() });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const folder = catalogStore.upsertFolder(body);
          sendJson(res, 200, { ok: true, folder });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    const folderDelMatch = p.match(/^\/api\/v1\/skillful\/folders\/([a-zA-Z0-9_-]{1,80})$/);
    if (folderDelMatch && method === 'DELETE') {
      const out = catalogStore.deleteFolder(folderDelMatch[1]);
      sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
      return true;
    }

    if (p === '/api/v1/skillful/search' && method === 'GET') {
      if (!hybridSearch) { sendJson(res, 503, { error: 'search_unavailable' }); return true; }
      const resSearch = hybridSearch.search({
        query: urlObj.searchParams.get('q') || '',
        kind: urlObj.searchParams.get('kind') || 'all',
        folders: parseQueryArray(urlObj.searchParams.get('folders')),
        includeArchived: urlObj.searchParams.get('archived') === '1',
        limit: Number(urlObj.searchParams.get('limit') || 30)
      });
      sendJson(res, 200, { ok: true, ...resSearch });
      return true;
    }

    if (p === '/api/v1/skillful/skills') {
      if (!catalogStore) { sendJson(res, 503, { error: 'catalog_unavailable' }); return true; }
      if (method === 'GET') {
        const folderId = urlObj.searchParams.get('folderId') || null;
        const includeArchived = urlObj.searchParams.get('archived') === '1';
        sendJson(res, 200, { ok: true, skills: catalogStore.listSkills({ folderId, includeArchived }) });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const skill = catalogStore.upsertSkill(body);
          sendJson(res, 200, { ok: true, skill });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    const skillDiffMatch = p.match(/^\/api\/v1\/skillful\/skills\/([a-z0-9-]{1,80})\/diff$/);
    if (skillDiffMatch && method === 'GET') {
      try {
        const fromV = Number(urlObj.searchParams.get('from'));
        const toV = Number(urlObj.searchParams.get('to'));
        const diff = catalogStore.diffSkillVersions(skillDiffMatch[1], fromV, toV);
        sendJson(res, 200, { ok: true, ...diff });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    const skillRollbackMatch = p.match(/^\/api\/v1\/skillful\/skills\/([a-z0-9-]{1,80})\/rollback$/);
    if (skillRollbackMatch && method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const skill = catalogStore.rollbackSkill(skillRollbackMatch[1], Number(body.version));
        sendJson(res, 200, { ok: true, skill });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    const skillItemMatch = p.match(/^\/api\/v1\/skillful\/skills\/([a-z0-9-]{1,80})$/);
    if (skillItemMatch) {
      if (method === 'GET') {
        const vParam = urlObj.searchParams.get('version');
        const skill = catalogStore.getSkill(skillItemMatch[1], {
          version: vParam ? Number(vParam) : null,
          includeFiles: true
        });
        if (!skill) { sendJson(res, 404, { error: 'skill_not_found' }); return true; }
        sendJson(res, 200, { ok: true, skill });
        return true;
      }
      if (method === 'DELETE') {
        const out = catalogStore.deleteSkill(skillItemMatch[1]);
        sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    if (p === '/api/v1/skillful/subagents') {
      if (!catalogStore) { sendJson(res, 503, { error: 'catalog_unavailable' }); return true; }
      if (method === 'GET') {
        const folderId = urlObj.searchParams.get('folderId') || null;
        sendJson(res, 200, { ok: true, subagents: catalogStore.listSubagents({ folderId }) });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const subagent = catalogStore.upsertSubagent(body);
          sendJson(res, 200, { ok: true, subagent });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    const subagentItemMatch = p.match(/^\/api\/v1\/skillful\/subagents\/([a-z0-9-]{1,80})$/);
    if (subagentItemMatch) {
      if (method === 'GET') {
        const subagent = catalogStore.getSubagent(subagentItemMatch[1]);
        if (!subagent) { sendJson(res, 404, { error: 'subagent_not_found' }); return true; }
        sendJson(res, 200, { ok: true, subagent });
        return true;
      }
      if (method === 'DELETE') {
        const out = catalogStore.deleteSubagent(subagentItemMatch[1]);
        sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    if (p === '/api/v1/skillful/backup') {
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, backup: catalogStore.exportBackup() });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const summary = catalogStore.importBackup(body.backup || body);
          sendJson(res, 200, { ok: true, summary });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    // --- 2. Unified Plugins Hub ---
    if (p === '/api/v1/plugins/templates' && method === 'GET') {
      sendJson(res, 200, { ok: true, templates: pluginsHub ? pluginsHub.listTemplates() : [] });
      return true;
    }

    if (p === '/api/v1/plugins/federated-tools' && method === 'GET') {
      sendJson(res, 200, { ok: true, tools: pluginsHub ? pluginsHub.listFederatedTools() : [] });
      return true;
    }

    if (p === '/api/v1/plugins/install-template' && method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const plugin = pluginsHub.installTemplate(body.templateId, { secrets: body.secrets || null });
        sendJson(res, 200, { ok: true, plugin });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    if (p === '/api/v1/plugins/import' && method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const imported = pluginsHub.importManifest({
          format: body.format || 'auto',
          payload: body.payload,
          source: body.source || 'control-center'
        });
        sendJson(res, 200, { ok: true, ...imported });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    if (p === '/api/v1/plugins') {
      if (!pluginsHub) { sendJson(res, 503, { error: 'plugins_hub_unavailable' }); return true; }
      if (method === 'GET') {
        const kind = urlObj.searchParams.get('kind') || null;
        sendJson(res, 200, { ok: true, plugins: pluginsHub.listPlugins({ kind }) });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const plugin = pluginsHub.upsertPlugin(body);
          sendJson(res, 200, { ok: true, plugin });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    const pluginActionMatch = p.match(/^\/api\/v1\/plugins\/([a-z0-9-]{1,80})\/(toggle|sync|call)$/);
    if (pluginActionMatch && method === 'POST') {
      const [, slug, action] = pluginActionMatch;
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        if (action === 'toggle') {
          const plugin = pluginsHub.togglePlugin(slug, Boolean(body.enabled));
          sendJson(res, 200, { ok: true, plugin });
          return true;
        }
        if (action === 'sync') {
          const plugin = await pluginsHub.syncPlugin(slug);
          sendJson(res, 200, { ok: true, plugin });
          return true;
        }
        const result = await pluginsHub.callPluginTool({
          slug,
          toolName: body.toolName,
          args: body.args || {},
          requester: 'control-center-owner'
        });
        sendJson(res, 200, { ok: result.status === 'OK', result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    const pluginItemMatch = p.match(/^\/api\/v1\/plugins\/([a-z0-9-]{1,80})$/);
    if (pluginItemMatch) {
      if (method === 'GET') {
        const plugin = pluginsHub.getPlugin(pluginItemMatch[1]);
        if (!plugin) { sendJson(res, 404, { error: 'plugin_not_found' }); return true; }
        sendJson(res, 200, { ok: true, plugin });
        return true;
      }
      if (method === 'DELETE') {
        const out = pluginsHub.deletePlugin(pluginItemMatch[1]);
        sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return true;
    }

    // --- 3. Modular Specialist Agents (Terminal, Browser, Desktop) ---
    if (p === '/api/v1/agents' && method === 'GET') {
      sendJson(res, 200, { ok: true, agents: agentOrchestrator ? agentOrchestrator.listAgents() : [] });
      return true;
    }

    if (p === '/api/v1/agents/delegate' && method === 'POST') {
      if (!agentOrchestrator) { sendJson(res, 503, { error: 'orchestrator_unavailable' }); return true; }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const result = await agentOrchestrator.delegatePlan({
          goal: body.goal || '',
          steps: Array.isArray(body.steps) ? body.steps : [],
          requester: 'control-center-owner'
        });
        sendJson(res, 200, { ok: result.status === 'COMPLETED', result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    const agentActionMatch = p.match(/^\/api\/v1\/agents\/(terminal|browser|desktop)\/action$/);
    if (agentActionMatch && method === 'POST') {
      if (!agentOrchestrator) { sendJson(res, 503, { error: 'orchestrator_unavailable' }); return true; }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const result = await agentOrchestrator.dispatch({
          agentId: agentActionMatch[1],
          action: body.action,
          args: body.args || {},
          requester: 'control-center-owner'
        });
        sendJson(res, 200, { ok: result.status === 'COMPLETED', result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    // --- 4. Browser Extension Pairing & Site Management (Owner Control Center) ---
    if (p === '/api/v1/extension/sessions' && method === 'GET') {
      if (!extensionBridge) { sendJson(res, 503, { error: 'extension_bridge_unavailable' }); return true; }
      sendJson(res, 200, { ok: true, ...extensionBridge.listSessions() });
      return true;
    }

    if (p === '/api/v1/extension/pairing-code' && method === 'POST') {
      if (!extensionBridge) { sendJson(res, 503, { error: 'extension_bridge_unavailable' }); return true; }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const issued = extensionBridge.issuePairingCode({ label: body.label || 'Chrome / Edge Side Panel' });
        sendJson(res, 200, { ok: true, ...issued });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    const extRevokeMatch = p.match(/^\/api\/v1\/extension\/sessions\/([a-zA-Z0-9_-]{1,64})$/);
    if (extRevokeMatch && method === 'DELETE') {
      const out = extensionBridge.revokeSession(extRevokeMatch[1]);
      sendJson(res, out.revoked ? 200 : 404, { ok: out.revoked, ...out });
      return true;
    }

    const extSiteMatch = p.match(/^\/api\/v1\/extension\/sites\/([a-z0-9-]{1,40})$/);
    if (extSiteMatch && method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const sites = extensionBridge.updateSiteToggle(extSiteMatch[1], Boolean(body.enabled));
        sendJson(res, 200, { ok: true, sites });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    if (p === '/api/v1/extension/context-preview' && method === 'POST') {
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const built = extensionBridge.buildContextPrompt({
          skillSlugs: Array.isArray(body.skillSlugs) ? body.skillSlugs : [],
          subagentSlug: body.subagentSlug || null,
          includeAgents: Array.isArray(body.includeAgents) ? body.includeAgents : ['terminal', 'browser', 'desktop'],
          includePlugins: body.includePlugins !== false
        });
        sendJson(res, 200, { ok: true, ...built });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return true;
    }

    return false;
  }

  return Object.freeze({
    handleExtensionBridgeRequest,
    handleOwnerRoute
  });
}

module.exports = {
  createEcosystemRouteHandler
};
