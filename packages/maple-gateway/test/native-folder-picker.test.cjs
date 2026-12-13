'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const { createNativeFolderPicker } = require('../src/native-folder-picker.cjs');

function fakeSpawn(output, exitCode = 0) {
  return (_command, args, options) => {
    assert.ok(args.includes('-STA'));
    assert.ok(!args.includes('-NonInteractive'));
    assert.ok(!args.includes('-WindowStyle'));
    assert.equal(options.windowsHide, false);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.end(output);
      child.emit('close', exitCode);
    });
    return child;
  };
}

test('native folder picker rejects unsupported platforms without spawning', async () => {
  let spawned = false;
  const pick = createNativeFolderPicker({
    platform: 'linux',
    spawnProcess: () => { spawned = true; }
  });
  await assert.rejects(pick(), error => error.code === 'PLATFORM_UNSUPPORTED');
  assert.equal(spawned, false);
});

test('native folder picker returns a selected absolute folder', async () => {
  const pick = createNativeFolderPicker({
    platform: 'win32',
    spawnProcess: fakeSpawn(JSON.stringify({ status: 'SELECTED', path: 'E:\\\\Projects\\\\Demo' }))
  });
  const result = await pick();
  assert.deepEqual(result, { status: 'SELECTED', path: 'E:\\\\Projects\\\\Demo' });
});

test('native folder picker treats dialog cancellation as a non-error', async () => {
  const pick = createNativeFolderPicker({
    platform: 'win32',
    spawnProcess: fakeSpawn(JSON.stringify({ status: 'CANCELLED' }))
  });
  assert.deepEqual(await pick(), { status: 'CANCELLED' });
});

test('PowerShell picker uses the Windows folder dialog and never creates folders', () => {
  const script = fs.readFileSync(path.resolve(__dirname, '../scripts/select-repository-folder.ps1'), 'utf8');
  assert.match(script, /FolderBrowserDialog/);
  assert.match(script, /ShowNewFolderButton = \$false/);
  assert.match(script, /SpecialFolder\]::MyComputer/);
  assert.match(script, /MapleFolderDialogFocus/);
  assert.match(script, /MapleFolderDialogOwner/);
  assert.match(script, /CaptureForegroundWindow/);
  assert.match(script, /ShowDialog\(\$owner\)/);
  assert.match(script, /AttachThreadInput/);
  assert.match(script, /SetForegroundWindow/);
  assert.match(script, /FlashWindow/);
});
