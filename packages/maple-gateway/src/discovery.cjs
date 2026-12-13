'use strict';
// Bounded, cancellable, priority-ordered round-robin repository discovery across
// local fixed drives and optional user-preferred roots.
// Discovery returns identity/location metadata only — never execution or edit authority.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const volumePolicy = require('./volume-policy.cjs');

const DEFAULT_MAX_DEPTH = 6;
const MAX_ROOTS = 16;
const MAX_DIRS = 8000;
const MAX_REPOS = 200;
const MAX_MS = 5000;
const INDEX_TTL_MS = 5 * 60 * 1000;

const IGNORE = new Set([
  '.git', 'node_modules', '.next', '.nuxt', '.venv', 'venv', '__pycache__',
  'dist', 'build', 'coverage', '.turbo', '.cache', '.idea', '.vscode', '.gradle',
  '.npm', '.pnpm-store', '.yarn', 'target', 'vendor', '.terraform', 'bin', 'obj',
  '$recycle.bin', 'system volume information', 'windows', 'program files',
  'program files (x86)', 'programdata', 'appdata', 'recovery', 'perflogs',
  '.ssh', '.aws', '.gnupg', '.gemini', 'secrets', 'credentials', 'private',
  'certs', 'certificates', 'desktop-commander'
]);

function canonical(p) {
  return fs.realpathSync.native(path.resolve(p));
}

function fingerprint(p) {
  return createHash('sha256').update(p.replaceAll('\\', '/').toLowerCase()).digest('hex').slice(0, 8);
}

function identifier(p) {
  const slug = path.basename(p).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 44) || 'repo';
  return `project-${slug}-${fingerprint(p)}`;
}

