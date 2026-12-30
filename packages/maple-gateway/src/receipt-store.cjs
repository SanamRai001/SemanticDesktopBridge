'use strict';
// Structured Action Receipt Ledger (maple.receipt/1) with fail-closed UNKNOWN reconciliation.
// Uses LOCK_RANK.RECEIPT_STORE + atomic JSON persistence and secret scrubbing.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LOCK_RANK, withFileLock } = require('./file-lock.cjs');
const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');

const RECEIPT_SCHEMA = 'maple.receipt/1';
const VALID_OUTCOMES = new Set([
  'OK',
  'OBSERVED_EXPECTED',
  'OBSERVED_DIFFERENT',
  'DISPATCHED_UNVERIFIED',
  'DENIED',
  'BLOCKED',
  'FAILED',
  'PARTIAL',
  'UNKNOWN'
]);
const VALID_SIDE_EFFECT = new Set(['YES', 'NO', 'UNKNOWN']);
const VALID_RESOLUTIONS = new Set([
  'CONFIRMED_APPLIED',
  'CONFIRMED_NOT_APPLIED',
  'ROLLED_BACK',
  'DISMISSED',
  'CONFIRMED_OCCURRED',
  'CONFIRMED_NOT_OCCURRED'
]);
const MAX_RECEIPTS = 500;

function defaultCoordinationDir(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'Maple');
}

function scrubText(val) {
  return scrubSecrets(String(val || ''))
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\bmctl_[A-Za-z0-9._-]{6,}/g, '[REDACTED]');
}

function scrubDeep(val, depth = 0) {
  if (depth > 6) return '[depth_limit]';
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return scrubText(val).slice(0, 2000);
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.slice(0, 50).map(v => scrubDeep(v, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 40)) {
      if (/(?:password|secret|token|authorization|cookie|api[-_]?key)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubDeep(v, depth + 1);
      }
    }
    return out;
  }
  return scrubText(val).slice(0, 200);
}

