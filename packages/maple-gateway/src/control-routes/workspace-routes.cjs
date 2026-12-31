'use strict';
// Phase 4 Control API Routes:
// - My Maple Personal Workspace (/api/v1/workspace/*)
// - Scheduled Workflows (/api/v1/workflows/*)
// - Transparent Provider Fallback Preview (/api/v1/providers/fallback-preview)
const { scrubSecrets } = require('../provider-credential-store.cjs');

function createWorkspaceRouteHandler({
  personalWorkspaceStore = null,
  workflowScheduler = null,
  projectionStore = null,
  providerRouter = null,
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

  return async function handleWorkspaceRoute(req, res, urlObj) {
    const p = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    // --- Transparent Provider Fallback Chain Preview (F7) ---
    if (p === '/api/v1/providers/fallback-preview') {
      if (method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return true;
      }
      if (!providerRouter || typeof providerRouter.selectCandidates !== 'function') {
        sendJson(res, 200, {
          ok: true,
          available: false,
          candidates: [],
          blockedReasons: ['provider_router_not_attached'],
          costPolicy: null
        });
        return true;
      }
      const providerId = urlObj.searchParams.get('providerId') || null;
      const allowFallback = urlObj.searchParams.get('allowFallback') !== 'false';
      const capParam = urlObj.searchParams.get('capabilities') || '';
      const requiredCapabilities = capParam ? capParam.split(',').map(s => s.trim()).filter(Boolean) : [];
      const plan = providerRouter.selectCandidates({ providerId, requiredCapabilities, allowFallback });
      sendJson(res, 200, {
        ok: true,
        available: true,
        allowFallback,
        candidates: (plan.candidates || []).map((c, idx) => ({
          order: idx + 1,
          providerId: c.provider?.providerId || c.providerId || 'unknown',
          name: c.provider?.name || c.provider?.providerId || 'Provider',
          kind: c.provider?.kind || 'unknown',
          model: c.provider?.defaultModel || null,
          pricingTier: c.provider?.pricingTier || (c.provider?.isLocal ? 'local_free' : 'paid'),
          isLocal: Boolean(c.provider?.isLocal),
          credentialLabel: c.credential?.label || null
        })),
        blockedReasons: plan.blockedReasons || [],
        costPolicy: plan.costPolicy || null
      });
      return true;
    }

    // --- My Maple Personal Workspace (F4) ---
    if (p.startsWith('/api/v1/workspace')) {
      if (!personalWorkspaceStore) {
        sendJson(res, 503, { error: 'personal_workspace_unavailable' });
        return true;
      }

      if (p === '/api/v1/workspace/snapshot' && method === 'GET') {
        const projections = projectionStore && typeof projectionStore.getProjection === 'function'
          ? projectionStore.getProjection()
          : {
            schema: 'maple.inbox-calendar-projection/1',
            calendarEvents: [],
            emailHighlights: [],
            lastSyncAt: null,
            syncStatus: 'not_connected',
            lastError: null
          };
        const upcomingWorkflows = workflowScheduler && typeof workflowScheduler.listUpcomingWorkflows === 'function'
          ? workflowScheduler.listUpcomingWorkflows(5)
          : [];
        sendJson(res, 200, {
          ok: true,
          workspace: personalWorkspaceStore.getSnapshot(),
          projections,
          upcomingWorkflows
        });
        return true;
      }

      if (p === '/api/v1/workspace/summary' && method === 'GET') {
        sendJson(res, 200, { ok: true, summary: personalWorkspaceStore.generateDailySummary() });
        return true;
      }

      if (p === '/api/v1/workspace/search' && method === 'GET') {
        const q = urlObj.searchParams.get('q') || '';
        const limit = Number.parseInt(urlObj.searchParams.get('limit') || '25', 10) || 25;
        sendJson(res, 200, { ok: true, query: q, results: personalWorkspaceStore.searchWorkspace(q, { limit }) });
        return true;
      }

      if (p === '/api/v1/workspace/sync' && method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const synced = personalWorkspaceStore.syncFromOfflineSnapshot(body.snapshot || body);
          sendJson(res, 200, { ok: true, ...synced });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'workspace_sync_failed') });
        }
        return true;
      }

      if (p === '/api/v1/workspace/today' && (method === 'PUT' || method === 'POST' || method === 'PATCH')) {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const saved = personalWorkspaceStore.updateToday(body);
          sendJson(res, 200, { ok: true, ...saved });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'today_update_failed') });
        }
        return true;
      }

      const entityRoutes = [
        { base: '/api/v1/workspace/tasks', upsert: 'upsertTask', del: 'deleteTask' },
        { base: '/api/v1/workspace/goals', upsert: 'upsertGoal', del: 'deleteGoal' },
        { base: '/api/v1/workspace/projects', upsert: 'upsertProject', del: 'deleteProject' },
        { base: '/api/v1/workspace/notes', upsert: 'upsertNote', del: 'deleteNote' },
        { base: '/api/v1/workspace/learning', upsert: 'upsertLearningPlan', del: 'deleteLearningPlan' },
        { base: '/api/v1/workspace/habits', upsert: 'upsertHabit', del: 'deleteHabit' },
        { base: '/api/v1/workspace/reminders', upsert: 'upsertReminder', del: 'deleteReminder' }
      ];

      for (const spec of entityRoutes) {
        if (p === spec.base && method === 'POST') {
          const body = await readJson(req, res);
          if (!body) return true;
          try {
            const saved = personalWorkspaceStore[spec.upsert](body);
            sendJson(res, 201, { ok: true, ...saved });
          } catch (err) {
            sendJson(res, 400, { error: scrubSecrets(err?.message || 'workspace_save_failed') });
          }
          return true;
        }
        if (p.startsWith(spec.base + '/') && method === 'DELETE') {
          const id = decodeURIComponent(p.slice(spec.base.length + 1));
          if (!id || id.includes('/')) continue;
          const out = personalWorkspaceStore[spec.del](id);
          sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
          return true;
        }
      }

      const checkinMatch = p.match(/^\/api\/v1\/workspace\/habits\/([^/]+)\/checkin$/);
      if (checkinMatch && method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const out = personalWorkspaceStore.toggleHabitCheckin(decodeURIComponent(checkinMatch[1]), body.dateKey || null);
          sendJson(res, 200, { ok: true, ...out });
        } catch (err) {
          sendJson(res, 404, { error: scrubSecrets(err?.message || 'habit_checkin_failed') });
        }
        return true;
      }

      if (p === '/api/v1/workspace/reviews' && method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const saved = personalWorkspaceStore.saveReview(body);
          sendJson(res, 201, { ok: true, ...saved });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'review_save_failed') });
        }
        return true;
      }

      sendJson(res, 404, { error: 'workspace_route_not_found' });
      return true;
    }

    // --- Scheduled Workflows (F7) ---
    if (p.startsWith('/api/v1/workflows')) {
      if (!workflowScheduler) {
        sendJson(res, 503, { error: 'workflow_scheduler_unavailable' });
        return true;
      }

      if (p === '/api/v1/workflows' && method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          workflows: workflowScheduler.listWorkflows(),
          ticker: typeof workflowScheduler.getTickerStatus === 'function' ? workflowScheduler.getTickerStatus() : null
        });
        return true;
      }

      if (p === '/api/v1/workflows' && method === 'POST') {
        const body = await readJson(req, res);
        if (!body) return true;
        try {
          const saved = workflowScheduler.upsertWorkflow(body);
          sendJson(res, 201, { ok: true, ...saved });
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'workflow_save_failed') });
        }
        return true;
      }

      if (p === '/api/v1/workflows/tick' && method === 'POST') {
        const out = await workflowScheduler.tickDueWorkflows();
        sendJson(res, 200, { ok: true, ...out });
        return true;
      }

      const runMatch = p.match(/^\/api\/v1\/workflows\/([^/]+)\/run$/);
      if (runMatch && method === 'POST') {
        try {
          const out = await workflowScheduler.runWorkflow(decodeURIComponent(runMatch[1]), { trigger: 'manual' });
          sendJson(res, 200, out);
        } catch (err) {
          sendJson(res, 400, { error: scrubSecrets(err?.message || 'workflow_run_failed') });
        }
        return true;
      }

      const delMatch = p.match(/^\/api\/v1\/workflows\/([^/]+)$/);
      if (delMatch && method === 'DELETE') {
        const out = workflowScheduler.deleteWorkflow(decodeURIComponent(delMatch[1]));
        sendJson(res, out.deleted ? 200 : 404, { ok: out.deleted, ...out });
        return true;
      }

      sendJson(res, 404, { error: 'workflow_route_not_found' });
      return true;
    }

    return false;
  };
}

module.exports = {
  createWorkspaceRouteHandler
};