function expandRoot(root, env = process.env) {
  if (typeof root !== 'string' || root.length > 350 || !root.trim()) return null;
  const expanded = root.replace(/%USERPROFILE%/gi, env.USERPROFILE || '')
    .replace(/\$\{HOME\}/g, env.HOME || '');
  if (/%[A-Z_]+%/i.test(expanded) || !path.isAbsolute(expanded)) return null;
  if (expanded.startsWith('\\\\') || expanded.startsWith('//')) return null;
  try {
    const real = canonical(expanded);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

function isGitCheckout(directory) {
  try {
    const git = fs.lstatSync(path.join(directory, '.git'));
    return !git.isSymbolicLink() && (git.isDirectory() || git.isFile());
  } catch {
    return false;
  }
}

function defaultIndexPath(env = process.env) {
  if (!env.LOCALAPPDATA) return null;
  return path.join(env.LOCALAPPDATA, 'Maple', 'repo-index.json');
}

function readValidCachedRepos(indexPath, { allowRemovable = false, exclusions = [], driveProbe } = {}) {
  if (!indexPath) return { repos: {}, pruned: 0, fresh: false };
  try {
    const st = fs.lstatSync(indexPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 512 * 1024) {
      return { repos: {}, pruned: 0, fresh: false };
    }
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (parsed?.schema !== 'maple.repo-index/1' || !Array.isArray(parsed.entries)) {
      return { repos: {}, pruned: 0, fresh: false };
    }
    const repos = {};
    let pruned = 0;
    for (const entry of parsed.entries) {
      if (typeof entry?.path !== 'string') { pruned++; continue; }
      try {
        // Never trust cache without live filesystem & volume revalidation.
        const validDir = volumePolicy.validateRepositoryPath(entry.path, { allowRemovable, exclusions, driveProbe });
        if (!isGitCheckout(validDir)) { pruned++; continue; }
        repos[identifier(validDir)] = { path: validDir };
      } catch {
        pruned++;
      }
    }
    const fresh = Number.isFinite(parsed.updatedAt) && (Date.now() - parsed.updatedAt < INDEX_TTL_MS);
    return { repos, pruned, fresh };
  } catch {
    return { repos: {}, pruned: 0, fresh: false };
  }
}

function writeCachedRepos(indexPath, repositories) {
  if (!indexPath) return;
  try {
    fs.mkdirSync(path.dirname(indexPath), { recursive: true, mode: 0o700 });
    const entries = Object.values(repositories)
      .filter(r => typeof r?.path === 'string')
      .map(r => ({ path: r.path }))
      .slice(0, MAX_REPOS);
    const tmp = `${indexPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ schema: 'maple.repo-index/1', updatedAt: Date.now(), entries }), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, indexPath);
  } catch {
    // Cache persistence is best-effort; never fail discovery on cache write error.
  }
}

function resolveScanRoots(config = {}, opts = {}) {
  const env = opts.env || process.env;
  const driveProbe = opts.driveProbe || volumePolicy.probeWindowsDrives;
  const allowRemovable = config.allowRemovableDrives === true;
  const configMaxDepth = Number.isInteger(config.maxDepth) ? Math.min(Math.max(0, config.maxDepth), 8) : DEFAULT_MAX_DEPTH;

  if (config.dynamicLocalDrives === false && Array.isArray(config.roots) && config.roots.length > 0) {
    const explicit = [];
    const seen = new Set();
    for (const r of config.roots.slice(0, MAX_ROOTS)) {
      const real = expandRoot(r, env);
      if (!real) continue;
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      explicit.push({ path: real, maxDepth: configMaxDepth });
    }
    return explicit;
  }

  const preferred = [
    ...(Array.isArray(config.preferredRoots) ? config.preferredRoots : []),
    ...(Array.isArray(config.roots) ? config.roots : [])
  ];
  return volumePolicy.getDynamicDiscoveryRoots({
    allowRemovable,
    preferredRoots: preferred,
    driveProbe,
    env
  }).slice(0, MAX_ROOTS).map(r => ({ path: r.path, maxDepth: Math.min(r.maxDepth, configMaxDepth) }));
}

function scanRepositories(config = {}, opts = {}) {
  const began = Date.now();
  const maxDirs = Number.isInteger(opts.maxDirs) ? opts.maxDirs : MAX_DIRS;
  const maxRepos = Number.isInteger(opts.maxRepos) ? opts.maxRepos : MAX_REPOS;
  const maxMs = Number.isInteger(opts.maxMs) ? opts.maxMs : MAX_MS;
  const signal = opts.signal || null;
  const exclusions = Array.isArray(config.exclusions) ? config.exclusions : [];
  const allowRemovable = config.allowRemovableDrives === true;
  const driveProbe = opts.driveProbe || volumePolicy.probeWindowsDrives;
  const scanNested = config.scanNested === true || opts.scanNested === true;
  const matchQuery = typeof opts.query === 'string' && opts.query.trim() ? opts.query.trim().toLowerCase() : null;
  const indexPath = opts.indexPath !== undefined ? opts.indexPath : defaultIndexPath(opts.env || process.env);

  // Use validated cache when fresh and not doing a forced refresh or custom query/signal scan.
  if (!opts.refresh && !matchQuery && !signal && indexPath) {
    const cached = readValidCachedRepos(indexPath, { allowRemovable, exclusions, driveProbe });
    if (cached.fresh && Object.keys(cached.repos).length > 0) {
      return {
        repositories: cached.repos,
        roots: resolveScanRoots(config, opts).map(r => r.path),
        visited: 0,
        ignoredSymlinks: 0,
        errors: 0,
        truncated: false,
        cancelled: false,
        fromCache: true,
        prunedStaleEntries: cached.pruned,
        elapsedMs: Date.now() - began
      };
    }
  }

  const rootSpecs = resolveScanRoots(config, opts);
  // Start BFS traversal budget after root resolution so slow Windows drive probing
  // cannot starve directory traversal before a single directory is visited.
  const scanBegan = Date.now();
  // Round-robin queues: one queue per root so a huge drive cannot starve other roots.
  const queues = rootSpecs.map(r => [{ path: r.path, depth: 0, maxDepth: r.maxDepth }]);
  const seenPaths = new Set();
  const seenInodes = new Set();
  const repositories = {};
  let visited = 0, ignoredSymlinks = 0, errors = 0, truncated = false, cancelled = false;
  let rr = 0;

  while (true) {
    if (signal?.aborted) { cancelled = true; truncated = true; break; }
    if (visited >= maxDirs || Object.keys(repositories).length >= maxRepos || Date.now() - scanBegan > maxMs) {
      truncated = true;
      break;
    }

    // Find next non-empty queue in round-robin order
    let item = null;
    for (let step = 0; step < queues.length; step++) {
      const idx = (rr + step) % queues.length;
      if (queues[idx].length > 0) {
        item = queues[idx].shift();
        rr = (idx + 1) % queues.length;
        break;
      }
    }
    if (!item) break;

    const key = process.platform === 'win32' ? item.path.toLowerCase() : item.path;
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);

    let st;
    try {
      st = fs.lstatSync(item.path, { bigint: true });
    } catch {
      errors++;
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      if (st.isSymbolicLink()) ignoredSymlinks++;
      continue;
    }
    if (st.dev && st.ino) {
      const inodeKey = `${st.dev}:${st.ino}`;
      if (seenInodes.has(inodeKey)) continue;
      seenInodes.add(inodeKey);
    }

    visited++;

    if (isGitCheckout(item.path)) {
      let actual;
      try {
        actual = volumePolicy.validateRepositoryPath(item.path, { allowRemovable, exclusions, driveProbe });
      } catch {
        // Excluded/unsafe or symlink-escaped checkout; do not record.
        continue;
      }
      const baseName = path.basename(actual).toLowerCase();
      const searchablePath = process.platform === 'win32' ? actual.toLowerCase() : actual;
      if (!matchQuery || baseName.includes(matchQuery) || searchablePath.includes(matchQuery)) {
        repositories[identifier(actual)] = { path: actual };
      }
      if (!scanNested) continue;
    }

    if (item.depth >= item.maxDepth) continue;

    let entries;
    try {
      entries = fs.readdirSync(item.path, { withFileTypes: true });
    } catch {
      errors++;
      continue;
    }

    const qIdx = (rr + queues.length - 1) % queues.length;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) { ignoredSymlinks++; continue; }
      if (!entry.isDirectory()) continue;
      const lower = entry.name.toLowerCase();
      if (IGNORE.has(lower)) continue;
      const childPath = path.join(item.path, entry.name);
      if (volumePolicy.matchesExclusion(childPath, exclusions)) continue;
      queues[qIdx].push({ path: childPath, depth: item.depth + 1, maxDepth: item.maxDepth });
    }
  }

  if (!matchQuery && !cancelled && indexPath && Object.keys(repositories).length > 0) {
    writeCachedRepos(indexPath, repositories);
  }

  return {
    repositories,
    roots: rootSpecs.map(r => r.path),
    visited,
    ignoredSymlinks,
    errors,
    truncated,
    cancelled,
    fromCache: false,
    elapsedMs: Date.now() - began
  };
}

function browseDirectories(requestedPath, config = {}, opts = {}) {
  if (config.enabled === false) {
    return { status: 'BLOCKED', reason: 'project_discovery_disabled', entries: [], roots: [], executionAuthorized: false };
  }
  const rootSpecs = resolveScanRoots(config, opts);
  const roots = rootSpecs.map(r => r.path);
  const allowRemovable = config.allowRemovableDrives === true;
  const exclusions = Array.isArray(config.exclusions) ? config.exclusions : [];
  const driveProbe = opts.driveProbe || volumePolicy.probeWindowsDrives;
  const maxEntries = Number.isInteger(opts.maxEntries) ? Math.min(Math.max(opts.maxEntries, 1), 100) : 100;

  const isWithin = (root, candidate) => {
    const relative = path.relative(root, candidate);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  const safeBrowsePath = candidate => {
    if (typeof candidate !== 'string' || !path.isAbsolute(candidate) ||
      candidate.startsWith('\\\\') || candidate.startsWith('//') ||
      candidate.length > 500 || candidate.includes('\0') || /[*?"<>|]/.test(candidate)) return false;
    const normalized = path.resolve(candidate);
    const volumeRoot = path.parse(normalized).root;
    if (!volumePolicy.checkVolumeAllowed(volumeRoot, { allowRemovable, driveProbe }).allowed) return false;
    const segments = normalized.slice(volumeRoot.length).split(path.sep).filter(Boolean);
    if (segments.some(segment => volumePolicy.EXCLUDED_SEGMENTS.has(segment.toLowerCase()) || IGNORE.has(segment.toLowerCase()))) return false;
    if (volumePolicy.matchesExclusion(normalized, exclusions)) return false;
    try {
      const st = fs.lstatSync(normalized);
      if (!st.isDirectory() || st.isSymbolicLink() || !volumePolicy.verifyNoSymlinkAncestors(normalized)) return false;
      return samePath(fs.realpathSync.native(normalized), normalized);
    } catch {
      return false;
    }
  };
  const samePath = (a, b) => process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;

  const safeRoots = roots.filter(root => safeBrowsePath(root));
  if (requestedPath === undefined || requestedPath === null || requestedPath === '') {
    return {
      status: 'OK',
      currentPath: null,
      parentPath: null,
      roots: safeRoots,
      entries: safeRoots.map(root => ({
        name: path.basename(root) || root,
        path: root,
        isGitRepository: isGitCheckout(root),
        isRoot: true
      })),
      truncated: false,
      executionAuthorized: false
    };
  }
  if (typeof requestedPath !== 'string' || requestedPath.length > 500 || !path.isAbsolute(requestedPath)) {
    return { status: 'BLOCKED', reason: 'valid_absolute_browse_path_required', entries: [], roots: safeRoots, executionAuthorized: false };
  }

  const candidate = path.resolve(requestedPath);
  const matchingRoot = safeRoots.find(root => isWithin(root, candidate));
  if (!matchingRoot || !safeBrowsePath(candidate)) {
    return { status: 'BLOCKED', reason: 'browse_path_outside_configured_roots_or_unsafe', entries: [], roots: safeRoots, executionAuthorized: false };
  }

  let dirents;
  try {
    dirents = fs.readdirSync(candidate, { withFileTypes: true });
  } catch {
    return { status: 'BLOCKED', reason: 'browse_directory_unavailable', entries: [], roots: safeRoots, executionAuthorized: false };
  }

  const entries = [];
  let eligibleCount = 0;
  for (const entry of dirents) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || IGNORE.has(entry.name.toLowerCase())) continue;
    const childPath = path.join(candidate, entry.name);
    if (!safeBrowsePath(childPath)) continue;
    eligibleCount++;
    if (entries.length < maxEntries) {
      entries.push({
        name: entry.name,
        path: childPath,
        isGitRepository: isGitCheckout(childPath),
        isRoot: false
      });
    }
  }

  const parentCandidate = path.dirname(candidate);
  const parentPath = !samePath(candidate, matchingRoot) && isWithin(matchingRoot, parentCandidate)
    ? parentCandidate
    : null;
  return {
    status: 'OK',
    currentPath: candidate,
    parentPath,
    roots: safeRoots,
    entries,
    truncated: eligibleCount > entries.length,
    executionAuthorized: false
  };
}

function findRepositories(query, config = {}, opts = {}) {
  if (typeof query !== 'string' || !query.trim() || query.length > 80) {
    return { status: 'BLOCKED', reason: 'invalid_search_query', matches: [] };
  }
  const scan = scanRepositories(config, { ...opts, query: query.trim(), maxRepos: 16, refresh: true });
  const matches = Object.entries(scan.repositories).map(([id, info]) => ({
    id,
    name: path.basename(info.path),
    path: info.path
  }));
  return {
    status: 'OK',
    query: query.trim(),
    matches,
    truncated: scan.truncated,
    cancelled: scan.cancelled,
    visitedDirectories: scan.visited,
    scannedRoots: scan.roots,
    elapsedMs: scan.elapsedMs
  };
}

module.exports = {
  scanRepositories,
  browseDirectories,
  findRepositories,
  readValidCachedRepos,
  writeCachedRepos,
  identifier,
  expandRoot,
  isGitCheckout
};
