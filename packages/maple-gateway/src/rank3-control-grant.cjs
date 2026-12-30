'use strict';
// Shared in-memory Rank 3 desktop/browser/media control grant & app denylist.
// Extracted from freefall-bridge.cjs so NOCA Desktop, NOCA Browser, Windows Media Keys,
// and Freefall share a single neutral Rank 3 authorization gate without coupling to Freefall.

const crypto = require('node:crypto');
const path = require('node:path');

// Password-manager executable stems (inspired by Freefall's PasswordManagers.swift).
const BLOCKED_PASSWORD_APPS = new Set([
  '1password',
  '1password7',
  '1password8',
  'bitwarden',
  'keepass',
  'keepassxc',
  'dashlane',
  'lastpass',
  'enpass',
  'nordpass',
  'protonpass',
  'proton pass',
  'authy',
  'roboform',
  'keeper',
  'keychain',
  'credentialuibroker'
]);

const BLOCKED_INTERACTIVE_APPS = new Set([
  'windowsterminal',
  'wt',
  'cmd',
  'powershell',
  'pwsh',
  'conhost',
  'regedit',
  'mmc',
  'taskmgr',
  'secpol',
  'gpedit'
]);

const MAX_CONTROL_TTL_MS = 30 * 60 * 1000;
const MAX_REMOTE_TERMINAL_TTL_MS = 15 * 60 * 1000;
const MIN_CONTROL_TTL_MS = 60 * 1000;
const GRANT_CLIENT_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const APP_NAME_RE = /^[a-zA-Z0-9_.\- ]{1,64}$/;

function normalizeAppStem(name) {
  if (typeof name !== 'string') return '';
  const base = path.win32.basename(name.trim()).replace(/\.exe$/i, '');
  return path.posix.basename(base).trim().toLowerCase();
}

function isBlockedPasswordApp(name) {
  const stem = normalizeAppStem(name);
  if (!stem) return false;
  return BLOCKED_PASSWORD_APPS.has(stem);
}

function isBlockedInteractiveApp(name) {
  const stem = normalizeAppStem(name);
  if (!stem) return false;
  return BLOCKED_PASSWORD_APPS.has(stem) || BLOCKED_INTERACTIVE_APPS.has(stem);
}

