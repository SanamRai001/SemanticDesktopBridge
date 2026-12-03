'use strict';
// Durable, crash-safe task and event-log persistence for Maple Phase 4.2A.
//
// Persistence invariants:
// - Stored under coordinationDir/agent-tasks/ with owner-only NTFS ACLs and symlink rejection.
// - All mutations serialized under LOCK_RANK.TASK_STORE (rank 6 — never acquires lower-rank locks).
// - Task records (<taskId>.json) written atomically via hub-tokens.cjs:writeAtomicProtectedFile.
// - Event logs (<taskId>.events.jsonl) use monotonically allocated seq numbers reconciled against
//   disk; truncated/partial trailing JSONL lines are deterministically truncated during recovery
//   without discarding earlier valid events.
// - Corrupted task records fail closed with explicit diagnostics (never silently discarded/regenerated).
// - All persisted payloads are recursively sanitized to prevent secret leakage.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { LOCK_RANK, defaultCoordinationDir, withFileLock } = require('./file-lock.cjs');
const { applyOwnerOnlyAcl, writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { scrubSecrets } = require('./provider-credential-store.cjs');

const TASK_SCHEMA = 'maple.agent-task/1';
const EVENT_SCHEMA = 'maple.task-event/1';
const INDEX_SCHEMA = 'maple.agent-task-index/1';
const TASK_ID_RE = /^tsk_[a-f0-9]{16,32}$/;
const MAX_TASK_BYTES = 256 * 1024;
const MAX_EVENTS_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS_PER_TASK = 2000;
const MAX_TASKS = 500;
const REDACT_KEY = /(?:secret|token|password|passwd|credential|api[-_]?key|authorization|cookie|csrf|bootstrap)/i;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function sanitizeValue(val, depth = 0) {
  if (depth > 8) return '<depth_limit>';
  if (val === null || val === undefined) return val ?? null;
  if (typeof val === 'string') {
    const scrubbed = scrubSecrets(val).replace(/(?:msid_[a-f0-9]{16,}|mcsrf_[a-f0-9]{16,})/g, '<redacted>');
    return scrubbed.length > 4000 ? `${scrubbed.slice(0, 4000)}…` : scrubbed;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) {
    return val.slice(0, 100).map(item => sanitizeValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val).slice(0, 64)) {
      if (REDACT_KEY.test(k)) {
        out[k] = '<redacted>';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    obj.forEach(deepFreeze);
  } else {
    for (const k of Object.keys(obj)) deepFreeze(obj[k]);
  }
  return Object.freeze(obj);
}

function cloneRecord(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function defaultTasksDir(env = process.env) {
  return path.join(defaultCoordinationDir(env), 'agent-tasks');
}

function createTaskStore({
  coordinationDir = null,
  tasksDir = null,
  injectRename = null,
  now = () => Date.now()
} = {}) {
  const effectiveDir = tasksDir
    ? path.resolve(tasksDir)
    : path.join(coordinationDir ? path.resolve(coordinationDir) : defaultCoordinationDir(), 'agent-tasks');
  const lockPath = path.join(effectiveDir, 'tasks.lock');
  const indexPath = path.join(effectiveDir, 'idempotency-index.json');

  function ensureSafeDir() {
    if (fs.existsSync(effectiveDir)) {
      const st = fs.lstatSync(effectiveDir);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error('symlink_or_invalid_tasks_dir_rejected');
      }
      return;
    }
    fs.mkdirSync(effectiveDir, { recursive: true, mode: 0o700 });
    applyOwnerOnlyAcl(effectiveDir, { isDirectory: true });
  }

  ensureSafeDir();

  function withTaskLock(fn) {
    ensureSafeDir();
    return withFileLock({ lockPath, rank: LOCK_RANK.TASK_STORE }, fn);
  }

  function taskFilePath(taskId) {
    if (!TASK_ID_RE.test(String(taskId || ''))) {
      throw new Error('invalid_task_id');
    }
    return path.join(effectiveDir, `${taskId}.json`);
  }

  function eventsFilePath(taskId) {
    if (!TASK_ID_RE.test(String(taskId || ''))) {
      throw new Error('invalid_task_id');
    }
    return path.join(effectiveDir, `${taskId}.events.jsonl`);
  }

  function readIndexLocked() {
    if (!fs.existsSync(indexPath)) {
      return { schema: INDEX_SCHEMA, updatedAt: now(), keys: {} };
    }
    const st = fs.lstatSync(indexPath);
    if (st.isSymbolicLink()) throw new Error('symlink_task_index_rejected');
    if (!st.isFile() || st.size > MAX_TASK_BYTES * 2) throw new Error('task_index_corrupted');
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    } catch {
      throw new Error('task_index_corrupted');
    }
    if (!isPlainObject(parsed) || parsed.schema !== INDEX_SCHEMA || !isPlainObject(parsed.keys)) {
      throw new Error('task_index_corrupted');
    }
    return parsed;
  }

  function writeIndexLocked(indexObj) {
    const payload = JSON.stringify({
      schema: INDEX_SCHEMA,
      updatedAt: now(),
      keys: indexObj.keys
    }, null, 2) + '\n';
    writeAtomicProtectedFile(indexPath, payload, { injectRename });
  }

  function readTaskRaw(taskId) {
    const file = taskFilePath(taskId);
    if (!fs.existsSync(file)) return null;
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) throw new Error('symlink_task_record_rejected');
    if (!st.isFile() || st.size > MAX_TASK_BYTES) throw new Error('task_record_corrupted');
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error('task_record_corrupted');
    }
    if (
      !isPlainObject(parsed) ||
      parsed.schema !== TASK_SCHEMA ||
      parsed.taskId !== taskId ||
      typeof parsed.ownerClientId !== 'string' || !parsed.ownerClientId ||
      typeof parsed.status !== 'string' ||
      !Number.isInteger(parsed.version) || parsed.version < 1
    ) {
      throw new Error('task_record_corrupted');
    }
    return parsed;
  }

  /**
   * Reads events for a task. If `repairTrailing` is true (called under lock),
   * a truncated/corrupted final JSONL line (e.g., power loss mid-append) is
   * deterministically truncated while preserving all valid prior events.
   * Mid-file corruption throws `task_events_corrupted`.
   */
  function readEventsInternal(taskId, { afterSeq = 0, limit = 500, repairTrailing = false } = {}) {
    const file = eventsFilePath(taskId);
    if (!fs.existsSync(file)) {
      return { events: [], lastSeq: 0, repairedTrailing: false };
    }
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) throw new Error('symlink_task_events_rejected');
    if (!st.isFile() || st.size > MAX_EVENTS_BYTES) throw new Error('task_events_corrupted');

    const raw = fs.readFileSync(file, 'utf8');
    if (!raw) return { events: [], lastSeq: 0, repairedTrailing: false };

    const lines = raw.split(/\r?\n/);
    // Remove a single trailing empty element produced by a final newline.
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    const validLines = [];
    const parsedEvents = [];
    let lastSeq = 0;
    let repairedTrailing = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        if (i === lines.length - 1) {
          repairedTrailing = true;
          break;
        }
        throw new Error('task_events_corrupted');
      }
      if (
        !isPlainObject(ev) ||
        ev.schema !== EVENT_SCHEMA ||
        ev.taskId !== taskId ||
        !Number.isInteger(ev.seq) || ev.seq <= lastSeq ||
        typeof ev.type !== 'string'
      ) {
        if (i === lines.length - 1) {
          repairedTrailing = true;
          break;
        }
        throw new Error('task_events_corrupted');
      }
      lastSeq = ev.seq;
      validLines.push(line);
      parsedEvents.push(ev);
    }

    if (repairedTrailing && repairTrailing) {
      const cleanContent = validLines.length > 0 ? validLines.join('\n') + '\n' : '';
      writeAtomicProtectedFile(file, cleanContent, { injectRename });
    }

    const filtered = parsedEvents
      .filter(e => e.seq > afterSeq)
      .slice(0, Math.max(1, Math.min(Number(limit) || 500, MAX_EVENTS_PER_TASK)));

    return {
      events: filtered.map(e => deepFreeze(cloneRecord(e))),
      lastSeq,
      repairedTrailing
    };
  }

  function appendEventsLocked(taskId, newEvents) {
    if (!Array.isArray(newEvents) || newEvents.length === 0) return [];
    const file = eventsFilePath(taskId);
    const existing = readEventsInternal(taskId, { afterSeq: 0, limit: MAX_EVENTS_PER_TASK, repairTrailing: true });
    let nextSeq = existing.lastSeq;
    const materialized = [];
    const lines = [];

    for (const ev of newEvents) {
      nextSeq += 1;
      const record = {
        schema: EVENT_SCHEMA,
        seq: nextSeq,
        ts: now(),
        taskId,
        type: String(ev.type),
        payload: sanitizeValue(ev.payload ?? null)
      };
      materialized.push(deepFreeze(cloneRecord(record)));
      lines.push(JSON.stringify(record));
    }

    const fileExisted = fs.existsSync(file);
    if (fileExisted) {
      const st = fs.lstatSync(file);
      if (st.isSymbolicLink()) throw new Error('symlink_task_events_rejected');
      if (st.size + Buffer.byteLength(lines.join('\n') + '\n', 'utf8') > MAX_EVENTS_BYTES) {
        throw new Error('task_events_size_limit_exceeded');
      }
    }
    fs.appendFileSync(file, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    if (!fileExisted) {
      applyOwnerOnlyAcl(file, { isDirectory: false });
    }
    return materialized;
  }

  function writeTaskLocked(taskRecord) {
    const clean = sanitizeValue(taskRecord);
    clean.schema = TASK_SCHEMA;
    writeAtomicProtectedFile(taskFilePath(clean.taskId), JSON.stringify(clean, null, 2) + '\n', { injectRename });
    return deepFreeze(cloneRecord(clean));
  }

  function idempotencyCompositeKey(ownerClientId, source, requestKey) {
    return crypto.createHash('sha256')
      .update(`${ownerClientId}\0${source}\0${requestKey}`, 'utf8')
      .digest('hex');
  }

  /**
   * Atomically creates a task (or returns existing task on matching owner+source+requestKey+specHash,
   * or throws `idempotency_conflict` if specHash differs).
   */
  function createTaskAtomic({ taskRecord, initialEvents = [] }) {
    return withTaskLock(() => {
      ensureSafeDir();
      const index = readIndexLocked();

      if (taskRecord.requestKey) {
        const compKey = idempotencyCompositeKey(taskRecord.ownerClientId, taskRecord.source, taskRecord.requestKey);
        const existingRef = index.keys[compKey];
        if (existingRef) {
          if (existingRef.specHash !== taskRecord.specHash) {
            throw new Error('idempotency_conflict');
          }
          const existingTask = readTaskRaw(existingRef.taskId);
          if (!existingTask) {
            throw new Error('idempotency_task_missing');
          }
          return { created: false, task: deepFreeze(cloneRecord(existingTask)), events: [] };
        }
      }

      const existingFiles = fs.readdirSync(effectiveDir).filter(f => TASK_ID_RE.test(f.replace(/\.json$/, '')) && f.endsWith('.json'));
      if (existingFiles.length >= MAX_TASKS) {
        throw new Error('max_tasks_exceeded');
      }

      const appended = appendEventsLocked(taskRecord.taskId, initialEvents);
      const lastEventSeq = appended.length > 0 ? appended[appended.length - 1].seq : 0;
      const toSave = { ...taskRecord, lastEventSeq, version: 1 };
      const saved = writeTaskLocked(toSave);

      if (taskRecord.requestKey) {
        const compKey = idempotencyCompositeKey(taskRecord.ownerClientId, taskRecord.source, taskRecord.requestKey);
        index.keys[compKey] = { taskId: saved.taskId, specHash: saved.specHash, createdAt: saved.createdAt };
        writeIndexLocked(index);
      }

      return { created: true, task: saved, events: appended };
    });
  }

  /**
   * Atomically mutates an existing task record and appends events under LOCK_RANK.TASK_STORE.
   * `mutator(currentTask)` returns `{ nextTask, events }` or throws.
   */
  function mutateTaskAtomic(taskId, mutator) {
    return withTaskLock(() => {
      const current = readTaskRaw(taskId);
      if (!current) throw new Error('task_not_found');

      // Reconcile event log sequence before applying mutation so seq stays strictly consistent.
      const evState = readEventsInternal(taskId, { afterSeq: 0, limit: 1, repairTrailing: true });
      const baseTask = evState.lastSeq !== (current.lastEventSeq || 0)
        ? { ...current, lastEventSeq: evState.lastSeq }
        : current;

      const result = mutator(cloneRecord(baseTask));
      if (!result || !result.nextTask) {
        return { task: deepFreeze(cloneRecord(baseTask)), events: [] };
      }

      const appended = appendEventsLocked(taskId, result.events || []);
      const lastEventSeq = appended.length > 0
        ? appended[appended.length - 1].seq
        : (baseTask.lastEventSeq || 0);
      const toSave = {
        ...result.nextTask,
        taskId: current.taskId,
        ownerClientId: current.ownerClientId,
        version: current.version + 1,
        lastEventSeq,
        updatedAt: now()
      };
      const saved = writeTaskLocked(toSave);
      return { task: saved, events: appended };
    });
  }

  function getTask(taskId) {
    const rec = readTaskRaw(taskId);
    return rec ? deepFreeze(cloneRecord(rec)) : null;
  }

  function getEvents(taskId, { afterSeq = 0, limit = 500 } = {}) {
    const task = readTaskRaw(taskId);
    if (!task) throw new Error('task_not_found');
    const res = readEventsInternal(taskId, { afterSeq, limit, repairTrailing: false });
    return Object.freeze({
      taskId,
      events: res.events,
      lastSeq: res.lastSeq,
      hasMore: res.events.length > 0 && res.events[res.events.length - 1].seq < res.lastSeq
    });
  }

  /**
   * Lists all tasks, explicitly reporting any corrupted task files without discarding them.
   */
  function scanAllTasks() {
    ensureSafeDir();
    const entries = fs.readdirSync(effectiveDir, { withFileTypes: true });
    const tasks = [];
    const corrupted = [];

    for (const e of entries) {
      if (!e.name.endsWith('.json') || e.name === 'idempotency-index.json') continue;
      const baseId = e.name.slice(0, -5);
      if (!TASK_ID_RE.test(baseId)) continue;
      try {
        const rec = readTaskRaw(baseId);
        if (rec) tasks.push(deepFreeze(cloneRecord(rec)));
      } catch (err) {
        corrupted.push({ taskId: baseId, reason: err?.message || 'task_record_corrupted' });
      }
    }

    tasks.sort((a, b) => (b.updatedAt - a.updatedAt) || b.taskId.localeCompare(a.taskId));
    return Object.freeze({ tasks: Object.freeze(tasks), corrupted: Object.freeze(corrupted) });
  }

  return Object.freeze({
    tasksDir: effectiveDir,
    lockPath,
    indexPath,
    withTaskLock,
    createTaskAtomic,
    mutateTaskAtomic,
    getTask,
    getEvents,
    scanAllTasks,
    taskFilePath,
    eventsFilePath
  });
}

module.exports = {
  TASK_SCHEMA,
  EVENT_SCHEMA,
  INDEX_SCHEMA,
  TASK_ID_RE,
  defaultTasksDir,
  sanitizeValue,
  createTaskStore
};
