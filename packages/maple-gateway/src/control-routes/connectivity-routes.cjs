'use strict';
// Phase 5 — Connectivity & Maple Android Companion Routes (F5 + F6).
// - Owner routes: /api/v1/connectivity/settings, /api/v1/devices/*, /api/v1/approvals/*
// - Paired Mobile routes: /api/v1/mobile/* (strict Bearer mdev_... auth, per-device scopes,
//   opt-in remote enforcement, zero wildcard CORS).
const { scrubSecrets } = require('../provider-credential-store.cjs');

function createConnectivityRouteHandler({
  deviceRegistry = null,
  personalWorkspaceStore = null,
  agentOrchestrator = null,
  receiptStore = null,
  codingAgent = null,
  unifiedToolHub = null,
  sendJson,
  readBoundedJson,
  maxBodyBytes = 256 * 1024
}) {
  async function readJson(req, res) {
    try {
      return await readBoundedJson(req, maxBodyBytes);
    } catch (err) {
      sendJson(res, err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err?.message || 'invalid_json' });
      return null;
    }
  }

  function extractBearerToken(req) {
    const auth = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    if (!auth.startsWith('Bearer ')) return '';
    return auth.slice(7).trim();
  }

  async function executeApprovedPlan(approval, resolvedBy) {
    if (!approval || approval.status !== 'approved') return { approval, executionResult: null };
    const plan = approval.executionPlan;
    if (!plan || plan.kind !== 'specialist' || !agentOrchestrator || typeof agentOrchestrator.dispatch !== 'function') {
      return { approval, executionResult: null };
    }
    try {
      const res = await agentOrchestrator.dispatch({
        agentId: plan.agentId,
        action: plan.action,
        args: plan.args || {},
        clientId: resolvedBy
      });
      const updated = typeof deviceRegistry.recordApprovalExecution === 'function'
        ? deviceRegistry.recordApprovalExecution({
            approvalId: approval.approvalId,
            status: res.status || 'COMPLETED',
            receiptId: res.receiptId || null,
            summary: res.error || res.summary || `Executed ${plan.agentId}.${plan.action} (${res.status})`
          })
        : approval;
      return { approval: updated || approval, executionResult: res };
    } catch (err) {
      const errMsg = scrubSecrets(err?.message || 'approved_execution_failed');
      const updated = typeof deviceRegistry.recordApprovalExecution === 'function'
        ? deviceRegistry.recordApprovalExecution({
            approvalId: approval.approvalId,
            status: 'FAILED',
            receiptId: null,
            summary: errMsg
          })
        : approval;
      return { approval: updated || approval, executionResult: { status: 'FAILED', error: errMsg } };
    }
  }

  async function handleMobileRoute(req, res, urlObj) {
    const p = urlObj.pathname;
    if (!p.startsWith('/api/v1/mobile/')) return false;
    const method = (req.method || 'GET').toUpperCase();

    if (!deviceRegistry) {
      sendJson(res, 503, { error: 'device_registry_unavailable' });
      return true;
    }

    // 1. Pair a new Maple Android / companion device using a single-use pairing code
    if (p === '/api/v1/mobile/pair') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' });
        return true;
      }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const paired = deviceRegistry.pairDevice({
          code: body.code,
          deviceName: body.deviceName || null
        });
        sendJson(res, 200, { ok: true, ...paired });
      } catch (err) {
        const msg = scrubSecrets(err?.message || 'pairing_failed');
        sendJson(res, msg.includes('disabled') ? 403 : 400, { error: msg });
      }
      return true;
    }

    // All remaining /api/v1/mobile/* endpoints require an active, unrevoked paired device token
    const rawToken = extractBearerToken(req);

    if (p === '/api/v1/mobile/device' && method === 'GET') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken);
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      sendJson(res, 200, {
        ok: true,
        device: auth.device,
        connectivity: deviceRegistry.getSettings()
      });
      return true;
    }

    if (p === '/api/v1/mobile/today' && method === 'GET') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'workspace.read' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!personalWorkspaceStore) {
        sendJson(res, 503, { error: 'personal_workspace_unavailable' });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        workspace: personalWorkspaceStore.getSnapshot(),
        summary: personalWorkspaceStore.generateDailySummary()
      });
      return true;
    }

    if (p === '/api/v1/mobile/today/sync' && method === 'POST') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'workspace.write' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!personalWorkspaceStore) {
        sendJson(res, 503, { error: 'personal_workspace_unavailable' });
        return true;
      }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const synced = personalWorkspaceStore.syncFromOfflineSnapshot(body.snapshot || body);
        sendJson(res, 200, { ok: true, workspace: synced.snapshot, ...synced });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'mobile_sync_failed') });
      }
      return true;
    }

    if (p === '/api/v1/mobile/ask' && method === 'POST') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'tasks.create' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      const prompt = scrubSecrets(String(body.prompt || '').trim()).slice(0, 1000);
      if (!prompt) {
        sendJson(res, 400, { error: 'prompt_required' });
        return true;
      }
      const requestedAgent = typeof body.agentId === 'string' ? body.agentId : 'terminal';
      const requestedAction = typeof body.action === 'string' ? body.action : 'status';
      const settings = deviceRegistry.getSettings();

      // Remote mutating actions require explicit approval card instead of silent execution
      const isMutation = !['status', 'list_sessions', 'list_windows', 'list_processes'].includes(requestedAction);
      if (isMutation && (auth.device.transport === 'remote-tunnel' || settings.requireApprovalForRemoteMutations)) {
        const created = deviceRegistry.createApprovalRequest({
          title: `Mobile request: ${prompt.slice(0, 80)}`,
          summary: `Device "${auth.device.label}" requested ${requestedAgent}.${requestedAction}`,
          tool: `maple_agent_${requestedAgent}`,
          riskRank: 2,
          target: requestedAction,
          requestedBy: auth.device.deviceId,
          executionPlan: {
            kind: 'specialist',
            agentId: requestedAgent,
            action: requestedAction,
            args: typeof body.args === 'object' && body.args ? body.args : {}
          }
        });
        sendJson(res, 202, {
          ok: true,
          status: 'WAITING_APPROVAL',
          approval: created.approval,
          message: 'Queued for explicit approval before executing on Windows host.'
        });
        return true;
      }

      if (agentOrchestrator) {
        const result = await agentOrchestrator.dispatch({
          agentId: requestedAgent,
          action: requestedAction,
          args: typeof body.args === 'object' && body.args ? body.args : {},
          clientId: auth.device.deviceId
        });
        sendJson(res, 200, { ok: true, status: result.status, result, receiptId: result.receiptId || null });
        return true;
      }

      sendJson(res, 200, {
        ok: true,
        status: 'COMPLETED',
        summary: personalWorkspaceStore ? personalWorkspaceStore.generateDailySummary() : null
      });
      return true;
    }

    if (p === '/api/v1/mobile/activity' && method === 'GET') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'activity.read' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      const approvals = deviceRegistry.listApprovals();
      const receipts = receiptStore && typeof receiptStore.listReceipts === 'function'
        ? receiptStore.listReceipts({ limit: 40 })
        : [];
      sendJson(res, 200, {
        ok: true,
        pendingApprovals: approvals.filter(a => a.status === 'pending'),
        approvals: approvals.slice(0, 40),
        receipts
      });
      return true;
    }

    const resolveMatch = p.match(/^\/api\/v1\/mobile\/approvals\/([^/]+)\/resolve$/);
    if (resolveMatch && method === 'POST') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'approvals.respond' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const actor = `${auth.device.label} (${auth.device.deviceId})`;
        const resolved = deviceRegistry.resolveApproval({
          approvalId: decodeURIComponent(resolveMatch[1]),
          decision: body.decision,
          resolvedBy: actor,
          note: body.note || ''
        });
        const executed = await executeApprovedPlan(resolved.approval, actor);
        sendJson(res, 200, {
          ok: true,
          receiptId: resolved.receiptId,
          approval: executed.approval,
          executionResult: executed.executionResult
        });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'approval_resolve_failed') });
      }
      return true;
    }

    // Unified Coding & Personal Agent mobile routes (strict Bearer mdev_... + device scopes)
    if (p === '/api/v1/mobile/agent/status' && method === 'GET') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken);
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!codingAgent) { sendJson(res, 503, { error: 'coding_agent_unavailable' }); return true; }
      sendJson(res, 200, {
        ok: true,
        ...codingAgent.getEngineStatus(),
        toolCount: unifiedToolHub ? unifiedToolHub.listTools({ scope: 'all' }).length : 0
      });
      return true;
    }

    if (p === '/api/v1/mobile/agent/sessions' && method === 'GET') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'tasks.create' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!codingAgent) { sendJson(res, 503, { error: 'coding_agent_unavailable' }); return true; }
      sendJson(res, 200, { ok: true, sessions: codingAgent.listSessions() });
      return true;
    }

    const mobileSessionMatch = p.match(/^\/api\/v1\/mobile\/agent\/sessions\/([a-z0-9_-]+)$/i);
    if (mobileSessionMatch) {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'tasks.create' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!codingAgent) { sendJson(res, 503, { error: 'coding_agent_unavailable' }); return true; }
      const sid = mobileSessionMatch[1];
      if (method === 'GET') {
        const session = codingAgent.getSession(sid);
        if (!session) { sendJson(res, 404, { ok: false, error: 'agent_session_not_found' }); return true; }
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

    if (p === '/api/v1/mobile/agent/ask' && method === 'POST') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'tasks.create' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!codingAgent) { sendJson(res, 503, { error: 'coding_agent_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      const text = scrubSecrets(String(body.text || body.prompt || '').trim()).slice(0, 4000);
      if (!text) {
        sendJson(res, 400, { ok: false, error: 'prompt_required' });
        return true;
      }
      try {
        const session = await codingAgent.sendMessage({
          sessionId: typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null,
          text,
          engineMode: typeof body.engineMode === 'string' ? body.engineMode : null,
          scope: typeof body.scope === 'string' ? body.scope : null,
          activeRepoPath: typeof body.activeRepoPath === 'string' ? body.activeRepoPath : null
        });
        sendJson(res, 200, { ok: true, session });
      } catch (err) {
        const code = scrubSecrets(err?.message || 'mobile_agent_ask_failed');
        const status = code === 'agent_session_not_found' ? 404 : (code === 'pending_approval_must_be_resolved_first' ? 409 : 400);
        sendJson(res, status, { ok: false, error: code });
      }
      return true;
    }

    const mobileAgentAprMatch = p.match(/^\/api\/v1\/mobile\/agent\/sessions\/([a-z0-9_-]+)\/approvals\/([a-z0-9_-]+)$/i);
    if (mobileAgentAprMatch && method === 'POST') {
      const auth = deviceRegistry.authenticateDeviceToken(rawToken, { requiredScope: 'approvals.respond' });
      if (!auth.ok) { sendJson(res, auth.status, { error: auth.error }); return true; }
      if (!codingAgent) { sendJson(res, 503, { error: 'coding_agent_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      const rawDecision = String(body.decision || '').trim().toLowerCase();
      const decision = (rawDecision === 'approve' || rawDecision === 'approved')
        ? 'approve'
        : ((rawDecision === 'deny' || rawDecision === 'denied') ? 'deny' : '');
      if (!decision) {
        sendJson(res, 400, { ok: false, error: 'decision_must_be_approved_or_denied' });
        return true;
      }
      try {
        const session = await codingAgent.resolveApproval({
          sessionId: mobileAgentAprMatch[1],
          approvalId: mobileAgentAprMatch[2],
          decision
        });
        sendJson(res, 200, { ok: true, session });
      } catch (err) {
        const code = scrubSecrets(err?.message || 'mobile_agent_approval_failed');
        const status = /not_found/.test(code) ? 404 : 400;
        sendJson(res, status, { ok: false, error: code });
      }
      return true;
    }

    sendJson(res, 404, { error: 'mobile_route_not_found' });
    return true;
  }

  async function handleOwnerRoute(req, res, urlObj) {
    const p = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (p === '/api/v1/connectivity/settings') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      if (method === 'GET') {
        sendJson(res, 200, { ok: true, settings: deviceRegistry.getSettings() });
        return true;
      }
      if (method === 'PATCH' || method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const updated = deviceRegistry.updateSettings(body);
          sendJson(res, 200, { ok: true, ...updated });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'connectivity_settings_failed') });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, PATCH' });
      return true;
    }

    if (p === '/api/v1/devices' && method === 'GET') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      const portMatch = String(req.headers.host || '').match(/:(\d+)/);
      const portNum = portMatch ? Number.parseInt(portMatch[1], 10) : 47823;
      sendJson(res, 200, {
        ok: true,
        settings: deviceRegistry.getSettings(),
        devices: deviceRegistry.listDevices(),
        lanEndpoints: typeof deviceRegistry.detectLanEndpoints === 'function'
          ? deviceRegistry.detectLanEndpoints(portNum)
          : []
      });
      return true;
    }

    if (p === '/api/v1/devices/pair-code' && method === 'POST') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const pairing = deviceRegistry.createPairingCode({
          label: body.label || 'Maple Android',
          platform: body.platform || 'android',
          transport: body.transport || 'local-wifi',
          scopes: body.scopes,
          hostHint: body.hostHint || `http://${req.headers.host || '127.0.0.1:47823'}`
        });
        sendJson(res, 201, { ok: true, pairing });
      } catch (err) {
        const msg = scrubSecrets(err?.message || 'pair_code_failed');
        sendJson(res, msg.includes('disabled') ? 403 : 400, { error: msg });
      }
      return true;
    }

    const delDevMatch = p.match(/^\/api\/v1\/devices\/([^/]+)$/);
    if (delDevMatch && method === 'DELETE') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      const out = deviceRegistry.revokeDevice(decodeURIComponent(delDevMatch[1]));
      sendJson(res, out.revoked ? 200 : 404, { ok: out.revoked, ...out });
      return true;
    }

    if (p === '/api/v1/approvals') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      if (method === 'GET') {
        const status = urlObj.searchParams.get('status') || null;
        sendJson(res, 200, { ok: true, approvals: deviceRegistry.listApprovals({ status }) });
        return true;
      }
      if (method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const created = deviceRegistry.createApprovalRequest(body);
          sendJson(res, 201, { ok: true, ...created });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'approval_create_failed') });
        }
        return true;
      }
      sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
      return true;
    }

    const ownerResolveMatch = p.match(/^\/api\/v1\/approvals\/([^/]+)\/resolve$/);
    if (ownerResolveMatch && method === 'POST') {
      if (!deviceRegistry) { sendJson(res, 503, { error: 'device_registry_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const out = deviceRegistry.resolveApproval({
          approvalId: decodeURIComponent(ownerResolveMatch[1]),
          decision: body.decision,
          resolvedBy: 'owner-control-center',
          note: body.note || ''
        });
        const executed = await executeApprovedPlan(out.approval, 'owner-control-center');
        sendJson(res, 200, {
          ok: true,
          receiptId: out.receiptId,
          approval: executed.approval,
          executionResult: executed.executionResult
        });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'approval_resolve_failed') });
      }
      return true;
    }

    return false;
  }

  return {
    handleMobileRoute,
    handleOwnerRoute
  };
}

module.exports = {
  createConnectivityRouteHandler
};
