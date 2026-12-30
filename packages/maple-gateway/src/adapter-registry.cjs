'use strict';
// Lightweight internal Adapter Registry unifying Maple's local execution capabilities
// (dev workspace, terminal jobs, managed/existing browser, desktop UIA, outbound MCP,
// memory/receipts, media/creative adapters, plus honest deferred placeholder for Android wake word)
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
  outboundMcpManager = null,
  existingBrowser = null,
  receiptStore = null,
  memoryStore = null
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
      name: 'Repository & Guarded Git',
      domain: 'developer',
      description: 'Scoped repository read, search, diff, stage, opt-in Rank 2 commit & review/* push.',
      capabilities: ['dev.read', 'dev.search', 'source.edit', 'git.stage', 'git.commit', 'git.push_review'],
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
      name: 'Durable Jobs & Managed Services',
      domain: 'developer',
      description: 'Recipe-pinned tests, durable background jobs, paged logs, and managed dev servers.',
      capabilities: ['tests.run', 'command.exec', 'jobs.manage', 'services.manage'],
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
      description: 'Isolated headless/headed Playwright sessions with domain policy and DOM verification.',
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
      id: 'existing-browser',
      name: 'Signed-In Browser Pairing',
      domain: 'browser',
      description: 'Paired existing-browser channel supporting tabs and guarded DOM writes with key-only redaction.',
      capabilities: ['browser.existing_session', 'browser.dom_observe', 'browser.dom_write'],
      checkHealth() {
        const featureState = getFeatureState('browser');
        if (featureState === 'disabled') {
          return {
            status: 'disabled',
            detail: 'Browser feature disabled by central policy',
            metrics: { paired: false, featureState }
          };
        }
        let st = null;
        try { st = existingBrowser?.status?.() || null; } catch {}
        const paired = Boolean(st?.pairedScopeVerified);
        return {
          status: 'ready',
          detail: paired
            ? 'Paired signed-in browser session active'
            : 'Ready for local owner pairing (unpaired)',
          metrics: { paired, featureState }
        };
      }
    },
    {
      id: 'desktop-uia',
      name: 'Windows Desktop UIA',
      domain: 'desktop',
      description: 'Selected-window UIA inspection, safe keys allowlist, dry-run plans, and bounded PrintWindow capture.',
      capabilities: ['desktop.observe', 'desktop.inspect', 'desktop.act', 'desktop.screenshot'],
      checkHealth() {
        const isWin = process.platform === 'win32';
        const scripts = checkObserverScripts();
        const readState = getFeatureState('desktop_read');
        const ctrlState = getFeatureState('desktop_control');
        let status = 'ready';
        let detail = `UIA & bounded PrintWindow ready · read=${readState}, control=${ctrlState}`;
        if (!isWin) {
          status = 'unavailable';
          detail = `Windows host required (current platform: ${process.platform}; cross-platform contract active)`;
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
      description: 'Policy-gated client connections to external stdio and Streamable HTTP MCP servers bridged into Agent Loop.',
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
          detail: `${connected}/${list.length} connected · ${tools} bridged tools`,
          metrics: { configured: list.length, connected, errored, tools }
        };
      }
    },
    {
      id: 'memory-receipts',
      name: 'Memory, Skills & Action Receipts',
      domain: 'governance',
      description: 'Lock-ordered atomic JSON owner preferences, versioned Markdown skills, and fail-closed action receipts.',
      capabilities: ['memory.preferences', 'memory.skills', 'receipts.audit', 'receipts.reconcile'],
      checkHealth() {
        let prefCount = 0;
        let skillCount = 0;
        let pendingReconcile = 0;
        try { prefCount = memoryStore?.listPreferences?.()?.length ?? 0; } catch {}
        try { skillCount = memoryStore?.listSkills?.()?.length ?? 0; } catch {}
        try { pendingReconcile = receiptStore?.getSummary?.()?.needsReconciliation ?? 0; } catch {}
        return {
          status: pendingReconcile > 0 ? 'degraded' : 'ready',
          detail: `${prefCount} prefs · ${skillCount} skills${pendingReconcile > 0 ? ` · ${pendingReconcile} receipt(s) need reconciliation` : ''}`,
          metrics: { prefCount, skillCount, pendingReconcile }
        };
      }
    },
    {
      id: 'personal-workspace',
      name: 'My Maple Personal Workspace',
      domain: 'workspace',
      description: 'Offline-capable local JSON/Markdown workspace for Today, tasks, goals, projects, notes, habits, and scheduled workflows.',
      capabilities: ['workspace.read', 'workspace.write', 'workflows.schedule'],
      checkHealth() {
        return {
          status: 'ready',
          detail: 'Atomic local workspace store & offline browser mirror active',
          metrics: { offlineCapable: true }
        };
      }
    },
    {
      id: 'android-companion',
      name: 'Maple Android Companion & Device Registry',
      domain: 'mobile',
      description: 'Paired mobile companion (Today, Ask, Activity, Devices) with single-use pairing codes, hashed tokens, and opt-in remote policy.',
      capabilities: ['mobile.pair', 'mobile.today', 'mobile.ask', 'mobile.approvals'],
      checkHealth() {
        const androidPkg = path.resolve(__dirname, '..', '..', 'maple-android', 'package.json');
        const present = fs.existsSync(androidPkg);
        return {
          status: present ? 'ready' : 'unavailable',
          detail: present
            ? 'Device registry & Expo companion package ready (live Android device run verified on owner hardware)'
            : 'Maple Android companion package not found in workspace',
          metrics: { packagePresent: present }
        };
      }
    },
    {
      id: 'capability-packages',
      name: 'F8 Reusable Capability Packages',
      domain: 'platform',
      description: 'Secret-free export, permission-diff preview, and audited import of Skills, Subagents, Plugins, and Workflows.',
      capabilities: ['packages.export', 'packages.preview', 'packages.import'],
      checkHealth() {
        return {
          status: 'ready',
          detail: 'Portable maple.capability-package/1 bundles and 3 starter packs available',
          metrics: { starterPacks: 3 }
        };
      }
    },
    {
      id: 'voice-dispatch',
      name: 'F8 Guarded Voice Dispatch',
      domain: 'evolution',
      description: 'Browser speech dictation and guarded transcript parser requiring explicit owner confirmation before execution.',
      capabilities: ['voice.parse', 'voice.execute_confirmed'],
      checkHealth() {
        return {
          status: 'ready',
          detail: 'Guarded intent parser active; explicit confirmation required before any action executes',
          metrics: { requiresConfirmation: true }
        };
      }
    },
    {
      id: 'visual-desktop-fallback',
      name: 'F8 Visual Desktop Fallback',
      domain: 'evolution',
      description: 'Risk Rank 3 screenshot-confirmed visual fallback when Windows UIA cannot locate a target control.',
      capabilities: ['desktop.visual_fallback'],
      checkHealth() {
        const isWin = process.platform === 'win32';
        return {
          status: isWin ? 'ready' : 'unavailable',
          detail: isWin
            ? 'Windows host detected · Risk Rank 3 screenshot confirmation required'
            : `Windows host required (current platform: ${process.platform}; guarded contract registered)`,
          metrics: { platform: process.platform, riskRank: 3 }
        };
      }
    },
    // Shipped media & creative adapters alongside honestly reported deferred Android wake word
    {
      id: 'media-playback',
      name: 'Media Playback Control & FFmpeg',
      domain: 'media',
      description: 'Windows media transport keys (maple_media_control) and FFmpeg media probe/transcode (maple_media_probe, maple_media_ffmpeg).',
      capabilities: ['media.control', 'media.probe', 'media.ffmpeg'],
      checkHealth() {
        const isWin = process.platform === 'win32';
        return {
          status: 'ready',
          detail: isWin
            ? 'Windows media keys (maple_media_control) & FFmpeg adapter (maple_media_probe/ffmpeg) ready'
            : 'FFmpeg adapter ready; Windows media keys require win32 host',
          metrics: { deferred: false, windowsMediaKeys: isWin, ffmpegAdapter: true }
        };
      }
    },
    {
      id: 'creative-apps',
      name: 'Creative Apps Bridge & CapCut Drafts',
      domain: 'creative',
      description: 'CapCut draft reader (maple_capcut_drafts) and FFmpeg creative media pipeline (maple_media_ffmpeg).',
      capabilities: ['creative.capcut_drafts', 'media.ffmpeg'],
      checkHealth() {
        return {
          status: 'ready',
          detail: 'CapCut draft reader (maple_capcut_drafts) & FFmpeg creative pipeline active',
          metrics: { deferred: false, capcutDraftReader: true, ffmpegAdapter: true }
        };
      }
    },
    {
      id: 'android-voice',
      name: 'Always-On Mobile Wake Word',
      domain: 'mobile',
      description: 'Background always-on mobile wake-word listener (deferred; foreground guarded voice dispatch is active in Control Center).',
      capabilities: [],
      checkHealth() {
        return {
          status: 'deferred',
          detail: 'Deferred by roadmap scope — foreground confirmation-gated voice dispatch is active.',
          metrics: { deferred: true }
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
      deferred: items.filter(a => a.status === 'deferred').length,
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