function createRank3ControlGrant({ reasonPrefix = 'rank3' } = {}) {
  const prefix = typeof reasonPrefix === 'string' && reasonPrefix.trim()
    ? reasonPrefix.trim()
    : 'rank3';
  const idPrefix = prefix === 'freefall' ? 'ffg' : 'r3g';
  let controlGrant = null;

  function activeGrant() {
    if (!controlGrant) return null;
    if (Date.now() >= controlGrant.expiresAt) {
      controlGrant = null;
      return null;
    }
    return controlGrant;
  }

  function getControlGrant() {
    const g = activeGrant();
    if (!g) return null;
    return {
      active: true,
      grantId: g.grantId,
      clientId: g.clientId,
      apps: [...g.apps],
      allowMediaControl: g.allowMediaControl,
      allowRemoteTerminal: Boolean(g.allowRemoteTerminal),
      grantedAt: g.grantedAt,
      expiresAt: g.expiresAt,
      remainingMs: Math.max(0, g.expiresAt - Date.now())
    };
  }

  function grantControl({
    clientId = 'chatgpt-tunnel',
    apps = [],
    ttlMs = 15 * 60 * 1000,
    allowMediaControl = true,
    allowRemoteTerminal = false
  } = {}) {
    const cleanClient = typeof clientId === 'string' ? clientId.trim() : '';
    if (!GRANT_CLIENT_RE.test(cleanClient)) throw new Error('invalid_grant_client_id');
    if (!Array.isArray(apps) || apps.length === 0 || apps.length > 10) {
      throw new Error('invalid_grant_apps');
    }
    const hasWildcard = apps.some(rawApp => typeof rawApp === 'string' && rawApp.trim() === '*');
    const seen = new Set();
    let normalizedApps = [];
    if (hasWildcard) {
      normalizedApps = ['*'];
    } else {
      for (const rawApp of apps) {
        const clean = typeof rawApp === 'string' ? rawApp.trim() : '';
        if (!clean || !APP_NAME_RE.test(clean)) throw new Error('invalid_app_name');
        const stem = normalizeAppStem(clean);
        if (!stem) throw new Error('invalid_app_name');
        if (isBlockedInteractiveApp(stem)) throw new Error(`blocked_interactive_app:${stem}`);
        if (!seen.has(stem)) {
          seen.add(stem);
          normalizedApps.push(stem);
        }
      }
    }
    if (normalizedApps.length === 0) throw new Error('invalid_grant_apps');
    const numTtl = Number(ttlMs);
    if (!Number.isFinite(numTtl)) throw new Error('invalid_grant_ttl');
    const remoteTerminalEnabled = allowRemoteTerminal === true;
    const maxAllowedTtl = remoteTerminalEnabled ? MAX_REMOTE_TERMINAL_TTL_MS : MAX_CONTROL_TTL_MS;
    const clampedTtl = Math.max(MIN_CONTROL_TTL_MS, Math.min(maxAllowedTtl, Math.floor(numTtl)));
    const now = Date.now();
    controlGrant = {
      grantId: `${idPrefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
      clientId: cleanClient,
      apps: normalizedApps,
      allowMediaControl: allowMediaControl !== false,
      allowRemoteTerminal: remoteTerminalEnabled,
      grantedAt: new Date(now).toISOString(),
      expiresAt: now + clampedTtl
    };
    return getControlGrant();
  }

  function revokeControl() {
    controlGrant = null;
    return null;
  }

  function checkControlGrant({ clientId, app } = {}) {
    const g = activeGrant();
    if (!g) return { allowed: false, reason: `${prefix}_rank3_grant_required` };
    if (!clientId || g.clientId !== clientId) return { allowed: false, reason: `${prefix}_grant_client_mismatch` };
    const stem = normalizeAppStem(app || '');
    if (!stem) return { allowed: false, reason: `${prefix}_target_app_required` };
    if (isBlockedInteractiveApp(stem)) return { allowed: false, reason: 'blocked_interactive_app' };
    if (!g.apps.includes('*') && !g.apps.includes(stem)) {
      return { allowed: false, reason: `${prefix}_grant_app_not_allowed` };
    }
    return { allowed: true, reason: `${prefix}_rank3_grant_active`, grant: getControlGrant(), app: stem };
  }

  function checkMediaControlGrant({ clientId } = {}) {
    const g = activeGrant();
    if (!g) return { allowed: false, reason: `${prefix}_rank3_grant_required` };
    if (!clientId || g.clientId !== clientId) return { allowed: false, reason: `${prefix}_grant_client_mismatch` };
    if (!g.allowMediaControl) return { allowed: false, reason: 'media_control_not_enabled_in_grant' };
    return { allowed: true, reason: 'media_control_grant_active', grant: getControlGrant() };
  }

  function checkRemoteTerminalGrant({ clientId } = {}) {
    const g = activeGrant();
    if (!g) return { allowed: false, reason: `${prefix}_rank3_grant_required` };
    if (!clientId || g.clientId !== clientId) return { allowed: false, reason: `${prefix}_grant_client_mismatch` };
    if (!g.allowRemoteTerminal) return { allowed: false, reason: 'remote_terminal_not_enabled_in_grant' };
    return { allowed: true, reason: 'remote_terminal_grant_active', grant: getControlGrant() };
  }

  function checkBrowserControlGrant({ clientId = null, app = null, executablePath = null } = {}) {
    const exeStem = executablePath ? normalizeAppStem(executablePath) : '';
    const appStem = app ? (normalizeAppStem(app) || String(app).trim().toLowerCase()) : '';
    if ((appStem && isBlockedInteractiveApp(appStem)) || (exeStem && isBlockedInteractiveApp(exeStem))) {
      return { allowed: false, reason: 'blocked_interactive_app' };
    }
    const candidates = [];
    for (const candidate of [appStem, 'browser', 'chromium', 'chrome', 'msedge', exeStem]) {
      if (candidate && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }
    let firstDenied = null;
    for (const candidate of candidates) {
      const check = checkControlGrant({ clientId, app: candidate });
      if (check && check.allowed === true) {
        return check;
      }
      if (!firstDenied && check) {
        firstDenied = check;
      }
    }
    return firstDenied || { allowed: false, reason: `${prefix}_rank3_grant_required` };
  }

  return Object.freeze({
    grantControl,
    revokeControl,
    getControlGrant,
    checkControlGrant,
    checkMediaControlGrant,
    checkRemoteTerminalGrant,
    checkBrowserControlGrant
  });
}

module.exports = {
  BLOCKED_PASSWORD_APPS,
  BLOCKED_INTERACTIVE_APPS,
  MAX_CONTROL_TTL_MS,
  MAX_REMOTE_TERMINAL_TTL_MS,
  MIN_CONTROL_TTL_MS,
  GRANT_CLIENT_RE,
  APP_NAME_RE,
  normalizeAppStem,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
  createRank3ControlGrant
};
