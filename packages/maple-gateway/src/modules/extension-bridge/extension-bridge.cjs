'use strict';
// Non-MCP Web AI Browser Extension Bridge for Maple Gateway.
// Securely pairs the Chrome/Edge Manifest V3 Side Panel extension to local Maple (127.0.0.1)
// so non-MCP web AIs like DeepSeek and Google AI Studio can use Maple Skills, Subagents,
// Plugins, and Terminal/Browser/Desktop Specialist Agents without bypassing Maple authorization.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const BRIDGE_SCHEMA = 'maple.extension-bridge/1';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const EXTENSION_ORIGIN_RE = /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-z0-9_-]{8,64}$/i;

const DEFAULT_SUPPORTED_SITES = Object.freeze([
  { id: 'deepseek', label: 'DeepSeek Web', hostPattern: 'chat.deepseek.com', enabled: true },
  { id: 'gemini-web', label: 'Gemini Web', hostPattern: 'gemini.google.com', enabled: true },
  { id: 'google-ai-studio', label: 'Google AI Studio', hostPattern: 'aistudio.google.com', enabled: true },
  { id: 'chatgpt-web', label: 'ChatGPT Web', hostPattern: 'chatgpt.com', enabled: true },
  { id: 'claude-web', label: 'Claude Web', hostPattern: 'claude.ai', enabled: true },
  { id: 'generic', label: 'Generic Web AI Chat', hostPattern: '*', enabled: true }
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function sha256Hex(v) {
  return crypto.createHash('sha256').update(String(v), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function isValidExtensionOrigin(origin) {
  if (typeof origin !== 'string') return false;
  return EXTENSION_ORIGIN_RE.test(origin.trim());
}

function defaultBridgeRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'extension-bridge');
}

function extractToolBlocks(markdownText) {
  const text = String(markdownText || '');
  const regex = /```maple-tool\s*\r?\n([\s\S]*?)```/gi;
  const blocks = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1].trim();
    if (!raw || raw.length > 16384) continue;
    try {
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed) && typeof parsed.tool === 'string' && parsed.tool.trim()) {
        const cleanTool = parsed.tool.trim().slice(0, 120);
        const args = isPlainObject(parsed.args) ? parsed.args : {};
        const blockHash = sha256Hex(`${cleanTool}:${JSON.stringify(args)}`).slice(0, 16);
        blocks.push({
          id: `call_${blockHash}`,
          tool: cleanTool,
          args,
          note: typeof parsed.note === 'string' ? scrubSecrets(parsed.note).slice(0, 200) : ''
        });
      }
    } catch {
      // Ignore malformed blocks safely
    }
  }
  return blocks;
}

function formatResultBlock({ tool, status, receiptId = null, data = null, error = null } = {}) {
  const safePayload = {
    mapleResult: true,
    tool: String(tool || 'unknown'),
    status: String(status || 'UNKNOWN'),
    ...(receiptId ? { receiptId } : {}),
    ...(error ? { error: scrubSecrets(String(error)) } : {}),
    ...(data !== null && data !== undefined ? { data } : {})
  };
  const serialized = scrubSecrets(JSON.stringify(safePayload, null, 2)).slice(0, 12000);
  return '```maple-result\n' + serialized + '\n```';
}

