'use strict';
// Safe, bounded FFmpeg media adapter for Maple (zero third-party dependencies).
// Uses installed `ffmpeg` / `ffprobe` strictly with shell: false and explicit argv arrays.
//
// Security invariants:
// - Typed operations only: probe, trim, concat, extract_audio, thumbnail, transcode.
// - Never runs arbitrary shell strings or raw user-supplied FFmpeg flags.
// - Rejects symlinks and refuses overwriting existing outputs unless overwrite === true.
// - Bounded timeout (default 120s, max 300s).

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const ALLOWED_AUDIO_CODECS = new Set(['mp3', 'aac', 'wav']);
const ALLOWED_PRESETS = new Set(['ultrafast', 'fast', 'medium']);

function findFfmpegBin() {
  if (typeof process.env.MAPLE_FFMPEG_BIN === 'string' && process.env.MAPLE_FFMPEG_BIN.trim()) {
    return process.env.MAPLE_FFMPEG_BIN.trim();
  }
  return 'ffmpeg';
}

function findFfprobeBin() {
  if (typeof process.env.MAPLE_FFPROBE_BIN === 'string' && process.env.MAPLE_FFPROBE_BIN.trim()) {
    return process.env.MAPLE_FFPROBE_BIN.trim();
  }
  return 'ffprobe';
}

function assertNoSymlinkIfExists(filePath) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`symlink_path_rejected:${path.basename(filePath)}`);
  }
  return st;
}

function validateInputFile(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('invalid_input_path');
  }
  const resolved = path.resolve(rawPath.trim());
  const st = assertNoSymlinkIfExists(resolved);
  if (!st || !st.isFile()) {
    throw new Error(`input_file_not_found:${path.basename(resolved)}`);
  }
  return resolved;
}

function validateOutputFile(rawPath, { overwrite = false } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('invalid_output_path');
  }
  const resolved = path.resolve(rawPath.trim());
  const st = assertNoSymlinkIfExists(resolved);
  if (st && st.isFile() && overwrite !== true) {
    throw new Error(`output_file_exists:${path.basename(resolved)}`);
  }
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });
  return resolved;
}

function clampTimeout(ms) {
  if (!Number.isFinite(ms)) return DEFAULT_TIMEOUT_MS;
  return Math.max(5_000, Math.min(MAX_TIMEOUT_MS, Math.floor(ms)));
}

