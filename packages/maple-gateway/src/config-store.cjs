'use strict';
// Centralized, lock-ordered persistent configuration store for Maple.
// Owns runtime defaults, tunnel metadata, workspaces, inbound MCP link presets,
// outbound MCP server definitions, AI defaults, and safe secret-reference metadata.
// Never stores or returns plaintext secrets.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock, LOCK_RANK } = require('./file-lock.cjs');
const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');

const CONFIG_SCHEMA = 'maple.config/1';
const CONFIG_VERSION = 1;

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,47}$/;
const ENV_VAR_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const MCP_CLIENT_TYPES = new Set(['chatgpt', 'claude-desktop', 'claude-code', 'gemini-cli', 'custom']);
const MCP_INBOUND_TRANSPORTS = new Set(['remote-oauth', 'stdio-http-proxy', 'stdio']);
const MCP_OUTBOUND_TRANSPORTS = new Set(['stdio', 'http']);
const TUNNEL_KINDS = new Set(['cloudflare', 'legacy']);

function isPlainObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
}

function validatePort(val, fallback) {
  if (val === undefined) return fallback;
  if (!Number.isInteger(val) || val < 1 || val > 65535) {
    throw new Error('invalid_port');
  }
  return val;
}

function validateOptionalUrl(val, { allowHttp = true } = {}) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val !== 'string') throw new Error('invalid_url');
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.length > 512) throw new Error('invalid_url');
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error('invalid_url');
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) {
    throw new Error('invalid_url_protocol');
  }
  if (u.username || u.password) {
    throw new Error('url_embedded_credentials_forbidden');
  }
  return trimmed;
}

function validateOptionalString(val, maxLen = 256) {
  if (val === null || val === undefined) return null;
  if (typeof val !== 'string') throw new Error('invalid_string');
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
    throw new Error('invalid_string');
  }
  return trimmed;
}

function validateIdentifier(val, prefix, errCode) {
  if (val === undefined || val === null || val === '') {
    return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  }
  if (typeof val !== 'string') throw new Error(errCode);
  const trimmed = val.trim().toLowerCase();
  if (!ID_RE.test(trimmed)) throw new Error(errCode);
  return trimmed;
}

