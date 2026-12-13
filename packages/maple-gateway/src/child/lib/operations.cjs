'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '../../../../..');
const ALLOWED_FILES = Object.freeze(['README.md']);
const MAX_SOURCE_BYTES = 131072;
const MAX_CONTENT_BYTES = 8192;
const MAX_LINES = 40;

function plainObject(value) {
  return value !== null && typeof value === 'object' &&
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function onlyKeys(value, allowed, required = []) {
  return plainObject(value) && Object.keys(value).every(key => allowed.includes(key)) &&
    required.every(key => Object.hasOwn(value, key));
}

function blocked(reason) {
  return { schema: 'maple.mcp/0.1', status: 'BLOCKED', reason, execution: 'NONE' };
}

function status(args) {
  if (!onlyKeys(args, [])) return blocked('invalid_arguments');
  return {
    schema: 'maple.mcp/0.1', status: 'AVAILABLE', execution: 'NONE',
    version: '0.1.0', scope: 'fixed_public_reads_media_observation_and_synthetic_fixtures_only',
    capabilities: ['maple_status', 'maple_repo_status', 'maple_read_project_file', 'maple_visual_fixture', 'maple_browser_fixture', 'maple_browser_public_read', 'maple_windows_diagnostic', 'maple_owned_process', 'maple_demo_workflow', 'maple_host_command', 'maple_host_read_file', 'maple_task_read_grant', 'maple_media_status', 'maple_playwright_preflight', 'maple_foreground_app_status', 'maple_window_inspect'],
    generalActEnabled: false, hostEnforcement: 'NOT_ATTESTED',
    ownerGrantAvailable: false
  };
}

function repoStatus(args, { root = PROJECT_ROOT, node = process.execPath } = {}) {
  if (!onlyKeys(args, [])) return blocked('invalid_arguments');
  // Reuse Maple's established Git parser, execution limit, and privacy contract.
  // No shell, arbitrary commands, or caller-selected repository path.
  const script = path.join(root, 'scripts', 'maple-safe-entry.cjs');
  const invocation = spawnSync(node, [script], {
    cwd: root,
    input: JSON.stringify({ version: 1, operation: 'repo_status' }) + '\n',
    encoding: 'utf8', shell: false, windowsHide: true,
    timeout: 7000, maxBuffer: 32768,
    env: { ...process.env }
  });
  if (invocation.error || invocation.signal || invocation.status !== 0 ||
    typeof invocation.stdout !== 'string' || Buffer.byteLength(invocation.stdout, 'utf8') > 16384) {
    return blocked('repo_status_unavailable');
  }
  let reply;
  try { reply = JSON.parse(invocation.stdout.trim()); } catch { return blocked('invalid_repo_receipt'); }
  if (!plainObject(reply) || reply.schema !== 'maple.safe-entry/0.1' ||
    reply.status !== 'READONLY_OK' || reply.execution !== 'READONLY_REPO_METADATA' ||
    typeof reply.branch !== 'string' || reply.branch.length > 120 ||
    !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(reply.head ?? '') ||
    !Number.isInteger(reply.changedEntries) || reply.changedEntries < 0 ||
    typeof reply.clean !== 'boolean') {
    return blocked('invalid_repo_receipt');
  }
  return {
    schema: 'maple.mcp/0.1', status: 'READONLY_OK', execution: 'READONLY_REPO_METADATA',
    branch: reply.branch, head: reply.head,
    changedEntries: reply.changedEntries, clean: reply.clean,
    // The digest represents Git status, not the bytes of tracked or dirty files.
    gitStatusFingerprint: typeof reply.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(reply.fingerprint)
      ? reply.fingerprint : null
  };
}

function readProjectFile(args, { root = PROJECT_ROOT } = {}) {
  if (!onlyKeys(args, ['file', 'startLine', 'maxLines'], ['file']) ||
      typeof args.file !== 'string' || !ALLOWED_FILES.includes(args.file)) {
    return blocked('file_not_allowlisted');
  }
  const startLine = args.startLine ?? 1;
  const maxLines = args.maxLines ?? 30;
  if (!Number.isInteger(startLine) || startLine < 1 || startLine > 10000 ||
      !Number.isInteger(maxLines) || maxLines < 1 || maxLines > MAX_LINES) {
    return blocked('invalid_range');
  }
  try {
    const canonicalRoot = fs.realpathSync(root);
    const target = path.resolve(root, args.file);
    const name = path.relative(root, target);
    if (name !== args.file) return blocked('path_mismatch');
    // Reject symbolic links/junctions even when their current targets are inside the repo.
    const item = fs.lstatSync(target);
    if (item.isSymbolicLink() || !item.isFile()) return blocked('source_type_denied');
    const canonicalFile = fs.realpathSync(target);
    const relative = path.relative(canonicalRoot, canonicalFile);
    if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative)) return blocked('source_outside_project');
    // File descriptor keeps reads bound to one opened file, not successive path lookups.
    const fd = fs.openSync(target, 'r');
    let bytes;
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.size > MAX_SOURCE_BYTES) return blocked('source_too_large');
      bytes = fs.readFileSync(fd);
      const after = fs.fstatSync(fd);
      if (before.size !== after.size || bytes.length !== after.size || bytes.length > MAX_SOURCE_BYTES) {
        return blocked('source_changed_during_read');
      }
    } finally {
      fs.closeSync(fd);
    }
    // Fail rather than silently corrupt invalid UTF-8 or leak arbitrary binaries.
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // UTF-8 permits NUL, ESC and DEL; never forward terminal-control or binary-like text.
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content))
      return blocked('source_unsafe_control_character');
    const lines = content.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const totalLines = lines.length;
    if (startLine > totalLines) return blocked('line_out_of_bounds');
    const selected = [];
    let includedBytes = 0;
    for (const line of lines.slice(startLine - 1, startLine - 1 + maxLines)) {
      const size = Buffer.byteLength(line + '\n', 'utf8');
      if (size > MAX_CONTENT_BYTES && selected.length === 0) return blocked('source_line_too_large');
      if (includedBytes + size > MAX_CONTENT_BYTES) break;
      selected.push(line);
      includedBytes += size;
    }
    const returnedEnd = startLine + selected.length - 1;
    return {
      schema: 'maple.mcp/0.1', status: 'READONLY_OK', execution: 'READONLY_PROJECT_FILE',
      file: args.file, sha256: createHash('sha256').update(bytes).digest('hex'),
      sourceBytes: bytes.length, totalLines, startLine, returnedLines: selected.length,
      nextLine: returnedEnd < totalLines ? returnedEnd + 1 : null,
      content: selected.join('\n'), contentIsUntrustedData: true
    };
  } catch {
    // No absolute paths, OS error messages, or source text in errors.
    return blocked('source_unavailable');
  }
}

const OPERATIONS = Object.freeze({
  maple_status: status,
  maple_repo_status: repoStatus,
  maple_read_project_file: readProjectFile
});

function invoke(name, args, context) {
  if (!Object.hasOwn(OPERATIONS, name)) return blocked('unknown_tool');
  return OPERATIONS[name](args, context);
}

module.exports = { invoke, blocked, ALLOWED_FILES };
