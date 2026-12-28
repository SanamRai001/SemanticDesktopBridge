'use strict';
// Read-only CapCut desktop draft inspector (Windows).
// Lists projects under %LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft
// and returns sanitized summary metadata without modifying any project files
// or leaking the local Windows username path.

const fs = require('node:fs');
const path = require('node:path');

const MAX_META_BYTES = 1 * 1024 * 1024;  // 1 MiB
const MAX_DRAFT_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_DRAFTS_RETURNED = 100;

function defaultCapCutDraftsDir() {
  if (typeof process.env.MAPLE_CAPCUT_DRAFTS_DIR === 'string' && process.env.MAPLE_CAPCUT_DRAFTS_DIR.trim()) {
    return process.env.MAPLE_CAPCUT_DRAFTS_DIR.trim();
  }
  const base = process.env.LOCALAPPDATA || '';
  return base ? path.join(base, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft') : '';
}

function safeReadJson(filePath, maxBytes) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function summarizeDraftFolder(folderPath, folderName, mtimeMs) {
  let name = folderName;
  let durationMs = null;
  let trackCount = 0;
  let clipCount = 0;
  let validDraft = false;

  const meta = safeReadJson(path.join(folderPath, 'draft_meta_info.json'), MAX_META_BYTES);
  if (meta && typeof meta === 'object') {
    if (typeof meta.draft_name === 'string' && meta.draft_name.trim()) {
      name = meta.draft_name.trim().slice(0, 120);
    }
    if (Number.isFinite(meta.tm_duration)) {
      durationMs = Math.round(Number(meta.tm_duration) / 1000);
    }
  }

  const draft = safeReadJson(path.join(folderPath, 'draft_content.json'), MAX_DRAFT_BYTES);
  if (draft && typeof draft === 'object') {
    const tracks = Array.isArray(draft.tracks) ? draft.tracks : [];
    trackCount = tracks.length;
    clipCount = tracks.reduce((sum, t) => sum + (Array.isArray(t?.segments) ? t.segments.length : 0), 0);
    if (durationMs === null && Number.isFinite(draft.duration)) {
      durationMs = Math.round(Number(draft.duration) / 1000);
    }
    validDraft = true;
  }

  return {
    folder: folderName,
    name,
    updatedAt: new Date(mtimeMs).toISOString(),
    validDraft,
    durationMs,
    trackCount,
    clipCount
  };
}

function listCapCutDrafts({ draftsDir = defaultCapCutDraftsDir() } = {}) {
  if (!draftsDir) {
    return { ok: true, available: false, count: 0, drafts: [] };
  }
  let dirStat;
  try {
    dirStat = fs.lstatSync(draftsDir);
  } catch {
    return { ok: true, available: false, count: 0, drafts: [] };
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    return { ok: true, available: false, count: 0, drafts: [] };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(draftsDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      available: false,
      error: err?.message || 'capcut_drafts_unreadable',
      count: 0,
      drafts: []
    };
  }

  // Sort by mtime and cap BEFORE reading/parsing any draft_content.json files.
  const dirs = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const full = path.join(draftsDir, e.name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      dirs.push({ name: e.name, full, mtimeMs: st.mtimeMs });
    } catch {}
  }
  dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const sliced = dirs.slice(0, MAX_DRAFTS_RETURNED);

  const drafts = sliced.map(d => summarizeDraftFolder(d.full, d.name, d.mtimeMs));
  return {
    ok: true,
    available: true,
    count: dirs.length,
    truncated: dirs.length > MAX_DRAFTS_RETURNED,
    drafts
  };
}

module.exports = {
  listCapCutDrafts,
  defaultCapCutDraftsDir
};
