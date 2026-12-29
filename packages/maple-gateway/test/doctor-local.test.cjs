'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runLocalDoctor, formatReport } = require('../scripts/doctor-local.cjs');

const GATEWAY_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(GATEWAY_ROOT, '..', '..');

function hasVenvPython(pkgDir) {
  return (
    fs.existsSync(path.join(pkgDir, '.venv', 'Scripts', 'python.exe')) ||
    fs.existsSync(path.join(pkgDir, '.venv', 'bin', 'python'))
  );
}

test('runLocalDoctor returns structured checks, passes Node>=22, detects NOCA venvs when present or warns when absent, and leaks no secrets', async () => {
  const report = await runLocalDoctor();
  assert.equal(typeof report.ok, 'boolean');
  assert.equal(Array.isArray(report.checks), true);
  assert.equal(report.ok, true);

  const byId = new Map(report.checks.map((c) => [c.id, c]));
  assert.equal(byId.get('node')?.status, 'pass');

  const expectedDesktop = hasVenvPython(path.join(REPO_ROOT, 'packages', 'maple-noca-desktop')) ? 'pass' : 'warn';
  const expectedBrowser = hasVenvPython(path.join(REPO_ROOT, 'packages', 'maple-noca-browser')) ? 'pass' : 'warn';
  assert.equal(byId.get('noca_desktop_venv')?.status, expectedDesktop);
  assert.equal(byId.get('noca_browser_venv')?.status, expectedBrowser);

  const text = formatReport(report);
  assert.match(text, /Maple Local Preflight/);
  assert.doesNotMatch(text, /token|bootstrap|bearer|api[_-]?key|secret/i);
});

test('runLocalDoctor warns on missing NOCA venvs in isolated repoRoot without failing or leaking secrets', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-doctor-local-'));
  try {
    const report = await runLocalDoctor({ repoRoot: tempDir });
    assert.equal(report.ok, true);
    assert.equal(report.repoRoot, tempDir);

    const byId = new Map(report.checks.map((c) => [c.id, c]));
    assert.equal(byId.get('noca_desktop_venv')?.status, 'warn');
    assert.equal(byId.get('noca_browser_venv')?.status, 'warn');

    const text = formatReport(report);
    assert.match(text, /Maple Local Preflight/);
    assert.doesNotMatch(text, /token|bootstrap|bearer|api[_-]?key|secret/i);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('setup-noca.cjs --dry-run exits 0 and prints planned steps without mutating', () => {
  const script = path.join(GATEWAY_ROOT, 'scripts', 'setup-noca.cjs');
  const res = spawnSync(process.execPath, [script, '--dry-run'], {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 15000,
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /dry-run=true/);
  assert.match(res.stdout, /maple-noca-desktop/);
  assert.match(res.stdout, /maple-noca-browser/);
});
