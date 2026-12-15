'use strict';
// Dedicated Desktop Specialist Agent for Maple.
// Encapsulates Windows UI Automation / window observation / guarded desktop actions behind
// Maple's shared Specialist Agent contract with honest cross-platform capability reporting.
const { scrubSecrets } = require('../../provider-credential-store.cjs');

function createDesktopAgent({ gatewayRuntime = null, platform = process.platform } = {}) {
  const windowsSupported = platform === 'win32';
  let activeWindowRef = null;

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

    if (action === 'list_windows' || action === 'observe_window') {
      const live = await dispatchDesktopTool('maple_desktop_observe', {
        action: action === 'list_windows' ? 'list' : 'observe',
        ...(args.windowTitle ? { windowTitle: String(args.windowTitle).slice(0, 160) } : {})
      }).catch(err => ({ error: { message: err.message } }));

      if (!live) {
        return { status: 'UNKNOWN', reason: 'desktop_runtime_not_attached' };
      }
      if (live.error) {
        return { status: 'FAILED', reason: scrubSecrets(live.error.message || 'desktop_observe_failed') };
      }
      const parsed = safeJsonParse(live?.result?.content?.[0]?.text);
      return {
        status: parsed?.status === 'BLOCKED' ? 'BLOCKED' : 'COMPLETED',
        evidence: parsed
      };
    }

    if (action === 'select_window') {
      if (!args.windowTitle && !args.hwnd) {
        return { status: 'FAILED', reason: 'window_identifier_required' };
      }
      activeWindowRef = {
        hwnd: args.hwnd || null,
        windowTitle: args.windowTitle ? scrubSecrets(String(args.windowTitle)).slice(0, 160) : null,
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
      activeWindowRef = null;
      return { status: 'COMPLETED', released: true };
    }

    return { status: 'FAILED', reason: `unknown_desktop_action:${action}` };
  }

  function cancelAll() {
    activeWindowRef = null;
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
