'use strict';
// Control API route handler for Unified Maple Tools (/api/v1/tools/*) and
// Maple's Interactive Coding & Personal Agent (/api/v1/agent/*).
// Runs behind Control API's loopback owner session + CSRF boundary.

function createAiAgentRouteHandler({
  unifiedToolHub,
  codingAgent,
  sendJson,
  readBoundedJson,
  maxBodyBytes = 256 * 1024
} = {}) {
  return async function handleAiAgentRoutes(req, res, urlObj) {
    const p = urlObj.pathname;
    const method = req.method;

    // --- UNIFIED TOOLS REST API ---
    if (p === '/api/v1/tools/catalog') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!unifiedToolHub) {
        sendJson(res, 503, { error: 'unified_tool_hub_unavailable' });
        return true;
      }
      const scope = urlObj.searchParams.get('scope') || 'all';
      const domain = urlObj.searchParams.get('domain') || '';
      let tools = unifiedToolHub.listTools({ scope });
      if (domain) tools = tools.filter(t => t.domain === domain);
      sendJson(res, 200, { ok: true, count: tools.length, tools });
      return true;
    }

    if (p === '/api/v1/tools/execute') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!unifiedToolHub) {
        sendJson(res, 503, { error: 'unified_tool_hub_unavailable' });
        return true;
      }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        if (!body || typeof body.tool !== 'string' || !body.tool.trim()) {
          sendJson(res, 400, { ok: false, error: 'tool_name_required' });
          return true;
        }
        const descriptor = unifiedToolHub.getToolDescriptor(body.tool.trim());
        if (!descriptor) {
          sendJson(res, 404, { ok: false, error: `unknown_maple_tool:${body.tool}` });
          return true;
        }
        if (descriptor.requiresApproval && body.approved !== true) {
          sendJson(res, 409, {
            ok: false,
            status: 'APPROVAL_REQUIRED',
            tool: descriptor.name,
            domain: descriptor.domain,
            riskRank: descriptor.riskRank,
            error: 'explicit_owner_approval_required'
          });
          return true;
        }
        const result = await unifiedToolHub.executeTool({
          name: descriptor.name,
          args: body.args || {},
          requester: 'owner-api',
          workspaceRoot: body.workspaceRoot || null,
          ownerApproved: body.approved === true
        });
        sendJson(res, 200, { ok: result.ok, result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || 'tool_execute_failed' });
      }
      return true;
    }

    // --- INTERACTIVE CODING & PERSONAL AGENT API ---
    if (p === '/api/v1/agent/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!codingAgent) {
        sendJson(res, 503, { error: 'coding_agent_unavailable' });
        return true;
      }
      sendJson(res, 200, { ok: true, ...codingAgent.getEngineStatus() });
      return true;
    }

    if (p === '/api/v1/agent/sessions') {
      if (!codingAgent) {
        sendJson(res, 503, { error: 'coding_agent_unavailable' });
        return true;
      }
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, sessions: codingAgent.listSessions() });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readBoundedJson(req, maxBodyBytes);
          const session = codingAgent.createSession({
            title: body.title,
            engineMode: body.engineMode,
            scope: body.scope,
            activeRepoPath: body.activeRepoPath
          });
          sendJson(res, 201, { ok: true, session });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err?.message || 'create_session_failed' });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    const sessionMatch = p.match(/^\/api\/v1\/agent\/sessions\/([a-z0-9_-]+)$/i);
    if (sessionMatch) {
      if (!codingAgent) {
        sendJson(res, 503, { error: 'coding_agent_unavailable' });
        return true;
      }
      const sid = sessionMatch[1];
      if (method === 'GET') {
        const session = codingAgent.getSession(sid);
        if (!session) {
          sendJson(res, 404, { ok: false, error: 'agent_session_not_found' });
          return true;
        }
        sendJson(res, 200, { ok: true, session });
        return true;
      }
      if (method === 'DELETE') {
        const out = codingAgent.deleteSession(sid);
        sendJson(res, 200, { ok: true, ...out });
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, DELETE' });
      return true;
    }

    const msgMatch = p.match(/^\/api\/v1\/agent\/sessions\/([a-z0-9_-]+)\/messages$/i);
    if (msgMatch || p === '/api/v1/agent/ask') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!codingAgent) {
        sendJson(res, 503, { error: 'coding_agent_unavailable' });
        return true;
      }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const session = await codingAgent.sendMessage({
          sessionId: msgMatch ? msgMatch[1] : (body.sessionId || null),
          text: body.text,
          engineMode: body.engineMode || null,
          scope: body.scope || null,
          activeRepoPath: body.activeRepoPath || null
        });
        sendJson(res, 200, { ok: true, session });
      } catch (err) {
        const code = err?.message || 'agent_message_failed';
        const status = code === 'agent_session_not_found' ? 404 : (code === 'pending_approval_must_be_resolved_first' ? 409 : 400);
        sendJson(res, status, { ok: false, error: code });
      }
      return true;
    }

    const aprMatch = p.match(/^\/api\/v1\/agent\/sessions\/([a-z0-9_-]+)\/approvals\/([a-z0-9_-]+)$/i);
    if (aprMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      if (!codingAgent) {
        sendJson(res, 503, { error: 'coding_agent_unavailable' });
        return true;
      }
      try {
        const body = await readBoundedJson(req, maxBodyBytes);
        const session = await codingAgent.resolveApproval({
          sessionId: aprMatch[1],
          approvalId: aprMatch[2],
          decision: body.decision
        });
        sendJson(res, 200, { ok: true, session });
      } catch (err) {
        const code = err?.message || 'approval_resolution_failed';
        const status = /not_found/.test(code) ? 404 : 400;
        sendJson(res, status, { ok: false, error: code });
      }
      return true;
    }

    return false;
  };
}

module.exports = {
  createAiAgentRouteHandler
};
