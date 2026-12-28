'use strict';
// Enum-only Windows media playback key adapter.
// Dispatches fixed Win32 virtual media keys via a static PowerShell P/Invoke snippet.
// Zero user string interpolation; shell: false; bounded timeout.

const { spawn } = require('node:child_process');

const MEDIA_ACTIONS = Object.freeze({
  play_pause: 0xB3,
  next: 0xB0,
  previous: 0xB1,
  stop: 0xB2,
  mute: 0xAD,
  volume_down: 0xAE,
  volume_up: 0xAF
});

const REPEATABLE_ACTIONS = new Set(['volume_up', 'volume_down']);
const MIN_STEPS = 1;
const MAX_STEPS = 5;
const TIMEOUT_MS = 5000;

function sendWindowsMediaKey({ action, steps = 1 } = {}) {
  const cleanAction = typeof action === 'string' ? action.trim() : '';
  if (!Object.hasOwn(MEDIA_ACTIONS, cleanAction)) {
    throw new Error('invalid_media_action');
  }
  const vkCode = MEDIA_ACTIONS[cleanAction];
  const rawSteps = Number(steps);
  const clampedSteps = Number.isFinite(rawSteps)
    ? Math.max(MIN_STEPS, Math.min(MAX_STEPS, Math.floor(rawSteps)))
    : 1;
  const effectiveSteps = REPEATABLE_ACTIONS.has(cleanAction) ? clampedSteps : 1;

  if (process.platform !== 'win32') {
    return Promise.resolve({
      ok: false,
      status: 'UNAVAILABLE',
      reason: 'windows_only',
      action: cleanAction
    });
  }

  // Only validated numeric literals enter this static script (zero string interpolation).
  const script = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class MapleMediaKey { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }' -ErrorAction Stop;",
    `for ($i = 0; $i -lt ${effectiveSteps}; $i++) { [MapleMediaKey]::keybd_event(${vkCode}, 0, 0, [UIntPtr]::Zero); [MapleMediaKey]::keybd_event(${vkCode}, 0, 2, [UIntPtr]::Zero); }`
  ].join(' ');

  return new Promise(resolve => {
    let settled = false;
    let stderr = '';
    const finish = payload => {
      if (settled) return;
      settled = true;
      resolve(payload);
    };

    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe']
      });
    } catch (err) {
      finish({ ok: false, status: 'FAILED', reason: err?.message || 'media_key_spawn_failed', action: cleanAction });
      return;
    }

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, status: 'FAILED', reason: 'media_key_timeout', action: cleanAction });
    }, TIMEOUT_MS);
    timer.unref?.();

    child.stderr?.on('data', chunk => {
      if (stderr.length < 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      clearTimeout(timer);
      finish({ ok: false, status: 'FAILED', reason: err?.message || 'media_key_error', action: cleanAction });
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) {
        finish({ ok: true, status: 'COMPLETED', action: cleanAction, vkCode, steps: effectiveSteps });
      } else {
        finish({
          ok: false,
          status: 'FAILED',
          reason: stderr.trim().slice(0, 200) || `media_key_exit_${code ?? 'unknown'}`,
          action: cleanAction
        });
      }
    });
  });
}

module.exports = {
  MEDIA_ACTIONS,
  sendWindowsMediaKey
};