function createExtensionBridge({
  coordinationDir = null,
  rootDir = null,
  catalogStore = null,
  pluginsHub = null,
  skillfulTools = null,
  agentOrchestrator = null,
  unifiedToolHub = null,
  receiptStore = null,
  auditLogger = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  let activeUnifiedToolHub = unifiedToolHub || null;
  function setUnifiedToolHub(hub) {
    activeUnifiedToolHub = hub || null;
  }
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'extension-bridge') : defaultBridgeRoot());
  const storePath = path.join(baseDir, 'bridge.json');
  const lockPath = path.join(baseDir, 'bridge.lock');
  const recoverLockPath = path.join(baseDir, 'bridge.recover.lock');

  // In-memory single-use pairing codes (short-lived, never persisted in plaintext)
  const pendingPairings = new Map(); // codeHash -> { codeId, label, createdAt, expiresAt }

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withBridgeLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.EXTENSION_BRIDGE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'extension_bridge_lock_timeout'
    }, fn);
  }

  function readStoreRaw() {
    if (!fs.existsSync(storePath)) {
      return {
        schema: BRIDGE_SCHEMA,
        storeVersion: 0,
        updatedAt: null,
        sites: DEFAULT_SUPPORTED_SITES.map(s => ({ ...s })),
        sessions: []
      };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== BRIDGE_SCHEMA) {
      throw new Error('malformed_extension_bridge_store');
    }
    return {
      schema: BRIDGE_SCHEMA,
      storeVersion: Number.isInteger(parsed.storeVersion) ? parsed.storeVersion : 0,
      updatedAt: parsed.updatedAt || null,
      sites: Array.isArray(parsed.sites) && parsed.sites.length > 0
        ? parsed.sites
        : DEFAULT_SUPPORTED_SITES.map(s => ({ ...s })),
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : []
    };
  }

  function writeStoreLocked(state) {
    const next = {
      schema: BRIDGE_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      sites: state.sites,
      sessions: state.sessions
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2));
    return next;
  }

  function pruneExpiredPairings() {
    const t = now();
    for (const [k, v] of pendingPairings.entries()) {
      if (t > v.expiresAt) pendingPairings.delete(k);
    }
  }

  function issuePairingCode({ label = 'Chrome / Edge Side Panel' } = {}) {
    pruneExpiredPairings();
    const rawCode = `MPL-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const codeHash = sha256Hex(rawCode);
    const createdAt = now();
    const expiresAt = createdAt + PAIRING_TTL_MS;
    const codeId = `pair_${crypto.randomBytes(4).toString('hex')}`;
    pendingPairings.set(codeHash, {
      codeId,
      label: scrubSecrets(String(label || 'Browser Extension')).slice(0, 80),
      createdAt,
      expiresAt
    });
    return {
      codeId,
      pairingCode: rawCode,
      label: scrubSecrets(String(label || 'Browser Extension')).slice(0, 80),
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.floor(PAIRING_TTL_MS / 1000)
    };
  }

  function exchangePairingCode({ pairingCode, extensionOrigin, browserName = 'Chromium' } = {}) {
    pruneExpiredPairings();
    if (typeof pairingCode !== 'string' || !pairingCode.trim()) {
      throw new Error('pairing_code_required');
    }
    if (!isValidExtensionOrigin(extensionOrigin)) {
      throw new Error('invalid_extension_origin');
    }
    const codeHash = sha256Hex(pairingCode.trim().toUpperCase());
    const pending = pendingPairings.get(codeHash);
    if (!pending || now() > pending.expiresAt) {
      pendingPairings.delete(codeHash);
      throw new Error('pairing_code_invalid_or_expired');
    }
    pendingPairings.delete(codeHash);

    const rawToken = `mext_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const sessionId = `ext_${crypto.randomBytes(6).toString('hex')}`;
    const createdIso = new Date(now()).toISOString();

    return withBridgeLock(() => {
      const state = readStoreRaw();
      const session = {
        sessionId,
        label: pending.label,
        browserName: scrubSecrets(String(browserName || 'Chromium')).slice(0, 60),
        extensionOrigin: extensionOrigin.trim(),
        tokenHash,
        autoRunReadOnly: false,
        createdAt: createdIso,
        lastSeenAt: createdIso,
        revokedAt: null
      };
      state.sessions.push(session);
      writeStoreLocked(state);
      if (auditLogger && typeof auditLogger.record === 'function') {
        try {
          auditLogger.record({
            event: 'extension_session_paired',
            sessionId,
            extensionOrigin: session.extensionOrigin
          });
        } catch {}
      }
      return {
        sessionId,
        sessionToken: rawToken,
        label: session.label,
        extensionOrigin: session.extensionOrigin,
        createdAt: session.createdAt,
        sites: state.sites
      };
    });
  }

  function verifyExtensionSession(rawToken, extensionOrigin) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith('mext_')) return null;
    if (!isValidExtensionOrigin(extensionOrigin)) return null;
    ensureDirs();
    const state = readStoreRaw();
    const incomingHash = sha256Hex(rawToken);
    const match = state.sessions.find(
      s => !s.revokedAt && s.extensionOrigin === extensionOrigin.trim() && timingSafeHexEqual(s.tokenHash, incomingHash)
    );
    return match ? { ...match, tokenHash: undefined } : null;
  }

  function listSessions() {
    ensureDirs();
    const state = readStoreRaw();
    return {
      sites: state.sites,
      sessions: state.sessions.map(s => ({
        sessionId: s.sessionId,
        label: s.label,
        browserName: s.browserName,
        extensionOrigin: s.extensionOrigin,
        autoRunReadOnly: Boolean(s.autoRunReadOnly),
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        revokedAt: s.revokedAt
      }))
    };
  }

  function revokeSession(sessionId) {
    return withBridgeLock(() => {
      const state = readStoreRaw();
      const target = state.sessions.find(s => s.sessionId === sessionId);
      if (!target) return { revoked: false };
      target.revokedAt = new Date(now()).toISOString();
      writeStoreLocked(state);
      return { revoked: true, sessionId: target.sessionId, revokedAt: target.revokedAt };
    });
  }

  function updateSiteToggle(siteId, enabled) {
    return withBridgeLock(() => {
      const state = readStoreRaw();
      const site = state.sites.find(s => s.id === siteId);
      if (!site) throw new Error('site_adapter_not_found');
      site.enabled = Boolean(enabled);
      writeStoreLocked(state);
      return state.sites;
    });
  }

  function buildContextPrompt({
    skillSlugs = [],
    subagentSlug = null,
    includeAgents = ['terminal', 'browser', 'desktop'],
    includePlugins = true
  } = {}) {
    const sections = [];
    sections.push('# Maple Local Execution Bridge Protocol');
    sections.push(
      'You are connected to the owner\'s local Maple workstation via the Maple Browser Extension Side Panel. ' +
      'To request a local tool, specialist agent, skill lookup, or plugin call, output a fenced code block labeled `maple-tool` containing valid JSON:\n' +
      '```maple-tool\n{"tool": "<tool_name>", "args": { ... }, "note": "short reason"}\n```\n' +
      'Wait for the owner\'s `maple-result` block before assuming any action succeeded. Never fabricate tool results.'
    );

    if (subagentSlug && catalogStore) {
      const sub = catalogStore.getSubagent(subagentSlug);
      if (sub) {
        sections.push(
          `## Active Subagent Persona: ${sub.name} (${sub.slug})\n` +
          `Allowed tools: ${(sub.allowedTools || []).join(', ') || 'all permitted'}\n` +
          sub.instructions.slice(0, 2400)
        );
      }
    }

    if (Array.isArray(skillSlugs) && skillSlugs.length > 0 && catalogStore) {
      const skillLines = [];
      for (const slug of skillSlugs.slice(0, 6)) {
        const sk = catalogStore.getSkill(slug, { includeFiles: false });
        if (sk) {
          skillLines.push(`### Skill: ${sk.title} (${sk.slug} v${sk.currentVersion})\n${sk.body.slice(0, 1500)}`);
        }
      }
      if (skillLines.length > 0) {
        sections.push('## Loaded Maple Skills\n' + skillLines.join('\n\n'));
      }
    }

    const toolLines = [];
    const seenToolNames = new Set();
    if (activeUnifiedToolHub && typeof activeUnifiedToolHub.listTools === 'function') {
      for (const t of activeUnifiedToolHub.listTools({ scope: 'all', includeDynamic: includePlugins })) {
        if (!t?.name || seenToolNames.has(t.name)) continue;
        seenToolNames.add(t.name);
        toolLines.push(`- \`${t.name}\` [${t.domain}] (Rank ${t.riskRank}): ${t.description}`);
      }
    }
    if (agentOrchestrator && Array.isArray(includeAgents) && includeAgents.length > 0) {
      for (const t of agentOrchestrator.listTools()) {
        if (seenToolNames.has(t.name)) continue;
        if (t.name === 'maple_agent_list' || t.name === 'maple_agent_delegate' || includeAgents.some(a => t.name === `maple_agent_${a}`)) {
          seenToolNames.add(t.name);
          toolLines.push(`- \`${t.name}\` (Rank ${t.riskRank}): ${t.description}`);
        }
      }
    }
    if (skillfulTools) {
      for (const t of skillfulTools.listTools()) {
        if (seenToolNames.has(t.name)) continue;
        if (!includePlugins && t.name.startsWith('plugin_')) continue;
        seenToolNames.add(t.name);
        toolLines.push(`- \`${t.name}\` (Rank ${t.riskRank}): ${t.description}`);
      }
    }

    if (toolLines.length > 0) {
      sections.push('## Available Maple Tools\n' + toolLines.join('\n'));
    }

    return {
      prompt: sections.join('\n\n'),
      toolCount: toolLines.length,
      generatedAt: new Date(now()).toISOString()
    };
  }

  function resolveToolRiskRank(toolName) {
    if (activeUnifiedToolHub && typeof activeUnifiedToolHub.getToolDescriptor === 'function') {
      const desc = activeUnifiedToolHub.getToolDescriptor(toolName);
      if (desc) return desc.riskRank ?? 2;
    }
    const allTools = [
      ...(skillfulTools ? skillfulTools.listTools() : []),
      ...(agentOrchestrator ? agentOrchestrator.listTools() : [])
    ];
    const found = allTools.find(t => t.name === toolName);
    return found ? (found.riskRank ?? 2) : 2;
  }

  async function executeToolRequest({
    session,
    tool,
    args = {},
    ownerApproved = false,
    siteId = 'unknown'
  } = {}) {
    if (!session || !session.sessionId) {
      return { status: 'BLOCKED', reason: 'extension_session_required' };
    }
    try {
      const storeState = readStoreRaw();
      const siteEntry = storeState.sites.find(s => s.id === siteId);
      if (siteEntry && siteEntry.enabled === false) {
        return { status: 'BLOCKED', reason: 'site_adapter_disabled', siteId };
      }
    } catch {}
    const riskRank = resolveToolRiskRank(tool);
    // Strict Maple boundary: Rank 2+ actions from a web AI chat ALWAYS require explicit owner approval in Side Panel
    if (riskRank >= 2 && ownerApproved !== true) {
      return {
        status: 'BLOCKED',
        reason: 'owner_approval_required_in_side_panel',
        tool,
        riskRank
      };
    }

    const ctx = {
      requester: `extension:${session.sessionId}:${siteId}`,
      authorize: async ({ riskRank: r }) => {
        if ((r ?? 2) >= 2 && ownerApproved !== true) {
          return { allowed: false, reason: 'owner_approval_required_in_side_panel' };
        }
        return { allowed: true };
      }
    };

    let res = null;
    if (activeUnifiedToolHub && activeUnifiedToolHub.getToolDescriptor(tool)) {
      res = await activeUnifiedToolHub.executeTool({
        name: tool,
        args,
        requester: ctx.requester,
        authorize: ctx.authorize
      });
    }
    if (res === null && skillfulTools) {
      res = await skillfulTools.dispatch(tool, args, ctx);
    }
    if (res === null && agentOrchestrator) {
      res = await agentOrchestrator.dispatchTool(tool, args, ctx);
    }
    if (res === null) {
      res = { status: 'FAILED', reason: `unknown_or_unsupported_tool:${tool}` };
    }

    let receiptId = res.receiptId || null;
    if (!receiptId && receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        const rec = receiptStore.recordReceipt({
          tool,
          action: 'extension_bridge_call',
          clientId: ctx.requester,
          status: ['OK', 'COMPLETED', 'VERIFIED'].includes(res.status) ? 'VERIFIED' : (res.status || 'FAILED'),
          summary: `Extension (${siteId}) -> ${tool}`,
          target: siteId
        });
        receiptId = rec?.receiptId || null;
      } catch {}
    }

    const formattedResult = formatResultBlock({
      tool,
      status: res.status || 'UNKNOWN',
      receiptId,
      data: res
    });

    return {
      ...res,
      tool,
      riskRank,
      receiptId,
      formattedResult
    };
  }

  return Object.freeze({
    baseDir,
    setUnifiedToolHub,
    issuePairingCode,
    exchangePairingCode,
    verifyExtensionSession,
    listSessions,
    revokeSession,
    updateSiteToggle,
    buildContextPrompt,
    extractToolBlocks,
    formatResultBlock,
    executeToolRequest
  });
}

module.exports = {
  BRIDGE_SCHEMA,
  DEFAULT_SUPPORTED_SITES,
  isValidExtensionOrigin,
  extractToolBlocks,
  formatResultBlock,
  createExtensionBridge
};
