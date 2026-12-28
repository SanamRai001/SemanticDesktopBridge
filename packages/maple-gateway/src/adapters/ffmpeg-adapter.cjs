'use strict';
// Safe, bounded FFmpeg media adapter for Maple (zero third-party dependencies).
// Uses installed `ffmpeg` / `ffprobe` strictly with shell: false and explicit argv arrays.
//
// Security invariants:
// - Typed operations only: probe, trim, concat, extract_audio, thumbnail, transcode.
// - Rejects control chars ([\r\n\0]), symlinks, and parent-directory symlink/junction escapes.
// - Enforces allowedRoots containment (realpathSync on nearest existing ancestor) when provided.
// - Never runs arbitrary shell strings or raw user-supplied FFmpeg flags.
// - Refuses overwriting existing outputs unless overwrite === true.
// - Bounded timeout (default 120s, max 300s) with SIGKILL escalation.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_PROBE_STDOUT = 2 * 1024 * 1024;
const ALLOWED_AUDIO_CODECS = new Set(['mp3', 'aac', 'wav']);
const ALLOWED_PRESETS = new Set(['ultrafast', 'fast', 'medium']);
const CONTROL_CHAR_RE = /[\r\n\0]/;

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

function realpathNearestAncestor(targetPath) {
  let cur = path.resolve(targetPath);
  const tail = [];
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(targetPath);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function normalizeForCompare(p) {
  const n = path.resolve(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function assertWithinAllowedRoots(resolvedPath, allowedRoots) {
  if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return;
  const realTarget = realpathNearestAncestor(resolvedPath);
  const cmpTarget = normalizeForCompare(realTarget);
  for (const root of allowedRoots) {
    if (typeof root !== 'string' || !root.trim()) continue;
    let realRoot;
    try {
      realRoot = fs.realpathSync(path.resolve(root.trim()));
    } catch {
      realRoot = path.resolve(root.trim());
    }
    const cmpRoot = normalizeForCompare(realRoot);
    const sep = path.sep;
    if (cmpTarget === cmpRoot || cmpTarget.startsWith(cmpRoot.endsWith(sep) ? cmpRoot : cmpRoot + sep)) {
      return;
    }
  }
  throw new Error(`media_path_outside_allowed_roots:${path.basename(resolvedPath)}`);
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

function assertCleanPathString(rawPath, errCode) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || CONTROL_CHAR_RE.test(rawPath)) {
    throw new Error(errCode);
  }
}

function validateInputFile(rawPath, { allowedRoots = null } = {}) {
  assertCleanPathString(rawPath, 'invalid_input_path');
  const resolved = path.resolve(rawPath.trim());
  const st = assertNoSymlinkIfExists(resolved);
  if (!st || !st.isFile()) {
    throw new Error(`input_file_not_found:${path.basename(resolved)}`);
  }
  assertWithinAllowedRoots(resolved, allowedRoots);
  return resolved;
}

function validateOutputFile(rawPath, { overwrite = false, allowedRoots = null } = {}) {
  assertCleanPathString(rawPath, 'invalid_output_path');
  const resolved = path.resolve(rawPath.trim());
  assertWithinAllowedRoots(resolved, allowedRoots);
  const st = assertNoSymlinkIfExists(resolved);
  if (st && st.isFile() && overwrite !== true) {
    throw new Error(`output_file_exists:${path.basename(resolved)}`);
  }
  return resolved;
}

function ensureParentDir(outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
}

function clampTimeout(ms) {
  if (!Number.isFinite(ms)) return DEFAULT_TIMEOUT_MS;
  return Math.max(5_000, Math.min(MAX_TIMEOUT_MS, Math.floor(ms)));
}

function runBin(bin, args, { timeoutMs = DEFAULT_TIMEOUT_MS, maxStdout = MAX_PROBE_STDOUT } = {}) {
  const limit = clampTimeout(timeoutMs);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killEscalation = null;
    const child = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
      killEscalation = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 2000);
      killEscalation.unref?.();
    }, limit);
    timer.unref?.();
    child.stdout.on('data', chunk => {
      if (stdout.length < maxStdout) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      if (stderr.length < 256 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
      reject(new Error(`media_binary_error:${err?.message || 'spawn_failed'}`));
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (killEscalation) clearTimeout(killEscalation);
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

async function probeMedia(inputPath, { allowedRoots = null, timeoutMs = 30_000 } = {}) {
  const input = validateInputFile(inputPath, { allowedRoots });
  const ffprobe = findFfprobeBin();
  let ffprobeError = null;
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
      if (!v && !a && !parsed.format?.duration) {
        throw new Error('media_unrecognized_or_corrupt');
      }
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
    ffprobeError = `ffprobe_exit_${r.code}`;
  } catch (err) {
    ffprobeError = err?.message || 'ffprobe_failed';
  }
  // Fallback to bounded ffmpeg -i stderr parse, failing closed if no media streams/duration parsed.
  const r = await runBin(findFfmpegBin(), ['-hide_banner', '-i', input], { timeoutMs });
  const info = parseVideoInfoFromStderr(r.stderr);
  if (info.durationSec === null && !info.videoCodec && !info.audioCodec) {
    throw new Error(`media_probe_failed:${ffprobeError || 'unrecognized_media'}`);
  }
  return {
    ok: true,
    input,
    sizeBytes: fs.statSync(input).size,
    probeFallback: 'ffmpeg-stderr',
    ffprobeError,
    ...info
  };
}

async function runFfmpegOperation({
  operation,
  input,
  inputs,
  output,
  allowedRoots = null,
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
      const inPath = validateInputFile(input, { allowedRoots });
      outPath = validateOutputFile(output, { overwrite, allowedRoots });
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
      ensureParentDir(outPath);
      args.push(outPath);
    } else if (operation === 'concat') {
      if (!Array.isArray(inputs) || inputs.length < 2 || inputs.length > 50) {
        throw new Error('concat_requires_2_to_50_inputs');
      }
      const resolvedInputs = inputs.map(p => validateInputFile(p, { allowedRoots }));
      outPath = validateOutputFile(output, { overwrite, allowedRoots });
      ensureParentDir(outPath);
      tempList = path.join(os.tmpdir(), `maple-concat-${crypto.randomBytes(6).toString('hex')}.txt`);
      const body = resolvedInputs
        .map(p => {
          const safeP = p.replaceAll('\\', '/');
          if (CONTROL_CHAR_RE.test(safeP)) throw new Error('invalid_concat_input_path');
          return `file '${safeP.replaceAll("'", "'\\''")}'`;
        })
        .join('\n');
      fs.writeFileSync(tempList, body + '\n', { encoding: 'utf8', mode: 0o600 });
      args = ['-hide_banner', overwriteFlag, '-f', 'concat', '-safe', '0', '-i', tempList, '-c', 'copy', outPath];
    } else if (operation === 'extract_audio') {
      const inPath = validateInputFile(input, { allowedRoots });
      outPath = validateOutputFile(output, { overwrite, allowedRoots });
      const codec = String(audioCodec || 'mp3').toLowerCase();
      if (!ALLOWED_AUDIO_CODECS.has(codec)) {
        throw new Error(`unsupported_audio_codec:${codec}`);
      }
      ensureParentDir(outPath);
      args = ['-hide_banner', overwriteFlag, '-i', inPath, '-vn'];
      if (codec === 'mp3') args.push('-c:a', 'libmp3lame', '-q:a', '2');
      else if (codec === 'aac') args.push('-c:a', 'aac', '-b:a', '192k');
      else args.push('-c:a', 'pcm_s16le');
      args.push(outPath);
    } else if (operation === 'thumbnail') {
      const inPath = validateInputFile(input, { allowedRoots });
      outPath = validateOutputFile(output, { overwrite, allowedRoots });
      const at = Number(atSec);
      if (!Number.isFinite(at) || at < 0) throw new Error('invalid_at_sec');
      ensureParentDir(outPath);
      args = ['-hide_banner', overwriteFlag, '-ss', String(at), '-i', inPath, '-frames:v', '1', '-q:v', '3', outPath];
    } else if (operation === 'transcode') {
      const inPath = validateInputFile(input, { allowedRoots });
      outPath = validateOutputFile(output, { overwrite, allowedRoots });
      const p = String(preset || 'fast').toLowerCase();
      if (!ALLOWED_PRESETS.has(p)) throw new Error(`unsupported_preset:${p}`);
      args = ['-hide_banner', overwriteFlag, '-i', inPath];
      if (maxWidth !== null && maxWidth !== undefined) {
        const w = Number(maxWidth);
        if (!Number.isInteger(w) || w < 160 || w > 3840) throw new Error('invalid_max_width');
        args.push('-vf', `scale='min(${w},iw)':-2`);
      }
      ensureParentDir(outPath);
      args.push('-c:v', 'libx264', '-preset', p, '-c:a', 'aac', outPath);
    } else {
      throw new Error(`unsupported_ffmpeg_operation:${String(operation || '')}`);
    }

    const res = await runBin(bin, args, { timeoutMs });
    if (res.code !== 0) {
      throw new Error(`ffmpeg_failed:code=${res.code}:${res.stderr.slice(-400).trim()}`);
    }
    if (!fs.existsSync(outPath)) {
      throw new Error(`ffmpeg_output_missing:${path.basename(outPath)}`);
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
  parseVideoInfoFromStderr,
  assertWithinAllowedRoots
};
