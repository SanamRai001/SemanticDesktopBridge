'use strict';
const fs = require('node:fs');
const path = require('node:path');

function detectGitRoot(startDir) {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return current.replaceAll('\\', '/');
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function loadRepoConfig({ env = process.env, candidates: customCandidates } = {}) {
  const candidates = customCandidates || [
    env.MAPLE_REPOS_CONFIG || null,
    env.MAPLE_HOME ? path.join(env.MAPLE_HOME, 'repos.json') : null,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Maple', 'repos.json') : null,
    path.join(__dirname, '..', 'config', 'repos.local.json'),
    path.join(__dirname, 'repos.json')
  ];

  let malformedSource = null;
  let malformedReason = null;

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const stat = fs.lstatSync(candidate);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        malformedSource = candidate;
        malformedReason = 'config_must_be_json_object';
        continue;
      }
      const repositories = (parsed.repositories && typeof parsed.repositories === 'object' && !Array.isArray(parsed.repositories))
        ? parsed.repositories
        : {};
      const discovery = (parsed.discovery && typeof parsed.discovery === 'object' && !Array.isArray(parsed.discovery))
        ? parsed.discovery
        : {};
      return {
        schema: parsed.schema || 'maple.dev.repos/0.4',
        repositories,
        discovery: {
          enabled: discovery.enabled !== false,
          dynamicLocalDrives: discovery.dynamicLocalDrives !== false,
          allowRemovableDrives: discovery.allowRemovableDrives === true,
          preferredRoots: Array.isArray(discovery.preferredRoots) ? discovery.preferredRoots : (Array.isArray(discovery.roots) ? discovery.roots : []),
          roots: Array.isArray(discovery.roots) ? discovery.roots : [],
          exclusions: Array.isArray(discovery.exclusions) ? discovery.exclusions : [],
          maxDepth: Number.isInteger(discovery.maxDepth) ? discovery.maxDepth : 6
        },
        configStatus: 'LOADED',
        configSource: candidate,
        configWarning: null
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      malformedSource = candidate;
      malformedReason = err?.message ? String(err.message).slice(0, 120) : 'invalid_json';
    }
  }

  const defaultPath = (
    env.MAPLE_DEFAULT_REPO ||
    detectGitRoot(path.resolve(__dirname, '../../..')) ||
    process.cwd()
  ).replaceAll('\\', '/');

  const configStatus = malformedSource ? 'MALFORMED_CONFIG_FALLBACK' : 'DEFAULT_DYNAMIC_LOCAL_DRIVES';
  const configWarning = malformedSource
    ? `Malformed repos.json (${malformedReason}); using dynamic local fixed-drive discovery.`
    : 'No repos.json configured; using dynamic local fixed-drive discovery (C:, D:, E:, ...).';

  return {
    schema: 'maple.dev.repos/0.4',
    repositories: {
      maple: { path: defaultPath }
    },
    discovery: {
      enabled: true,
      dynamicLocalDrives: true,
      allowRemovableDrives: false,
      preferredRoots: [],
      roots: [],
      exclusions: [],
      maxDepth: 6
    },
    configStatus,
    configSource: malformedSource || 'default',
    configWarning
  };
}

module.exports = { loadRepoConfig, detectGitRoot };
