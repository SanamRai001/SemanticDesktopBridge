'use strict';
// Backup-first CapCut desktop draft editor (Windows).
// Complements read-only capcut-draft-reader.cjs with deterministic, typed JSON edits
// under %LOCALAPPDATA%\CapCut\User Data\Projects\com.lveditor.draft.
//
// Safety invariants:
// - Strictly validates project folder name (no .., separators, null bytes, or symlinks).
// - Confines resolved project path inside realpathSync(draftsDir).
// - Bounds draft_content.json to MAX_DRAFT_BYTES (10 MiB).
// - Always writes draft_content.json.maple.bak before mutating and commits via atomic temp rename.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { defaultCapCutDraftsDir } = require('./capcut-draft-reader.cjs');

const MAX_DRAFT_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_TEXT_LENGTH = 4000;
const VALID_OPERATIONS = new Set([
  'inspect_tracks',
  'trim_segment',
  'remove_segment',
  'update_text'
]);
const BACKUP_FILENAME = 'draft_content.json.maple.bak';

function validateFolderName(folder) {
  if (typeof folder !== 'string') throw new Error('invalid_capcut_folder');
  const trimmed = folder.trim();
  if (!trimmed || trimmed.length > 200) throw new Error('invalid_capcut_folder');
  if (trimmed === '.' || trimmed === '..' || trimmed.startsWith('.')) {
    throw new Error('invalid_capcut_folder');
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0') || trimmed.includes(':')) {
    throw new Error('invalid_capcut_folder');
  }
  if (path.isAbsolute(trimmed)) throw new Error('invalid_capcut_folder');
  return trimmed;
}

function resolveDraftPaths(folder, draftsDir) {
  if (!draftsDir || typeof draftsDir !== 'string' || !draftsDir.trim()) {
    throw new Error('capcut_drafts_dir_unavailable');
  }
  const cleanFolder = validateFolderName(folder);
  let rootStat;
  try {
    rootStat = fs.lstatSync(draftsDir);
  } catch {
    throw new Error('capcut_drafts_dir_unavailable');
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('capcut_drafts_dir_invalid');
  }
  const realRoot = fs.realpathSync(draftsDir);
  const projectDir = path.join(realRoot, cleanFolder);
  let projStat;
  try {
    projStat = fs.lstatSync(projectDir);
  } catch {
    throw new Error('capcut_draft_not_found');
  }
  if (!projStat.isDirectory() || projStat.isSymbolicLink()) {
    throw new Error('capcut_draft_symlink_or_invalid');
  }
  const realProj = fs.realpathSync(projectDir);
  const rel = path.relative(realRoot, realProj);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('capcut_draft_path_escape');
  }

  const draftPath = path.join(realProj, 'draft_content.json');
  let draftStat;
  try {
    draftStat = fs.lstatSync(draftPath);
  } catch {
    throw new Error('capcut_draft_content_missing');
  }
  if (!draftStat.isFile() || draftStat.isSymbolicLink()) {
    throw new Error('capcut_draft_content_invalid');
  }
  if (draftStat.size > MAX_DRAFT_BYTES) {
    throw new Error('capcut_draft_too_large');
  }

  return {
    folder: cleanFolder,
    projectDir: realProj,
    draftPath,
    backupPath: path.join(realProj, BACKUP_FILENAME)
  };
}

