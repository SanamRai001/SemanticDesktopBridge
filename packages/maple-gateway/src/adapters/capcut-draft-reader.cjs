'use strict';
// Read-only CapCut desktop draft inspector (Windows).
// Lists projects under %LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft
// and returns sanitized summary metadata without modifying any project files.

const fs = require('node:fs');
const path = require('node:path');

function defaultCapCutDraftsDir() {
  if (typeof process.env.MAPLE_CAPCUT_DRAFTS_DIR === 'string' && process.env.MAPLE_CAPCUT_DRAFTS_DIR.trim()) {
    return process.env.MAPLE_CAPCUT_DRAFTS_DIR.trim();
  }
  const base = process.env.LOCALAPPDATA || '';
  return base ? path.join(base, 'CapCut', 'User Data', 'Projects', 'com.lveditor.draft') : '';
}

function summarizeDraftFolder(folderPath, folderName) {
  const draftJsonPath = path.join(folderPath, 'draft_content.json');
  const metaJsonPath = path.join(folderPath, 'draft_meta_info.json');
  let stat = null;
  try {
    stat = fs.lstatSync(folderPath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  } catch {
    return null;
  }

  let name = folderName;
  let durationMs = null;
  let trackCount = 0;
  let clipCount = 0;
  let validDraft = false;

  try {
    if (fs.existsSync(metaJsonPath) && !fs.lstatSync(metaJsonPath).isSymbolicLink()) {
      const meta = JSON.parse(fs.readFileSync(metaJsonPath, 'utf8'));
      if (typeof meta?.draft_name === 'string' && meta.draft_name.trim()) {
        name = meta.draft_name.trim().slice(0, 120);
      }
      if (Number.isFinite(meta?.tm_duration)) {
        durationMs = Math.round(Number(meta.tm_duration) / 1000);
      }
    }
  } catch {}

  try {
    if (fs.existsSync(draftJsonPath) && !fs.lstatSync(draftJsonPath).isSymbolicLink()) {
      const raw = fs.readFileSync(draftJsonPath, 'utf8');
      if (raw.length <= 25 * 1024 * 1024) {
        const draft = JSON.parse(raw);
        const tracks = Array.isArray(draft?.tracks) ? draft.tracks : [];
        trackCount = tracks.length;
        clipCount = tracks.reduce((sum, t) => sum + (Array.isArray(t?.segments) ? t.segments.length : 0), 0);
        if (durationMs === null && Number.isFinite(draft?.duration)) {
          durationMs = Math.round(Number(draft.duration) / 1000);
        }
        validDraft = true;
      }
    }
  } catch {}

  return {
    folder: folderName,
    name,
    updatedAt: stat.mtime.toISOString(),
    validDraft,
    durationMs,
    trackCount,
    clipCount
  };
}

function listCapCutDrafts({ draftsDir = defaultCapCutDraftsDir() } = {}) {
  if (!draftsDir || !fs.existsSync(draftsDir)) {
    return {
      ok: true,
      available: false,
      draftsDir: draftsDir || null,
      count: 0,
      drafts: []
    };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(draftsDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      available: false,
      draftsDir,
      error: err?.message || 'capcut_drafts_unreadable',
      count: 0,
      drafts: []
    };
  }

  const drafts = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const summary = summarizeDraftFolder(path.join(draftsDir, e.name), e.name);
    if (summary) drafts.push(summary);
  }
  drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    ok: true,
    available: true,
    draftsDir,
    count: drafts.length,
    drafts: drafts.slice(0, 100)
  };
}

module.exports = {
  listCapCutDrafts,
  defaultCapCutDraftsDir
};
