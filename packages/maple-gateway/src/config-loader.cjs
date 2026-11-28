'use strict';
const fs = require('node:fs');
const os = require('node:os');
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

function readJsonIfExists(filePath) {
  if (!filePath) return null;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function loadRepoConfig() {
  const candidates = [
    process.env.MAPLE_REPOS_CONFIG || null,
    process.env.MAPLE_HOME ? path.join(process.env.MAPLE_HOME, 'repos.json') : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Maple', 'repos.json') : null,
    path.join(__dirname, '..', 'config', 'repos.local.json'),
    path.join(__dirname, 'repos.json')
  ];

  for (const candidate of candidates) {
    const parsed = readJsonIfExists(candidate);
    if (parsed && typeof parsed === 'object' && parsed.repositories) {
      return parsed;
    }
  }

  const defaultPath = (
    process.env.MAPLE_DEFAULT_REPO ||
    detectGitRoot(path.resolve(__dirname, '../../..')) ||
    process.cwd()
  ).replaceAll('\\', '/');

  return {
    schema: 'maple.dev.repos/0.3',
    repositories: {
      maple: { path: defaultPath }
    },
    discovery: {
      enabled: true,
      roots: [
        '%USERPROFILE%/source/repos',
        '%USERPROFILE%/Projects',
        '%USERPROFILE%/Documents/Projects'
      ],
      maxDepth: 5
    }
  };
}

module.exports = { loadRepoConfig, detectGitRoot };