function runBin(bin, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const limit = clampTimeout(timeoutMs);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, limit);
    child.stdout.on('data', chunk => {
      if (stdout.length < 256 * 1024) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      if (stderr.length < 256 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      clearTimeout(timer);
      reject(new Error(`media_binary_error:${err?.message || 'spawn_failed'}`));
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`media_timeout:${limit}ms`));
        return;
      }
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function parseDurationFromStderr(stderr) {
  const m = String(stderr || '').match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseVideoInfoFromStderr(stderr) {
  const text = String(stderr || '');
  const res = text.match(/Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  const fps = text.match(/(\d+(?:\.\d+)?)\s*fps/);
  const vcodec = text.match(/Video:\s*([a-zA-Z0-9_.-]+)/);
  const acodec = text.match(/Audio:\s*([a-zA-Z0-9_.-]+)/);
  return {
    durationSec: parseDurationFromStderr(text),
    width: res ? Number(res[1]) : null,
    height: res ? Number(res[2]) : null,
    fps: fps ? Number(fps[1]) : null,
    videoCodec: vcodec ? vcodec[1] : null,
    audioCodec: acodec ? acodec[1] : null
  };
}

async function probeMedia(inputPath, { timeoutMs = 30_000 } = {}) {
  const input = validateInputFile(inputPath);
  const ffprobe = findFfprobeBin();
  try {
    const r = await runBin(
      ffprobe,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', input],
      { timeoutMs }
    );
    if (r.code === 0 && r.stdout.trim()) {
      const parsed = JSON.parse(r.stdout);
      const v = (parsed.streams || []).find(s => s.codec_type === 'video') || null;
      const a = (parsed.streams || []).find(s => s.codec_type === 'audio') || null;
      return {
        ok: true,
        input,
        sizeBytes: fs.statSync(input).size,
        durationSec: parsed.format?.duration ? Number(parsed.format.duration) : null,
        width: v?.width ?? null,
        height: v?.height ?? null,
        videoCodec: v?.codec_name ?? null,
        audioCodec: a?.codec_name ?? null,
        fps: v?.r_frame_rate ?? null
      };
    }
  } catch {}
  // Fallback to bounded ffmpeg -i stderr parse.
  const r = await runBin(findFfmpegBin(), ['-hide_banner', '-i', input], { timeoutMs });
  return {
    ok: true,
    input,
    sizeBytes: fs.statSync(input).size,
    ...parseVideoInfoFromStderr(r.stderr)
  };
}

async function runFfmpegOperation({
  operation,
  input,
  inputs,
  output,
  startSec = null,
  endSec = null,
  atSec = 0,
  audioCodec = 'mp3',
  preset = 'fast',
  maxWidth = null,
  reencode = false,
  overwrite = false,
  timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  const bin = findFfmpegBin();
  const overwriteFlag = overwrite === true ? '-y' : '-n';
  const startedAt = Date.now();
  let outPath;
  let args;
  let tempList = null;

  try {
    if (operation === 'trim') {
      const inPath = validateInputFile(input);
      outPath = validateOutputFile(output, { overwrite });
      args = ['-hide_banner', overwriteFlag];
      if (startSec !== null && startSec !== undefined) {
        const s = Number(startSec);
        if (!Number.isFinite(s) || s < 0) throw new Error('invalid_start_sec');
        args.push('-ss', String(s));
      }
      args.push('-i', inPath);
      if (endSec !== null && endSec !== undefined) {
        const e = Number(endSec);
        if (!Number.isFinite(e) || e <= 0) throw new Error('invalid_end_sec');
        if (startSec !== null && startSec !== undefined && e <= Number(startSec)) {
          throw new Error('end_sec_must_exceed_start_sec');
        }
        const dur = startSec !== null && startSec !== undefined ? e - Number(startSec) : e;
        args.push('-t', String(dur));
      }
      if (reencode === true) {
        args.push('-c:v', 'libx264', '-preset', 'fast', '-c:a', 'aac');
      } else {
        args.push('-c', 'copy');
      }
      args.push(outPath);
    } else if (operation === 'concat') {
      if (!Array.isArray(inputs) || inputs.length < 2 || inputs.length > 50) {
        throw new Error('concat_requires_2_to_50_inputs');
      }
      const resolvedInputs = inputs.map(validateInputFile);
      outPath = validateOutputFile(output, { overwrite });
      tempList = path.join(os.tmpdir(), `maple-concat-${crypto.randomBytes(6).toString('hex')}.txt`);
      const body = resolvedInputs
        .map(p => `file '${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`)
        .join('\n');
      fs.writeFileSync(tempList, body + '\n', 'utf8');
      args = ['-hide_banner', overwriteFlag, '-f', 'concat', '-safe', '0', '-i', tempList, '-c', 'copy', outPath];
    } else if (operation === 'extract_audio') {
      const inPath = validateInputFile(input);
      outPath = validateOutputFile(output, { overwrite });
      const codec = String(audioCodec || 'mp3').toLowerCase();
      if (!ALLOWED_AUDIO_CODECS.has(codec)) {
        throw new Error(`unsupported_audio_codec:${codec}`);
      }
      args = ['-hide_banner', overwriteFlag, '-i', inPath, '-vn'];
      if (codec === 'mp3') args.push('-c:a', 'libmp3lame', '-q:a', '2');
      else if (codec === 'aac') args.push('-c:a', 'aac', '-b:a', '192k');
      else args.push('-c:a', 'pcm_s16le');
      args.push(outPath);
    } else if (operation === 'thumbnail') {
      const inPath = validateInputFile(input);
      outPath = validateOutputFile(output, { overwrite });
      const at = Number(atSec);
      if (!Number.isFinite(at) || at < 0) throw new Error('invalid_at_sec');
      args = ['-hide_banner', overwriteFlag, '-ss', String(at), '-i', inPath, '-frames:v', '1', '-q:v', '3', outPath];
    } else if (operation === 'transcode') {
      const inPath = validateInputFile(input);
      outPath = validateOutputFile(output, { overwrite });
      const p = String(preset || 'fast').toLowerCase();
      if (!ALLOWED_PRESETS.has(p)) throw new Error(`unsupported_preset:${p}`);
      args = ['-hide_banner', overwriteFlag, '-i', inPath];
      if (maxWidth !== null && maxWidth !== undefined) {
        const w = Number(maxWidth);
        if (!Number.isInteger(w) || w < 160 || w > 3840) throw new Error('invalid_max_width');
        args.push('-vf', `scale='min(${w},iw)':-2`);
      }
      args.push('-c:v', 'libx264', '-preset', p, '-c:a', 'aac', outPath);
    } else {
      throw new Error(`unsupported_ffmpeg_operation:${String(operation || '')}`);
    }

    const res = await runBin(bin, args, { timeoutMs });
    if (res.code !== 0) {
      throw new Error(`ffmpeg_failed:code=${res.code}:${res.stderr.slice(-400).trim()}`);
    }
    const stat = fs.statSync(outPath);
    return {
      ok: true,
      operation,
      output: outPath,
      outputBytes: stat.size,
      durationMs: Date.now() - startedAt
    };
  } finally {
    if (tempList) {
      try { fs.unlinkSync(tempList); } catch {}
    }
  }
}

module.exports = {
  probeMedia,
  runFfmpegOperation,
  parseDurationFromStderr,
  parseVideoInfoFromStderr
};
