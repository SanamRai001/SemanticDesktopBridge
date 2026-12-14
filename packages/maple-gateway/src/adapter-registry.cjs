'use strict';
// Lightweight internal Adapter Registry unifying Maple's local execution capabilities
// (dev workspace, terminal jobs, managed/existing browser, desktop UIA, outbound MCP)
// behind a uniform manifest & live preflight/health contract for Control Center and CLI.
const fs = require('node:fs');
const path = require('node:path');

function checkPlaywrightAvailable() {
  try {
    require.resolve('playwright');
    return true;
  } catch {
    try {
      require.resolve('playwright-core');
      return true;
    } catch {
      return false;
    }
  }
}

function checkObserverScripts() {
  const candidates = [
    path.resolve(__dirname, '..', 'scripts', 'observe-ui.ps1'),
    path.resolve(__dirname, '..', '..', '..', 'scripts', 'observe-ui.ps1')
  ];
  const observePath = candidates.find(p => fs.existsSync(p)) || null;
  const inspectCandidates = [
    path.resolve(__dirname, '..', 'scripts', 'inspect-ui.ps1'),
    path.resolve(__dirname, '..', '..', '..', 'scripts', 'inspect-ui.ps1')
  ];
  const inspectPath = inspectCandidates.find(p => fs.existsSync(p)) || null;
  return { observePath, inspectPath };
}

function createAdapterRegistry({
  policyStore = null,
  listDiscoveredRepos = null,
  httpDevWritesEnabled = false,
  outboundMcpManager = null
} = {}) {
  function getFeatureState(name) {
    try {
      const snap = policyStore?.getSnapshot?.();
      return snap?.features?.[name] || 'unknown';
    } catch {
      return 'unknown';
    }
  }

  const adapters = [
    {
      id: 'dev-workspace',
      name: 'Repository & Filesystem',
      domain: 'developer',
      description: 'Scoped repository read, search, diff, branch, and authorized write operations.',
      capabilities: ['dev.read', 'dev.search', 'dev.write', 'dev.git_commit'],
      checkHealth() {
        let repoCount = 0;
        try {
          const inv = typeof listDiscoveredRepos === 'function' ? listDiscoveredRepos() : null;
          repoCount = Array.isArray(inv?.repos) ? inv.repos.length : 0;
        } catch {}
        return {
          status: 'ready',
          detail: `${repoCount} discovered repos · HTTP dev writes ${httpDevWritesEnabled ? 'enabled' : 'disabled'}`,
          metrics: { repoCount, httpDevWritesEnabled }
        };
      }
    },
    {
      id: 'terminal-jobs',
      name: 'Bounded Terminal & Tests',
      domain: 'developer',
      description: 'Recipe-pinned test execution and bounded command jobs with durable logs.',
      capabilities: ['dev.run_tests', 'terminal.exec'],
      checkHealth() {
        const state = getFeatureState('terminal');
        return {
          status: state === 'disabled' ? 'disabled' : 'ready',
          detail: `Terminal policy: ${state}`,
          metrics: { featureState: state }
        };
      }
    },
    {
      id: 'managed-browser',
      name: 'Managed Browser Sessions',
      domain: 'browser',
      description: 'Isolated headless/headed Playwright sessions with domain policy enforcement.',
      capabilities: ['browser.navigate', 'browser.inspect', 'browser.interact'],
      checkHealth() {
        const playwrightAvailable = checkPlaywrightAvailable();
        const featureState = getFeatureState('browser');
        const status = featureState === 'disabled'
          ? 'disabled'
          : (playwrightAvailable ? 'ready' : 'unavailable');
        return {
          status,
          detail: playwrightAvailable
            ? `Playwright runtime detected · policy ${featureState}`
            : 'Playwright module not installed in gateway runtime',
          metrics: { playwrightAvailable, featureState }
        };
      }
    },
    {
      id: 'desktop-uia',
      name: 'Windows Desktop UIA',
      domain: 'desktop',
      description: 'Native Windows foreground observation, UI tree inspection, and guarded actions.',
      capabilities: ['desktop.observe', 'desktop.inspect', 'desktop.act'],
      checkHealth() {
        const isWin = process.platform === 'win32';
        const scripts = checkObserverScripts();
        const readState = getFeatureState('desktop_read');
        const ctrlState = getFeatureState('desktop_control');
        let status = 'ready';
        let detail = `observe-ui ready · read=${readState}, control=${ctrlState}`;
        if (!isWin) {
          status = 'unavailable';
          detail = `Windows host required (current platform: ${process.platform})`;
        } else if (!scripts.observePath) {
          status = 'degraded';
          detail = 'observe-ui.ps1 script not found in runtime paths';
        } else if (readState === 'disabled' && ctrlState === 'disabled') {
          status = 'disabled';
          detail = 'Desktop read and control features disabled by policy';
        }
        return {
          status,
          detail,
          metrics: {
            platform: process.platform,
            observeScriptPresent: Boolean(scripts.observePath),
            inspectScriptPresent: Boolean(scripts.inspectPath),
            desktopRead: readState,
            desktopControl: ctrlState
          }
        };
      }
    },
    {
      id: 'outbound-mcp',
      name: 'Outbound MCP Integrations',
      domain: 'integrations',
      description: 'Policy-gated client connections to external stdio and Streamable HTTP MCP servers.',
      capabilities: ['mcp.outbound.list', 'mcp.outbound.call'],
      checkHealth() {
        if (!outboundMcpManager || typeof outboundMcpManager.listStatus !== 'function') {
          return {
            status: 'unavailable',
            detail: 'Outbound MCP manager not configured',
            metrics: { configured: 0, connected: 0, tools: 0 }
          };
        }
        const list = outboundMcpManager.listStatus();
        const connected = list.filter(s => s.status === 'connected').length;
        const errored = list.filter(s => s.status === 'error').length;
        const tools = list.reduce((sum, s) => sum + (s.toolCount || 0), 0);
        const status = errored > 0 ? 'degraded' : 'ready';
        return {
          status,
          detail: `${connected}/${list.length} connected · ${tools} tools discovered`,
          metrics: { configured: list.length, connected, errored, tools }
        };
      }
    }
  ];

  function listAdapters() {
    return adapters.map(a => {
      const health = a.checkHealth();
      return {
        id: a.id,
        name: a.name,
        domain: a.domain,
        description: a.description,
        capabilities: [...a.capabilities],
        status: health.status,
        detail: health.detail,
        metrics: health.metrics
      };
    });
  }

  function getAdapter(id) {
    return listAdapters().find(a => a.id === id) || null;
  }

  function getSummary() {
    const items = listAdapters();
    return {
      total: items.length,
      ready: items.filter(a => a.status === 'ready').length,
      degraded: items.filter(a => a.status === 'degraded').length,
      disabled: items.filter(a => a.status === 'disabled').length,
      unavailable: items.filter(a => a.status === 'unavailable').length,
      adapters: items
    };
  }

  return Object.freeze({
    listAdapters,
    getAdapter,
    getSummary
  });
}

module.exports = {
  createAdapterRegistry
};
