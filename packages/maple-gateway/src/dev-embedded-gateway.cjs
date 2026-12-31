'use strict';
// Embedded Loopback Maple Control Gateway for Vite Dev / Preview Sessions.
// Reuses Maple's exact production modules (Policy, Grants, Tokens, Authz, Receipts, Memory,
// Skillful Hub, Plugins Hub, Specialist Agents, Extension Bridge, Personal Workspace,
// Scheduled Workflows, Providers, Tasks) whenever an external Maple Hub is not already listening
// on 127.0.0.1:<controlPort>.
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createAuditLogger } = require('./audit-log.cjs');
const { createPolicyStore } = require('./policy-store.cjs');
const { createGrantStore } = require('./grant-store.cjs');
const { createHubTokenStore, writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { createAuthzEngine } = require('./authz-engine.cjs');
const { createOAuthStore } = require('./oauth-store.cjs');
const { createConfigStore } = require('./config-store.cjs');
const { createOutboundMcpManager } = require('./outbound-mcp-manager.cjs');
const { createAdapterRegistry } = require('./adapter-registry.cjs');
const { createReceiptStore } = require('./receipt-store.cjs');
const { createMemoryStore } = require('./memory-store.cjs');
const { createProviderCredentialStore } = require('./provider-credential-store.cjs');
const { createLiveProviderAdapterRegistry } = require('./ai-provider-adapters.cjs');
const { createProviderRouter } = require('./provider-router.cjs');
const { createTaskStore } = require('./task-store.cjs');
const { createTaskEngine } = require('./task-engine.cjs');
const { createSkillfulCatalogStore } = require('./modules/skillful/catalog-store.cjs');
const { createHybridSearch } = require('./modules/skillful/hybrid-search.cjs');
const { createPluginsHub } = require('./modules/skillful/plugins-hub.cjs');
const { createSkillfulToolDispatcher } = require('./modules/skillful/skillful-mcp-tools.cjs');
const { createTerminalAgent } = require('./modules/agents/terminal-agent.cjs');
const { createBrowserAgent } = require('./modules/agents/browser-agent.cjs');
const { createDesktopAgent } = require('./modules/agents/desktop-agent.cjs');
const { createAgentOrchestrator } = require('./modules/agents/agent-orchestrator.cjs');
const { createExtensionBridge } = require('./modules/extension-bridge/extension-bridge.cjs');
const { createPersonalWorkspaceStore } = require('./modules/workspace/personal-workspace.cjs');
const { createWorkflowScheduler } = require('./modules/workspace/workflow-scheduler.cjs');
const { createProjectionStore } = require('./modules/workspace/inbox-calendar-projection.cjs');
const { createDeviceRegistry } = require('./modules/connectivity/device-registry.cjs');
const { createCapabilityPackageManager } = require('./modules/f8/capability-packages.cjs');
const { createEvolutionCapabilities } = require('./modules/f8/evolution-capabilities.cjs');
const { createUnifiedToolHub } = require('./modules/ai-agent/unified-tool-hub.cjs');
const { createMapleCodingAgent } = require('./modules/ai-agent/maple-coding-agent.cjs');
const { createDevRankDispatcher } = require('./dev-rank-dispatcher.cjs');
const { createControlApiServer } = require('./control-api.cjs');

let activeInstance = null;

function isPortListening(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const sock = net.connect({ host, port });
    let done = false;
    const finish = val => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(val);
    };
    sock.setTimeout(500);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

async function ensureEmbeddedDevGateway({
  controlPort = 47823,
  uiPort = 3000,
  workspaceRoot = process.cwd(),
  extraAllowedOrigins = []
} = {}) {
  if (activeInstance) return activeInstance;
  if (await isPortListening(controlPort, '127.0.0.1')) {
    return { external: true, port: controlPort, close: async () => {} };
  }

  const baseDir = process.env.MAPLE_DEV_STATE_DIR
    || path.join(os.tmpdir(), 'maple-dev-gateway-state');
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });

  const tokenStore = createHubTokenStore({ storePath: path.join(baseDir, 'hub-clients.json'), coordinationDir: baseDir });
  const grantStore = createGrantStore({ storePath: path.join(baseDir, 'grants.json'), coordinationDir: baseDir });
  const policyStore = createPolicyStore({ storePath: path.join(baseDir, 'policy-store.json'), coordinationDir: baseDir });
  const oauthStore = createOAuthStore({ storePath: path.join(baseDir, 'oauth-store.json') });
  const auditLogger = createAuditLogger({ dir: path.join(baseDir, 'audit'), enabled: true });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const configStore = createConfigStore({ coordinationDir: baseDir });
  const outboundMcpManager = createOutboundMcpManager({ configStore, authzEngine, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: baseDir });
  const memoryStore = createMemoryStore({ coordinationDir: baseDir });
  const providerStore = createProviderCredentialStore({ coordinationDir: baseDir });
  const providerRegistry = createLiveProviderAdapterRegistry();
  const providerRouter = createProviderRouter({ providerStore, adapterRegistry: providerRegistry });
  const taskStore = createTaskStore({ coordinationDir: baseDir });
  const taskEngine = createTaskEngine({ taskStore, auditLogger });

  const catalogStore = createSkillfulCatalogStore({ coordinationDir: baseDir });
  const hybridSearch = createHybridSearch({ catalogStore });
  const pluginsHub = createPluginsHub({
    coordinationDir: baseDir,
    outboundMcpManager,
    receiptStore,
    auditLogger,
    defaultWorkspaceRoot: workspaceRoot
  });
  if (typeof outboundMcpManager.setSecretResolver === 'function') {
    outboundMcpManager.setSecretResolver(serverId => pluginsHub.getSecretsForServer(serverId));
  }
  if (typeof outboundMcpManager.autoConnectEnabledServers === 'function') {
    void outboundMcpManager.autoConnectEnabledServers().catch(() => {});
  }
  const skillfulTools = createSkillfulToolDispatcher({ catalogStore, hybridSearch, pluginsHub });
  const terminalAgent = createTerminalAgent({ workspaceRoot });
  const browserAgent = createBrowserAgent();
  const desktopAgent = createDesktopAgent();
  const agentOrchestrator = createAgentOrchestrator({
    terminalAgent,
    browserAgent,
    desktopAgent,
    receiptStore,
    auditLogger
  });
  const extensionBridge = createExtensionBridge({
    coordinationDir: baseDir,
    catalogStore,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    receiptStore,
    auditLogger
  });
  const personalWorkspaceStore = createPersonalWorkspaceStore({
    coordinationDir: baseDir,
    memoryStore,
    receiptStore
  });
  const projectionStore = createProjectionStore({ coordinationDir: baseDir });
  const workflowScheduler = createWorkflowScheduler({
    coordinationDir: baseDir,
    personalWorkspaceStore,
    skillfulTools,
    agentOrchestrator,
    outboundMcpManager,
    pluginsHub,
    projectionStore,
    receiptStore
  });
  if (typeof workflowScheduler.recoverInterruptedRuns === 'function') {
    workflowScheduler.recoverInterruptedRuns();
  }
  workflowScheduler.startBackgroundTicker({ intervalMs: 60_000 });
  const deviceRegistry = createDeviceRegistry({
    coordinationDir: baseDir,
    receiptStore,
    auditLogger
  });
  const capabilityPackageManager = createCapabilityPackageManager({
    coordinationDir: baseDir,
    catalogStore,
    pluginsHub,
    workflowScheduler,
    receiptStore,
    auditLogger
  });
  const evolutionCapabilities = createEvolutionCapabilities({
    personalWorkspaceStore,
    agentOrchestrator,
    deviceRegistry,
    providerRouter,
    receiptStore,
    auditLogger
  });
  const unifiedToolHub = createUnifiedToolHub({
    workspaceRoot,
    agentOrchestrator,
    personalWorkspaceStore,
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    workflowScheduler,
    deviceRegistry,
    capabilityPackageManager,
    outboundMcpManager,
    receiptStore,
    auditLogger
  });
  if (typeof extensionBridge.setUnifiedToolHub === 'function') {
    extensionBridge.setUnifiedToolHub(unifiedToolHub);
  }
  const codingAgent = createMapleCodingAgent({
    coordinationDir: baseDir,
    unifiedToolHub,
    providerRouter,
    configStore,
    workspaceRoot
  });
  const workspaceGrantDispatcher = createDevRankDispatcher({
    invoke: () => ({ status: 'BLOCKED', reason: 'preview_host_dispatch_disabled' }),
    repoConfig: { repositories: {} },
    approve: async () => ({ approved: false, reason: 'local_owner_approval_required' }),
    approveTest: async () => ({ approved: false, reason: 'local_owner_approval_required' })
  });
  const executionAdapterRegistry = createAdapterRegistry({
    policyStore,
    outboundMcpManager,
    receiptStore,
    memoryStore
  });

  const allowedOrigins = [
    `http://127.0.0.1:${uiPort}`,
    `http://localhost:${uiPort}`,
    `http://127.0.0.1:${controlPort}`,
    `http://localhost:${controlPort}`,
    ...(Array.isArray(extraAllowedOrigins) ? extraAllowedOrigins.filter(Boolean) : [])
  ];

  const controlApi = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    oauthStore,
    providerStore,
    providerRegistry,
    providerRouter,
    taskEngine,
    workspaceGrantDispatcher,
    configStore,
    outboundMcpManager,
    adapterRegistry: executionAdapterRegistry,
    receiptStore,
    memoryStore,
    catalogStore,
    hybridSearch,
    pluginsHub,
    skillfulTools,
    agentOrchestrator,
    extensionBridge,
    personalWorkspaceStore,
    workflowScheduler,
    deviceRegistry,
    capabilityPackageManager,
    evolutionCapabilities,
    unifiedToolHub,
    codingAgent,
    allowDevPreviewSession: process.env.MAPLE_ALLOW_DEV_PREVIEW_SESSION === '1',
    host: '127.0.0.1',
    port: controlPort,
    allowedOrigins
  });

  const addr = await controlApi.listen();
  const bootstrapFile = path.join(baseDir, 'maple-control-bootstrap.token');
  writeAtomicProtectedFile(bootstrapFile, controlApi.getBootstrapToken() + '\n');

  activeInstance = {
    external: false,
    port: addr.port,
    baseDir,
    bootstrapFile,
    close: async () => {
      try { workflowScheduler.stopBackgroundTicker(); } catch {}
      try { agentOrchestrator.shutdown(); } catch {}
      try { await controlApi.close(); } catch {}
      activeInstance = null;
    }
  };
  return activeInstance;
}

module.exports = {
  ensureEmbeddedDevGateway
};
