'use strict';
// Unified, append-only, secret-redacting JSONL audit logger for Maple Gateway.
// Records every MCP tool call and outcome without persisting raw secrets, stdin,
// bearer grant handles, raw file contents, or raw external file/directory paths.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCHEMA = 'maple.audit-event/1';
const MAX_VALUE_LEN = 160;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const REDACT_KEY = /(?:secret|token|password|passwd|credential|api[-_]?key|auth|cookie|stdin|content|text|oldText|newText|env|grantId)/i;
const PATH_PRIVACY_TOOLS = new Set(['maple_task_read_grant', 'maple_host_read_file']);

function defaultAuditDir() {
  if (process.env.MAPLE_AUDIT_DIR) return process.env.MAPLE_AUDIT_DIR;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple', 'audit');
}

function minimizePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return '<invalid>';
  const norm = rawPath.replaceAll('/', '\\').toLowerCase();
  const pathHash = crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
  const ext = path.win32.extname(norm) || null;
  const scopeKind = norm.includes('\\.gemini\\antigravity\\brain\\') ? 'antigravity_brain' : 'external_path';
  return { pathHash, ext, scopeKind };
}

function summarizeArgs(args, toolName = '') {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const minimizePaths = PATH_PRIVACY_TOOLS.has(toolName);
  const summary = {};
  for (const [k, v] of Object.entries(args)) {
    if (REDACT_KEY.test(k)) {
      summary[k] = '<redacted>';
      continue;
    }
    if (minimizePaths && (k === 'file' || k === 'directory') && typeof v === 'string') {
      summary[k] = minimizePath(v);
      continue;
    }
    if (minimizePaths && k === 'reads' && Array.isArray(v)) {
      summary[k] = `[reads:${v.length}]`;
      continue;
    }
    if (typeof v === 'string') {
      summary[k] = v.length > MAX_VALUE_LEN ? `${v.slice(0, MAX_VALUE_LEN)}…` : v;
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      summary[k] = v;
    } else if (Array.isArray(v)) {
      summary[k] = `[array:${v.length}]`;
    } else if (typeof v === 'object') {
      summary[k] = `{keys:${Object.keys(v).slice(0, 8).join(',')}}`;
    }
  }
  return summary;
}

function extractOutcome(reply) {
  if (!reply || typeof reply !== 'object') return { status: 'UNKNOWN', isError: false };
  if (reply.error) {
    return { status: 'RPC_ERROR', code: reply.error.code ?? null, isError: true };
  }
  const isError = reply.result?.isError === true;
  const text = reply.result?.content?.[0]?.text;
  if (typeof text === 'string') {
    try {
      const parsed = JSON.parse(text);
      return {
        status: typeof parsed.status === 'string' ? parsed.status : (isError ? 'ERROR' : 'OK'),
        reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 120) : null,
        isError
      };
    } catch {
      // Non-JSON tool text response
    }
  }
  return { status: isError ? 'ERROR' : 'OK', reason: null, isError };
}

function createAuditLogger({ dir = defaultAuditDir(), enabled = process.env.MAPLE_AUDIT_DISABLED !== '1', maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const inflight = new Map();
  const filePath = path.join(dir, 'events.jsonl');
  const rotatedPath = path.join(dir, 'events.1.jsonl');

  function rotateIfNeeded() {
    if (!Number.isInteger(maxBytes) || maxBytes <= 0) return;
    try {
      const st = fs.lstatSync(filePath);
      if (st.isFile() && st.size >= maxBytes) {
        try { fs.unlinkSync(rotatedPath); } catch {}
        fs.renameSync(filePath, rotatedPath);
      }
    } catch {
      // File may not exist yet or be briefly locked; append will proceed safely.
    }
  }

  function writeEvent(event) {
    if (!enabled) return;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      rotateIfNeeded();
      fs.appendFileSync(filePath, JSON.stringify({ schema: SCHEMA, ...event }) + '\n', { mode: 0o600 });
    } catch {
      // Never crash or corrupt stdio JSON-RPC on audit I/O failure.
    }
  }

  function observeRequest(msg) {
    if (!enabled || !msg || msg.method !== 'tools/call' || !Object.hasOwn(msg, 'id')) return;
    if (inflight.size > 512) inflight.clear();
    const tool = typeof msg.params?.name === 'string' ? msg.params.name : 'unknown';
    inflight.set(msg.id, {
      startedAt: Date.now(),
      tool,
      action: typeof msg.params?.arguments?.action === 'string' ? msg.params.arguments.action : null,
      args: summarizeArgs(msg.params?.arguments, tool)
    });
  }

  function observeReply(reply) {
    if (!enabled || !reply || !Object.hasOwn(reply, 'id')) return;
    const req = inflight.get(reply.id);
    if (!req) return;
    inflight.delete(reply.id);
    const outcome = extractOutcome(reply);
    writeEvent({
      ts: new Date().toISOString(),
      tool: req.tool,
      action: req.action,
      status: outcome.status,
      reason: outcome.reason ?? null,
      isError: outcome.isError,
      elapsedMs: Math.max(0, Date.now() - req.startedAt),
      args: req.args
    });
  }

  return Object.freeze({ observeRequest, observeReply, filePath });
}

module.exports = { createAuditLogger, summarizeArgs, minimizePath, extractOutcome, SCHEMA };
