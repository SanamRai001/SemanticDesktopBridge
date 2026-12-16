'use strict';
// Phase 5 — Unified Device Identity, Pairing Registry & Approval Sync Store (F6).
// Lock-ordered atomic JSON store reusing LOCK_RANK.DEVICE_REGISTRY, writeAtomicProtectedFile,
// and scrubSecrets. Remote access is strictly DISABLED by default until explicitly opted in.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('../../file-lock.cjs');
const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const REGISTRY_SCHEMA = 'maple.device-registry/1';
const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
const VALID_PLATFORMS = new Set(['android', 'ios', 'desktop', 'web']);
const VALID_TRANSPORTS = new Set(['local-wifi', 'remote-tunnel']);
const VALID_SCOPES = new Set([
  'workspace.read',
  'workspace.write',
  'tasks.read',
  'tasks.create',
  'approvals.respond',
  'activity.read'
]);
const DEFAULT_MOBILE_SCOPES = Object.freeze([
  'workspace.read',
  'workspace.write',
  'tasks.read',
  'tasks.create',
  'approvals.respond',
  'activity.read'
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function sha256Hex(val) {
  return crypto.createHash('sha256').update(String(val || ''), 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function defaultConnectivityRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'connectivity');
}

function isPrivateLanIpv4(addr) {
  return /^192\.168\./.test(addr) || /^10\./.test(addr) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr);
}

function detectLanEndpoints(port = 47823) {
  const safePort = Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) <= 65535 ? Number(port) : 47823;
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const item of list || []) {
      const fam = typeof item.family === 'string' ? item.family : (item.family === 4 ? 'IPv4' : '');
      if (fam !== 'IPv4' || item.internal || !item.address) continue;
      if (item.address.startsWith('169.254.')) continue; // skip link-local
      out.push({
        interface: name,
        address: item.address,
        url: `http://${item.address}:${safePort}`,
        privateLan: isPrivateLanIpv4(item.address)
      });
    }
  }
  return out.sort((a, b) => Number(b.privateLan) - Number(a.privateLan));
}

function sanitizeExecutionPlan(plan) {
  if (!isPlainObject(plan)) return null;
  if (plan.kind !== 'specialist') return null;
  const agentId = ['terminal', 'browser', 'desktop'].includes(plan.agentId) ? plan.agentId : null;
  const action = typeof plan.action === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(plan.action.trim())
    ? plan.action.trim()
    : null;
  if (!agentId || !action) return null;
  const safeArgs = isPlainObject(plan.args) ? JSON.parse(scrubSecrets(JSON.stringify(plan.args))) : {};
  return {
    kind: 'specialist',
    agentId,
    action,
    args: safeArgs
  };
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) return [...DEFAULT_MOBILE_SCOPES];
  const out = [];
  for (const s of scopes) {
    if (typeof s === 'string' && VALID_SCOPES.has(s) && !out.includes(s)) out.push(s);
  }
  return out.length > 0 ? out : [...DEFAULT_MOBILE_SCOPES];
}

function sanitizeDeviceView(d) {
  return {
    deviceId: d.deviceId,
    label: d.label,
    platform: d.platform,
    transport: d.transport,
    scopes: d.scopes,
    createdAt: d.createdAt,
    lastSeenAt: d.lastSeenAt,
    revokedAt: d.revokedAt || null,
    active: !d.revokedAt
  };
}

