'use strict';
// Bounded, deterministic, fail-closed repository test-target discovery.
//
// Used by the Control API to (a) list valid package scripts per package directory,
// (b) list valid node test files, and (c) build execution-time test constraints for
// a grant draft. Discovery never expands permissions: it only reports candidates;
// the grant creation path still validates and pins the chosen target server-side.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  ALLOWED_BOUNDED_NPM_SCRIPTS,
  computeTestRecipeHash
} = require('./authz-catalog.cjs');
const {
  canonicalizeTargetPath,
  isPathWithinRoot
} = require('./grant-store.cjs');

// `archive` holds historical source snapshots and test-run artifacts, never active
// build targets. It is skipped because it sorts before `packages`, so walking it
// exhausts the global depth budget and aborts the entire traversal before the live
// source tree is ever visited. Skipping it is a correctness fix, not a limit increase.
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.aws', 'secrets', 'credentials', 'archive']);
const TEST_FILE_RE = /\.test\.(cjs|mjs|js)$/i;
const MAX_NODE_TESTS = 100;
const MAX_PACKAGE_SCRIPT_PACKAGES = 128;
const MAX_REPOSITORY_TEST_RECIPES = 256;
const REPOSITORY_TEST_SCRIPTS = Object.freeze(['test', 'test:unit', 'test:ci']);
const MAX_DISCOVERY_ENTRIES = 5000;
const MAX_DEPTH = 6;
const MAX_PACKAGE_JSON_BYTES = 256 * 1024;
const MAX_TEST_FILE_BYTES = 2 * 1024 * 1024;

/**
 * Validate a repository-relative subpath (forward slashes only, no traversal).
 * Mirrors the historical Control API rule; moved here for shared use.
 */
function validateSafeRelativeSubpath(rel, { allowDot = false } = {}) {
  if (typeof rel !== 'string') return null;
  const trimmed = rel.trim();
  if (!trimmed) return allowDot ? '.' : null;
  if (allowDot && trimmed === '.') return '.';
  if (trimmed.includes('\0') || trimmed.includes('\\') || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return null;
  }
  const parts = trimmed.split('/');
  if (parts.some(seg => !seg || seg === '.' || seg === '..')) return null;
  return trimmed;
}

function readAllowedPackageScripts(pkgAbsPath) {
  let st;
  try {
    st = fs.lstatSync(pkgAbsPath);
  } catch {
    return [];
  }
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_PACKAGE_JSON_BYTES) return [];
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(pkgAbsPath, 'utf8'));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.scripts || typeof parsed.scripts !== 'object') {
    return [];
  }
  return ALLOWED_BOUNDED_NPM_SCRIPTS.filter(s => typeof parsed.scripts[s] === 'string' && parsed.scripts[s].trim().length > 0);
}

/**
 * Discover test targets inside a canonical repository root.
 * Returns deterministic, lexicographically sorted results. Never throws.
 */
function discoverTestTargets(rawCanonicalPath) {
  let root;
  try {
    root = canonicalizeTargetPath(rawCanonicalPath, 'repository');
  } catch (err) {
    return { ok: false, reason: err?.message || 'invalid_repository_path', packageScripts: [], nodeTests: [] };
  }
  const packageScripts = [];
  const nodeTests = [];
  let packageScriptsTruncated = false;
  let nodeTestsTruncated = false;
  let discoveryEntriesTruncated = false;
  let subtreeDepthTruncated = false;
  let visited = 0;

  function walk(dir, depth) {
    if (discoveryEntriesTruncated) return;
    if (depth > MAX_DEPTH) {
      // Skip only this subtree. A single deep path must not abort the whole walk
      // and silently zero out unrelated live packages and tests; the overall
      // result is still flagged truncated because part of the tree was unvisited.
      subtreeDepthTruncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      discoveryEntriesTruncated = true;
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (discoveryEntriesTruncated) return;
      if (visited++ >= MAX_DISCOVERY_ENTRIES) {
        discoveryEntriesTruncated = true;
        return;
      }
      const name = e.name;
      if (typeof name !== 'string' || !name) continue;
      const abs = path.join(dir, name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(name.toLowerCase())) continue;
        walk(abs, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (name === 'package.json') {
        const avail = readAllowedPackageScripts(abs);
        if (avail.length > 0) {
          const rel = path.relative(root, path.dirname(abs)).split(path.sep).join('/') || '.';
          if (!packageScripts.some(p => p.cwd === rel)) {
            if (packageScripts.length < MAX_PACKAGE_SCRIPT_PACKAGES) {
              packageScripts.push({ cwd: rel, availableScripts: avail });
            } else {
              packageScriptsTruncated = true;
            }
          }
        }
        continue;
      }
      if (TEST_FILE_RE.test(name)) {
        try {
          const st = fs.lstatSync(abs);
          if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_TEST_FILE_BYTES) continue;
        } catch {
          continue;
        }
        if (nodeTests.length < MAX_NODE_TESTS) {
          const rel = path.relative(root, abs).split(path.sep).join('/');
          nodeTests.push({ relPath: rel });
        } else {
          nodeTestsTruncated = true;
        }
      }
    }
  }

  try {
    walk(root, 0);
  } catch {}
  packageScripts.sort((a, b) => a.cwd.localeCompare(b.cwd));
  nodeTests.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return {
    ok: true,
    packageScripts,
    nodeTests,
    truncated: discoveryEntriesTruncated || subtreeDepthTruncated || packageScriptsTruncated || nodeTestsTruncated
  };
}

