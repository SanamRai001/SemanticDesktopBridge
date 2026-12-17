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

  function writeEventStrict(event) {
    if (!enabled) return { ok: false, reason: 'audit_log_disabled' };
    let fd = null;
    try {
      if (fs.existsSync(dir)) {
        const dst = fs.lstatSync(dir);
        if (!dst.isDirectory() || dst.isSymbolicLink()) {
          return { ok: false, reason: 'audit_dir_invalid_or_symlink' };
        }
      } else {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      if (fs.existsSync(filePath)) {
        const fst = fs.lstatSync(filePath);
        if (!fst.isFile() || fst.isSymbolicLink()) {
          return { ok: false, reason: 'audit_file_invalid_or_symlink' };
        }
      }
      rotateIfNeeded();
      const buf = Buffer.from(JSON.stringify({ schema: SCHEMA, ...event }) + '\n', 'utf8');
      fd = fs.openSync(filePath, 'a', 0o600);
      const written = fs.writeSync(fd, buf, 0, buf.length);
      if (written !== buf.length) {
        return { ok: false, reason: 'audit_partial_write' };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.code ? `audit_io_error:${err.code}` : 'audit_write_failed' };
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }

  function writeEvent(event) {
    void writeEventStrict(event);
  }

  function sanitizeAuthzRecord(event) {
    const clean = {
      ts: new Date().toISOString(),
      eventType: typeof event?.eventType === 'string' ? event.eventType : 'authz_decision',
      clientId: typeof event?.clientId === 'string' ? event.clientId : null,
      clientGeneration: Number.isInteger(event?.clientGeneration) ? event.clientGeneration : null,
      transport: typeof event?.transport === 'string' ? event.transport : null,
      sessionId: typeof event?.sessionId === 'string' ? event.sessionId : null,
      tool: typeof event?.tool === 'string' ? event.tool : null,
      capability: typeof event?.capability === 'string' ? event.capability : null,
      riskRank: Number.isInteger(event?.riskRank) ? event.riskRank : null,
      autonomyMode: typeof event?.autonomyMode === 'string' ? event.autonomyMode : null,
      decision: typeof event?.decision === 'string' ? event.decision : null,
      approvalMode: typeof event?.approvalMode === 'string' ? event.approvalMode : null,
      reason: typeof event?.reason === 'string' ? event.reason.slice(0, 120) : null,
      grantRef: typeof event?.grantRef === 'string' ? event.grantRef : null,
      approvalDigest: typeof event?.approvalDigest === 'string' ? event.approvalDigest.slice(0, 64) : null,
      targetSummary: event?.targetSummary && typeof event.targetSummary === 'object'
        ? summarizeArgs(event.targetSummary, event.tool || '')
        : null
    };
    return clean;
  }

  function recordAuthzDecision(event) {
    return writeEventStrict(sanitizeAuthzRecord({ ...event, eventType: 'authz_decision' }));
  }

  function recordRevocationEvent(event) {
    return writeEventStrict(sanitizeAuthzRecord({ ...event, eventType: 'revocation' }));
  }

  function recordOAuthEvent(event) {
    const clean = {
      ts: new Date().toISOString(),
      eventType: typeof event?.eventType === 'string' ? event.eventType.slice(0, 64) : 'oauth_event',
      oauthClientId: typeof event?.oauthClientId === 'string' ? event.oauthClientId.slice(0, 80) : null,
      mapleClientId: typeof event?.mapleClientId === 'string' ? event.mapleClientId.slice(0, 80) : null,
      mapleClientGeneration: Number.isInteger(event?.mapleClientGeneration) ? event.mapleClientGeneration : null,
      familyId: typeof event?.familyId === 'string' ? event.familyId.slice(0, 64) : null,
      sessionId: typeof event?.sessionId === 'string' ? event.sessionId.slice(0, 64) : null,
      decision: typeof event?.decision === 'string' ? event.decision.slice(0, 40) : null,
      reason: typeof event?.reason === 'string' ? event.reason.slice(0, 120) : null,
      authMethod: typeof event?.authMethod === 'string' ? event.authMethod.slice(0, 40) : null,
      resource: typeof event?.resource === 'string' ? event.resource.slice(0, 200) : null
    };
    return writeEventStrict(clean);
  }

  function record(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      return { ok: false, reason: 'invalid_audit_event' };
    }
    const clean = {
      ts: new Date().toISOString(),
      eventType: typeof event.eventType === 'string'
        ? event.eventType.slice(0, 64)
        : (typeof event.event === 'string' ? event.event.slice(0, 64) : 'module_event'),
      tool: typeof event.tool === 'string' ? event.tool.slice(0, 80) : null,
      domain: typeof event.domain === 'string' ? event.domain.slice(0, 40) : null,
      action: typeof event.action === 'string' ? event.action.slice(0, 80) : null,
      riskRank: Number.isInteger(event.riskRank) ? event.riskRank : null,
      clientId: typeof event.clientId === 'string'
        ? event.clientId.slice(0, 80)
        : (typeof event.requester === 'string' ? event.requester.slice(0, 80) : null),
      decision: typeof event.decision === 'string'
        ? event.decision.slice(0, 40)
        : (typeof event.status === 'string' ? event.status.slice(0, 40) : null),
      reason: typeof event.reason === 'string' ? event.reason.slice(0, 160) : null,
      durationMs: Number.isFinite(event.durationMs) ? Math.max(0, Math.round(event.durationMs)) : null
    };
    return writeEventStrict(clean);
  }

  function inflightKey(id, ctx) {
    const scope = ctx && typeof ctx.sessionId === 'string' && ctx.sessionId ? ctx.sessionId : (ctx?.clientId || 'stdio');
    return `${scope}:${JSON.stringify(id)}`;
  }

  function observeRequest(msg, ctx = null) {
    if (!enabled || !msg || msg.method !== 'tools/call' || !Object.hasOwn(msg, 'id')) return;
    if (inflight.size > 512) inflight.clear();
    const tool = typeof msg.params?.name === 'string' ? msg.params.name : 'unknown';
    inflight.set(inflightKey(msg.id, ctx), {
      startedAt: Date.now(),
      tool,
      action: typeof msg.params?.arguments?.action === 'string' ? msg.params.arguments.action : null,
      args: summarizeArgs(msg.params?.arguments, tool),
      clientId: typeof ctx?.clientId === 'string' ? ctx.clientId : null,
      transport: typeof ctx?.transport === 'string' ? ctx.transport : null,
      sessionId: typeof ctx?.sessionId === 'string' ? ctx.sessionId : null
    });
  }

  function observeReply(reply, ctx = null) {
    if (!enabled || !reply || !Object.hasOwn(reply, 'id')) return;
    const key = inflightKey(reply.id, ctx);
    const req = inflight.get(key);
    if (!req) return;
    inflight.delete(key);
    const outcome = extractOutcome(reply);
    writeEvent({
      ts: new Date().toISOString(),
      tool: req.tool,
      action: req.action,
      status: outcome.status,
      reason: outcome.reason ?? null,
      isError: outcome.isError,
      elapsedMs: Math.max(0, Date.now() - req.startedAt),
      ...(req.clientId ? { clientId: req.clientId } : {}),
      ...(req.transport ? { transport: req.transport } : {}),
      ...(req.sessionId ? { sessionId: req.sessionId } : {}),
      args: req.args
    });
  }

  function readEvents({
    limit = 50,
    offset = 0,
    clientId = null,
    tool = null,
    decision = null,
    eventType = null,
    maxReadBytes = 1024 * 1024
  } = {}) {
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(200, limit)) : 50;
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    if (!fs.existsSync(filePath)) {
      return { ok: true, events: [], total: 0, offset: safeOffset, limit: safeLimit, nextOffset: 0, complete: true };
    }
    try {
      const st = fs.lstatSync(filePath);
      if (!st.isFile() || st.isSymbolicLink()) {
        return { ok: false, reason: 'invalid_audit_file', events: [], total: 0 };
      }
      const readLen = Math.min(st.size, maxReadBytes);
      const startPos = Math.max(0, st.size - readLen);
      const fd = fs.openSync(filePath, 'r');
      let raw;
      try {
        const buf = Buffer.alloc(readLen);
        const bytesRead = fs.readSync(fd, buf, 0, readLen, startPos);
        raw = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
      const lines = raw.split(/\r?\n/);
      // If we started mid-file, drop the potentially truncated first partial line.
      if (startPos > 0 && lines.length > 0) lines.shift();
      const parsed = [];
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (!ev || typeof ev !== 'object' || Array.isArray(ev)) continue;
          if (clientId && ev.clientId !== clientId && ev.mapleClientId !== clientId) continue;
          if (tool && ev.tool !== tool) continue;
          if (decision && ev.decision !== decision && ev.status !== decision) continue;
          if (eventType && ev.eventType !== eventType) continue;
          parsed.push(ev);
        } catch {}
      }
      const slice = parsed.slice(safeOffset, safeOffset + safeLimit);
      const nextOffset = Math.min(safeOffset + safeLimit, parsed.length);
      return {
        ok: true,
        events: slice,
        total: parsed.length,
        offset: safeOffset,
        limit: safeLimit,
        nextOffset,
        complete: nextOffset >= parsed.length
      };
    } catch {
      return { ok: false, reason: 'audit_read_failed', events: [], total: 0 };
    }
  }

  return Object.freeze({
    observeRequest,
    observeReply,
    recordAuthzDecision,
    recordRevocationEvent,
    recordOAuthEvent,
    record,
    readEvents,
    filePath
  });
}

module.exports = { createAuditLogger, summarizeArgs, minimizePath, extractOutcome, SCHEMA };