function createDeviceRegistry({
  coordinationDir = null,
  rootDir = null,
  receiptStore = null,
  auditLogger = null,
  now = () => Date.now(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'connectivity') : defaultConnectivityRoot());
  const storePath = path.join(baseDir, 'device-registry.json');
  const lockPath = path.join(baseDir, 'device-registry.lock');
  const recoverLockPath = path.join(baseDir, 'device-registry.recover.lock');

  // Single-use pairing codes kept strictly in process memory (5m TTL)
  const pendingCodes = new Map(); // codeHash -> { codeId, label, platform, transport, scopes, createdAt, expiresAt }

  function ensureDirs() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function withRegistryLock(fn) {
    ensureDirs();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.DEVICE_REGISTRY,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'device_registry_lock_timeout'
    }, fn);
  }

  function readRaw() {
    if (!fs.existsSync(storePath)) {
      return {
        schema: REGISTRY_SCHEMA,
        storeVersion: 0,
        updatedAt: null,
        settings: {
          localWifiEnabled: true,
          remoteAccessEnabled: false,
          remoteRelayUrl: null,
          requireApprovalForRemoteMutations: true
        },
        devices: [],
        approvals: []
      };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!isPlainObject(parsed) || parsed.schema !== REGISTRY_SCHEMA) {
      throw new Error('malformed_device_registry');
    }
    return {
      schema: REGISTRY_SCHEMA,
      storeVersion: Number.isInteger(parsed.storeVersion) ? parsed.storeVersion : 0,
      updatedAt: parsed.updatedAt || null,
      settings: {
        localWifiEnabled: parsed.settings?.localWifiEnabled !== false,
        remoteAccessEnabled: parsed.settings?.remoteAccessEnabled === true,
        remoteRelayUrl: typeof parsed.settings?.remoteRelayUrl === 'string' ? parsed.settings.remoteRelayUrl : null,
        requireApprovalForRemoteMutations: parsed.settings?.requireApprovalForRemoteMutations !== false
      },
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      approvals: Array.isArray(parsed.approvals) ? parsed.approvals : []
    };
  }

  function writeLocked(state) {
    const next = {
      schema: REGISTRY_SCHEMA,
      storeVersion: (Number.isInteger(state.storeVersion) ? state.storeVersion : 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      settings: state.settings,
      devices: state.devices.slice(0, 100),
      approvals: state.approvals.slice(0, 200)
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function pruneExpiredCodes() {
    const ts = now();
    for (const [k, v] of pendingCodes.entries()) {
      if (ts >= v.expiresAt) pendingCodes.delete(k);
    }
  }

  function getSettings() {
    return readRaw().settings;
  }

  function updateSettings({ localWifiEnabled, remoteAccessEnabled, remoteRelayUrl, requireApprovalForRemoteMutations } = {}) {
    return withRegistryLock(() => {
      const state = readRaw();
      if (typeof localWifiEnabled === 'boolean') state.settings.localWifiEnabled = localWifiEnabled;
      if (typeof remoteAccessEnabled === 'boolean') state.settings.remoteAccessEnabled = remoteAccessEnabled;
      if (typeof requireApprovalForRemoteMutations === 'boolean') {
        state.settings.requireApprovalForRemoteMutations = requireApprovalForRemoteMutations;
      }
      if (remoteRelayUrl !== undefined) {
        if (remoteRelayUrl === null || String(remoteRelayUrl).trim() === '') {
          state.settings.remoteRelayUrl = null;
        } else {
          let parsed;
          try { parsed = new URL(String(remoteRelayUrl).trim()); } catch { throw new Error('invalid_remote_relay_url'); }
          if (parsed.protocol !== 'https:') throw new Error('remote_relay_requires_https');
          state.settings.remoteRelayUrl = parsed.origin + parsed.pathname.replace(/\/+$/, '');
        }
      }
      const saved = writeLocked(state);
      return { settings: saved.settings, storeVersion: saved.storeVersion };
    });
  }

  function listDevices() {
    return readRaw().devices.map(sanitizeDeviceView);
  }

  function createPairingCode({
    label = 'Maple Android',
    platform = 'android',
    transport = 'local-wifi',
    scopes = DEFAULT_MOBILE_SCOPES,
    hostHint = 'http://127.0.0.1:47823'
  } = {}) {
    pruneExpiredCodes();
    const normPlatform = VALID_PLATFORMS.has(platform) ? platform : 'android';
    const normTransport = VALID_TRANSPORTS.has(transport) ? transport : 'local-wifi';
    const settings = getSettings();
    if (normTransport === 'remote-tunnel' && !settings.remoteAccessEnabled) {
      throw new Error('remote_access_disabled_opt_in_required');
    }
    const cleanLabel = scrubSecrets(String(label || 'Maple Android').trim()).slice(0, 80) || 'Maple Android';
    const normScopes = normalizeScopes(scopes);
    const rawCode = `MPD-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const ts = now();
    const expiresAt = ts + PAIRING_CODE_TTL_MS;
    const codeId = `pcode_${crypto.randomBytes(4).toString('hex')}`;

    pendingCodes.set(sha256Hex(rawCode), {
      codeId,
      label: cleanLabel,
      platform: normPlatform,
      transport: normTransport,
      scopes: normScopes,
      createdAt: ts,
      expiresAt
    });

    let resolvedEndpoint = hostHint;
    if (normTransport === 'remote-tunnel' && settings.remoteRelayUrl) {
      resolvedEndpoint = settings.remoteRelayUrl;
    } else if (normTransport === 'local-wifi' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(String(hostHint || ''))) {
      const portMatch = String(hostHint || '').match(/:(\d+)/);
      const portNum = portMatch ? Number.parseInt(portMatch[1], 10) : 47823;
      const lan = detectLanEndpoints(portNum);
      if (lan.length > 0) resolvedEndpoint = lan[0].url;
    }

    const qrPayload = JSON.stringify({
      schema: 'maple.device-pair/1',
      code: rawCode,
      transport: normTransport,
      endpoint: resolvedEndpoint,
      expiresAt: new Date(expiresAt).toISOString()
    });

    return {
      codeId,
      code: rawCode,
      label: cleanLabel,
      platform: normPlatform,
      transport: normTransport,
      scopes: normScopes,
      endpoint: resolvedEndpoint,
      expiresAt: new Date(expiresAt).toISOString(),
      qrPayload
    };
  }

  function pairDevice({ code, deviceName = null } = {}) {
    pruneExpiredCodes();
    const supplied = String(code || '').trim().toUpperCase();
    if (!supplied) throw new Error('pairing_code_required');
    const suppliedHash = sha256Hex(supplied);

    let matchedKey = null;
    let entry = null;
    for (const [k, v] of pendingCodes.entries()) {
      if (timingSafeHexEqual(k, suppliedHash)) {
        matchedKey = k;
        entry = v;
        break;
      }
    }
    if (!entry || !matchedKey) {
      throw new Error('invalid_or_expired_pairing_code');
    }
    // Single-use: consume immediately before issuing token
    pendingCodes.delete(matchedKey);
    if (now() >= entry.expiresAt) {
      throw new Error('invalid_or_expired_pairing_code');
    }

    const rawToken = `mdev_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = sha256Hex(rawToken);
    const tsIso = new Date(now()).toISOString();
    const finalLabel = deviceName
      ? scrubSecrets(String(deviceName).trim()).slice(0, 80) || entry.label
      : entry.label;

    const device = {
      deviceId: `dev_${crypto.randomBytes(6).toString('hex')}`,
      label: finalLabel,
      platform: entry.platform,
      transport: entry.transport,
      scopes: entry.scopes,
      tokenHash,
      createdAt: tsIso,
      lastSeenAt: tsIso,
      revokedAt: null
    };

    withRegistryLock(() => {
      const state = readRaw();
      if (entry.transport === 'remote-tunnel' && !state.settings.remoteAccessEnabled) {
        throw new Error('remote_access_disabled_opt_in_required');
      }
      state.devices.unshift(device);
      writeLocked(state);
    });

    if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
      try {
        receiptStore.recordReceipt({
          clientId: device.deviceId,
          tool: 'maple_device_pair',
          action: 'pair_device',
          riskRank: 1,
          outcome: 'COMPLETED',
          summary: `Paired ${device.platform} device "${device.label}" (${device.transport})`
        });
      } catch {}
    }

    return {
      device: sanitizeDeviceView(device),
      deviceToken: rawToken
    };
  }

  function authenticateDeviceToken(rawToken, { requiredScope = null } = {}) {
    if (typeof rawToken !== 'string' || !rawToken.startsWith('mdev_')) {
      return { ok: false, status: 401, error: 'invalid_device_token' };
    }
    const suppliedHash = sha256Hex(rawToken.trim());
    const state = readRaw();
    let matched = null;
    for (const d of state.devices) {
      if (d && typeof d.tokenHash === 'string' && timingSafeHexEqual(d.tokenHash, suppliedHash)) {
        matched = d;
        break;
      }
    }
    if (!matched) {
      return { ok: false, status: 401, error: 'device_token_unknown' };
    }
    if (matched.revokedAt) {
      return { ok: false, status: 401, error: 'device_revoked' };
    }
    if (matched.transport === 'remote-tunnel' && !state.settings.remoteAccessEnabled) {
      return { ok: false, status: 403, error: 'remote_access_disabled' };
    }
    if (matched.transport === 'local-wifi' && !state.settings.localWifiEnabled) {
      return { ok: false, status: 403, error: 'local_wifi_access_disabled' };
    }
    if (requiredScope && !(matched.scopes || []).includes(requiredScope)) {
      return { ok: false, status: 403, error: `missing_device_scope:${requiredScope}` };
    }

    // Touch lastSeenAt best-effort
    try {
      withRegistryLock(() => {
        const latest = readRaw();
        const found = latest.devices.find(x => x.deviceId === matched.deviceId);
        if (found && !found.revokedAt) {
          found.lastSeenAt = new Date(now()).toISOString();
          writeLocked(latest);
        }
      });
    } catch {}

    return { ok: true, device: sanitizeDeviceView(matched) };
  }

  function revokeDevice(deviceId) {
    return withRegistryLock(() => {
      const state = readRaw();
      const target = state.devices.find(d => d.deviceId === deviceId);
      if (!target) return { revoked: false, error: 'device_not_found' };
      if (!target.revokedAt) {
        target.revokedAt = new Date(now()).toISOString();
        writeLocked(state);
      }
      if (auditLogger && typeof auditLogger.recordRevocationEvent === 'function') {
        try {
          auditLogger.recordRevocationEvent({
            clientId: deviceId,
            transport: target.transport,
            reason: 'owner_device_revoked'
          });
        } catch {}
      }
      return { revoked: true, device: sanitizeDeviceView(target) };
    });
  }

  // --- Shared Approval Queue (Windows <-> Maple Android) ---
  function listApprovals({ status = null } = {}) {
    const all = readRaw().approvals;
    if (status) return all.filter(a => a.status === status);
    return all;
  }

  function createApprovalRequest({
    title,
    summary = '',
    tool = 'maple_action',
    riskRank = 2,
    target = null,
    requestedBy = 'owner-control-center',
    executionPlan = null
  } = {}) {
    const cleanTitle = scrubSecrets(String(title || '').trim()).slice(0, 160);
    if (!cleanTitle) throw new Error('approval_title_required');
    const cleanPlan = sanitizeExecutionPlan(executionPlan);
    return withRegistryLock(() => {
      const state = readRaw();
      const tsIso = new Date(now()).toISOString();
      const record = {
        approvalId: `apr_${crypto.randomBytes(5).toString('hex')}`,
        title: cleanTitle,
        summary: scrubSecrets(String(summary || '').trim()).slice(0, 500),
        tool: scrubSecrets(String(tool || 'maple_action').trim()).slice(0, 80),
        riskRank: Math.max(0, Math.min(4, Number(riskRank) || 2)),
        target: target ? scrubSecrets(String(target)).slice(0, 260) : null,
        requestedBy: scrubSecrets(String(requestedBy || 'maple')).slice(0, 80),
        executionPlan: cleanPlan,
        executionStatus: null,
        executionReceiptId: null,
        executionSummary: null,
        status: 'pending',
        decisionNote: null,
        resolvedBy: null,
        resolvedAt: null,
        receiptId: null,
        createdAt: tsIso
      };
      state.approvals.unshift(record);
      writeLocked(state);
      return { approval: record };
    });
  }

  function resolveApproval({ approvalId, decision, resolvedBy = 'owner', note = '' } = {}) {
    const normDecision = decision === 'approved' || decision === 'denied' ? decision : null;
    if (!normDecision) throw new Error('invalid_approval_decision');
    return withRegistryLock(() => {
      const state = readRaw();
      const idx = state.approvals.findIndex(a => a.approvalId === approvalId);
      if (idx < 0) throw new Error('approval_not_found');
      const item = state.approvals[idx];
      if (item.status !== 'pending') {
        throw new Error('approval_already_resolved');
      }
      const tsIso = new Date(now()).toISOString();
      let receiptId = null;
      if (receiptStore && typeof receiptStore.recordReceipt === 'function') {
        try {
          const rec = receiptStore.recordReceipt({
            clientId: resolvedBy,
            tool: item.tool,
            action: `approval_${normDecision}`,
            riskRank: item.riskRank,
            outcome: normDecision === 'approved' ? 'COMPLETED' : 'DENIED',
            summary: `${normDecision.toUpperCase()} "${item.title}" via ${resolvedBy}`
          });
          receiptId = rec?.receiptId || null;
        } catch {}
      }
      item.status = normDecision;
      item.resolvedBy = scrubSecrets(String(resolvedBy || 'owner')).slice(0, 80);
      item.decisionNote = note ? scrubSecrets(String(note).trim()).slice(0, 240) : null;
      item.resolvedAt = tsIso;
      item.receiptId = receiptId;
      writeLocked(state);
      return { approval: item, receiptId };
    });
  }

  function recordApprovalExecution({ approvalId, status, receiptId = null, summary = '' } = {}) {
    return withRegistryLock(() => {
      const state = readRaw();
      const idx = state.approvals.findIndex(a => a.approvalId === approvalId);
      if (idx < 0) return null;
      const item = state.approvals[idx];
      item.executionStatus = scrubSecrets(String(status || 'UNKNOWN')).slice(0, 40);
      item.executionReceiptId = receiptId ? String(receiptId) : null;
      item.executionSummary = summary ? scrubSecrets(String(summary)).slice(0, 320) : null;
      writeLocked(state);
      return item;
    });
  }

  return {
    baseDir,
    getSettings,
    updateSettings,
    listDevices,
    createPairingCode,
    pairDevice,
    authenticateDeviceToken,
    revokeDevice,
    listApprovals,
    createApprovalRequest,
    resolveApproval,
    recordApprovalExecution,
    detectLanEndpoints
  };
}

module.exports = {
  REGISTRY_SCHEMA,
  DEFAULT_MOBILE_SCOPES,
  detectLanEndpoints,
  createDeviceRegistry
};
