'use strict';
// Local fixed-volume eligibility, strict system/sensitive path denylist,
// and symlink-ancestor verification for dynamic repository discovery.
// Never grants filesystem, edit, or execution permissions.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// .NET System.IO.DriveType enum values
const DRIVE_TYPE = Object.freeze({
  UNKNOWN: 0,
  NO_ROOT_DIR: 1,
  REMOVABLE: 2,
  FIXED: 3,
  NETWORK: 4,
  CDROM: 5,
  RAM: 6
});

const EXCLUDED_SEGMENTS = new Set([
  '.git', '.ssh', '.aws', '.gnupg', '.gemini', 'node_modules',
  'appdata', 'program files', 'program files (x86)', 'windows',
  'programdata', 'system volume information', '$recycle.bin',
  'recovery', 'perflogs', 'secrets', 'credentials', 'private',
  'certs', 'certificates', 'desktop-commander'
]);

const CACHE_TTL_MS = 60000;
let cachedDrives = null;

const samePath = (a, b) => (process.platform === 'win32'
  ? a.toLowerCase() === b.toLowerCase()
  : a === b);

function probeWindowsDrives({ now = Date.now(), execProbe = null } = {}) {
  if (cachedDrives && now - cachedDrives.at < CACHE_TTL_MS) {
    return cachedDrives.drives;
  }
  const drives = [];
  if (typeof execProbe === 'function') {
    const probed = execProbe();
    if (Array.isArray(probed)) {
      for (const item of probed) {
        if (item && typeof item.root === 'string' && /^[A-Za-z]:\\$/.test(item.root) && Number.isInteger(item.driveType)) {
          drives.push({ root: path.win32.normalize(item.root), driveType: item.driveType, isReady: Boolean(item.isReady) });
        }
      }
    }
  } else if (process.platform === 'win32') {
    const ps = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = '[System.IO.DriveInfo]::GetDrives() | ForEach-Object { "$($_.Name)|$([int]$_.DriveType)|$($_.IsReady)" }';
    const res = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: 5000,
      maxBuffer: 16384
    });
    if (res.status === 0 && typeof res.stdout === 'string') {
      for (const line of res.stdout.split(/\r?\n/)) {
        const parts = line.trim().split('|');
        if (parts.length !== 3) continue;
        const root = path.win32.normalize(parts[0]);
        const driveType = Number.parseInt(parts[1], 10);
        const isReady = parts[2].toLowerCase() === 'true';
        if (/^[A-Za-z]:\\$/.test(root) && Number.isInteger(driveType)) {
          drives.push({ root, driveType, isReady });
        }
      }
    }
  }
  if (drives.length > 0) {
    cachedDrives = { at: now, drives };
    return drives;
  }
  return cachedDrives?.drives?.length ? cachedDrives.drives : drives;
}

function clearDriveCache() {
  cachedDrives = null;
}

function checkVolumeAllowed(driveRoot, { allowRemovable = false, driveProbe = probeWindowsDrives } = {}) {
  if (typeof driveRoot !== 'string' || !/^[A-Za-z]:\\$/.test(driveRoot)) {
    return { allowed: false, reason: 'invalid_project_path' };
  }
  const drives = driveProbe();
  const match = drives.find(d => samePath(d.root, driveRoot));
  if (!match) {
    return { allowed: false, reason: 'volume_unavailable' };
  }
  if (!match.isReady) {
    return { allowed: false, reason: 'volume_unavailable' };
  }
  if (match.driveType === DRIVE_TYPE.NETWORK) {
    return { allowed: false, reason: 'network_drive_blocked' };
  }
  if (match.driveType === DRIVE_TYPE.REMOVABLE) {
    return allowRemovable
      ? { allowed: true, reason: null, driveType: match.driveType }
      : { allowed: false, reason: 'removable_drive_not_enabled' };
  }
  if (match.driveType === DRIVE_TYPE.FIXED) {
    return { allowed: true, reason: null, driveType: match.driveType };
  }
  return { allowed: false, reason: 'unsupported_volume_type' };
}

function verifyNoSymlinkAncestors(targetPath) {
  const normalized = path.win32.normalize(targetPath);
  const root = path.win32.parse(normalized).root;
  if (!root) return false;
  const parts = normalized.slice(root.length).split('\\').filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = path.win32.join(cur, part);
    const st = fs.lstatSync(cur);
    if (st.isSymbolicLink()) return false;
  }
  return true;
}

function matchesExclusion(normalizedDir, exclusions) {
  if (!Array.isArray(exclusions) || exclusions.length === 0) return false;
  const dirLower = normalizedDir.toLowerCase();
  for (const raw of exclusions) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const ex = raw.trim();
    if (path.win32.isAbsolute(ex)) {
      const normEx = path.win32.normalize(ex).toLowerCase().replace(/\\+$/, '');
      if (dirLower === normEx || dirLower.startsWith(normEx + '\\')) return true;
    } else {
      const segs = dirLower.split('\\');
      if (segs.includes(ex.toLowerCase())) return true;
    }
  }
  return false;
}