function defaultConfig(nowMs = Date.now()) {
  return {
    schema: CONFIG_SCHEMA,
    configVersion: CONFIG_VERSION,
    storeVersion: 1,
    updatedAt: nowMs,
    runtime: {
      hubPort: 47821,
      oauthPort: 47822,
      controlPort: 47823,
      uiPort: 3000,
      lifecyclePort: 47824,
      oauthPublicUrl: null,
      enableUi: true,
      openBrowser: false,
      enableHttpDevWrites: false,
      enableFeedback: false,
      enableFeedbackRead: false
    },
    tunnels: {
      primary: 'cloudflare',
      cloudflare: {
        enabled: false,
        tunnelName: null,
        publicUrl: null,
        binaryPath: null,
        secretRef: null
      },
      legacy: {
        enabled: false,
        profileName: 'maple',
        binaryPath: null,
        chatgptClientId: 'chatgpt-remote',
        secretRef: null
      }
    },
    mcp: {
      inbound: { links: [] },
      outbound: { servers: [] }
    },
    workspaces: [],
    activeWorkspaceId: null,
    ai: {
      defaultProviderId: null,
      allowPaidFallback: false,
      geminiModel: null
    }
  };
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalizeLoadedConfig(raw, nowMs) {
  const base = defaultConfig(nowMs);
  if (!isPlainObject(raw)) return base;
  return {
    schema: CONFIG_SCHEMA,
    configVersion: CONFIG_VERSION,
    storeVersion: Number.isInteger(raw.storeVersion) && raw.storeVersion >= 1 ? raw.storeVersion : 1,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : nowMs,
    runtime: {
      ...base.runtime,
      ...(isPlainObject(raw.runtime) ? raw.runtime : {})
    },
    tunnels: {
      primary: TUNNEL_KINDS.has(raw.tunnels?.primary) ? raw.tunnels.primary : base.tunnels.primary,
      cloudflare: {
        ...base.tunnels.cloudflare,
        ...(isPlainObject(raw.tunnels?.cloudflare) ? raw.tunnels.cloudflare : {})
      },
      legacy: {
        ...base.tunnels.legacy,
        ...(isPlainObject(raw.tunnels?.legacy) ? raw.tunnels.legacy : {})
      }
    },
    mcp: {
      inbound: {
        links: Array.isArray(raw.mcp?.inbound?.links) ? raw.mcp.inbound.links : []
      },
      outbound: {
        servers: Array.isArray(raw.mcp?.outbound?.servers) ? raw.mcp.outbound.servers : []
      }
    },
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
    activeWorkspaceId: typeof raw.activeWorkspaceId === 'string' ? raw.activeWorkspaceId : null,
    ai: {
      ...base.ai,
      ...(isPlainObject(raw.ai) ? raw.ai : {})
    }
  };
}

function createConfigStore({
  coordinationDir,
  storePath = null,
  providerStore = null,
  now = () => Date.now()
} = {}) {
  if (!coordinationDir && !storePath) {
    throw new TypeError('coordination_dir_or_store_path_required');
  }
  const resolvedPath = storePath
    ? path.resolve(storePath)
    : path.join(path.resolve(coordinationDir), 'maple-config.json');
  const lockPath = path.join(path.dirname(resolvedPath), 'config-store.lock');

  function ensureDir() {
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  }

  function readUnsafe() {
    if (!fs.existsSync(resolvedPath)) {
      return defaultConfig(now());
    }
    const raw = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    return normalizeLoadedConfig(raw, now());
  }

  function writeUnsafe(cfg) {
    ensureDir();
    writeAtomicProtectedFile(resolvedPath, JSON.stringify(cfg, null, 2) + '\n');
  }

  function withLock(fn) {
    ensureDir();
    return withFileLock({ lockPath, rank: LOCK_RANK.CONFIG_STORE }, fn);
  }

  function mutate(mutator) {
    return withLock(() => {
      const current = readUnsafe();
      const ts = now();
      const result = mutator(current, ts);
      current.storeVersion += 1;
      current.updatedAt = ts;
      writeUnsafe(current);
      return { config: clone(current), result };
    });
  }

  function getConfig() {
    return withLock(() => clone(readUnsafe()));
  }

  function getRuntime() {
    return getConfig().runtime;
  }

  function updateRuntime(patch) {
    if (!isPlainObject(patch)) throw new Error('invalid_runtime_patch');
    const allowed = new Set([
      'hubPort', 'oauthPort', 'controlPort', 'uiPort', 'lifecyclePort',
      'oauthPublicUrl', 'enableUi', 'openBrowser', 'enableHttpDevWrites',
      'enableFeedback', 'enableFeedbackRead'
    ]);
    for (const k of Object.keys(patch)) {
      if (!allowed.has(k)) throw new Error(`unknown_field:${k}`);
    }
    return mutate(cfg => {
      const r = cfg.runtime;
      if (Object.hasOwn(patch, 'hubPort')) r.hubPort = validatePort(patch.hubPort, r.hubPort);
      if (Object.hasOwn(patch, 'oauthPort')) r.oauthPort = validatePort(patch.oauthPort, r.oauthPort);
      if (Object.hasOwn(patch, 'controlPort')) r.controlPort = validatePort(patch.controlPort, r.controlPort);
      if (Object.hasOwn(patch, 'uiPort')) r.uiPort = validatePort(patch.uiPort, r.uiPort);
      if (Object.hasOwn(patch, 'lifecyclePort')) r.lifecyclePort = validatePort(patch.lifecyclePort, r.lifecyclePort);
      if (Object.hasOwn(patch, 'oauthPublicUrl')) r.oauthPublicUrl = validateOptionalUrl(patch.oauthPublicUrl, { allowHttp: true });
      for (const boolKey of ['enableUi', 'openBrowser', 'enableHttpDevWrites', 'enableFeedback', 'enableFeedbackRead']) {
        if (Object.hasOwn(patch, boolKey)) {
          if (typeof patch[boolKey] !== 'boolean') throw new Error(`invalid_${boolKey}`);
          r[boolKey] = patch[boolKey];
        }
      }
      return clone(r);
    }).result;
  }

  function getAi() {
    return getConfig().ai;
  }

  function updateAi(patch) {
    if (!isPlainObject(patch)) throw new Error('invalid_ai_patch');
    for (const k of Object.keys(patch)) {
      if (k !== 'defaultProviderId' && k !== 'allowPaidFallback' && k !== 'geminiModel') {
        throw new Error(`unknown_field:${k}`);
      }
    }
    return mutate(cfg => {
      if (Object.hasOwn(patch, 'defaultProviderId')) {
        cfg.ai.defaultProviderId = validateOptionalString(patch.defaultProviderId, 64);
      }
      if (Object.hasOwn(patch, 'allowPaidFallback')) {
        if (typeof patch.allowPaidFallback !== 'boolean') throw new Error('invalid_allowPaidFallback');
        cfg.ai.allowPaidFallback = patch.allowPaidFallback;
      }
      if (Object.hasOwn(patch, 'geminiModel')) {
        cfg.ai.geminiModel = validateOptionalString(patch.geminiModel, 128);
      }
      return clone(cfg.ai);
    }).result;
  }

  function getTunnels() {
    return getConfig().tunnels;
  }

  function updateTunnels(patch) {
    if (!isPlainObject(patch)) throw new Error('invalid_tunnels_patch');
    for (const k of Object.keys(patch)) {
      if (!['primary', 'cloudflare', 'legacy'].includes(k)) {
        throw new Error(`unknown_field:${k}`);
      }
    }
    return mutate(cfg => {
      if (Object.hasOwn(patch, 'primary')) {
        if (!TUNNEL_KINDS.has(patch.primary)) throw new Error('invalid_tunnel_kind');
        cfg.tunnels.primary = patch.primary;
      }
      if (Object.hasOwn(patch, 'cloudflare')) {
        if (!isPlainObject(patch.cloudflare)) throw new Error('invalid_cloudflare_config');
        const cf = patch.cloudflare;
        for (const k of Object.keys(cf)) {
          if (!['enabled', 'tunnelName', 'publicUrl', 'binaryPath', 'secretRef'].includes(k)) {
            throw new Error(`unknown_field:cloudflare.${k}`);
          }
        }
        if (Object.hasOwn(cf, 'enabled')) {
          if (typeof cf.enabled !== 'boolean') throw new Error('invalid_cloudflare_enabled');
          cfg.tunnels.cloudflare.enabled = cf.enabled;
        }
        if (Object.hasOwn(cf, 'tunnelName')) cfg.tunnels.cloudflare.tunnelName = validateOptionalString(cf.tunnelName, 128);
        if (Object.hasOwn(cf, 'publicUrl')) cfg.tunnels.cloudflare.publicUrl = validateOptionalUrl(cf.publicUrl, { allowHttp: false });
        if (Object.hasOwn(cf, 'binaryPath')) cfg.tunnels.cloudflare.binaryPath = validateOptionalString(cf.binaryPath, 512);
        if (Object.hasOwn(cf, 'secretRef')) cfg.tunnels.cloudflare.secretRef = validateOptionalString(cf.secretRef, 128);
      }
      if (Object.hasOwn(patch, 'legacy')) {
        if (!isPlainObject(patch.legacy)) throw new Error('invalid_legacy_config');
        const lg = patch.legacy;
        for (const k of Object.keys(lg)) {
          if (!['enabled', 'profileName', 'binaryPath', 'chatgptClientId', 'secretRef'].includes(k)) {
            throw new Error(`unknown_field:legacy.${k}`);
          }
        }
        if (Object.hasOwn(lg, 'enabled')) {
          if (typeof lg.enabled !== 'boolean') throw new Error('invalid_legacy_enabled');
          cfg.tunnels.legacy.enabled = lg.enabled;
        }
        if (Object.hasOwn(lg, 'profileName')) {
          const pn = validateOptionalString(lg.profileName, 64);
          if (!pn) throw new Error('invalid_profile_name');
          cfg.tunnels.legacy.profileName = pn;
        }
        if (Object.hasOwn(lg, 'binaryPath')) cfg.tunnels.legacy.binaryPath = validateOptionalString(lg.binaryPath, 512);
        if (Object.hasOwn(lg, 'chatgptClientId')) {
          const cid = validateOptionalString(lg.chatgptClientId, 64);
          if (!cid) throw new Error('invalid_chatgpt_client_id');
          cfg.tunnels.legacy.chatgptClientId = cid;
        }
        if (Object.hasOwn(lg, 'secretRef')) cfg.tunnels.legacy.secretRef = validateOptionalString(lg.secretRef, 128);
      }
      return clone(cfg.tunnels);
    }).result;
  }

  function getWorkspaces() {
    const cfg = getConfig();
    return { workspaces: cfg.workspaces, activeWorkspaceId: cfg.activeWorkspaceId };
  }

  function upsertWorkspace(input) {
    if (!isPlainObject(input)) throw new Error('invalid_workspace');
    const name = validateOptionalString(input.name, 96);
    const repoPath = validateOptionalString(input.repoPath, 512);
    if (!name) throw new Error('workspace_name_required');
    if (!repoPath) throw new Error('workspace_repo_path_required');
    const workspaceId = validateIdentifier(input.workspaceId, 'ws', 'invalid_workspace_id');
    const description = validateOptionalString(input.description, 280);
    const defaultProviderId = validateOptionalString(input.defaultProviderId, 64);
    const rawSvc = isPlainObject(input.services) ? input.services : {};
    const services = {
      hub: rawSvc.hub !== undefined ? Boolean(rawSvc.hub) : true,
      ui: rawSvc.ui !== undefined ? Boolean(rawSvc.ui) : true,
      oauth: rawSvc.oauth !== undefined ? Boolean(rawSvc.oauth) : false,
      tunnel: rawSvc.tunnel !== undefined ? Boolean(rawSvc.tunnel) : false,
      devWrites: rawSvc.devWrites !== undefined ? Boolean(rawSvc.devWrites) : false
    };
    return mutate((cfg, ts) => {
      const idx = cfg.workspaces.findIndex(w => w.workspaceId === workspaceId);
      const record = {
        workspaceId,
        name,
        repoPath,
        description,
        services,
        defaultProviderId,
        createdAt: idx >= 0 ? cfg.workspaces[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) cfg.workspaces[idx] = record;
      else cfg.workspaces.push(record);
      if (input.setActive === true || !cfg.activeWorkspaceId) {
        cfg.activeWorkspaceId = workspaceId;
      }
      return { workspace: clone(record), activeWorkspaceId: cfg.activeWorkspaceId };
    }).result;
  }

  function removeWorkspace(workspaceId) {
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) throw new Error('invalid_workspace_id');
    return mutate(cfg => {
      const idx = cfg.workspaces.findIndex(w => w.workspaceId === workspaceId);
      if (idx < 0) throw new Error('workspace_not_found');
      const [removed] = cfg.workspaces.splice(idx, 1);
      if (cfg.activeWorkspaceId === workspaceId) {
        cfg.activeWorkspaceId = cfg.workspaces[0]?.workspaceId || null;
      }
      return { removed: clone(removed), activeWorkspaceId: cfg.activeWorkspaceId };
    }).result;
  }

  function setActiveWorkspace(workspaceId) {
    return mutate(cfg => {
      if (workspaceId === null || workspaceId === '') {
        cfg.activeWorkspaceId = null;
        return { activeWorkspaceId: null };
      }
      const found = cfg.workspaces.find(w => w.workspaceId === workspaceId);
      if (!found) throw new Error('workspace_not_found');
      cfg.activeWorkspaceId = found.workspaceId;
      return { activeWorkspaceId: found.workspaceId };
    }).result;
  }

  function listInboundLinks() {
    return getConfig().mcp.inbound.links;
  }

  function upsertInboundLink(input) {
    if (!isPlainObject(input)) throw new Error('invalid_inbound_link');
    const label = validateOptionalString(input.label, 96);
    if (!label) throw new Error('inbound_link_label_required');
    if (!MCP_CLIENT_TYPES.has(input.clientType)) throw new Error('invalid_mcp_client_type');
    if (!MCP_INBOUND_TRANSPORTS.has(input.transport)) throw new Error('invalid_mcp_inbound_transport');
    const linkId = validateIdentifier(input.linkId, 'lnk', 'invalid_link_id');
    const endpointUrl = validateOptionalUrl(input.endpointUrl, { allowHttp: true });
    const clientId = validateOptionalString(input.clientId, 64);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    return mutate((cfg, ts) => {
      const links = cfg.mcp.inbound.links;
      const idx = links.findIndex(l => l.linkId === linkId);
      const record = {
        linkId,
        label,
        clientType: input.clientType,
        transport: input.transport,
        endpointUrl,
        clientId,
        enabled,
        createdAt: idx >= 0 ? links[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) links[idx] = record;
      else links.push(record);
      return clone(record);
    }).result;
  }

  function removeInboundLink(linkId) {
    return mutate(cfg => {
      const links = cfg.mcp.inbound.links;
      const idx = links.findIndex(l => l.linkId === linkId);
      if (idx < 0) throw new Error('inbound_link_not_found');
      const [removed] = links.splice(idx, 1);
      return clone(removed);
    }).result;
  }

  function listOutboundServers() {
    return getConfig().mcp.outbound.servers;
  }

  function getOutboundServer(serverId) {
    if (typeof serverId !== 'string') return null;
    return listOutboundServers().find(s => s.serverId === serverId) || null;
  }

  function validateOutboundArgs(raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > 32) throw new Error('invalid_outbound_args');
    return raw.map(item => {
      if (typeof item !== 'string' || item.length > 512 || item.includes('\0') || /[\r\n]/.test(item)) {
        throw new Error('invalid_outbound_args');
      }
      return item;
    });
  }

  function validateEnvVarNames(raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > 32) throw new Error('invalid_env_var_names');
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== 'string') throw new Error('invalid_env_var_names');
      const name = item.trim();
      if (!ENV_VAR_NAME_RE.test(name)) throw new Error('invalid_env_var_names');
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  function upsertOutboundServer(input) {
    if (!isPlainObject(input)) throw new Error('invalid_outbound_server');
    const name = validateOptionalString(input.name, 96);
    if (!name) throw new Error('outbound_server_name_required');
    if (!MCP_OUTBOUND_TRANSPORTS.has(input.transport)) throw new Error('invalid_mcp_outbound_transport');
    const serverId = validateIdentifier(input.serverId, 'mcp', 'invalid_server_id');
    const command = input.transport === 'stdio' ? validateOptionalString(input.command, 512) : null;
    if (input.transport === 'stdio' && !command) throw new Error('outbound_stdio_command_required');
    const args = input.transport === 'stdio' ? validateOutboundArgs(input.args) : [];
    const endpointUrl = input.transport === 'http' ? validateOptionalUrl(input.endpointUrl, { allowHttp: true }) : null;
    if (input.transport === 'http' && !endpointUrl) throw new Error('outbound_http_url_required');
    const envVarNames = validateEnvVarNames(input.envVarNames);
    const secretRef = validateOptionalString(input.secretRef, 128);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    return mutate((cfg, ts) => {
      const servers = cfg.mcp.outbound.servers;
      const idx = servers.findIndex(s => s.serverId === serverId);
      const record = {
        serverId,
        name,
        transport: input.transport,
        command,
        args,
        endpointUrl,
        envVarNames,
        secretRef,
        enabled,
        createdAt: idx >= 0 ? servers[idx].createdAt : ts,
        updatedAt: ts
      };
      if (idx >= 0) servers[idx] = record;
      else servers.push(record);
      return clone(record);
    }).result;
  }

  function updateOutboundServer(serverId, patch) {
    if (!isPlainObject(patch)) throw new Error('invalid_outbound_server_patch');
    const existing = getOutboundServer(serverId);
    if (!existing) throw new Error('outbound_server_not_found');
    return upsertOutboundServer({
      ...existing,
      ...patch,
      serverId: existing.serverId
    });
  }

  function removeOutboundServer(serverId) {
    return mutate(cfg => {
      const servers = cfg.mcp.outbound.servers;
      const idx = servers.findIndex(s => s.serverId === serverId);
      if (idx < 0) throw new Error('outbound_server_not_found');
      const [removed] = servers.splice(idx, 1);
      return clone(removed);
    }).result;
  }

  function listSecretsMetadata() {
    const out = [];
    if (providerStore && typeof providerStore.listProviders === 'function') {
      try {
        const rawProviders = providerStore.listProviders();
        const providers = Array.isArray(rawProviders)
          ? rawProviders
          : (Array.isArray(rawProviders?.providers) ? rawProviders.providers : []);
        for (const p of providers) {
          if (p.hasCredential || (Array.isArray(p.credentials) && p.credentials.length > 0)) {
            out.push({
              secretRef: `provider:${p.providerId}`,
              namespace: 'ai-provider',
              secretId: p.providerId,
              label: p.displayName || p.providerId,
              maskedPreview: p.credentialSummary || 'configured',
              createdAt: p.createdAt || 0,
              updatedAt: p.updatedAt || 0
            });
          }
        }
      } catch {}
    }
    const cfg = getConfig();
    if (cfg.tunnels.cloudflare.secretRef) {
      out.push({
        secretRef: cfg.tunnels.cloudflare.secretRef,
        namespace: 'tunnel',
        secretId: 'cloudflare',
        label: 'Cloudflare Tunnel Token',
        maskedPreview: 'ref-configured',
        createdAt: cfg.updatedAt,
        updatedAt: cfg.updatedAt
      });
    }
    if (cfg.tunnels.legacy.secretRef) {
      out.push({
        secretRef: cfg.tunnels.legacy.secretRef,
        namespace: 'tunnel',
        secretId: 'legacy',
        label: 'Legacy Tunnel Credential',
        maskedPreview: 'ref-configured',
        createdAt: cfg.updatedAt,
        updatedAt: cfg.updatedAt
      });
    }
    for (const s of cfg.mcp.outbound.servers) {
      if (s.secretRef) {
        out.push({
          secretRef: s.secretRef,
          namespace: 'mcp-outbound',
          secretId: s.serverId,
          label: `${s.name} Credential`,
          maskedPreview: 'ref-configured',
          createdAt: s.createdAt,
          updatedAt: s.updatedAt
        });
      }
    }
    return out;
  }

  return Object.freeze({
    storePath: resolvedPath,
    getConfig,
    getRuntime,
    updateRuntime,
    getAi,
    updateAi,
    getTunnels,
    updateTunnels,
    getWorkspaces,
    upsertWorkspace,
    removeWorkspace,
    setActiveWorkspace,
    listInboundLinks,
    upsertInboundLink,
    removeInboundLink,
    listOutboundServers,
    getOutboundServer,
    upsertOutboundServer,
    updateOutboundServer,
    removeOutboundServer,
    listSecretsMetadata
  });
}

module.exports = {
  CONFIG_SCHEMA,
  CONFIG_VERSION,
  createConfigStore
};
