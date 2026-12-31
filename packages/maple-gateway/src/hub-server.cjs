#!/usr/bin/env node
'use strict';
// Standalone Loopback Maple Hub entrypoint & owner-only client/grant management CLI.
// Binds exclusively to 127.0.0.1. Shares authz-admission.lock across hub & CLI processes.
// Never modifies or restarts the live stdio tunnel. Never exposes raw tokens in error output.
const path = require('node:path');
const fs = require('node:fs');
const { createAuditLogger } = require('./audit-log.cjs');
const { createGatewayRuntime } = require('./gateway-runtime.cjs');
const { createGrantStore } = require('./grant-store.cjs');
const { createHubHttpServer } = require('./hub-http.cjs');
const { createOAuthStore } = require('./oauth-store.cjs');
const { createRemoteOAuthGateway } = require('./remote-oauth-gateway.cjs');
const { createOAuthMapleCredentialResolver } = require('./oauth-maple-credentials.cjs');
const { createControlApiServer } = require('./control-api.cjs');
const { createProviderCredentialStore } = require('./provider-credential-store.cjs');
const { createLiveProviderAdapterRegistry } = require('./ai-provider-adapters.cjs');
const { createProviderRouter } = require('./provider-router.cjs');
const { createTaskStore } = require('./task-store.cjs');
const { createTaskEngine } = require('./task-engine.cjs');
const { createAgentLoop } = require('./agent-loop.cjs');
const { createAgentMcpBridge } = require('./agent-mcp-bridge.cjs');
const { createRuntimeRegistry } = require('./runtime-registry.cjs');
const { createConfigStore } = require('./config-store.cjs');
const { createOutboundMcpManager } = require('./outbound-mcp-manager.cjs');
const { createTunnelCredentialStore } = require('./tunnel-credential-store.cjs');
const { createAdapterRegistry } = require('./adapter-registry.cjs');
const { createReceiptStore } = require('./receipt-store.cjs');
const { createMemoryStore } = require('./memory-store.cjs');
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
const { createRank3ControlGrant } = require('./rank3-control-grant.cjs');
const { createFreefallController } = require('./adapters/freefall-bridge.cjs');
const { createNocaDesktopController } = require('./adapters/noca-desktop-bridge.cjs');
const { createNocaBrowserController } = require('./adapters/noca-browser-bridge.cjs');
const { createMapleCodingAgent } = require('./modules/ai-agent/maple-coding-agent.cjs');
const {
  createHubTokenStore,
  validateTokenOutputPath,
  writeAtomicProtectedFile,
  writeNoOverwriteProtectedTokenFile
} = require('./hub-tokens.cjs');

const STRICT_LOOPBACK_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})$/;

function parseStrictLoopbackOrigin(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'missing_origin' };
  const m = raw.match(STRICT_LOOPBACK_ORIGIN_RE);
  if (!m) return { ok: false, reason: 'invalid_loopback_origin' };
  if (m[2].length > 1 && m[2].startsWith('0')) return { ok: false, reason: 'invalid_port' };
  const portNum = Number.parseInt(m[2], 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, reason: 'invalid_port' };
  }
  return { ok: true, origin: `http://${m[1]}:${portNum}` };
}

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : null;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function safeGrantView(g) {
  return {
    grantId: g.grantId,
    clientId: g.clientId,
    clientGeneration: g.clientGeneration,
    globalEpoch: g.globalEpoch,
    rank: g.rank,
    capability: g.capability,
    target: g.target,
    lifetime: g.lifetime,
    createdAt: g.createdAt,
    expiresAt: g.expiresAt,
    revokedAt: g.revokedAt,
    revokedReason: g.revokedReason || null
  };
}

