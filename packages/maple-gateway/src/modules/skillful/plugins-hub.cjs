'use strict';
// Unified Skillful Plugins Hub for Maple Gateway.
// Supports 3 plugin kinds:
// 1) 'mcp-server'  — external stdio (shell: false) or Streamable HTTP MCP servers
// 2) 'custom-tools' — workspace-confined CLI (shell: false) & SSRF-protected HTTP tools
// 3) 'bundle'      — slash commands, hooks, linked skills/subagents, and embedded MCP definitions
// Features starter templates, .mcp.json & plugin.json importers, secret masking/redaction,
// live federated tool exposure (plugin_<slug>__<tool>), and Action Receipt integration.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const {
  scrubSecrets,
  createWindowsDpapiProvider,
  encryptCredentialSecret,
  decryptCredentialSecret
} = require('../../provider-credential-store.cjs');

const PLUGINS_SCHEMA = 'maple.plugins-hub/1';
const PLUGIN_SECRETS_SCHEMA = 'maple.plugin-secrets/1';
const VALID_KINDS = new Set(['mcp-server', 'custom-tools', 'bundle']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_HTTP_RESPONSE_BYTES = 512 * 1024;
const DEFAULT_TOOL_TIMEOUT_MS = 15000;

const STARTER_TEMPLATES = Object.freeze([
  {
    templateId: 'github-mcp',
    name: 'GitHub MCP Server',
    slug: 'github-mcp',
    kind: 'mcp-server',
    description: 'Connects official GitHub MCP server over stdio for repository issues, PRs, and code search.',
    config: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      envKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN']
    },
    requiredSecrets: ['GITHUB_PERSONAL_ACCESS_TOKEN']
  },
  {
    templateId: 'workspace-cli-runner',
    name: 'Workspace Diagnostics CLI',
    slug: 'workspace-diagnostics',
    kind: 'custom-tools',
    description: 'Workspace-confined read-only Node/Git inspection tools running safely with shell: false.',
    config: {
      tools: [
        {
          name: 'git_short_status',
          description: 'Show concise git branch and working tree status inside the workspace.',
          runner: 'cli',
          command: 'git',
          args: ['status', '-sb'],
          riskRank: 1,
          inputSchema: { type: 'object', properties: {} }
        },
        {
          name: 'node_version',
          description: 'Report the local Node.js runtime version.',
          runner: 'cli',
          command: 'node',
          args: ['-v'],
          riskRank: 0,
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    },
    requiredSecrets: []
  },
  {
    templateId: 'public-http-json',
    name: 'HTTP JSON Inspector',
    slug: 'http-json-inspector',
    kind: 'custom-tools',
    description: 'SSRF-guarded public HTTPS JSON GET tool template for connecting external SaaS REST APIs.',
    config: {
      tools: [
        {
          name: 'fetch_status_json',
          description: 'Fetch JSON status from a configured public HTTPS endpoint.',
          runner: 'http',
          method: 'GET',
          url: 'https://api.github.com/zen',
          headers: { Accept: 'application/json' },
          riskRank: 1,
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    },
    requiredSecrets: []
  },
  {
    templateId: 'maple-dev-bundle',
    name: 'Maple Developer Workflow Bundle',
    slug: 'maple-dev-bundle',
    kind: 'bundle',
    description: 'Agent workflow bundle linking review slash commands, verification hooks, and project skills.',
    config: {
      slashCommands: [
        { name: '/review-diff', description: 'Inspect current repo diff and summarize risks before commit.' },
        { name: '/verify-tests', description: 'Run scoped repository test suite and record receipt.' }
      ],
      hooks: [
        { event: 'post_edit', action: 'run_syntax_check' }
      ],
      linkedSkillSlugs: [],
      linkedSubagentSlugs: []
    },
    requiredSecrets: []
  }
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function defaultPluginsRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'plugins-hub');
}

function slugify(raw) {
  const clean = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return SLUG_RE.test(clean) ? clean : `plugin-${crypto.randomBytes(4).toString('hex')}`;
}

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const parts = host.split('.').map(n => Number.parseInt(n, 10));
    if (parts[0] === 127) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  }
  if (ipVer === 6) {
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function validatePublicHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('invalid_http_tool_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('unsupported_url_scheme');
  }
  if (u.username || u.password) {
    throw new Error('url_credentials_not_allowed');
  }
  if (isPrivateOrLoopbackHost(u.hostname)) {
    throw new Error('private_or_loopback_url_blocked');
  }
  return u;
}

function redactSecretValues(text, secretValues = []) {
  let out = String(text ?? '');
  for (const val of secretValues) {
    if (typeof val === 'string' && val.length >= 4) {
      out = out.split(val).join('[REDACTED_SECRET]');
    }
  }
  return scrubSecrets(out);
}

function resolveConfinedCwd(requestedCwd, workspaceRoot) {
  const base = path.resolve(workspaceRoot || process.cwd());
  if (!requestedCwd) return base;
  const resolved = path.resolve(base, String(requestedCwd));
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new Error('cwd_outside_workspace_boundary');
  }
  return resolved;
}

function runConfinedCliTool(toolDef, argsObj, { workspaceRoot, secrets = {}, timeoutMs = DEFAULT_TOOL_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const command = String(toolDef.command || '').trim();
    if (!command || /[\u0000-\u001f;&|`$<>]/.test(command)) {
      reject(new Error('invalid_cli_command'));
      return;
    }
    const baseArgs = Array.isArray(toolDef.args) ? toolDef.args.map(String) : [];
    const extraArgs = Array.isArray(argsObj?.extraArgs) ? argsObj.extraArgs.map(String) : [];
    const finalArgs = [...baseArgs, ...extraArgs];
    for (const a of finalArgs) {
      if (a.includes('\0')) {
        reject(new Error('invalid_cli_argument'));
        return;
      }
    }

    let cwd;
    try {
      cwd = resolveConfinedCwd(argsObj?.cwd || toolDef.cwd, workspaceRoot);
    } catch (err) {
      reject(err);
      return;
    }

    const env = {};
    for (const k of ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'NODE_ENV']) {
      if (typeof process.env[k] === 'string') env[k] = process.env[k];
    }
    for (const [k, v] of Object.entries(secrets)) {
      if (/^[A-Z0-9_]{1,64}$/i.test(k) && typeof v === 'string') env[k] = v;
    }

    const child = spawn(command, finalArgs, {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const secretVals = Object.values(secrets);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGTERM'); } catch {}
      resolve({
        status: 'TIMED_OUT',
        exitCode: null,
        stdout: redactSecretValues(stdout, secretVals),
        stderr: redactSecretValues(stderr, secretVals),
        cwd
      });
    }, Math.max(500, Math.min(60000, Number(timeoutMs) || DEFAULT_TOOL_TIMEOUT_MS)));
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (stdout.length < 128 * 1024) stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });

    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(redactSecretValues(err.message || 'cli_spawn_failed', secretVals)));
    });

    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        status: code === 0 ? 'OK' : 'FAILED',
        exitCode: code,
        stdout: redactSecretValues(stdout, secretVals),
        stderr: redactSecretValues(stderr, secretVals),
        cwd
      });
    });
  });
}

function runPublicHttpTool(toolDef, argsObj, { secrets = {}, timeoutMs = DEFAULT_TOOL_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let targetUrl;
    try {
      targetUrl = validatePublicHttpUrl(argsObj?.urlOverride ? String(toolDef.url) : String(toolDef.url));
    } catch (err) {
      reject(err);
      return;
    }

    const method = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(String(toolDef.method || 'GET').toUpperCase())
      ? String(toolDef.method || 'GET').toUpperCase()
      : 'GET';

    const headers = { 'User-Agent': 'Maple-Plugins-Hub/1.0' };
    if (isPlainObject(toolDef.headers)) {
      for (const [hk, hv] of Object.entries(toolDef.headers)) {
        let resolvedVal = String(hv);
        // Resolve {{SECRET_NAME}} placeholders strictly server-side
        resolvedVal = resolvedVal.replace(/\{\{([A-Z0-9_]{1,64})\}\}/g, (_, key) =>
          typeof secrets[key] === 'string' ? secrets[key] : ''
        );
        headers[hk] = resolvedVal;
      }
    }

    const payloadBody = method !== 'GET' && argsObj?.body !== undefined
      ? JSON.stringify(argsObj.body)
      : null;
    if (payloadBody) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payloadBody);
    }

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const secretVals = Object.values(secrets);
    let settled = false;

    const req = transport.request(targetUrl, { method, headers, timeout: timeoutMs }, res => {
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total <= MAX_HTTP_RESPONSE_BYTES) chunks.push(chunk);
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const bodyText = redactSecretValues(Buffer.concat(chunks).toString('utf8'), secretVals);
        resolve({
          status: res.statusCode >= 200 && res.statusCode < 300 ? 'OK' : 'FAILED',
          httpStatus: res.statusCode,
          body: bodyText.slice(0, 64 * 1024),
          truncated: total > MAX_HTTP_RESPONSE_BYTES
        });
      });
    });

    req.on('timeout', () => {
      if (settled) return;
      settled = true;
      req.destroy();
      resolve({ status: 'TIMED_OUT', httpStatus: null, body: '' });
    });

    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(new Error(redactSecretValues(err.message || 'http_tool_failed', secretVals)));
    });

    if (payloadBody) req.write(payloadBody);
    req.end();
  });
}

function createPluginsHub({
  coordinationDir = null,
  rootDir = null,
  outboundMcpManager = null,
  receiptStore = null,
  auditLogger = null,
  defaultWorkspaceRoot = process.cwd(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'plugins-hub') : defaultPluginsRoot());
  const pluginsPath = path.join(baseDir, 'plugins.json');
  const secretsPath = path.join(baseDir, 'plugin-secrets.json');
  const masterKeyPath = path.join(baseDir, 'plugin-secrets.master.dpapi');
  const lockPath = path.join(baseDir, 'plugins.lock');
  const recoverLockPath = path.join(baseDir, 'plugins.recover.lock');
  const dpapi = createWindowsDpapiProvider();
  let cachedMasterKey = null;

  function ensureMasterKey(allowCreate = false) {
    if (cachedMasterKey) return cachedMasterKey;
    if (fs.existsSync(masterKeyPath)) {
      const rec = JSON.parse(fs.readFileSync(masterKeyPath, 'utf8'));
      if (!rec || typeof rec.protectedKey !== 'string') {
        throw new Error('plugin_secrets_master_key_corrupted');
      }
      const keyBuf = dpapi.unprotect(Buffer.from(rec.protectedKey, 'base64'));
      if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 32) {
        throw new Error('plugin_secrets_master_key_invalid');
      }
      cachedMasterKey = keyBuf;
      return cachedMasterKey;
    }
    if (!allowCreate) return null;
    ensureDirs();
    const freshKey = crypto.randomBytes(32);
    const protectedBuf = dpapi.protect(freshKey);
    const payload = JSON.stringify({
      schema: 'maple.plugin-secrets-master-key/1',
      protection: dpapi.kind || 'windows_dpapi_current_user',
      createdAt: new Date().toISOString(),
      protectedKey: protectedBuf.toString('base64')
    }, null, 2) + '\n';
    writeAtomicProtectedFile(masterKeyPath, payload);
    cachedMasterKey = freshKey;
    return cachedMasterKey;
  }

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withPluginsLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.PLUGINS_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'plugins_store_lock_timeout'
    }, fn);
  }

  function readPluginsRaw() {
    if (!fs.existsSync(pluginsPath)) {
      return { schema: PLUGINS_SCHEMA, storeVersion: 0, updatedAt: null, plugins: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(pluginsPath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== PLUGINS_SCHEMA || !Array.isArray(parsed.plugins)) {
      throw new Error('malformed_plugins_store');
    }
    return parsed;
  }

  function writePluginsLocked(state) {
    const next = {
      schema: PLUGINS_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date().toISOString(),
      plugins: state.plugins
    };
    writeAtomicProtectedFile(pluginsPath, JSON.stringify(next, null, 2));
    return next;
  }

  function readSecretsRaw() {
    if (!fs.existsSync(secretsPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (!isPlainObject(parsed)) return {};
      if (parsed.schema === PLUGIN_SECRETS_SCHEMA && isPlainObject(parsed.encrypted)) {
        const masterKey = ensureMasterKey(false);
        if (!masterKey) return {};
        const plaintext = decryptCredentialSecret(masterKey, parsed.encrypted, {
          providerId: 'plugins-hub',
          credentialId: 'plugin-secrets'
        });
        const decoded = JSON.parse(plaintext);
        return isPlainObject(decoded) ? decoded : {};
      }
      return parsed;
    } catch {
      return {};
    }
  }

  function writeSecretsLocked(allSecrets) {
    const masterKey = ensureMasterKey(true);
    const encrypted = encryptCredentialSecret(masterKey, JSON.stringify(allSecrets || {}), {
      providerId: 'plugins-hub',
      credentialId: 'plugin-secrets',
      keyVersion: 1
    });
    writeAtomicProtectedFile(secretsPath, JSON.stringify({
      schema: PLUGIN_SECRETS_SCHEMA,
      updatedAt: new Date().toISOString(),
      encrypted
    }, null, 2));
  }

  function maskPluginView(plugin, allSecrets) {
    const pluginSecrets = isPlainObject(allSecrets[plugin.slug]) ? allSecrets[plugin.slug] : {};
    const maskedSecrets = {};
    for (const k of Object.keys(pluginSecrets)) {
      maskedSecrets[k] = { configured: true, masked: '••••••••' };
    }
    return {
      ...plugin,
      secrets: maskedSecrets
    };
  }

  function listTemplates() {
    return STARTER_TEMPLATES.map(t => ({ ...t }));
  }

  function listPlugins({ kind = null, enabledOnly = false } = {}) {
    ensureDirs();
    const state = readPluginsRaw();
    const secrets = readSecretsRaw();
    return state.plugins
      .filter(p => (kind ? p.kind === kind : true))
      .filter(p => (enabledOnly ? Boolean(p.enabled) : true))
      .map(p => maskPluginView(p, secrets));
  }

  function getPlugin(slugOrId) {
    ensureDirs();
    const state = readPluginsRaw();
    const secrets = readSecretsRaw();
    const found = state.plugins.find(p => p.slug === slugOrId || p.id === slugOrId);
    return found ? maskPluginView(found, secrets) : null;
  }

  function deriveSyncedTools(plugin) {
    if (plugin.kind === 'custom-tools') {
      const tools = Array.isArray(plugin.config?.tools) ? plugin.config.tools : [];
      return tools
        .filter(t => t && typeof t.name === 'string' && t.name.trim())
        .map(t => {
          const cleanName = t.name.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
          return {
            toolName: cleanName,
            federatedName: `plugin_${plugin.slug.replace(/-/g, '_')}__${cleanName}`,
            description: scrubSecrets(String(t.description || '')).slice(0, 300),
            runner: t.runner === 'http' ? 'http' : 'cli',
            riskRank: Number.isInteger(t.riskRank) ? Math.max(0, Math.min(3, t.riskRank)) : 2,
            inputSchema: isPlainObject(t.inputSchema) ? t.inputSchema : { type: 'object', properties: {} }
          };
        });
    }
    if (plugin.kind === 'bundle') {
      const cmds = Array.isArray(plugin.config?.slashCommands) ? plugin.config.slashCommands : [];
      return cmds
        .filter(c => c && typeof c.name === 'string')
        .map(c => {
          const cleanName = c.name.replace(/^\//, '').replace(/[^a-zA-Z0-9_-]/g, '_');
          return {
            toolName: cleanName,
            federatedName: `plugin_${plugin.slug.replace(/-/g, '_')}__${cleanName}`,
            description: scrubSecrets(String(c.description || '')).slice(0, 300),
            runner: 'bundle-command',
            riskRank: 1,
            inputSchema: { type: 'object', properties: { input: { type: 'string' } } }
          };
        });
    }
    if (plugin.kind === 'mcp-server') {
      const cached = Array.isArray(plugin.syncedTools) ? plugin.syncedTools : [];
      return cached;
    }
    return [];
  }

  function upsertPlugin({
    slug = null,
    name,
    kind = 'custom-tools',
    description = '',
    enabled = true,
    config = {},
    secrets = null,
    source = 'manual'
  } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('plugin_name_required');
    if (!VALID_KINDS.has(kind)) throw new Error('invalid_plugin_kind');
    const cleanSlug = slug ? slugify(slug) : slugify(name);
    const cleanName = scrubSecrets(name.trim()).slice(0, 120);
    const cleanDesc = scrubSecrets(String(description || '').trim()).slice(0, 400);
    const now = new Date().toISOString();

    // Validate custom HTTP tool URLs upfront
    if (kind === 'custom-tools' && Array.isArray(config?.tools)) {
      for (const t of config.tools) {
        if (t?.runner === 'http') {
          validatePublicHttpUrl(t.url);
        }
      }
    }

    return withPluginsLock(() => {
      const state = readPluginsRaw();
      const allSecrets = readSecretsRaw();
      const idx = state.plugins.findIndex(p => p.slug === cleanSlug);
      const existing = idx >= 0 ? state.plugins[idx] : null;

      if (isPlainObject(secrets)) {
        const nextSecretMap = { ...(isPlainObject(allSecrets[cleanSlug]) ? allSecrets[cleanSlug] : {}) };
        for (const [sk, sv] of Object.entries(secrets)) {
          if (!/^[A-Z0-9_]{1,64}$/i.test(sk)) continue;
          if (sv === null || sv === '') delete nextSecretMap[sk];
          else if (typeof sv === 'string') nextSecretMap[sk] = sv;
        }
        allSecrets[cleanSlug] = nextSecretMap;
        writeSecretsLocked(allSecrets);
      }

      const record = {
        id: existing ? existing.id : `plg_${crypto.randomBytes(6).toString('hex')}`,
        slug: cleanSlug,
        name: cleanName,
        kind,
        description: cleanDesc,
        enabled: Boolean(enabled),
        source: String(source || 'manual').slice(0, 80),
        config: isPlainObject(config) ? config : {},
        syncedTools: existing?.syncedTools || [],
        healthStatus: kind === 'mcp-server' ? (existing?.healthStatus || 'idle') : 'ready',
        lastSyncedAt: existing?.lastSyncedAt || now,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now
      };
      record.syncedTools = deriveSyncedTools(record);

      if (idx >= 0) state.plugins[idx] = record;
      else state.plugins.push(record);
      writePluginsLocked(state);

      return maskPluginView(record, allSecrets);
    });
  }

  function installTemplate(templateId, { secrets = null } = {}) {
    const tpl = STARTER_TEMPLATES.find(t => t.templateId === templateId || t.slug === templateId);
    if (!tpl) throw new Error('plugin_template_not_found');
    return upsertPlugin({
      slug: tpl.slug,
      name: tpl.name,
      kind: tpl.kind,
      description: tpl.description,
      enabled: true,
      config: JSON.parse(JSON.stringify(tpl.config)),
      secrets,
      source: `template:${tpl.templateId}`
    });
  }

  function importManifest({ format = 'auto', payload, source = 'import' } = {}) {
    let obj = payload;
    if (typeof payload === 'string') {
      try {
        obj = JSON.parse(payload);
      } catch {
        throw new Error('invalid_manifest_json');
      }
    }
    if (!isPlainObject(obj)) throw new Error('invalid_manifest_object');

    const imported = [];
    // .mcp.json format: { mcpServers: { ... } }
    if ((format === 'auto' || format === 'mcp-json') && isPlainObject(obj.mcpServers)) {
      for (const [serverKey, spec] of Object.entries(obj.mcpServers)) {
        if (!isPlainObject(spec)) continue;
        const transport = spec.url ? 'http' : 'stdio';
        const plugin = upsertPlugin({
          slug: serverKey,
          name: spec.name || serverKey,
          kind: 'mcp-server',
          description: spec.description || `Imported MCP server (${transport})`,
          enabled: true,
          config: {
            transport,
            command: spec.command || null,
            args: Array.isArray(spec.args) ? spec.args.map(String) : [],
            url: spec.url || null,
            envKeys: isPlainObject(spec.env) ? Object.keys(spec.env) : []
          },
          secrets: isPlainObject(spec.env) ? spec.env : null,
          source: `${source}:mcp-json`
        });
        imported.push(plugin);
      }
      return { format: 'mcp-json', count: imported.length, plugins: imported };
    }

    // plugin.json / GitHub manifest format
    if (typeof obj.name === 'string') {
      const kind = VALID_KINDS.has(obj.kind)
        ? obj.kind
        : (Array.isArray(obj.tools) ? 'custom-tools' : (obj.command || obj.url ? 'mcp-server' : 'bundle'));
      const config = isPlainObject(obj.config)
        ? obj.config
        : {
            ...(obj.command ? { transport: 'stdio', command: obj.command, args: obj.args || [] } : {}),
            ...(obj.url ? { transport: 'http', url: obj.url } : {}),
            ...(Array.isArray(obj.tools) ? { tools: obj.tools } : {}),
            ...(Array.isArray(obj.slashCommands) ? { slashCommands: obj.slashCommands } : {}),
            ...(Array.isArray(obj.hooks) ? { hooks: obj.hooks } : {}),
            ...(Array.isArray(obj.linkedSkillSlugs) ? { linkedSkillSlugs: obj.linkedSkillSlugs } : {}),
            ...(Array.isArray(obj.linkedSubagentSlugs) ? { linkedSubagentSlugs: obj.linkedSubagentSlugs } : {})
          };
      const plugin = upsertPlugin({
        slug: obj.slug || obj.name,
        name: obj.name,
        kind,
        description: obj.description || '',
        enabled: obj.enabled !== false,
        config,
        source: `${source}:plugin-json`
      });
      imported.push(plugin);
      return { format: 'plugin-json', count: imported.length, plugins: imported };
    }

    throw new Error('unrecognized_plugin_manifest');
  }

  function togglePlugin(slugOrId, enabled) {
    return withPluginsLock(() => {
      const state = readPluginsRaw();
      const secrets = readSecretsRaw();
      const found = state.plugins.find(p => p.slug === slugOrId || p.id === slugOrId);
      if (!found) throw new Error('plugin_not_found');
      found.enabled = Boolean(enabled);
      found.updatedAt = new Date().toISOString();
      writePluginsLocked(state);
      return maskPluginView(found, secrets);
    });
  }

  function deletePlugin(slugOrId) {
    return withPluginsLock(() => {
      const state = readPluginsRaw();
      const idx = state.plugins.findIndex(p => p.slug === slugOrId || p.id === slugOrId);
      if (idx < 0) return { deleted: false };
      const [removed] = state.plugins.splice(idx, 1);
      writePluginsLocked(state);
      const secrets = readSecretsRaw();
      if (Object.hasOwn(secrets, removed.slug)) {
        delete secrets[removed.slug];
        writeSecretsLocked(secrets);
      }
      return { deleted: true, slug: removed.slug };
    });
  }

  async function syncPlugin(slugOrId) {
    const current = getPlugin(slugOrId);
    if (!current) throw new Error('plugin_not_found');

    let syncedTools = deriveSyncedTools(current);
    let healthStatus = 'ready';

    if (current.kind === 'mcp-server' && outboundMcpManager) {
      try {
        const statuses = outboundMcpManager.listStatus ? outboundMcpManager.listStatus() : [];
        const match = statuses.find(s => s.serverId === current.slug || s.id === current.slug);
        if (match && Array.isArray(match.tools)) {
          syncedTools = match.tools.map(t => ({
            toolName: t.originalName || t.name,
            federatedName: `plugin_${current.slug.replace(/-/g, '_')}__${t.originalName || t.name}`,
            description: scrubSecrets(String(t.description || '')).slice(0, 300),
            runner: 'mcp-server',
            riskRank: 2,
            inputSchema: t.inputSchema || { type: 'object', properties: {} }
          }));
          healthStatus = match.status === 'connected' ? 'connected' : (match.status || 'idle');
        } else {
          healthStatus = 'configured_offline';
        }
      } catch {
        healthStatus = 'error';
      }
    }

    return withPluginsLock(() => {
      const state = readPluginsRaw();
      const secrets = readSecretsRaw();
      const item = state.plugins.find(p => p.slug === current.slug);
      if (!item) throw new Error('plugin_not_found');
      item.syncedTools = syncedTools;
      item.healthStatus = healthStatus;
      item.lastSyncedAt = new Date().toISOString();
      item.updatedAt = item.lastSyncedAt;
      writePluginsLocked(state);
      return maskPluginView(item, secrets);
    });
  }

  function listFederatedTools() {
    const enabled = listPlugins({ enabledOnly: true });
    const out = [];
    for (const p of enabled) {
      for (const t of Array.isArray(p.syncedTools) ? p.syncedTools : []) {
        out.push({
          ...t,
          pluginSlug: p.slug,
          pluginName: p.name,
          pluginKind: p.kind
        });
      }
    }
    return out;
  }

  async function callPluginTool({
    slug,
    toolName,
    args = {},
    workspaceRoot = defaultWorkspaceRoot,
    requester = 'owner',
    authorize = null
  } = {}) {
    ensureDirs();
    const state = readPluginsRaw();
    const allSecrets = readSecretsRaw();
    const plugin = state.plugins.find(p => p.slug === slug || p.id === slug);
    if (!plugin) throw new Error('plugin_not_found');
    if (!plugin.enabled) throw new Error('plugin_disabled');

    const pluginSecrets = isPlainObject(allSecrets[plugin.slug]) ? allSecrets[plugin.slug] : {};
    const startedAt = Date.now();
    let result;

    if (plugin.kind === 'custom-tools') {
      const tools = Array.isArray(plugin.config?.tools) ? plugin.config.tools : [];
      const toolDef = tools.find(t => t.name === toolName || t.name?.replace(/[^a-zA-Z0-9_-]/g, '_') === toolName);
      if (!toolDef) throw new Error('plugin_tool_not_found');

      if (typeof authorize === 'function') {
        const authRes = await authorize({
          pluginSlug: plugin.slug,
          toolName: toolDef.name,
          riskRank: toolDef.riskRank ?? 2,
          requester
        });
        if (!authRes || authRes.allowed !== true) {
          return {
            status: 'BLOCKED',
            reason: authRes?.reason || 'plugin_tool_authorization_denied',
            pluginSlug: plugin.slug,
            toolName: toolDef.name
          };
        }
      }

      if (toolDef.runner === 'http') {
        result = await runPublicHttpTool(toolDef, args, { secrets: pluginSecrets });
      } else {
        result = await runConfinedCliTool(toolDef, args, { workspaceRoot, secrets: pluginSecrets });
      }
    } else if (plugin.kind === 'bundle') {
      const cmds = Array.isArray(plugin.config?.slashCommands) ? plugin.config.slashCommands : [];
      const cmd = cmds.find(c => c.name.replace(/^\//, '').replace(/[^a-zA-Z0-9_-]/g, '_') === toolName || c.name === toolName);
      if (!cmd) throw new Error('plugin_command_not_found');
      result = {
        status: 'OK',
        bundle: plugin.slug,
        command: cmd.name,
        description: cmd.description,
        linkedSkillSlugs: plugin.config?.linkedSkillSlugs || [],
        linkedSubagentSlugs: plugin.config?.linkedSubagentSlugs || [],
        input: scrubSecrets(String(args?.input || ''))
      };
    } else if (plugin.kind === 'mcp-server') {
      if (!outboundMcpManager || typeof outboundMcpManager.callTool !== 'function') {
        return {
          status: 'BLOCKED',
          reason: 'outbound_mcp_manager_unavailable',
          pluginSlug: plugin.slug,
          toolName
        };
      }
      let ownerConfirmed = false;
      if (typeof authorize === 'function') {
        const authRes = await authorize({
          pluginSlug: plugin.slug,
          toolName,
          riskRank: 2,
          requester
        });
        if (!authRes || authRes.allowed !== true) {
          return {
            status: 'BLOCKED',
            reason: authRes?.reason || 'plugin_tool_authorization_denied',
            pluginSlug: plugin.slug,
            toolName
          };
        }
        ownerConfirmed = true;
      }
      result = await outboundMcpManager.callTool(plugin.slug, toolName, args, { ownerConfirmed });
    } else {
      throw new Error('unsupported_plugin_kind');
    }

    const durationMs = Date.now() - startedAt;
    let receipt = null;
    if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        receipt = receiptStore.recordReceipt({
          tool: `plugin_${plugin.slug.replace(/-/g, '_')}__${toolName}`,
          action: 'plugin_call',
          clientId: String(requester || 'owner'),
          status: result?.status === 'OK' ? 'VERIFIED' : (result?.status || 'FAILED'),
          durationMs,
          summary: `Plugin ${plugin.slug} -> ${toolName}`,
          target: plugin.slug
        });
      } catch {}
    }

    if (auditLogger && typeof auditLogger.record === 'function') {
      try {
        auditLogger.record({
          event: 'plugin_tool_call',
          pluginSlug: plugin.slug,
          toolName,
          status: result?.status || 'UNKNOWN',
          durationMs
        });
      } catch {}
    }

    return {
      ...result,
      pluginSlug: plugin.slug,
      toolName,
      durationMs,
      receiptId: receipt?.receiptId || null
    };
  }

  function outboundSecretKey(serverId) {
    const clean = String(serverId || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-');
    if (!clean) throw new Error('invalid_outbound_server_id');
    return `mcp_outbound_${clean}`;
  }

  function getSecretsForServer(serverId) {
    const key = outboundSecretKey(serverId);
    const allSecrets = readSecretsRaw();
    const map = allSecrets[key];
    if (isPlainObject(map) && Object.keys(map).length > 0) {
      return { ...map };
    }
    // Read-only fallback for mcp-server plugins whose secrets were saved under their plugin slug.
    const slug = String(serverId || '').trim().toLowerCase();
    const fallback = allSecrets[serverId] || (slug ? allSecrets[slug] : null);
    return isPlainObject(fallback) ? { ...fallback } : {};
  }

  function getSecretMetadataForServer(serverId) {
    const map = getSecretsForServer(serverId);
    const keyNames = Object.keys(map).sort();
    return {
      hasSecrets: keyNames.length > 0,
      keyNames
    };
  }

  function setSecretsForServer(serverId, secretsMap) {
    const key = outboundSecretKey(serverId);
    if (!isPlainObject(secretsMap)) throw new Error('invalid_secrets_payload');
    return withPluginsLock(() => {
      const allSecrets = readSecretsRaw();
      const nextMap = { ...(isPlainObject(allSecrets[key]) ? allSecrets[key] : {}) };
      for (const [sk, sv] of Object.entries(secretsMap)) {
        if (!/^[A-Z_][A-Z0-9_]{0,63}$/i.test(sk)) continue;
        if (sv === null || sv === '') delete nextMap[sk];
        else if (typeof sv === 'string') nextMap[sk] = sv;
      }
      if (Object.keys(nextMap).length === 0) {
        delete allSecrets[key];
      } else {
        allSecrets[key] = nextMap;
      }
      writeSecretsLocked(allSecrets);
      const keyNames = Object.keys(nextMap).sort();
      return {
        hasSecrets: keyNames.length > 0,
        keyNames
      };
    });
  }

  function clearSecretsForServer(serverId) {
    const key = outboundSecretKey(serverId);
    return withPluginsLock(() => {
      const allSecrets = readSecretsRaw();
      delete allSecrets[key];
      writeSecretsLocked(allSecrets);
      return { hasSecrets: false, keyNames: [] };
    });
  }

  return Object.freeze({
    baseDir,
    listTemplates,
    listPlugins,
    getPlugin,
    upsertPlugin,
    installTemplate,
    importManifest,
    togglePlugin,
    deletePlugin,
    syncPlugin,
    listFederatedTools,
    callPluginTool,
    getSecretsForServer,
    getSecretMetadataForServer,
    setSecretsForServer,
    clearSecretsForServer
  });
}

module.exports = {
  PLUGINS_SCHEMA,
  STARTER_TEMPLATES,
  isPrivateOrLoopbackHost,
  validatePublicHttpUrl,
  createPluginsHub
};