function validateRepositoryPath(input, { allowRemovable = false, exclusions = [], driveProbe = probeWindowsDrives, userProfile } = {}) {
  if (typeof input !== 'string' || input.length < 4 || input.length > 500 || /[\x00-\x1f\x7f*?"<>|]/.test(input)) {
    throw Error('invalid_project_path');
  }
  if (input.startsWith('\\\\') || input.startsWith('//')) {
    throw Error('network_or_unc_path_blocked');
  }
  if (!path.win32.isAbsolute(input)) {
    throw Error('invalid_project_path');
  }

  const normalized = path.win32.normalize(path.resolve(input)).replace(/\\+$/, '');
  const root = path.win32.parse(normalized).root;
  if (!/^[A-Za-z]:\\$/.test(root)) {
    throw Error('network_or_unc_path_blocked');
  }

  // Reject bare drive roots (e.g., C:\, E:\) and bare user profile roots (C:\Users\<name>)
  const rel = normalized.slice(root.length);
  const segments = rel ? rel.split('\\').filter(Boolean) : [];
  if (segments.length < 1) {
    throw Error('excluded_project_path');
  }
  if (segments[0].toLowerCase() === 'users' && segments.length <= 2) {
    throw Error('excluded_project_path');
  }
  if (segments.some(s => !s || s === '.' || s === '..' || s.includes(':') || EXCLUDED_SEGMENTS.has(s.toLowerCase()))) {
    throw Error('excluded_project_path');
  }

  const homeRaw = userProfile || process.env.USERPROFILE || os.homedir();
  if (typeof homeRaw === 'string' && samePath(path.win32.normalize(homeRaw).replace(/\\+$/, ''), normalized)) {
    throw Error('excluded_project_path');
  }

  if (matchesExclusion(normalized, exclusions)) {
    throw Error('excluded_project_path');
  }

  const vol = checkVolumeAllowed(root, { allowRemovable, driveProbe });
  if (!vol.allowed) {
    throw Error(vol.reason);
  }

  const st = fs.lstatSync(normalized);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw Error('unsafe_project_directory');
  }
  if (!verifyNoSymlinkAncestors(normalized)) {
    throw Error('unsafe_project_directory');
  }
  const canonical = path.win32.normalize(fs.realpathSync.native(normalized)).replace(/\\+$/, '');
  if (!samePath(canonical, normalized)) {
    throw Error('unsafe_project_directory');
  }

  return canonical;
}

function getDynamicDiscoveryRoots({
  allowRemovable = false,
  preferredRoots = [],
  driveProbe = probeWindowsDrives,
  env = process.env
} = {}) {
  const ordered = [];
  const seen = new Set();
  const pushIfDir = (candidate, maxDepth) => {
    if (typeof candidate !== 'string' || !candidate.trim()) return;
    const expanded = candidate
      .replace(/%USERPROFILE%/gi, env.USERPROFILE || '')
      .replace(/\$\{HOME\}/g, env.HOME || '');
    if (/%[A-Z_]+%/i.test(expanded) || !path.win32.isAbsolute(expanded)) return;
    if (expanded.startsWith('\\\\') || expanded.startsWith('//')) return;
    try {
      const real = path.win32.normalize(fs.realpathSync.native(path.resolve(expanded)));
      const key = real.toLowerCase();
      if (seen.has(key)) return;
      if (!fs.statSync(real).isDirectory()) return;
      const root = path.win32.parse(real).root;
      if (!checkVolumeAllowed(root, { allowRemovable, driveProbe }).allowed) return;
      seen.add(key);
      ordered.push({ path: real, maxDepth });
    } catch {
      // Skip unavailable or inaccessible roots cleanly.
    }
  };

  // Tier 1: User-preferred roots from optional repos.json
  for (const r of preferredRoots) pushIfDir(r, 6);

  // Tier 2: Common user developer folders
  const userDevRoots = [
    '%USERPROFILE%\\Projects',
    '%USERPROFILE%\\source\\repos',
    '%USERPROFILE%\\Documents\\Projects',
    '%USERPROFILE%\\Desktop'
  ];
  for (const r of userDevRoots) pushIfDir(r, 6);

  // Tier 3: Secondary local fixed drives (D:\, E:\, F:\, ...) before C:\
  const drives = driveProbe().filter(d =>
    d.isReady && (d.driveType === DRIVE_TYPE.FIXED || (allowRemovable && d.driveType === DRIVE_TYPE.REMOVABLE))
  );
  const sysDrive = (env.SystemDrive || 'C:').toLowerCase() + '\\';
  const secondary = drives.filter(d => d.root.toLowerCase() !== sysDrive).sort((a, b) => a.root.localeCompare(b.root));
  const primary = drives.filter(d => d.root.toLowerCase() === sysDrive);

  for (const d of secondary) pushIfDir(d.root, 5);
  for (const d of primary) pushIfDir(d.root, 4);

  return ordered;
}

module.exports = {
  DRIVE_TYPE,
  EXCLUDED_SEGMENTS,
  probeWindowsDrives,
  clearDriveCache,
  checkVolumeAllowed,
  verifyNoSymlinkAncestors,
  matchesExclusion,
  validateRepositoryPath,
  getDynamicDiscoveryRoots
};