/**
 * Build grant constraints for tests.run (and return null for other capabilities).
 * Validation here MUST match the grant execution path so preview == reality.
 */
function buildTestConstraints({ capability, canonicalPath, branch, args }) {
  if (capability !== 'tests.run') {
    return { ok: true, constraints: null };
  }
  const testOp = typeof args.testOp === 'string' ? args.testOp.trim() : '';
  if (testOp === 'npm_script') {
    const script = typeof args.script === 'string' ? args.script.trim() : '';
    if (!ALLOWED_BOUNDED_NPM_SCRIPTS.includes(script)) {
      return {
        ok: false,
        reason: 'invalid_npm_script',
        guidance: `Use one of the allowlisted scripts: ${ALLOWED_BOUNDED_NPM_SCRIPTS.join(', ')}.`
      };
    }
    const cwdRel = validateSafeRelativeSubpath(args.cwd === undefined ? '.' : args.cwd, { allowDot: true });
    if (!cwdRel) {
      return { ok: false, reason: 'invalid_test_cwd', guidance: 'Package subdirectory must be a forward-slash relative path inside the repository.' };
    }
    const absCwd = cwdRel === '.' ? canonicalPath : path.resolve(canonicalPath, ...cwdRel.split('/'));
    let safeCwd;
    try {
      safeCwd = canonicalizeTargetPath(absCwd, 'directory');
    } catch {
      return { ok: false, reason: 'test_cwd_outside_repo', guidance: 'Package subdirectory must be a real directory inside the selected repository; symlink/reparse-point paths are not accepted.' };
    }
    if (!isPathWithinRoot(safeCwd, canonicalPath)) {
      return { ok: false, reason: 'test_cwd_outside_repo', guidance: 'Package subdirectory must stay inside the selected repository.' };
    }
    const pkgPath = path.join(safeCwd, 'package.json');
    let safePkgPath;
    try {
      safePkgPath = canonicalizeTargetPath(pkgPath, 'file');
    } catch {
      return {
        ok: false,
        reason: 'npm_script_not_defined_in_package_json',
        guidance: `No safe package.json found at "${cwdRel}". Choose a discovered package directory or use the "test file" target instead.`
      };
    }
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(safePkgPath, 'utf8'));
    } catch {
      return {
        ok: false,
        reason: 'npm_script_not_defined_in_package_json',
        guidance: `No readable package.json found at "${cwdRel}". Choose a discovered package directory or use the "test file" target instead.`
      };
    }
    if (!pkg.scripts || typeof pkg.scripts[script] !== 'string' || !pkg.scripts[script].trim()) {
      return {
        ok: false,
        reason: 'npm_script_not_defined_in_package_json',
        guidance: `"${script}" is not defined in ${cwdRel}/package.json.`
      };
    }
    let recipe;
    try {
      recipe = computeTestRecipeHash({
        executable: process.platform === 'win32' ? 'npm.cmd' : 'npm',
        args: ['run', script],
        cwd: safeCwd,
        repoPath: canonicalPath,
        branch,
        packageJsonPath: safePkgPath,
        testFilePath: null
      });
    } catch (err) {
      return { ok: false, reason: err?.message || 'recipe_hash_failed' };
    }
    return {
      ok: true,
      constraints: {
        recipeHash: recipe.recipeHash,
        allowedTestOps: ['npm_script'],
        allowedNpmScripts: [script],
        cwd: cwdRel
      }
    };
  }
  if (testOp === 'node_test') {
    const testPath = validateSafeRelativeSubpath(args.testPath, { allowDot: false });
    if (!testPath) {
      return {
        ok: false,
        reason: 'invalid_test_path',
        guidance: 'Use a forward-slash relative path inside the repository (for example packages/maple-gateway/test/hub-phase1.test.cjs). No "..", backslashes, or absolute paths.'
      };
    }
    if (!/\.test\.(?:cjs|mjs|js)$/i.test(testPath)) {
      return {
        ok: false,
        reason: 'invalid_test_path',
        guidance: 'Test file must use a supported *.test.cjs, *.test.mjs, or *.test.js filename.'
      };
    }
    const absTest = path.resolve(canonicalPath, ...testPath.split('/'));
    let safeTestPath;
    try {
      safeTestPath = canonicalizeTargetPath(absTest, 'file');
    } catch {
      return { ok: false, reason: 'invalid_test_path', guidance: 'Test file and every parent directory must be real, non-symlink paths inside the selected repository.' };
    }
    if (!isPathWithinRoot(safeTestPath, canonicalPath)) {
      return { ok: false, reason: 'test_path_outside_repo', guidance: 'Test file must stay inside the selected repository.' };
    }
    let recipe;
    try {
      recipe = computeTestRecipeHash({
        executable: process.execPath,
        args: ['--test', testPath],
        cwd: canonicalPath,
        repoPath: canonicalPath,
        branch,
        packageJsonPath: null,
        testFilePath: safeTestPath
      });
    } catch (err) {
      return { ok: false, reason: err?.message || 'recipe_hash_failed' };
    }
    return {
      ok: true,
      constraints: {
        recipeHash: recipe.recipeHash,
        allowedTestOps: ['node_test'],
        testPath
      }
    };
  }
  return { ok: false, reason: 'invalid_test_op', guidance: 'Choose "npm_script" or "node_test".' };
}