function createReceiptStore({
  coordinationDir = defaultCoordinationDir(),
  lockTimeoutMs = 2000,
  staleLockMs = 10000
} = {}) {
  const storePath = path.join(coordinationDir, 'action-receipts.json');
  const lockPath = path.join(coordinationDir, 'action-receipts.lock');
  const recoverLockPath = path.join(coordinationDir, 'action-receipts.recover.lock');

  function ensureDir() {
    fs.mkdirSync(coordinationDir, { recursive: true, mode: 0o700 });
  }

  function withReceiptLock(fn) {
    ensureDir();
    return withFileLock({
      lockPath,
      recoverLockPath,
      rank: LOCK_RANK.RECEIPT_STORE,
      lockTimeoutMs,
      staleLockMs,
      timeoutError: 'receipt_store_lock_timeout'
    }, fn);
  }

  function readRaw() {
    if (!fs.existsSync(storePath)) {
      return { schema: 'maple.receipt-store/1', storeVersion: 0, updatedAt: null, receipts: [] };
    }
    const st = fs.lstatSync(storePath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 8 * 1024 * 1024) {
      throw new Error('invalid_receipt_store');
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.receipts)) {
      throw new Error('malformed_receipt_store');
    }
    return parsed;
  }

  function writeLocked(store) {
    const next = {
      schema: 'maple.receipt-store/1',
      storeVersion: (Number.isInteger(store.storeVersion) ? store.storeVersion : 0) + 1,
      updatedAt: new Date().toISOString(),
      receipts: store.receipts.slice(0, MAX_RECEIPTS)
    };
    writeAtomicProtectedFile(storePath, JSON.stringify(next, null, 2) + '\n');
    return next;
  }

  function computeRetryPolicy(outcome, sideEffectCommitted, retrySafe) {
    if (
      outcome === 'UNKNOWN' ||
      outcome === 'PARTIAL' ||
      outcome === 'DISPATCHED_UNVERIFIED' ||
      sideEffectCommitted === 'UNKNOWN'
    ) {
      return 'RECONCILE_FIRST';
    }
    if (retrySafe === true && ['FAILED', 'BLOCKED', 'DENIED'].includes(outcome)) {
      return 'SAFE_TO_RETRY';
    }
    if ((outcome === 'OK' || outcome === 'OBSERVED_EXPECTED') && sideEffectCommitted === 'YES') {
      return 'DO_NOT_RETRY';
    }
    return retrySafe === false ? 'DO_NOT_RETRY' : 'SAFE_TO_RETRY';
  }

  function recordReceipt({
    tool = null,
    action = null,
    capability = null,
    surface = 'general',
    riskRank = 1,
    outcome = 'UNKNOWN',
    sideEffectCommitted = null,
    retrySafe = null,
    taskId = null,
    stepId = null,
    clientId = null,
    summary = '',
    argsSummary = null,
    target = null,
    postcondition = null,
    evidence = null,
    reason = null
  } = {}) {
    const cleanOutcome = VALID_OUTCOMES.has(outcome) ? outcome : 'UNKNOWN';
    let inferredSideEffect = sideEffectCommitted;
    if (!VALID_SIDE_EFFECT.has(inferredSideEffect)) {
      if (['UNKNOWN', 'PARTIAL', 'DISPATCHED_UNVERIFIED'].includes(cleanOutcome)) {
        inferredSideEffect = 'UNKNOWN';
      } else if (['DENIED', 'BLOCKED'].includes(cleanOutcome)) {
        inferredSideEffect = 'NO';
      } else if (['OK', 'OBSERVED_EXPECTED'].includes(cleanOutcome)) {
        inferredSideEffect = riskRank >= 2 ? 'YES' : 'NO';
      } else {
        inferredSideEffect = 'NO';
      }
    }
    const retryPolicy = computeRetryPolicy(cleanOutcome, inferredSideEffect, retrySafe);
    const needsReconciliation = retryPolicy === 'RECONCILE_FIRST';
    const resolvedTool = scrubText(String(tool || action || 'unknown_tool')).slice(0, 120);

    const record = {
      schema: RECEIPT_SCHEMA,
      schemaVersion: RECEIPT_SCHEMA,
      receiptId: `rcp_${crypto.randomBytes(10).toString('hex')}`,
      ts: new Date().toISOString(),
      taskId: typeof taskId === 'string' && taskId ? taskId.slice(0, 80) : null,
      stepId: typeof stepId === 'string' && stepId ? stepId.slice(0, 80) : null,
      clientId: typeof clientId === 'string' && clientId ? scrubText(clientId).slice(0, 80) : 'owner',
      tool: resolvedTool,
      action: resolvedTool,
      capability: capability ? scrubText(String(capability)).slice(0, 100) : null,
      surface: scrubText(String(surface || 'general')).slice(0, 40),
      riskRank: Number.isInteger(riskRank) && riskRank >= 1 && riskRank <= 4 ? riskRank : 1,
      outcome: cleanOutcome,
      sideEffectCommitted: inferredSideEffect,
      retryPolicy,
      retryDisposition: retryPolicy,
      needsReconciliation,
      summary: scrubText(String(summary || '')).slice(0, 400),
      argsSummary: argsSummary !== null && argsSummary !== undefined ? scrubDeep(argsSummary) : null,
      target: target ? scrubDeep(target) : null,
      postcondition: postcondition && typeof postcondition === 'object'
        ? {
            verified: Boolean(postcondition.verified),
            summary: scrubText(String(postcondition.summary || '')).slice(0, 300)
          }
        : null,
      evidence: evidence ? scrubDeep(evidence) : null,
      reason: reason ? scrubText(String(reason)).slice(0, 300) : null,
      enforcement: {
        mode: 'GATEWAY_POLICY',
        loopbackOnly: true,
        rank3Denylist: true,
        dpapiSecrets: true,
        osSandbox: false
      },
      reconciliation: null
    };

    return withReceiptLock(() => {
      const store = readRaw();
      const receipts = [record, ...store.receipts].slice(0, MAX_RECEIPTS);
      writeLocked({ ...store, receipts });
      return Object.freeze(record);
    });
  }

  function listReceipts({
    limit = 50,
    offset = 0,
    clientId = null,
    surface = null,
    outcome = null,
    taskId = null,
    needsReconciliation = null,
    needsReconciliationOnly = false
  } = {}) {
    const store = readRaw();
    let items = store.receipts;
    if (clientId) items = items.filter(r => r.clientId === clientId);
    if (surface) items = items.filter(r => r.surface === surface);
    if (outcome) items = items.filter(r => r.outcome === outcome);
    if (taskId) items = items.filter(r => r.taskId === taskId);
    if (needsReconciliationOnly === true || needsReconciliation === true) {
      items = items.filter(r => r.needsReconciliation === true);
    } else if (needsReconciliation === false) {
      items = items.filter(r => r.needsReconciliation === false);
    }
    return items.slice(offset, offset + limit);
  }

  function getReceipt(receiptId) {
    if (typeof receiptId !== 'string' || !receiptId.trim()) return null;
    const store = readRaw();
    return store.receipts.find(r => r.receiptId === receiptId.trim()) || null;
  }

  function getSummary() {
    const store = readRaw();
    const byOutcome = {};
    const bySurface = {};
    let needsReconciliation = 0;
    for (const r of store.receipts) {
      byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1;
      bySurface[r.surface] = (bySurface[r.surface] || 0) + 1;
      if (r.needsReconciliation) needsReconciliation++;
    }
    return Object.freeze({
      total: store.receipts.length,
      needsReconciliation,
      pendingReconciliation: needsReconciliation,
      byOutcome,
      bySurface
    });
  }

  function reconcileReceipt(receiptId, { resolution, note = '', actor = 'owner' } = {}) {
    if (typeof receiptId !== 'string' || !receiptId.trim()) {
      throw new Error('invalid_receipt_id');
    }
    if (!VALID_RESOLUTIONS.has(resolution)) {
      throw new Error('invalid_reconciliation_resolution');
    }
    return withReceiptLock(() => {
      const store = readRaw();
      const idx = store.receipts.findIndex(r => r.receiptId === receiptId.trim());
      if (idx < 0) return null;
      const existing = store.receipts[idx];
      const resolvedAt = new Date().toISOString();
      const isApplied = resolution === 'CONFIRMED_APPLIED' || resolution === 'CONFIRMED_OCCURRED';
      const isNotApplied = resolution === 'CONFIRMED_NOT_APPLIED' || resolution === 'CONFIRMED_NOT_OCCURRED';
      const nextSideEffect = isApplied ? 'YES' : (isNotApplied ? 'NO' : existing.sideEffectCommitted);
      const nextRetry = isNotApplied ? 'SAFE_TO_RETRY' : 'DO_NOT_RETRY';
      const updated = {
        ...existing,
        sideEffectCommitted: nextSideEffect,
        retryPolicy: nextRetry,
        retryDisposition: nextRetry,
        needsReconciliation: false,
        reconciliation: {
          resolvedAt,
          resolution,
          note: note ? scrubSecrets(String(note)).slice(0, 300) : null,
          actor: scrubSecrets(String(actor || 'owner')).slice(0, 80)
        }
      };
      const receipts = [...store.receipts];
      receipts[idx] = updated;
      writeLocked({ ...store, receipts });
      return Object.freeze(updated);
    });
  }

  return Object.freeze({
    storePath,
    recordReceipt,
    listReceipts,
    getReceipt,
    getSummary,
    reconcileReceipt
  });
}

module.exports = {
  RECEIPT_SCHEMA,
  VALID_OUTCOMES,
  VALID_RESOLUTIONS,
  createReceiptStore
};
