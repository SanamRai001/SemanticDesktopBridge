'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_CHARS = 16_384;

function createNativeFolderPicker({
  platform = process.platform,
  spawnProcess = spawn,
  scriptPath = path.resolve(__dirname, '..', 'scripts', 'select-repository-folder.ps1'),
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  return function pickNativeFolder() {
    if (platform !== 'win32') {
      return Promise.reject(Object.assign(new Error('native_folder_picker_windows_only'), { code: 'PLATFORM_UNSUPPORTED' }));
    }

    return new Promise((resolve, reject) => {
      // This process must run in the logged-in user's interactive desktop session.
      // NonInteractive/hidden process creation suppresses or obscures native UI dialogs.
      const child = spawnProcess('powershell.exe', [
        '-NoLogo',
        '-NoProfile',
        '-STA',
        '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath
      ], {
        windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(reject, Object.assign(new Error('native_folder_picker_timeout'), { code: 'PICKER_TIMEOUT' }));
      }, timeoutMs);

      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', chunk => {
        stdout = (stdout + chunk).slice(-MAX_OUTPUT_CHARS);
      });
      child.stderr?.on('data', chunk => {
        stderr = (stderr + chunk).slice(-MAX_OUTPUT_CHARS);
      });
      child.once('error', err => finish(reject, Object.assign(new Error('native_folder_picker_launch_failed'), { code: 'PICKER_LAUNCH_FAILED', cause: err })));
      child.once('close', code => {
        if (settled) return;
        if (code !== 0) {
          finish(reject, Object.assign(new Error('native_folder_picker_failed'), { code: 'PICKER_FAILED', detail: stderr.slice(-1000) }));
          return;
        }
        try {
          const result = JSON.parse(stdout.trim());
          if (result?.status === 'CANCELLED') return finish(resolve, { status: 'CANCELLED' });
          if (result?.status !== 'SELECTED' || typeof result.path !== 'string' || !path.isAbsolute(result.path)) {
            return finish(reject, Object.assign(new Error('native_folder_picker_invalid_response'), { code: 'PICKER_INVALID_RESPONSE' }));
          }
          finish(resolve, { status: 'SELECTED', path: result.path });
        } catch {
          finish(reject, Object.assign(new Error('native_folder_picker_invalid_response'), { code: 'PICKER_INVALID_RESPONSE' }));
        }
      });
    });
  };
}

module.exports = { createNativeFolderPicker, DEFAULT_TIMEOUT_MS };
