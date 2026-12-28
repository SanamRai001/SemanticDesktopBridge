'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { probeMedia, runFfmpegOperation } = require('../src/adapters/ffmpeg-adapter.cjs');

test('FFmpeg adapter probes, trims, extracts audio, thumbnails, and protects overwrites', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ffmpeg-test-'));
  const src = path.join(dir, 'sample.mp4');
  const trimmed = path.join(dir, 'trimmed.mp4');
  const thumb = path.join(dir, 'thumb.jpg');
  const audio = path.join(dir, 'audio.wav');
  try {
    const gen = spawnSync('ffmpeg', [
      '-y', '-hide_banner',
      '-f', 'lavfi', '-i', 'testsrc=duration=1.2:size=320x240:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
      src
    ], { shell: false, windowsHide: true });
    assert.equal(gen.status, 0, 'failed to synthesize test clip with ffmpeg');

    const info = await probeMedia(src);
    assert.equal(info.ok, true);
    assert.equal(info.width, 320);
    assert.equal(info.height, 240);
    assert.ok(info.durationSec >= 1.0 && info.durationSec <= 2.0);

    const tRes = await runFfmpegOperation({ operation: 'trim', input: src, output: trimmed, startSec: 0, endSec: 0.6 });
    assert.equal(tRes.ok, true);
    assert.ok(tRes.outputBytes > 0);

    // Overwrite protection rejects colliding output by default
    await assert.rejects(
      () => runFfmpegOperation({ operation: 'trim', input: src, output: trimmed, startSec: 0, endSec: 0.6 }),
      /output_file_exists/
    );

    const thRes = await runFfmpegOperation({ operation: 'thumbnail', input: src, output: thumb, atSec: 0.2 });
    assert.equal(thRes.ok, true);
    assert.ok(thRes.outputBytes > 0);

    const aRes = await runFfmpegOperation({ operation: 'extract_audio', input: src, output: audio, audioCodec: 'wav' });
    assert.equal(aRes.ok, true);
    assert.ok(aRes.outputBytes > 0);

    await assert.rejects(
      () => runFfmpegOperation({ operation: 'arbitrary_exec', input: src, output: path.join(dir, 'x.mp4') }),
      /unsupported_ffmpeg_operation/
    );

    // Phase 1 security tests: allowedRoots confinement, newline injection, corrupt file probe
    await assert.rejects(
      () => probeMedia(src, { allowedRoots: [path.join(dir, 'other-root')] }),
      /media_path_outside_allowed_roots/
    );
    await assert.rejects(
      () => runFfmpegOperation({ operation: 'concat', inputs: [src, src + '\nfile \'http://evil\''], output: path.join(dir, 'c.mp4') }),
      /invalid_input_path/
    );
    const corrupt = path.join(dir, 'corrupt.mp4');
    fs.writeFileSync(corrupt, 'not a real media file at all');
    await assert.rejects(() => probeMedia(corrupt), /media_probe_failed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
