'use strict';
// Standalone guarded Windows application launcher (zero Freefall coupling).
// Resolves executables via HKLM/HKCU App Paths or Get-Command using a static
// PowerShell script reading $env:MAPLE_LAUNCH_APP (zero string interpolation).

const { spawn } = require('node:child_process');
const { normalizeAppStem, isBlockedInteractiveApp } = require('../rank3-control-grant.cjs');

const APP_NAME_RE = /^[a-zA-Z0-9_.\- ]{1,64}$/;

function openWindowsApp({ app } = {}) {
  const cleanApp = typeof app === 'string' ? app.trim() : '';
  if (!cleanApp || !APP_NAME_RE.test(cleanApp)) {
    throw new Error('invalid_app_name');
  }
  const stem = normalizeAppStem(cleanApp);
  if (!stem) throw new Error('invalid_app_name');
  if (isBlockedInteractiveApp(stem)) {
    throw new Error('blocked_interactive_app');
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, status: 'UNAVAILABLE', reason: 'windows_only', app: stem });
  }
  const script = [
    "$ErrorActionPreference = 'Stop';",
    '$name = [string]$env:MAPLE_LAUNCH_APP;',
    'if ([string]::IsNullOrWhiteSpace($name)) { throw "invalid_app_name"; }',
    '$target = $null;',
    'foreach ($hive in @("HKLM", "HKCU")) {',
    '  $regPath = "${hive}:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}.exe";',
    '  if (Test-Path -LiteralPath $regPath) {',
    '    $val = (Get-ItemProperty -LiteralPath $regPath)."(default)";',
    '    if (-not [string]::IsNullOrWhiteSpace($val)) { $target = [string]$val; break; }',
    '  }',
    '}',
    'if (-not $target) {',
    '  $cmd = Get-Command -Name "${name}.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1;',
    '  if (-not $cmd) { $cmd = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; }',
    '  if ($cmd -and $cmd.Source) { $target = [string]$cmd.Source; }',
    '}',
    'if (-not $target) { throw "app_not_found"; }',
    'Start-Process -FilePath $target | Out-Null;'
  ].join(' ');
  return new Promise(resolve => {
    let settled = false;
    let stderr = '';
    const finish = payload => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };
    let proc;
    try {
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        shell: false,
        windowsHide: true,
        env: { ...process.env, MAPLE_LAUNCH_APP: stem },
        stdio: ['ignore', 'ignore', 'pipe']
      });
    } catch (err) {
      finish({ ok: false, status: 'FAILED', app: stem, reason: err?.message || 'app_launch_spawn_failed' });
      return;
    }
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish({ ok: false, status: 'FAILED', app: stem, reason: 'app_launch_timeout' });
    }, 8000);
    timer.unref?.();
    proc.stderr?.on('data', chunk => {
      if (stderr.length < 1024) stderr += chunk.toString('utf8');
    });
    proc.on('error', err => {
      clearTimeout(timer);
      finish({ ok: false, status: 'FAILED', app: stem, reason: err?.message || 'app_launch_error' });
    });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) {
        finish({ ok: true, status: 'COMPLETED', app: stem, launched: true });
      } else {
        const msg = stderr.includes('app_not_found') ? 'app_not_found' : (stderr.trim().slice(0, 200) || `app_launch_exit_${code ?? 'unknown'}`);
        finish({ ok: false, status: 'FAILED', app: stem, reason: msg });
      }
    });
  });
}

module.exports = { openWindowsApp };
