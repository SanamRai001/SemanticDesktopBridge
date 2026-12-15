'use strict';
// Dedicated Browser Specialist Agent for Maple.
// Coordinates managed isolated browser sessions (Playwright) and paired existing-browser
// tabs behind Maple's shared Specialist Agent contract with strict URL scheme validation.
const crypto = require('node:crypto');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

function validateNavigableUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('invalid_browser_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('unsupported_browser_url_scheme');
  }
  if (u.username || u.password) {
    throw new Error('browser_url_credentials_forbidden');
  }
  return u.toString();
}

function createBrowserAgent({ gatewayRuntime = null } = {}) {
  const sessionTrackers = new Map();

  async function dispatchBrowserTool(actionArgs) {
    if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
      return gatewayRuntime.dispatchAgentTool('maple_browser', actionArgs);
    }
    return null;
  }

  function getStatus() {
    return {
      id: 'browser',
      name: 'Browser Agent',
      domain: 'browser',
      available: true,
      managedRuntimeAttached: Boolean(gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function'),
      trackedSessions: [...sessionTrackers.values()]
    };
  }

  async function executeAction(action, args = {}) {
    if (action === 'status') {
      const live = await dispatchBrowserTool({ action: 'status' }).catch(() => null);
      return {
        status: 'COMPLETED',
        ...getStatus(),
        liveGatewayBrowser: live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null
      };
    }

    if (action === 'open_session' || action === 'navigate') {
      const cleanUrl = validateNavigableUrl(args.url);
      const sessionId = args.sessionId || `brw_${crypto.randomBytes(6).toString('hex')}`;
      const live = await dispatchBrowserTool({
        action: action === 'open_session' ? 'open' : 'navigate',
        url: cleanUrl,
        ...(args.sessionId ? { sessionId: args.sessionId } : {})
      }).catch(err => ({ error: { message: err.message } }));

      const entry = {
        sessionId,
        url: cleanUrl,
        mode: live && !live.error ? 'managed-playwright' : 'contract-tracked',
        updatedAt: new Date().toISOString()
      };
      sessionTrackers.set(sessionId, entry);

      if (live && live.error) {
        return {
          status: 'FAILED',
          reason: scrubSecrets(live.error.message || 'browser_runtime_error'),
          session: entry
        };
      }
      const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
      return {
        status: parsed?.status === 'BLOCKED' ? 'BLOCKED' : 'COMPLETED',
        session: entry,
        evidence: parsed || { verifiedUrl: cleanUrl, note: 'Session recorded via BrowserAgent contract' }
      };
    }

    if (action === 'observe_dom' || action === 'verify_dom') {
      const selector = typeof args.selector === 'string' && args.selector.trim() ? args.selector.trim().slice(0, 200) : 'body';
      const expectedText = typeof args.expectedText === 'string' ? args.expectedText.slice(0, 400) : undefined;
      const live = await dispatchBrowserTool({
        action: action === 'verify_dom' ? 'verify_dom' : 'read',
        ...(args.sessionId ? { sessionId: args.sessionId } : {}),
        selector,
        ...(expectedText !== undefined ? { expectedText } : {})
      }).catch(err => ({ error: { message: err.message } }));

      if (!live) {
        return {
          status: 'UNKNOWN',
          reason: 'browser_runtime_not_attached',
          selector
        };
      }
      if (live.error) {
        return { status: 'FAILED', reason: scrubSecrets(live.error.message || 'dom_observe_failed'), selector };
      }
      const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
      return {
        status: parsed?.status === 'BLOCKED' ? 'BLOCKED' : 'COMPLETED',
        selector,
        evidence: parsed || { ok: true }
      };
    }

    if (action === 'list_sessions') {
      return { status: 'COMPLETED', sessions: [...sessionTrackers.values()] };
    }

    if (action === 'close_session') {
      const removed = sessionTrackers.delete(args.sessionId);
      if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function' && args.sessionId) {
        await dispatchBrowserTool({ action: 'close', sessionId: args.sessionId }).catch(() => null);
      }
      return { status: removed ? 'COMPLETED' : 'FAILED', closed: removed, sessionId: args.sessionId || null };
    }

    return { status: 'FAILED', reason: `unknown_browser_action:${action}` };
  }

  function cancelAll() {
    sessionTrackers.clear();
  }

  return Object.freeze({
    id: 'browser',
    name: 'Browser Agent',
    domain: 'browser',
    riskRanks: Object.freeze({
      status: 0,
      list_sessions: 0,
      observe_dom: 1,
      verify_dom: 1,
      open_session: 2,
      navigate: 2,
      close_session: 1
    }),
    capabilities: ['status', 'list_sessions', 'open_session', 'navigate', 'observe_dom', 'verify_dom', 'close_session'],
    getStatus,
    executeAction,
    cancelAll
  });
}

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return { text: scrubSecrets(String(str || '').slice(0, 500)) };
  }
}

module.exports = {
  createBrowserAgent,
  validateNavigableUrl
};
