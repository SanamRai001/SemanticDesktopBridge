'use strict';
// Dedicated Desktop Specialist Agent for Maple.
// Encapsulates Windows UI Automation / window observation / guarded desktop actions behind
// Maple's shared Specialist Agent contract with honest cross-platform capability reporting.
const { scrubSecrets } = require('../../provider-credential-store.cjs');

function createDesktopAgent({ gatewayRuntime = null, nocaController = null, platform = process.platform } = {}) {
  const windowsSupported = platform === 'win32';
  let activeWindowRef = null;
  let selectedWindowRef = null;

  async function dispatchDesktopTool(toolName, args) {
    if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
      return gatewayRuntime.dispatchAgentTool(toolName, args);
    }
    return null;
  }

  function getStatus() {
    return {
      id: 'desktop',
      name: 'Desktop Agent',
      domain: 'desktop',
      available: windowsSupported,
      platform,
      windowsSupported,
      nocaAttached: Boolean(nocaController),
      activeWindowRef,
      note: windowsSupported
        ? 'Windows UIA desktop inspection and owner-approved guarded mutations available.'
        : `Host platform is '${platform}'. Native Windows UIA controls activate on Windows hosts; read-only status checks remain active.`
    };
  }

  async function executeAction(action, args = {}) {
    if (action === 'status') {
      return { status: 'COMPLETED', ...getStatus() };
    }

    if (!windowsSupported) {
      return {
        status: 'BLOCKED',
        reason: 'windows_host_required_for_desktop_uia',
        platform,
        windowsSupported: false,
        guidance: 'Run Maple Gateway on Windows to inspect native application windows and execute guarded UIA controls.'
      };
    }

    if (action === 'list_windows') {
      if (nocaController && typeof nocaController.listWindows === 'function') {
        try {
          const appFilter = typeof args.app === 'string' && args.app.trim()
            ? args.app.trim()
            : (typeof args.windowTitle === 'string' && args.windowTitle.trim() ? args.windowTitle.trim() : null);
          const res = await nocaController.listWindows({ app: appFilter });
          return { status: 'COMPLETED', backend: 'noca', evidence: res };
        } catch (err) {
          return { status: 'FAILED', reason: scrubSecrets(err?.message || 'noca_list_windows_failed') };
        }
      }

      if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        const live = await dispatchDesktopTool('maple_desktop', { action: 'list' })
          .catch(err => ({ error: { message: err.message } }));
        if (!live) {
          return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
        }
        if (live.error) {
          return { status: 'FAILED', reason: scrubSecrets(live.error.message || 'desktop_observe_failed') };
        }
        const parsed = safeJsonParse(live?.result?.content?.[0]?.text);
        return {
          status: parsed?.status === 'BLOCKED' ? 'BLOCKED' : 'COMPLETED',
          backend: 'maple_desktop',
          evidence: parsed
        };
      }

      return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
    }

    if (action === 'observe_window') {
      if (nocaController && typeof nocaController.snapshot === 'function') {
        try {
          let rootId = typeof args.rootId === 'string' && args.rootId.trim()
            ? args.rootId.trim()
            : (activeWindowRef?.rootId || null);
          const wantApp = typeof args.app === 'string' && args.app.trim()
            ? args.app.trim()
            : (activeWindowRef?.app || null);
          const wantTitle = typeof args.windowTitle === 'string' && args.windowTitle.trim()
            ? args.windowTitle.trim()
            : (activeWindowRef?.windowTitle || null);

          if (!rootId && (wantApp || wantTitle) && typeof nocaController.listWindows === 'function') {
            const winRes = await nocaController.listWindows({ app: wantApp || null });
            const roots = Array.isArray(winRes?.roots) ? winRes.roots : [];
            const titleNeedle = wantTitle ? wantTitle.toLowerCase() : null;
            const match = (titleNeedle
              ? roots.find(r => typeof r?.title === 'string' && r.title.toLowerCase().includes(titleNeedle))
              : null) || roots[0] || null;
            if (match?.root_id) rootId = match.root_id;
          }

          const snap = await nocaController.snapshot({
            rootId,
            detail: args.detail === 'full' ? 'full' : 'controls_only',
            ...(args.maxNodes !== undefined ? { maxNodes: args.maxNodes } : {})
          });
          return { status: 'COMPLETED', backend: 'noca', evidence: snap };
        } catch (err) {
          return { status: 'FAILED', reason: scrubSecrets(err?.message || 'noca_observe_window_failed') };
        }
      }

      if (gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        const targetWindowRef = typeof args.windowRef === 'string' && args.windowRef.trim()
          ? args.windowRef.trim()
          : (activeWindowRef?.windowRef || null);

        if (targetWindowRef && selectedWindowRef !== targetWindowRef) {
          const selectRes = await dispatchDesktopTool('maple_desktop', {
            action: 'select',
            windowRef: targetWindowRef
          }).catch(err => ({ error: { message: err.message } }));
          if (!selectRes) {
            return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
          }
          if (selectRes.error) {
            return { status: 'FAILED', reason: scrubSecrets(selectRes.error.message || 'desktop_select_failed') };
          }
          const selectParsed = safeJsonParse(selectRes?.result?.content?.[0]?.text);
          if (selectParsed?.status === 'BLOCKED') {
            return { status: 'BLOCKED', backend: 'maple_desktop', evidence: selectParsed };
          }
          selectedWindowRef = targetWindowRef;
        }

        const live = await dispatchDesktopTool('maple_desktop', { action: 'inspect' })
          .catch(err => ({ error: { message: err.message } }));
        if (!live) {
          return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
        }
        if (live.error) {
          return { status: 'FAILED', reason: scrubSecrets(live.error.message || 'desktop_observe_failed') };
        }
        const parsed = safeJsonParse(live?.result?.content?.[0]?.text);
        return {
          status: parsed?.status === 'BLOCKED' ? 'BLOCKED' : 'COMPLETED',
          backend: 'maple_desktop',
          evidence: parsed
        };
      }

      return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
    }

    if (action === 'select_window') {
      const hasTitle = typeof args.windowTitle === 'string' ? args.windowTitle.trim().length > 0 : Boolean(args.windowTitle);
      const hasHwnd = args.hwnd !== undefined && args.hwnd !== null && String(args.hwnd).trim().length > 0;
      const hasRootId = typeof args.rootId === 'string' && args.rootId.trim().length > 0;
      const hasWindowRef = typeof args.windowRef === 'string' && args.windowRef.trim().length > 0;
      const hasApp = typeof args.app === 'string' && args.app.trim().length > 0;
      if (!hasTitle && !hasHwnd && !hasRootId && !hasWindowRef && !hasApp) {
        return { status: 'FAILED', reason: 'window_identifier_required' };
      }
      const nextWindowRef = hasWindowRef ? args.windowRef.trim() : null;
      if (selectedWindowRef !== nextWindowRef) {
        selectedWindowRef = null;
      }
      activeWindowRef = {
        hwnd: hasHwnd ? args.hwnd : null,
        windowRef: nextWindowRef,
        rootId: hasRootId ? args.rootId.trim() : null,
        app: hasApp ? scrubSecrets(args.app.trim()).slice(0, 128) : null,
        windowTitle: hasTitle ? scrubSecrets(String(args.windowTitle)).slice(0, 160) : null,
        selectedAt: new Date().toISOString()
      };
      return { status: 'COMPLETED', activeWindowRef };
    }

    if (action === 'guarded_action') {
      return {
        status: 'BLOCKED',
        reason: 'fresh_owner_approval_required_for_desktop_mutation',
        activeWindowRef,
        guidance: 'Desktop UIA input mutations require a fresh Rank 3/4 local owner consent dialog on Windows.'
      };
    }

    if (action === 'release') {
      if (selectedWindowRef && gatewayRuntime && typeof gatewayRuntime.dispatchAgentTool === 'function') {
        await dispatchDesktopTool('maple_desktop', { action: 'release' }).catch(() => null);
      }
      activeWindowRef = null;
      selectedWindowRef = null;
      return { status: 'COMPLETED', released: true };
    }

    return { status: 'FAILED', reason: `unknown_desktop_action:${action}` };
  }

  function cancelAll() {
    activeWindowRef = null;
    selectedWindowRef = null;
  }

  return Object.freeze({
    id: 'desktop',
    name: 'Desktop Agent',
    domain: 'desktop',
    riskRanks: Object.freeze({
      status: 0,
      list_windows: 1,
      observe_window: 1,
      select_window: 2,
      release: 1,
      guarded_action: 3
    }),
    capabilities: ['status', 'list_windows', 'observe_window', 'select_window', 'guarded_action', 'release'],
    getStatus,
    executeAction,
    cancelAll
  });
}

function safeJsonParse(str) {
  if (typeof str !== 'string') return null;
  try {
    return JSON.parse(str);
  } catch {
    return { text: scrubSecrets(str.slice(0, 500)) };
  }
}

module.exports = {
  createDesktopAgent
};
