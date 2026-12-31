'use strict';
// Read-only bounded, secret-scrubbed sidecar projection store for Gmail & Google Calendar summaries.
// Stored outside personal-workspace.cjs so offline-merge user records (tasks/objectives/habits) are never mutated.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeAtomicProtectedFile } = require('../../hub-tokens.cjs');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const PROJECTION_SCHEMA = 'maple.inbox-calendar-projection/1';
const MAX_ITEMS = 50;

function defaultProjectionRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'workspace');
}

function createEmptyProjection() {
  return {
    schema: PROJECTION_SCHEMA,
    calendarEvents: [],
    emailHighlights: [],
    lastSyncAt: null,
    syncStatus: 'not_connected',
    lastError: null
  };
}

function scrubStr(val, maxLen) {
  if (val === null || val === undefined) return '';
  return scrubSecrets(String(val).trim()).slice(0, maxLen);
}

function normalizeCalendarEvent(raw, fallbackServer, syncedAt, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const title = scrubStr(raw.title || raw.summary || raw.subject || '(Untitled event)', 180);
  const startAt = raw.startAt || raw.start?.dateTime || raw.start?.date || (typeof raw.start === 'string' ? raw.start : null);
  const endAt = raw.endAt || raw.end?.dateTime || raw.end?.date || (typeof raw.end === 'string' ? raw.end : null);
  return {
    id: scrubStr(raw.id || `evt_${idx}`, 120),
    title,
    startAt: startAt ? scrubStr(startAt, 64) : null,
    endAt: endAt ? scrubStr(endAt, 64) : null,
    location: raw.location ? scrubStr(raw.location, 180) : null,
    sourceServer: scrubStr(raw.sourceServer || fallbackServer || 'mcp', 64),
    syncedAt
  };
}

function normalizeEmailHighlight(raw, fallbackServer, syncedAt, idx) {
  if (!raw || typeof raw !== 'object') return null;
  const subject = scrubStr(raw.subject || raw.title || '(No subject)', 200);
  const from = scrubStr(raw.from || raw.sender || 'Unknown', 160);
  const receivedAt = raw.receivedAt || raw.date || raw.internalDate || null;
  const snippet = scrubStr(raw.snippet || raw.preview || raw.bodyPreview || '', 300);
  return {
    id: scrubStr(raw.id || raw.messageId || `msg_${idx}`, 120),
    subject,
    from,
    receivedAt: receivedAt ? scrubStr(receivedAt, 64) : null,
    snippet,
    sourceServer: scrubStr(raw.sourceServer || fallbackServer || 'mcp', 64),
    syncedAt
  };
}

function createProjectionStore({
  coordinationDir = null,
  rootDir = null,
  now = () => Date.now()
} = {}) {
  const baseDir = rootDir || (coordinationDir ? path.join(coordinationDir, 'workspace') : defaultProjectionRoot());
  const storePath = path.join(baseDir, 'projections.json');

  function ensureDir() {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }

  function getProjection() {
    try {
      if (!fs.existsSync(storePath)) return createEmptyProjection();
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.schema !== PROJECTION_SCHEMA) {
        return createEmptyProjection();
      }
      return {
        schema: PROJECTION_SCHEMA,
        calendarEvents: Array.isArray(parsed.calendarEvents) ? parsed.calendarEvents.slice(0, MAX_ITEMS) : [],
        emailHighlights: Array.isArray(parsed.emailHighlights) ? parsed.emailHighlights.slice(0, MAX_ITEMS) : [],
        lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
        syncStatus: typeof parsed.syncStatus === 'string' ? parsed.syncStatus : 'not_connected',
        lastError: typeof parsed.lastError === 'string' ? scrubSecrets(parsed.lastError).slice(0, 300) : null
      };
    } catch {
      return createEmptyProjection();
    }
  }

  function writeProjection(next) {
    ensureDir();
    const safe = {
      schema: PROJECTION_SCHEMA,
      calendarEvents: Array.isArray(next.calendarEvents) ? next.calendarEvents.slice(0, MAX_ITEMS) : [],
      emailHighlights: Array.isArray(next.emailHighlights) ? next.emailHighlights.slice(0, MAX_ITEMS) : [],
      lastSyncAt: next.lastSyncAt || new Date(now()).toISOString(),
      syncStatus: scrubStr(next.syncStatus || 'ok', 48),
      lastError: next.lastError ? scrubStr(next.lastError, 300) : null
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(safe, null, 2) + '\n');
    return safe;
  }

  function updateCalendarProjection({ events = [], sourceServer = 'mcp', syncedAt = null } = {}) {
    const cur = getProjection();
    const ts = syncedAt || new Date(now()).toISOString();
    const normalized = (Array.isArray(events) ? events : [])
      .map((item, idx) => normalizeCalendarEvent(item, sourceServer, ts, idx))
      .filter(Boolean)
      .slice(0, MAX_ITEMS);
    return writeProjection({
      ...cur,
      calendarEvents: normalized,
      lastSyncAt: ts,
      syncStatus: 'ok',
      lastError: null
    });
  }

  function updateEmailProjection({ highlights = [], sourceServer = 'mcp', syncedAt = null } = {}) {
    const cur = getProjection();
    const ts = syncedAt || new Date(now()).toISOString();
    const normalized = (Array.isArray(highlights) ? highlights : [])
      .map((item, idx) => normalizeEmailHighlight(item, sourceServer, ts, idx))
      .filter(Boolean)
      .slice(0, MAX_ITEMS);
    return writeProjection({
      ...cur,
      emailHighlights: normalized,
      lastSyncAt: ts,
      syncStatus: 'ok',
      lastError: null
    });
  }

  function recordSyncStatus({ syncStatus = 'error', lastError = null, lastSyncAt = null } = {}) {
    const cur = getProjection();
    return writeProjection({
      ...cur,
      syncStatus,
      lastError,
      lastSyncAt: lastSyncAt || cur.lastSyncAt || new Date(now()).toISOString()
    });
  }

  function clearProjection() {
    return writeProjection(createEmptyProjection());
  }

  return Object.freeze({
    baseDir,
    storePath,
    getProjection,
    updateCalendarProjection,
    updateEmailProjection,
    recordSyncStatus,
    clearProjection
  });
}

module.exports = {
  PROJECTION_SCHEMA,
  MAX_ITEMS,
  createEmptyProjection,
  createProjectionStore
};
