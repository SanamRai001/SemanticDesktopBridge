#!/usr/bin/env node
'use strict';
// Reproducible, zero-patch-chain release builder directly from Git source.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pkgRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pkgRoot, '..', '..');
const srcRoot = path.join(pkgRoot, 'src');
const rootScriptsDir = path.join(repoRoot, 'scripts');
const controlCenterDistDir = path.join(repoRoot, 'packages', 'maple-control-center', 'dist');
const browserModulesDir = path.join(repoRoot, 'tools', 'browser', 'node_modules');
const OBSERVER_SCRIPTS = Object.freeze(['observe-ui.ps1', 'inspect-ui.ps1']);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function collectFiles(dir, rel = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (entry.isSymbolicLink()) throw new Error(`symlink_disallowed:${rel}${entry.name}`);
    const full = path.join(dir, entry.name);
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, nextRel));
    } else if (entry.isFile()) {
      results.push({ rel: nextRel, full });
    }
  }
  return results;
}

function stageRelease({ outDir, verifyStartup = true, includeUiDist = true }) {
  if (!outDir || !path.isAbsolute(outDir)) {
    throw new Error('absolute_out_dir_required');
  }
  if (fs.existsSync(outDir)) {
    throw new Error(`target_exists:${outDir}`);
  }

  const files = collectFiles(srcRoot);
  const parentDir = path.dirname(outDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(parentDir, '.maple-gateway-stage-'));

  try {
    const manifestFiles = {};
    for (const { rel, full } of files) {
      const dest = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const data = fs.readFileSync(full);
      fs.writeFileSync(dest, data, { flag: 'wx' });
      manifestFiles[rel] = sha256(data);
    }

    const stagedObserverScripts = [];
    for (const scriptName of OBSERVER_SCRIPTS) {
      const srcScript = path.join(rootScriptsDir, scriptName);
      if (fs.existsSync(srcScript) && !fs.lstatSync(srcScript).isSymbolicLink()) {
        const rel = `scripts/${scriptName}`;
        const dest = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const data = fs.readFileSync(srcScript);
        fs.writeFileSync(dest, data, { flag: 'wx' });
        manifestFiles[rel] = sha256(data);
        stagedObserverScripts.push(rel);
      }
    }

    let controlCenterStaged = false;
    if (includeUiDist && fs.existsSync(path.join(controlCenterDistDir, 'index.html'))) {
      const uiFiles = collectFiles(controlCenterDistDir);
      for (const { rel, full } of uiFiles) {
        const stagedRel = `control-center-dist/${rel}`;
        const dest = path.join(tmpDir, stagedRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const data = fs.readFileSync(full);
        fs.writeFileSync(dest, data, { flag: 'wx' });
        manifestFiles[stagedRel] = sha256(data);
      }
      controlCenterStaged = true;
    }

    let toolCount = null;
    let hubSyntaxVerified = false;
    if (verifyStartup) {
      const hubCheck = spawnSync(process.execPath, ['--check', path.join(tmpDir, 'hub-server.cjs')], {
        cwd: tmpDir,
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
        shell: false
      });
      if (hubCheck.status !== 0 || hubCheck.error) {
        throw new Error(`staged_hub_syntax_failed:${(hubCheck.stderr || '').slice(0, 300)}`);
      }
      hubSyntaxVerified = true;

      const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-stage-verify-'));
      try {
        const env = {
          ...process.env,
          LOCALAPPDATA: appData,
          MAPLE_LONG_TASKS: '1',
          MAPLE_DURABLE_JOBS: '1',
          MAPLE_OWNER_TRANSPORT_GRANT: '0',
          MAPLE_FEEDBACK_ENABLED: '1',
          MAPLE_FEEDBACK_READ_ENABLED: '1'
        };
        const res = spawnSync(process.execPath, [path.join(tmpDir, 'server.cjs')], {
          cwd: tmpDir,
          env,
          input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
          encoding: 'utf8',
          timeout: 15000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true,
          shell: false
        });
        if (res.status !== 0 || res.error) {
          throw new Error(`staged_gateway_failed:exit=${res.status}:stderr=${(res.stderr || '').slice(0, 300)}`);
        }
        const parsed = JSON.parse(res.stdout.trim());
        toolCount = parsed?.result?.tools?.length ?? 0;
        if (toolCount !== 50) {
          throw new Error(`unexpected_tool_count:${toolCount}`);
        }
      } finally {
        fs.rmSync(appData, { recursive: true, force: true });
      }
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    const manifest = {
      schema: 'maple.gateway-release/2',
      version: pkg.version,
      builtAtUtc: new Date().toISOString(),
      hubAware: true,
      hubSyntaxVerified,
      observerScripts: stagedObserverScripts,
      controlCenterStaged,
      browserModulesAvailable: fs.existsSync(path.join(browserModulesDir, 'playwright')),
      fileCount: Object.keys(manifestFiles).length,
      toolCount,
      files: manifestFiles
    };
    const manifestRaw = JSON.stringify(manifest, null, 2) + '\n';
    fs.writeFileSync(path.join(tmpDir, 'release-manifest.json'), manifestRaw, { flag: 'wx' });
    fs.renameSync(tmpDir, outDir);

    return {
      status: 'STAGED',
      outDir,
      fileCount: manifest.fileCount,
      toolCount,
      hubAware: true,
      observerScripts: stagedObserverScripts,
      controlCenterStaged,
      manifestSha256: sha256(Buffer.from(manifestRaw, 'utf8'))
    };
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

if (require.main === module) {
  const outIdx = process.argv.indexOf('--out');
  const outArg = outIdx >= 0 ? process.argv[outIdx + 1] : null;
  if (!outArg) {
    console.error('Usage: node stage-release.cjs --out <absolute-target-dir>');
    process.exit(2);
  }
  try {
    const result = stageRelease({ outDir: path.resolve(outArg) });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ status: 'BLOCKED', reason: err.message }));
    process.exit(1);
  }
}

module.exports = { stageRelease };