async function main() {
  const storePath = parseArg('--store') || process.env.MAPLE_HUB_TOKEN_STORE || undefined;
  const tokenStore = createHubTokenStore(storePath ? { storePath } : {});
  const coordinationDir = path.dirname(tokenStore.storePath);
  // The supervisor owns the authoritative runtime state directory. A standalone Hub keeps the
  // historical coordination-directory default so existing launches are unchanged.
  const runtimeStateDirArg = parseArg('--runtime-state-dir');
  const runtimeStateDir = runtimeStateDirArg ? path.resolve(runtimeStateDirArg) : coordinationDir;
  const runtimeRegistry = createRuntimeRegistry({ stateDir: runtimeStateDir });
  const grantsStorePath = parseArg('--grants-store') || process.env.MAPLE_HUB_GRANTS_STORE || path.join(coordinationDir, 'grants.json');
  const grantStore = createGrantStore({ storePath: grantsStorePath, coordinationDir });
  const auditLogger = createAuditLogger();

  const provisionId = parseArg('--provision');
  if (provisionId) {
    const name = parseArg('--name') || provisionId;
    const replace = hasFlag('--replace');
    const tokenOut = parseArg('--token-out');
    if (tokenOut) {
      // Pre-validate output path & non-existence BEFORE mutating hub-clients.json.
      validateTokenOutputPath(tokenOut);
    }
    const created = tokenStore.provisionClient({ clientId: provisionId, name, replace });
    if (tokenOut) {
      try {
        writeNoOverwriteProtectedTokenFile(tokenOut, created.token);
      } catch (err) {
        process.stderr.write(
          `[Maple Hub] token delivery failed (${err?.message || 'write_error'}); token was rotated on disk. ` +
          `Re-run --reactivate ${provisionId} --token-out <new-path>.\n`
        );
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({
        status: 'PROVISIONED',
        clientId: created.clientId,
        name: created.name,
        generation: created.generation,
        createdAt: created.createdAt,
        tokenFile: tokenOut
      }, null, 2) + '\n');
    } else {
      process.stdout.write(JSON.stringify({
        status: 'PROVISIONED',
        clientId: created.clientId,
        name: created.name,
        generation: created.generation,
        createdAt: created.createdAt,
        token: created.token
      }, null, 2) + '\n');
    }
    return;
  }

  const reactivateId = parseArg('--reactivate');
  if (reactivateId) {
    const tokenOut = parseArg('--token-out');
    if (tokenOut) {
      validateTokenOutputPath(tokenOut);
    }
    const res = tokenStore.reactivateClient(reactivateId);
    if (res.status !== 'REACTIVATED') {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      process.exit(1);
    }
    auditLogger.recordRevocationEvent({
      clientId: res.clientId,
      clientGeneration: res.generation,
      transport: 'owner-cli',
      decision: 'REACTIVATED',
      reason: 'owner_cli_reactivate'
    });
    if (tokenOut) {
      try {
        writeNoOverwriteProtectedTokenFile(tokenOut, res.token);
      } catch (err) {
        process.stderr.write(
          `[Maple Hub] token delivery failed (${err?.message || 'write_error'}); client was reactivated on disk. ` +
          `Re-run --reactivate ${reactivateId} --token-out <new-path>.\n`
        );
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({
        status: 'REACTIVATED',
        clientId: res.clientId,
        name: res.name,
        generation: res.generation,
        createdAt: res.createdAt,
        tokenFile: tokenOut
      }, null, 2) + '\n');
    } else {
      process.stdout.write(JSON.stringify({
        status: 'REACTIVATED',
        clientId: res.clientId,
        name: res.name,
        generation: res.generation,
        createdAt: res.createdAt,
        token: res.token
      }, null, 2) + '\n');
    }
    return;
  }

  const revokeId = parseArg('--revoke');
  if (revokeId) {
    const tokRes = tokenStore.revokeClient(revokeId);
    const grantRes = tokRes.status === 'REVOKED'
      ? grantStore.revokeClientGrants(revokeId, 'owner_cli_client_revoke')
      : null;
    const oauthStorePath = parseArg('--oauth-store') || path.join(coordinationDir, 'oauth-store.json');
    if (tokRes.status === 'REVOKED' && fs.existsSync(oauthStorePath)) {
      try { createOAuthStore({ storePath: oauthStorePath }).revokeByMapleClient(revokeId, { releaseBinding: true }); } catch {}
    }
    const partialGrantFailure = tokRes.status === 'REVOKED' && grantRes?.status !== 'REVOKED';
    const overallStatus = partialGrantFailure ? 'PARTIAL_FAILURE' : tokRes.status;
    const auditRes = auditLogger.recordRevocationEvent({
      clientId: revokeId,
      clientGeneration: tokRes.generation ?? null,
      transport: 'owner-cli',
      decision: overallStatus,
      reason: partialGrantFailure ? (grantRes?.reason || 'grant_revocation_failed') : 'owner_cli_revoke_client'
    });
    process.stdout.write(JSON.stringify({
      status: overallStatus,
      clientId: revokeId,
      generation: tokRes.generation ?? null,
      revokedAt: tokRes.revokedAt ?? null,
      tokenRevocation: {
        status: tokRes.status,
        generation: tokRes.generation ?? null,
        revokedAt: tokRes.revokedAt ?? null
      },
      grantRevocation: grantRes
        ? {
          status: grantRes.status,
          revokedCount: grantRes.revokedCount ?? 0,
          reason: grantRes.reason ?? null
        }
        : { status: 'SKIPPED', revokedCount: 0, reason: tokRes.status === 'NOT_FOUND' ? 'client_not_found' : null },
      revokedGrants: grantRes?.revokedCount ?? 0,
      auditRecorded: auditRes.ok
    }, null, 2) + '\n');
    if (overallStatus !== 'REVOKED') {
      process.exit(1);
    }
    return;
  }

  if (hasFlag('--list-clients')) {
    process.stdout.write(JSON.stringify({ clients: tokenStore.listClients() }, null, 2) + '\n');
    return;
  }

  if (hasFlag('--list-grants')) {
    const clientFilter = parseArg('--client') || null;
    const listed = grantStore.listGrants({ clientId: clientFilter });
    if (!listed.ok) {
      process.stderr.write(`[Maple Hub] grant store unavailable: ${listed.reason}\n`);
      process.exit(1);
    }
    process.stdout.write(JSON.stringify({
      storeVersion: listed.storeVersion,
      globalEpoch: listed.globalEpoch,
      grants: listed.grants.map(safeGrantView)
    }, null, 2) + '\n');
    return;
  }

  const revokeGrantId = parseArg('--revoke-grant');
  if (revokeGrantId) {
    const res = grantStore.revokeGrant({ grantId: revokeGrantId, ownerAuthorized: true, reason: 'owner_cli_revoke_grant' });
    const auditRes = auditLogger.recordRevocationEvent({
      clientId: 'owner',
      transport: 'owner-cli',
      decision: res.status,
      grantRef: revokeGrantId,
      reason: 'owner_cli_revoke_grant'
    });
    process.stdout.write(JSON.stringify({ ...res, auditRecorded: auditRes.ok }, null, 2) + '\n');
    if (res.status !== 'REVOKED') process.exit(1);
    return;
  }

  if (hasFlag('--revoke-all-global')) {
    const res = grantStore.revokeAllGlobal({ ownerAuthorized: true, reason: 'owner_cli_global_emergency_revocation' });
    const oauthStorePath = parseArg('--oauth-store') || path.join(coordinationDir, 'oauth-store.json');
    if (res.status === 'REVOKED' && fs.existsSync(oauthStorePath)) {
      try { createOAuthStore({ storePath: oauthStorePath }).revokeAll(); } catch {}
    }
    const auditRes = auditLogger.recordRevocationEvent({
      clientId: 'owner',
      transport: 'owner-cli',
      decision: res.status,
      reason: 'owner_cli_global_emergency_revocation'
    });
    process.stdout.write(JSON.stringify({ ...res, auditRecorded: auditRes.ok }, null, 2) + '\n');
    if (res.status !== 'REVOKED') process.exit(1);
    return;
  }

  const portRaw = parseArg('--port') ?? process.env.MAPLE_HUB_PORT ?? '47821';
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('[Maple Hub] invalid port\n');
    process.exit(2);
  }

  const httpDevWritesEnabled = hasFlag('--enable-http-dev-writes') || process.env.MAPLE_PHASE2_HTTP_DEV_WRITES === '1';
  const remoteOAuthEnabled = hasFlag('--enable-remote-oauth');
  const controlApiEnabled = hasFlag('--enable-control-api');
  const controlAllowedOrigins = [];
  if (hasFlag('--control-allowed-origin')) {
    const rawOrigin = parseArg('--control-allowed-origin');
    const parsedOrigin = parseStrictLoopbackOrigin(rawOrigin);
    if (!parsedOrigin.ok) {
      process.stderr.write(`[Maple Hub] invalid --control-allowed-origin (${parsedOrigin.reason})\n`);
      process.exit(2);
    }
    controlAllowedOrigins.push(parsedOrigin.origin);
  }

  let bindAgentDispatcher = null;
  let bindAgentTaskBridge = null;
  let hub = null;
  let oauthStore = null;
  let oauthGateway = null;
  let oauthAddr = null;
  let controlApi = null;
  const rank3ControlGrant = createRank3ControlGrant();
  const freefallController = createFreefallController({ controlGrant: rank3ControlGrant });
  const nocaController = createNocaDesktopController({ controlGrant: rank3ControlGrant });
  const nocaBrowserController = createNocaBrowserController({ controlGrant: rank3ControlGrant });
  let controlAddr = null;
  let controlBootstrapFile = null;
  let bootstrapFileWritten = false;
  let providerStore = null;
  let configStore = null;
  let outboundMcpManager = null;
  let taskEngine = null;
  let agentLoop = null;
  let workflowScheduler = null;
  let stopping = false;
  let cleanupPromise = null;

  const runtime = createGatewayRuntime({
    tokenStore,
    grantStore,
    httpDevWritesEnabled,
    rank3ControlGrant,
    nocaController,
    onInternalDispatcher: fn => { bindAgentDispatcher = fn; },
    onAgentTaskBridge: fn => { bindAgentTaskBridge = fn; },
    onChildExit: (code, cleanup) => {
      if (stopping) return;
      process.exit(cleanup?.cleanupVerified ? (code === null ? 1 : code) : 2);
    }
  });
  const nativeChildPid = runtime.getChildPid();

  const waitForChildExit = async (pid, timeoutMs = 2000) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch (err) {
        if (err && err.code === 'ESRCH') return true;
      }
      await new Promise(r => setTimeout(r, 40));
    }
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return Boolean(err && err.code === 'ESRCH');
    }
  };

  const cleanupResources = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      if (workflowScheduler) {
        try { workflowScheduler.stopBackgroundTicker(); } catch {}
      }
      if (agentLoop) {
        try { agentLoop.shutdown(); } catch {}
      }
      if (taskEngine) {
        try { taskEngine.shutdown(); } catch {}
      }
      if (outboundMcpManager) {
        try { outboundMcpManager.shutdown(); } catch {}
      }
      if (providerStore) {
        try { providerStore.close(); } catch {}
      }
      if (bootstrapFileWritten && controlBootstrapFile) {
        try { fs.unlinkSync(controlBootstrapFile); } catch {}
        bootstrapFileWritten = false;
      }
      if (controlApi) {
        try { await controlApi.close(); } catch {}
      }
      try { await freefallController.close(); } catch {}
      try { await nocaController.close(); } catch {}
      try { await nocaBrowserController.close(); } catch {}
      if (oauthGateway) {
        try { await oauthGateway.close(); } catch {}
      }
      if (hub) {
        try { await hub.close({ shutdownRuntime: true }); } catch {}
      } else {
        try { await runtime.shutdown({ killChild: true }); } catch {}
      }
      const childExited = await waitForChildExit(nativeChildPid, 2000);
      return { childExited };
    })();
    return cleanupPromise;
  };

  const sendAndExit = (payload, exitCode) => {
    if (typeof process.send === 'function') {
      let exited = false;
      const done = () => {
        if (exited) return;
        exited = true;
        process.exit(exitCode);
      };
      const timer = setTimeout(done, 250);
      timer.unref?.();
      try {
        process.send(payload, () => {
          clearTimeout(timer);
          done();
        });
        return;
      } catch {
        clearTimeout(timer);
      }
    }
    process.exit(exitCode);
  };

  const stop = (exitCode = 0) => {
    if (stopping) return;
    stopping = true;
    void cleanupResources().then(({ childExited }) => {
      const ok = exitCode === 0 && childExited;
      sendAndExit({ type: 'maple.hub.stopped', childExited, error: !ok }, ok ? 0 : (exitCode || 1));
    }, () => {
      sendAndExit({ type: 'maple.hub.stopped', childExited: false, error: true }, 1);
    });
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  process.on('message', msg => {
    if (msg && typeof msg === 'object' && msg.type === 'maple.hub.shutdown') {
      stop(0);
    }
  });

  let addr = null;
  try {
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port });
    addr = await hub.listen();
    if (stopping) return;

    if (remoteOAuthEnabled) {
      const publicUrl = parseArg('--public-url') || process.env.MAPLE_OAUTH_PUBLIC_URL || '';
      const oauthPortRaw = parseArg('--oauth-port') ?? process.env.MAPLE_OAUTH_PORT ?? '47822';
      const oauthPort = Number.parseInt(oauthPortRaw, 10);
      if (!Number.isInteger(oauthPort) || oauthPort < 0 || oauthPort > 65535) {
        await cleanupResources();
        process.stderr.write('[Maple Hub] invalid --oauth-port\n');
        process.exit(2);
      }
      const oauthTokenDir = parseArg('--oauth-token-dir') || process.env.MAPLE_OAUTH_TOKEN_DIR || path.join(coordinationDir, 'oauth-client-tokens');
      const oauthStorePath = parseArg('--oauth-store') || path.join(coordinationDir, 'oauth-store.json');
      const mapleCredentialResolver = createOAuthMapleCredentialResolver({ tokenStore, tokenDirectory: oauthTokenDir });
      const resolveMapleCredential = (clientId, generation) => mapleCredentialResolver.resolve(clientId, generation);
      resolveMapleCredential.listAvailable = mapleCredentialResolver.listAvailable;
      oauthStore = createOAuthStore({ storePath: oauthStorePath });
      oauthGateway = createRemoteOAuthGateway({
        publicUrl,
        hubUrl: addr.url,
        resolveMapleCredential,
        oauthStore,
        tokenStore,
        auditLogger: runtime.auditLogger,
        host: '127.0.0.1',
        port: oauthPort
      });
      oauthAddr = await oauthGateway.listen();
      if (stopping) return;
    }

    if (controlApiEnabled) {
      const controlPortRaw = parseArg('--control-port') ?? process.env.MAPLE_CONTROL_PORT ?? '47823';
      const controlPort = Number.parseInt(controlPortRaw, 10);
      if (!Number.isInteger(controlPort) || controlPort < 0 || controlPort > 65535) {
        await cleanupResources();
        process.stderr.write('[Maple Hub] invalid --control-port\n');
        process.exit(2);
      }
      const controlSessionTtlRaw = parseArg('--control-session-ttl-ms');
      const controlSessionTtlMs = controlSessionTtlRaw !== null ? Number.parseInt(controlSessionTtlRaw, 10) : undefined;
      if (controlSessionTtlRaw !== null && (!Number.isInteger(controlSessionTtlMs) || controlSessionTtlMs < 1000)) {
        await cleanupResources();
        process.stderr.write('[Maple Hub] invalid --control-session-ttl-ms\n');
        process.exit(2);
      }
      const defaultUiDist = path.resolve(__dirname, '..', '..', 'maple-control-center', 'dist');
      const controlUiDir = parseArg('--control-ui-dir') || (fs.existsSync(path.join(defaultUiDist, 'index.html')) ? defaultUiDist : null);
      providerStore = createProviderCredentialStore({ coordinationDir });
      configStore = createConfigStore({ coordinationDir, providerStore });
      const receiptStore = createReceiptStore({ coordinationDir });
      const memoryStore = createMemoryStore({ coordinationDir });
      const catalogStore = createSkillfulCatalogStore({ coordinationDir });
      const hybridSearch = createHybridSearch({ catalogStore });
      outboundMcpManager = createOutboundMcpManager({
        configStore,
        authzEngine: runtime.authzEngine,
        auditLogger: runtime.auditLogger
      });
      if (typeof runtime.setOutboundMcpManager === 'function') {
        runtime.setOutboundMcpManager(outboundMcpManager);
      }
      const pluginsHub = createPluginsHub({
        coordinationDir,
        outboundMcpManager,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      if (typeof outboundMcpManager.setSecretResolver === 'function') {
        outboundMcpManager.setSecretResolver(serverId => pluginsHub.getSecretsForServer(serverId));
      }
      if (typeof outboundMcpManager.autoConnectEnabledServers === 'function') {
        void outboundMcpManager.autoConnectEnabledServers().catch(() => {});
      }
      const skillfulTools = createSkillfulToolDispatcher({ catalogStore, hybridSearch, pluginsHub });
      const terminalAgent = createTerminalAgent({ workspaceRoot: process.cwd() });
      const browserAgent = createBrowserAgent({ gatewayRuntime: runtime, nocaBrowserController });
      const desktopAgent = createDesktopAgent({ gatewayRuntime: runtime, nocaController });
      const agentOrchestrator = createAgentOrchestrator({
        terminalAgent,
        browserAgent,
        desktopAgent,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      const extensionBridge = createExtensionBridge({
        coordinationDir,
        catalogStore,
        pluginsHub,
        skillfulTools,
        agentOrchestrator,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      const executionAdapterRegistry = createAdapterRegistry({
        policyStore: runtime.policyStore,
        listDiscoveredRepos: runtime.listDiscoveredRepos,
        httpDevWritesEnabled: runtime.httpDevWritesEnabled,
        outboundMcpManager,
        existingBrowser: runtime.existingBrowser,
        receiptStore,
        memoryStore
      });
      const adapterRegistry = createLiveProviderAdapterRegistry();
      const providerRouter = createProviderRouter({ providerStore, adapterRegistry });
      const personalWorkspaceStore = createPersonalWorkspaceStore({
        coordinationDir,
        memoryStore,
        receiptStore
      });
      const projectionStore = createProjectionStore({ coordinationDir });
      workflowScheduler = createWorkflowScheduler({
        coordinationDir,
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
        coordinationDir,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      const capabilityPackageManager = createCapabilityPackageManager({
        coordinationDir,
        catalogStore,
        pluginsHub,
        workflowScheduler,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      const evolutionCapabilities = createEvolutionCapabilities({
        personalWorkspaceStore,
        agentOrchestrator,
        deviceRegistry,
        providerRouter,
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      const unifiedToolHub = createUnifiedToolHub({
        workspaceRoot: process.cwd(),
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
        rank3ControlGrant,
        freefallController,
        nocaController,
        nocaBrowserController,
        listDiscoveredRepos: () => {
          try {
            const inv = runtime.listDiscoveredRepos();
            return Array.isArray(inv?.repos) ? inv.repos : [];
          } catch {
            return [];
          }
        },
        receiptStore,
        auditLogger: runtime.auditLogger
      });
      if (typeof runtime.setUnifiedToolHub === 'function') {
        runtime.setUnifiedToolHub(unifiedToolHub);
      }
      if (typeof extensionBridge.setUnifiedToolHub === 'function') {
        extensionBridge.setUnifiedToolHub(unifiedToolHub);
      }
      const codingAgent = createMapleCodingAgent({
        coordinationDir,
        unifiedToolHub,
        providerRouter,
        configStore,
        workspaceRoot: process.cwd()
      });
      const taskStore = createTaskStore({ coordinationDir });
      taskEngine = createTaskEngine({
        taskStore,
        auditLogger: runtime.auditLogger,
        inspectJobStatus: runtime.inspectDurableJob,
        findJobByRequestHash: runtime.findDurableJobByRequestHash
      });
      const recovery = taskEngine.recoverOnStartup();
      if (recovery.corruptedCount > 0) {
        process.stderr.write(`[Maple Hub] WARNING: ${recovery.corruptedCount} corrupted task record(s) detected during startup recovery (preserved on disk).\n`);
      }
      if (typeof bindAgentDispatcher === 'function') {
        agentLoop = createAgentLoop({
          taskEngine,
          providerRouter,
          dispatchAgentTool: bindAgentDispatcher(taskEngine),
          inspectDurableJob: runtime.inspectDurableJob,
          findDurableJobByRequestHash: runtime.findDurableJobByRequestHash,
          auditLogger: runtime.auditLogger,
          receiptStore,
          memoryStore
        });
      } else {
        process.stderr.write('[Maple Hub] WARNING: agent task dispatcher unavailable; task creation will return 503.\n');
      }
      if (agentLoop && typeof bindAgentTaskBridge === 'function') {
        bindAgentTaskBridge(createAgentMcpBridge({ taskEngine, agentLoop, providerStore }));
      }
      controlBootstrapFile = path.join(coordinationDir, 'maple-control-bootstrap.token');
      const writeBootstrapFile = token => {
        try {
          const existing = fs.lstatSync(controlBootstrapFile);
          if (existing.isSymbolicLink()) {
            throw new Error('symlink_bootstrap_token_path_rejected');
          }
        } catch (err) {
          if (err && err.code !== 'ENOENT') throw err;
        }
        writeAtomicProtectedFile(controlBootstrapFile, token + '\n');
      };
      controlApi = createControlApiServer({
        policyStore: runtime.policyStore,
        grantStore,
        tokenStore,
        authzEngine: runtime.authzEngine,
        auditLogger: runtime.auditLogger,
        oauthStore,
        oauthGateway,
        providerStore,
        providerRegistry: adapterRegistry,
        providerRouter,
        taskEngine,
        agentLoop,
        runtimeRegistry,
        workspaceGrantDispatcher: runtime.rankDispatcher,
        rank3ControlGrant,
        freefallController,
        nocaController,
        nocaBrowserController,
        configStore,
        tunnelCredentialStore: createTunnelCredentialStore(),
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
        projectionStore,
        deviceRegistry,
        capabilityPackageManager,
        evolutionCapabilities,
        unifiedToolHub,
        codingAgent,
        gatewayRuntime: runtime,
        hubUrl: addr.url,
        onBootstrapTokenRotated: nextToken => writeBootstrapFile(nextToken),
        listDiscoveredRepos: runtime.listDiscoveredRepos,
        findDiscoveredRepos: runtime.findDiscoveredRepos,
        browseDiscoveredRepoFolders: runtime.browseDiscoveredRepoFolders,
        pickRepositoryFolder: runtime.pickRepositoryFolder,
        selectDiscoveredRepo: runtime.selectDiscoveredRepo,
        httpDevWritesEnabled: runtime.httpDevWritesEnabled,
        staticDir: controlUiDir,
        host: '127.0.0.1',
        port: controlPort,
        allowedOrigins: controlAllowedOrigins,
        ...(controlSessionTtlMs !== undefined ? { sessionTtlMs: controlSessionTtlMs } : {})
      });
      try {
        const existing = fs.lstatSync(controlBootstrapFile);
        if (existing.isSymbolicLink()) {
          throw new Error('symlink_bootstrap_token_path_rejected');
        }
        fs.unlinkSync(controlBootstrapFile);
      } catch (err) {
        if (err && err.code !== 'ENOENT') throw err;
      }
      writeBootstrapFile(controlApi.getBootstrapToken());
      bootstrapFileWritten = true;
      controlAddr = await controlApi.listen();
      if (stopping) return;
    }
  } catch (err) {
    stopping = true;
    const cleaned = await cleanupResources();
    const message = err?.message || 'unknown_error';
    process.stderr.write(`[Maple Hub] startup failed: ${message}\n`);
    sendAndExit({
      type: 'maple.hub.failed',
      childPid: nativeChildPid,
      childExited: cleaned.childExited,
      error: message
    }, 1);
    return;
  }

  if (stopping) return;

  if (typeof process.send === 'function') {
    try {
      process.send({
        type: 'maple.hub.ready',
        hubUrl: addr.url,
        hubPort: addr.port,
        controlUrl: controlAddr ? controlAddr.url : null,
        controlPort: controlAddr ? controlAddr.port : null,
        controlBootstrapFile,
        childPid: nativeChildPid,
        gatewayVersion: runtime.gatewayVersion
      });
    } catch {}
  }

  process.stderr.write(
    `[Maple Hub] v${runtime.gatewayVersion} listening on ${addr.url} ` +
    `(loopback-only, autonomyMode=${runtime.autonomyMode}, httpDevWrites=${httpDevWritesEnabled}` +
    `${oauthAddr ? `, remoteOAuth=${oauthAddr.url} -> ${oauthAddr.publicUrl}` : ''}` +
    `${controlAddr ? `, controlApi=${controlAddr.url}, controlBootstrapFile=${controlBootstrapFile}` : ''})\n`
  );
}

if (require.main === module) {
  void main().catch(err => {
    process.stderr.write(`[Maple Hub] startup failed: ${err?.message || 'unknown_error'}\n`);
    process.exit(1);
  });
}

module.exports = {
  parseStrictLoopbackOrigin
};