function atomicWriteFile(targetPath, content) {
  const dir = path.dirname(targetPath);
  const tmpName = `${path.basename(targetPath)}.maple.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function extractTextFromMaterial(material) {
  if (!material || typeof material !== 'object') return null;
  if (typeof material.content === 'string') {
    try {
      const parsed = JSON.parse(material.content);
      if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') {
        return parsed.text;
      }
    } catch {
      // Fall through to plain text fields.
    }
  }
  if (typeof material.text === 'string') return material.text;
  return null;
}

function buildTextMap(draft) {
  const map = new Map();
  const texts = Array.isArray(draft?.materials?.texts) ? draft.materials.texts : [];
  for (const item of texts) {
    if (item && typeof item.id === 'string' && item.id) {
      map.set(item.id, extractTextFromMaterial(item));
    }
  }
  return map;
}

function roundMsFromUs(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(Number(value) / 1000);
}

function editCapCutDraft({
  folder,
  operation,
  segmentId = null,
  materialId = null,
  durationMs = null,
  startMs = null,
  text = null,
  draftsDir = defaultCapCutDraftsDir()
} = {}) {
  if (!VALID_OPERATIONS.has(operation)) {
    return { ok: false, error: `unsupported_capcut_operation:${String(operation || '')}` };
  }

  let paths;
  try {
    paths = resolveDraftPaths(folder, draftsDir);
  } catch (err) {
    return { ok: false, error: err?.message || 'capcut_draft_resolution_failed' };
  }

  let raw;
  let draft;
  try {
    raw = fs.readFileSync(paths.draftPath, 'utf8');
    draft = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'capcut_draft_json_invalid' };
  }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return { ok: false, error: 'capcut_draft_json_invalid' };
  }

  const tracks = Array.isArray(draft.tracks) ? draft.tracks : [];

  if (operation === 'inspect_tracks') {
    const textMap = buildTextMap(draft);
    const summaryTracks = tracks.map((track, idx) => {
      const segments = Array.isArray(track?.segments) ? track.segments : [];
      return {
        index: idx,
        id: typeof track?.id === 'string' ? track.id : null,
        type: typeof track?.type === 'string' ? track.type : 'unknown',
        segmentCount: segments.length,
        segments: segments.map(seg => {
          const matId = typeof seg?.material_id === 'string' ? seg.material_id : null;
          return {
            id: typeof seg?.id === 'string' ? seg.id : null,
            materialId: matId,
            startMs: roundMsFromUs(seg?.target_timerange?.start),
            durationMs: roundMsFromUs(seg?.target_timerange?.duration),
            text: matId && textMap.has(matId) ? textMap.get(matId) : null
          };
        })
      };
    });
    return {
      ok: true,
      operation,
      folder: paths.folder,
      durationMs: roundMsFromUs(draft.duration),
      trackCount: summaryTracks.length,
      tracks: summaryTracks
    };
  }

  // Mutating operations below — always write backup first, then commit atomically.
  if (operation === 'trim_segment') {
    if (typeof segmentId !== 'string' || !segmentId.trim()) {
      return { ok: false, error: 'segment_id_required' };
    }
    const cleanDurationMs = Number(durationMs);
    if (!Number.isFinite(cleanDurationMs) || cleanDurationMs < 1) {
      return { ok: false, error: 'invalid_duration_ms' };
    }
    const hasStart = startMs !== null && startMs !== undefined;
    const cleanStartMs = hasStart ? Number(startMs) : null;
    if (hasStart && (!Number.isFinite(cleanStartMs) || cleanStartMs < 0)) {
      return { ok: false, error: 'invalid_start_ms' };
    }

    let found = null;
    let foundTrackId = null;
    for (const track of tracks) {
      const segments = Array.isArray(track?.segments) ? track.segments : [];
      const seg = segments.find(s => s && s.id === segmentId.trim());
      if (seg) {
        found = seg;
        foundTrackId = typeof track?.id === 'string' ? track.id : null;
        break;
      }
    }
    if (!found) {
      return { ok: false, error: 'segment_not_found' };
    }

    const durationUs = Math.round(cleanDurationMs * 1000);
    if (!found.target_timerange || typeof found.target_timerange !== 'object') {
      found.target_timerange = { start: 0, duration: durationUs };
    } else {
      found.target_timerange.duration = durationUs;
    }
    if (hasStart) {
      found.target_timerange.start = Math.round(cleanStartMs * 1000);
    }
    if (found.source_timerange && typeof found.source_timerange === 'object') {
      found.source_timerange.duration = durationUs;
    }

    const serialized = JSON.stringify(draft, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAFT_BYTES) {
      return { ok: false, error: 'capcut_draft_too_large' };
    }

    atomicWriteFile(paths.backupPath, raw);
    atomicWriteFile(paths.draftPath, serialized);
    return {
      ok: true,
      operation,
      folder: paths.folder,
      trackId: foundTrackId,
      segmentId: found.id,
      startMs: roundMsFromUs(found.target_timerange.start),
      durationMs: roundMsFromUs(found.target_timerange.duration),
      backupFile: BACKUP_FILENAME
    };
  }

  if (operation === 'remove_segment') {
    if (typeof segmentId !== 'string' || !segmentId.trim()) {
      return { ok: false, error: 'segment_id_required' };
    }
    const targetId = segmentId.trim();
    let removedCount = 0;
    let trackId = null;
    for (const track of tracks) {
      if (!Array.isArray(track?.segments)) continue;
      const before = track.segments.length;
      track.segments = track.segments.filter(s => !(s && s.id === targetId));
      if (track.segments.length !== before) {
        removedCount += before - track.segments.length;
        if (!trackId && typeof track?.id === 'string') trackId = track.id;
      }
    }
    if (removedCount === 0) {
      return { ok: false, error: 'segment_not_found' };
    }

    const serialized = JSON.stringify(draft, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAFT_BYTES) {
      return { ok: false, error: 'capcut_draft_too_large' };
    }

    atomicWriteFile(paths.backupPath, raw);
    atomicWriteFile(paths.draftPath, serialized);
    return {
      ok: true,
      operation,
      folder: paths.folder,
      trackId,
      segmentId: targetId,
      removedCount,
      backupFile: BACKUP_FILENAME
    };
  }

  if (operation === 'update_text') {
    if (typeof text !== 'string') {
      return { ok: false, error: 'text_required' };
    }
    const nextText = text.slice(0, MAX_TEXT_LENGTH);
    let targetMaterialId = typeof materialId === 'string' && materialId.trim() ? materialId.trim() : null;
    if (!targetMaterialId && typeof segmentId === 'string' && segmentId.trim()) {
      for (const track of tracks) {
        const seg = (Array.isArray(track?.segments) ? track.segments : []).find(s => s && s.id === segmentId.trim());
        if (seg && typeof seg.material_id === 'string' && seg.material_id.trim()) {
          targetMaterialId = seg.material_id.trim();
          break;
        }
      }
    }
    if (!targetMaterialId) {
      return { ok: false, error: 'material_id_required' };
    }

    const texts = Array.isArray(draft?.materials?.texts) ? draft.materials.texts : [];
    const entry = texts.find(t => t && t.id === targetMaterialId);
    if (!entry) {
      return { ok: false, error: 'text_material_not_found' };
    }

    let updated = false;
    if (typeof entry.content === 'string') {
      try {
        const parsed = JSON.parse(entry.content);
        if (parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'text')) {
          parsed.text = nextText;
          entry.content = JSON.stringify(parsed);
          updated = true;
        }
      } catch {
        // Not JSON; fall back to plain text field.
      }
    }
    if (typeof entry.text === 'string') {
      entry.text = nextText;
      updated = true;
    }
    if (!updated) {
      entry.text = nextText;
    }

    const serialized = JSON.stringify(draft, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAFT_BYTES) {
      return { ok: false, error: 'capcut_draft_too_large' };
    }

    atomicWriteFile(paths.backupPath, raw);
    atomicWriteFile(paths.draftPath, serialized);
    return {
      ok: true,
      operation,
      folder: paths.folder,
      materialId: targetMaterialId,
      text: nextText,
      backupFile: BACKUP_FILENAME
    };
  }

  return { ok: false, error: `unsupported_capcut_operation:${String(operation || '')}` };
}

module.exports = {
  MAX_DRAFT_BYTES,
  BACKUP_FILENAME,
  VALID_OPERATIONS,
  validateFolderName,
  editCapCutDraft
};