function buildRepositoryTestConstraints({ capability, canonicalPath, branch } = {}) {
  if (capability !== 'tests.run') return { ok: true, constraints: null, targets: [], summary: { targetCount: 0 } };
  const discovered = discoverTestTargets(canonicalPath);
  if (!discovered.ok) return { ok: false, reason: discovered.reason || 'test_target_discovery_failed' };
  if (discovered.truncated) {
    return {
      ok: false,
      reason: 'test_target_discovery_truncated',
      guidance: 'Maple found more supported test targets than its safe discovery limit. Narrow the repository structure before granting repository-wide test access.'
    };
  }

  const targets = [];
  let skippedTargets = 0;
  for (const pkg of discovered.packageScripts) {
    for (const script of pkg.availableScripts.filter(name => REPOSITORY_TEST_SCRIPTS.includes(name))) {
      const built = buildTestConstraints({
        capability: 'tests.run',
        canonicalPath,
        branch,
        args: { testOp: 'npm_script', script, cwd: pkg.cwd }
      });
      if (!built.ok) {
        skippedTargets++;
        continue;
      }
      const targetPath = pkg.cwd === '.' ? canonicalPath : path.resolve(canonicalPath, ...pkg.cwd.split('/'));
      targets.push({
        recipeHash: built.constraints.recipeHash,
        testOp: 'npm_script',
        script,
        cwd: pkg.cwd,
        targetPath
      });
    }
  }

  for (const testFile of discovered.nodeTests) {
    const built = buildTestConstraints({
      capability: 'tests.run',
      canonicalPath,
      branch,
      args: { testOp: 'node_test', testPath: testFile.relPath }
    });
    if (!built.ok) {
      skippedTargets++;
      continue;
    }
    targets.push({
      recipeHash: built.constraints.recipeHash,
      testOp: 'node_test',
      testPath: testFile.relPath,
      targetPath: path.resolve(canonicalPath, ...testFile.relPath.split('/'))
    });
  }

  const uniqueTargets = [...new Map(targets.map(target => [target.recipeHash, target])).values()]
    .sort((a, b) => a.recipeHash < b.recipeHash ? -1 : a.recipeHash > b.recipeHash ? 1 : 0);
  if (uniqueTargets.length > MAX_REPOSITORY_TEST_RECIPES) {
    return {
      ok: false,
      reason: 'repository_test_target_limit_exceeded',
      guidance: `Maple can safely pin at most ${MAX_REPOSITORY_TEST_RECIPES} repository test targets in one grant. Reduce the number of discovered targets before granting.`
    };
  }

  const recipeHashes = uniqueTargets.map(target => target.recipeHash);
  const constraints = recipeHashes.length === 0 ? null : {
    recipeManifestVersion: 1,
    recipeHashes,
    recipeManifestHash: crypto.createHash('sha256').update(recipeHashes.join('|'), 'utf8').digest('hex'),
    allowedTestOps: [...new Set(uniqueTargets.map(target => target.testOp))].sort(),
    allowedNpmScripts: [...new Set(uniqueTargets.filter(target => target.testOp === 'npm_script').map(target => target.script))].sort(),
    recipeCount: recipeHashes.length
  };

  return {
    ok: true,
    constraints,
    targets: uniqueTargets,
    summary: {
      targetCount: uniqueTargets.length,
      packageScriptCount: uniqueTargets.filter(target => target.testOp === 'npm_script').length,
      nodeTestCount: uniqueTargets.filter(target => target.testOp === 'node_test').length,
      skippedTargets
    }
  };
}

module.exports = {
  validateSafeRelativeSubpath,
  discoverTestTargets,
  buildTestConstraints,
  buildRepositoryTestConstraints,
  MAX_NODE_TESTS,
  MAX_REPOSITORY_TEST_RECIPES,
  REPOSITORY_TEST_SCRIPTS
};
