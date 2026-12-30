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

function isValidExpectedText(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\x00-\x1f\x7f]/.test(value);
}

function createBrowserAgent({ gatewayRuntime = null, nocaBrowserController = null } = {}) {
  const sessionTrackers = new Map();

  async function dispatchBrowserTool(actionArgs) {
    if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
      return gatewayRuntime.dispatchAgentTool('maple_browser', actionArgs);
    }
    return null;
  }

  function findManagedSession(sessionId = null) {
    if (sessionId) {
      const entry = sessionTrackers.get(sessionId);
      return entry && entry.pageId && Number.isInteger(entry.nextRequestId) ? entry : null;
    }
    const managed = [...sessionTrackers.values()].filter(
      s => s && s.mode === 'managed-playwright' && s.pageId && Number.isInteger(s.nextRequestId)
    );
    return managed.length === 1 ? managed[0] : null;
  }

  function getStatus() {
    return {
      id: 'browser',
      name: 'Browser Agent',
      domain: 'browser',
      available: true,
      nocaBrowserAttached: Boolean(nocaBrowserController),
      managedRuntimeAttached: Boolean(gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function'),
      trackedSessions: [...sessionTrackers.values()]
    };
  }

  async function executeAction(action, args = {}) {
    if (action === 'status') {
      if (nocaBrowserController && typeof nocaBrowserController.getStatus === 'function') {
        const st = await nocaBrowserController.getStatus().catch(() => null);
        return {
          status: 'COMPLETED',
          ...getStatus(),
          liveNocaBrowser: st
        };
      }
      const managed = findManagedSession(args.sessionId || null);
      let liveGatewayBrowser = null;
      if (managed && gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        const reqId = managed.nextRequestId;
        const live = await dispatchBrowserTool({
          action: 'status',
          sessionId: managed.sessionId,
          pageId: managed.pageId,
          requestId: reqId
        }).catch(() => null);
        if (live && !live.error) {
          const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
          managed.nextRequestId = parsed?.nextRequestId ?? (reqId + 1);
          managed.updatedAt = new Date().toISOString();
          liveGatewayBrowser = parsed;
        }
      }
      return {
        status: 'COMPLETED',
        ...getStatus(),
        liveGatewayBrowser
      };
    }

    if (action === 'open_session' || action === 'navigate') {
      const cleanUrl = validateNavigableUrl(args.url);

      if (nocaBrowserController && typeof nocaBrowserController.navigate === 'function') {
        const res = await nocaBrowserController.navigate({
          url: cleanUrl,
          sessionId: args.sessionId || null,
          clientId: args.clientId || null,
          ownerApproved: args.ownerApproved === true,
          includeState: args.includeState !== false
        }).catch(err => ({
          ok: false,
          status: 'FAILED',
          reason: err?.message || 'noca_browser_navigate_failed'
        }));

        const sessionId = res?.sessionId || args.sessionId || `brw_${crypto.randomBytes(6).toString('hex')}`;
        const entry = {
          sessionId,
          url: res?.url || cleanUrl,
          mode: 'noca-browser',
          updatedAt: new Date().toISOString()
        };
        sessionTrackers.set(sessionId, entry);

        if (!res?.ok) {
          return res?.status === 'DENIED'
            ? { status: 'BLOCKED', reason: res.reason || 'noca_browser_denied', session: entry }
            : { status: 'FAILED', reason: scrubSecrets(res?.reason || res?.message || 'noca_browser_navigate_failed'), session: entry };
        }
        return {
          status: 'COMPLETED',
          session: entry,
          evidence: res
        };
      }

      if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        const u = new URL(cleanUrl);
        const relPath = (u.pathname || '/') + u.search;
        const isLocalhostHttp = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
        const normalizedOrigin = isLocalhostHttp
          ? `http://127.0.0.1:${u.port || '80'}`
          : u.origin;
        const isPublicHttps = u.protocol === 'https:' && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost';

        const prev = args.sessionId ? sessionTrackers.get(args.sessionId) : null;
        if (
          action === 'navigate'
          && prev
          && prev.pageId
          && Number.isInteger(prev.nextRequestId)
          && prev.origin === normalizedOrigin
        ) {
          const reqId = prev.nextRequestId;
          const live = await dispatchBrowserTool({
            action: 'step',
            sessionId: prev.sessionId,
            pageId: prev.pageId,
            requestId: reqId,
            step: { op: 'navigate', path: relPath }
          }).catch(err => ({ error: { message: err.message } }));

          if (live && live.error) {
            return {
              status: 'FAILED',
              reason: scrubSecrets(live.error.message || 'browser_runtime_error'),
              session: prev
            };
          }
          const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
          prev.nextRequestId = parsed?.nextRequestId ?? (reqId + 1);
          prev.url = cleanUrl;
          prev.updatedAt = new Date().toISOString();
          if (parsed?.status === 'BLOCKED' || parsed?.status === 'DENIED') {
            return {
              status: 'BLOCKED',
              reason: parsed.reason || 'browser_navigate_blocked',
              session: prev,
              evidence: parsed
            };
          }
          if (parsed?.status === 'FAILED' || parsed?.status === 'UNKNOWN') {
            return {
              status: 'FAILED',
              reason: parsed.reason || parsed?.step?.reason || 'browser_navigate_failed',
              session: prev,
              evidence: parsed
            };
          }
          return {
            status: 'COMPLETED',
            session: prev,
            evidence: parsed || { verifiedUrl: cleanUrl }
          };
        }

        const live = await dispatchBrowserTool({
          action: 'open',
          origin: normalizedOrigin,
          path: relPath,
          writePaths: Array.isArray(args.writePaths) ? args.writePaths : [],
          ...(isPublicHttps ? { publicWeb: { additionalOrigins: [], assetOrigins: [] } } : {})
        }).catch(err => ({ error: { message: err.message } }));

        if (live && live.error) {
          const fallbackId = args.sessionId || `brw_${crypto.randomBytes(6).toString('hex')}`;
          const entry = {
            sessionId: fallbackId,
            url: cleanUrl,
            origin: normalizedOrigin,
            mode: 'managed-playwright',
            updatedAt: new Date().toISOString()
          };
          sessionTrackers.set(fallbackId, entry);
          return {
            status: 'FAILED',
            reason: scrubSecrets(live.error.message || 'browser_runtime_error'),
            session: entry
          };
        }

        const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
        const sessionId = parsed?.sessionId || args.sessionId || `brw_${crypto.randomBytes(6).toString('hex')}`;
        const entry = {
          sessionId,
          url: cleanUrl,
          origin: normalizedOrigin,
          ...(parsed?.pageId ? { pageId: parsed.pageId } : {}),
          ...(parsed?.pageId ? { nextRequestId: parsed?.nextRequestId ?? 2 } : {}),
          mode: 'managed-playwright',
          updatedAt: new Date().toISOString()
        };
        sessionTrackers.set(sessionId, entry);

        if (parsed?.status === 'BLOCKED' || parsed?.status === 'DENIED') {
          return {
            status: 'BLOCKED',
            reason: parsed.reason || 'browser_session_blocked',
            session: entry,
            evidence: parsed
          };
        }
        if (parsed?.status === 'FAILED' || parsed?.status === 'UNKNOWN') {
          return {
            status: 'FAILED',
            reason: parsed.reason || 'browser_open_failed',
            session: entry,
            evidence: parsed
          };
        }
        return {
          status: 'COMPLETED',
          session: entry,
          evidence: parsed || { verifiedUrl: cleanUrl }
        };
      }

      const sessionId = args.sessionId || `brw_${crypto.randomBytes(6).toString('hex')}`;
      const entry = {
        sessionId,
        url: cleanUrl,
        mode: 'contract-tracked',
        updatedAt: new Date().toISOString()
      };
      sessionTrackers.set(sessionId, entry);
      return {
        status: 'COMPLETED',
        session: entry,
        evidence: { verifiedUrl: cleanUrl, note: 'Session recorded via BrowserAgent contract' }
      };
    }

    if (action === 'observe_dom' || action === 'verify_dom') {
      const selector = typeof args.selector === 'string' && args.selector.trim() ? args.selector.trim().slice(0, 200) : 'body';
      const expectedText = args.expectedText;

      if (nocaBrowserController && typeof nocaBrowserController.act === 'function') {
        let targetSessionId = args.sessionId || null;
        if (args.url !== undefined && args.url !== null && String(args.url).trim() !== '') {
          const cleanUrl = validateNavigableUrl(args.url);
          if (typeof nocaBrowserController.navigate !== 'function') {
            return { status: 'FAILED', reason: 'noca_browser_navigate_unavailable', selector };
          }
          const navRes = await nocaBrowserController.navigate({
            url: cleanUrl,
            sessionId: targetSessionId,
            clientId: args.clientId || null,
            ownerApproved: args.ownerApproved === true,
            includeState: false
          }).catch(err => ({
            ok: false,
            status: 'FAILED',
            reason: err?.message || 'noca_browser_navigate_failed'
          }));
          if (!navRes?.ok) {
            return navRes?.status === 'DENIED'
              ? { status: 'BLOCKED', reason: navRes.reason || 'noca_browser_denied', selector }
              : { status: 'FAILED', reason: scrubSecrets(navRes?.reason || navRes?.message || 'noca_browser_navigate_failed'), selector };
          }
          targetSessionId = navRes.sessionId || targetSessionId;
          if (targetSessionId) {
            sessionTrackers.set(targetSessionId, {
              sessionId: targetSessionId,
              url: navRes.url || cleanUrl,
              mode: 'noca-browser',
              updatedAt: new Date().toISOString()
            });
          }
        }

        const actRes = await nocaBrowserController.act({
          action: args.includeElements === true ? 'get_state' : 'get_content',
          sessionId: targetSessionId
        }).catch(err => ({
          ok: false,
          status: 'FAILED',
          reason: err?.message || 'noca_browser_observe_failed'
        }));

        if (!actRes?.ok) {
          return actRes?.status === 'DENIED'
            ? { status: 'BLOCKED', reason: actRes.reason || 'noca_browser_denied', selector }
            : { status: 'FAILED', reason: scrubSecrets(actRes?.reason || actRes?.message || 'noca_browser_observe_failed'), selector };
        }

        if (action === 'verify_dom' && typeof expectedText === 'string') {
          const haystack = [
            typeof actRes.result === 'string' ? actRes.result : JSON.stringify(actRes.result || ''),
            actRes.state ? JSON.stringify(actRes.state) : ''
          ].join('\n');
          if (!haystack.includes(expectedText)) {
            return {
              status: 'FAILED',
              reason: 'expected_text_not_found',
              selector,
              evidence: actRes
            };
          }
        }

        return {
          status: 'COMPLETED',
          selector,
          evidence: actRes
        };
      }

      if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        const managed = findManagedSession(args.sessionId || null);
        if (!managed) {
          return {
            status: 'FAILED',
            reason: 'browser_session_not_open',
            selector
          };
        }
        if (action === 'verify_dom' && expectedText !== undefined && !isValidExpectedText(expectedText)) {
          return {
            status: 'FAILED',
            reason: 'invalid_expected_text',
            selector
          };
        }

        const reqId = managed.nextRequestId;
        const step = action === 'verify_dom' && expectedText !== undefined
          ? {
              op: 'expect_text',
              role: typeof args.role === 'string' && args.role.trim() ? args.role.trim() : 'main',
              name: typeof args.name === 'string' ? args.name : '',
              text: expectedText
            }
          : { op: 'observe' };

        const live = await dispatchBrowserTool({
          action: 'step',
          sessionId: managed.sessionId,
          pageId: managed.pageId,
          requestId: reqId,
          step
        }).catch(err => ({ error: { message: err.message } }));

        if (live && live.error) {
          return { status: 'FAILED', reason: scrubSecrets(live.error.message || 'dom_observe_failed'), selector };
        }
        const parsed = live?.result?.content?.[0]?.text ? safeJsonParse(live.result.content[0].text) : null;
        managed.nextRequestId = parsed?.nextRequestId ?? (reqId + 1);
        managed.updatedAt = new Date().toISOString();

        if (parsed?.status === 'BLOCKED' || parsed?.status === 'DENIED') {
          return {
            status: 'BLOCKED',
            reason: parsed.reason || 'dom_observe_blocked',
            selector,
            evidence: parsed
          };
        }
        if (parsed?.status === 'FAILED' || parsed?.status === 'UNKNOWN') {
          return {
            status: 'FAILED',
            reason: parsed.reason || parsed?.step?.reason || 'dom_observe_failed',
            selector,
            evidence: parsed
          };
        }
        return {
          status: 'COMPLETED',
          selector,
          evidence: parsed || { ok: true }
        };
      }

      return {
        status: 'UNKNOWN',
        reason: 'browser_runtime_not_attached',
        selector
      };
    }

    if (action === 'list_sessions') {
      return { status: 'COMPLETED', sessions: [...sessionTrackers.values()] };
    }

    if (action === 'close_session') {
      const tracked = args.sessionId ? sessionTrackers.get(args.sessionId) : null;
      if (nocaBrowserController && typeof nocaBrowserController.tabs === 'function' && args.sessionId) {
        await nocaBrowserController.tabs({ action: 'cleanup', sessionId: args.sessionId }).catch(() => null);
      } else if (
        gatewayRuntime
        && typeof gatewayRuntime.dispatchAgentTool === 'function'
        && tracked?.pageId
        && Number.isInteger(tracked.nextRequestId)
      ) {
        await dispatchBrowserTool({
          action: 'close',
          sessionId: tracked.sessionId,
          pageId: tracked.pageId,
          requestId: tracked.nextRequestId
        }).catch(() => null);
      }
      const removed = sessionTrackers.delete(args.sessionId);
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
