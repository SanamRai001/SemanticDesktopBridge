'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { stageRelease } = require('../scripts/stage-release.cjs');
const switchScript = path.resolve(__dirname, '..', 'scripts', 'switch-gateway.ps1');

test('switch-gateway.ps1 passes PowerShell parser with zero syntax errors', () => {
  const res = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `$err=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${switchScript.replace(/'/g, "''")}', [ref]$null, [ref]$err); if($err.Count -gt 0){ $err | ForEach-Object { Write-Error $_.Message }; exit 1 }`
  ], { encoding: 'utf8', windowsHide: true, shell: false });
  assert.equal(res.status, 0, `PowerShell syntax error: ${res.stderr}`);
});

test('switch-gateway.ps1 -Action Preview verifies staged manifest and returns READY_FOR_OWNER_HANDOVER', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-switch-preview-'));
  const relName = 'maple-gateway-v0.2.0';
  try {
    stageRelease({ outDir: path.join(tmpRoot, relName), verifyStartup: true });
    const res = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-File', switchScript,
      '-Action', 'Preview',
      '-ReleaseName', relName,
      '-ReleaseRoot', tmpRoot,
      '-EnableFeedback',
      '-EnableFeedbackRead'
    ], { encoding: 'utf8', windowsHide: true, shell: false, timeout: 20000 });

    assert.equal(res.status, 0, `Preview failed: ${res.stderr} ${res.stdout}`);
    const payload = JSON.parse(res.stdout.trim());
    assert.equal(payload.status, 'READY_FOR_OWNER_HANDOVER');
    assert.equal(payload.targetRelease, relName);
    assert.equal(payload.toolCount, 50);
    assert.equal(payload.manifestSchema, 'maple.gateway-release/1');
    assert.equal(payload.feedbackEnabled, true);
    assert.equal(payload.feedbackReadEnabled, true);
    assert.equal(payload.liveTunnelTouched, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
