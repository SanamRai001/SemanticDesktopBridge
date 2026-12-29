#!/usr/bin/env node
'use strict';
// Standalone read-only local preflight for Maple (works BEFORE Maple starts).
// Zero external dependencies. Never prints tokens, keys, or secret file contents.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');
const LOOPBACK_PORTS = [
  { port: 5173, label: 'Control Center UI' },
  { port: 47821, label: 'Maple Hub MCP' },
  { port: 47823, label: 'Control API' },
  { port: 18000, label: 'NOCA Desktop' },
  { port: 8001, label: 'NOCA Browser' },
];

function runCmd(cmd, args, timeoutMs = 8000) {
  try {
    const res = spawnSync(cmd, args, {
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
    });
    if (res.error) return { ok: false, stdout: '', stderr: res.error.message };
    return {
      ok: res.status === 0,
      status: res.status,
      stdout: String(res.stdout || '').trim(),
      stderr: String(res.stderr || '').trim(),
    };
  } catch (err) {
    return { ok: false, stdout: '', stderr: err?.message || String(err) };
  }
}

function parseVersion(text) {
  const m = String(text || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), raw: m[0] };
}

function checkPortFree(port, host = '127.0.0.1', timeoutMs = 600) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (inUse) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(inUse);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

function findVenvPython(pkgDir) {
  const win = path.join(pkgDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(win)) return win;
  const nix = path.join(pkgDir, '.venv', 'bin', 'python');
  if (fs.existsSync(nix)) return nix;
  return null;
}

function findOpenSsl() {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
      'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        const v = runCmd(c, ['version']);
        return { found: true, path: c, version: v.stdout || 'unknown' };
      }
    }
  }
  const v = runCmd('openssl', ['version']);
  return v.ok ? { found: true, path: 'openssl', version: v.stdout } : { found: false };
}

async function runLocalDoctor({ repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const checks = [];

  // 1. Node.js >= 22
  const nodeVer = parseVersion(process.versions.node);
  checks.push({
    id: 'node',
    status: nodeVer && nodeVer.major >= 22 ? 'pass' : 'fail',
    detail: `Node.js v${process.versions.node} (requires >= 22)`,
  });

  // 2. Python >= 3.12
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const pyRes = runCmd(pyCmd, ['--version']);
  const pyVer = parseVersion(pyRes.stdout || pyRes.stderr);
  checks.push({
    id: 'python',
    status: pyVer && (pyVer.major > 3 || (pyVer.major === 3 && pyVer.minor >= 12)) ? 'pass' : 'warn',
    detail: pyVer ? `Python ${pyVer.raw} (recommended >= 3.12 for NOCA)` : 'Python 3 not found on PATH',
  });

  // 3. uv (optional, speeds up setup-noca)
  const uvRes = runCmd('uv', ['--version']);
  checks.push({
    id: 'uv',
    status: uvRes.ok ? 'pass' : 'warn',
    detail: uvRes.ok ? uvRes.stdout.split('\n')[0] : 'uv not found (setup:noca will fall back to python -m venv + pip)',
  });

  // 4. NOCA Desktop venv
  const nocaDesktopDir = path.join(repoRoot, 'packages', 'maple-noca-desktop');
  const desktopPy = findVenvPython(nocaDesktopDir);
  if (!desktopPy) {
    checks.push({
      id: 'noca_desktop_venv',
      status: 'warn',
      detail: 'packages/maple-noca-desktop/.venv missing (run npm run setup:noca)',
    });
  } else {
    const imp = runCmd(desktopPy, ['-c', 'import fastapi, comtypes, PIL; print("ok")'], 10000);
    checks.push({
      id: 'noca_desktop_venv',
      status: imp.ok ? 'pass' : 'fail',
      detail: imp.ok
        ? 'ready (fastapi, comtypes, Pillow)'
        : `venv present but import check failed: ${(imp.stderr || imp.stdout).split('\n').pop() || 'unknown'}`,
    });
  }

  // 5. NOCA Browser venv
  const nocaBrowserDir = path.join(repoRoot, 'packages', 'maple-noca-browser');
  const browserPy = findVenvPython(nocaBrowserDir);
  if (!browserPy) {
    checks.push({
      id: 'noca_browser_venv',
      status: 'warn',
      detail: 'packages/maple-noca-browser/.venv missing (run npm run setup:noca)',
    });
  } else {
    const imp = runCmd(browserPy, ['-c', 'import fastapi, playwright; print("ok")'], 10000);
    checks.push({
      id: 'noca_browser_venv',
      status: imp.ok ? 'pass' : 'fail',
      detail: imp.ok
        ? 'ready (fastapi, playwright)'
        : `venv present but import check failed: ${(imp.stderr || imp.stdout).split('\n').pop() || 'unknown'}`,
    });
  }

  // 6. OpenSSL (loopback TLS cert generation for NOCA)
  const ssl = findOpenSsl();
  checks.push({
    id: 'openssl',
    status: ssl.found ? 'pass' : 'warn',
    detail: ssl.found ? ssl.version : 'openssl not found (needed to generate local loopback TLS certs)',
  });

  // 7. Optional ripgrep (rg)
  const rgRes = runCmd('rg', ['--version']);
  checks.push({
    id: 'ripgrep',
    status: rgRes.ok ? 'pass' : 'warn',
    detail: rgRes.ok ? rgRes.stdout.split('\n')[0] : 'rg not found (maple_code_search will use pure-Node fallback)',
  });

  // 8. Optional cloudflared
  const cfRes = runCmd('cloudflared', ['--version']);
  checks.push({
    id: 'cloudflared',
    status: cfRes.ok ? 'pass' : 'warn',
    detail: cfRes.ok ? cfRes.stdout.split('\n')[0] : 'cloudflared not found (optional, for remote ChatGPT tunnel)',
  });

  // 9. Loopback port status (informational — free vs already running)
  for (const entry of LOOPBACK_PORTS) {
    const inUse = await checkPortFree(entry.port);
    checks.push({
      id: `port_${entry.port}`,
      status: 'pass',
      detail: `${entry.label} (127.0.0.1:${entry.port}): ${inUse ? 'in_use' : 'free'}`,
    });
  }

  const ok = checks.every((c) => c.status !== 'fail');
  return { ok, repoRoot, checks };
}

function formatReport(report) {
  const icon = (s) => (s === 'pass' ? '[OK]  ' : s === 'warn' ? '[WARN]' : '[FAIL]');
  const lines = ['Maple Local Preflight (doctor:local)', ''];
  for (const c of report.checks) {
    lines.push(`  ${icon(c.status)} ${c.id.padEnd(20)} ${c.detail}`);
  }
  lines.push('');
  lines.push(report.ok ? 'Result: READY (no failing checks)' : 'Result: ISSUES FOUND (see [FAIL] items above)');
  return lines.join('\n');
}

async function main() {
  const jsonMode = process.argv.includes('--json');
  const report = await runLocalDoctor();
  if (jsonMode) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatReport(report) + '\n');
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (require.main === module) {
  void main();
}

module.exports = { runLocalDoctor, formatReport };
