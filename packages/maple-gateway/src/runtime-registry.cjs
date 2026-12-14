#!/usr/bin/env node
'use strict';
// Runtime Registry for Maple Unified Local Supervisor (Runtime Lifecycle & Self-Recovery P0 Stage 1).
// Persists ownership/identity/lifecycle facts for the supervisor-owned runtime tree under
// %LOCALAPPDATA%\Maple\bridge\handover-unified\runtime-current.json.
//
// Security & safety invariants:
// - Records PIDs, PPIDs, ports, versions, roles and lifecycle states ONLY. Never environment
//   variables, command-line arguments, tokens, credentials or secrets. Forbidden field names
//   are rejected on write and invalidate a file on read.
// - Writes are atomic (temp file + owner-only ACL, then rename) so a reader never observes a
//   partially written file, and a leftover temp file never becomes visible state.
// - Reads fail closed: missing, malformed, oversized, symlinked, schema-mismatched, or
//   forbidden-field files return null rather than throwing or guessing.
// - The registry is informational. It is NEVER authority to terminate or signal a process;
//   recovery acts only on live child handles held by the supervisor.
// - Concurrent writers cannot silently overwrite newer state: every write is a guarded
//   generation bump; stale writers are rejected.

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { writeAtomicProtectedFile } = require('./hub-tokens.cjs');
const { LOCK_RANK, isPidDead, withFileLock } = require('./file-lock.cjs');
const { isSupervisorOwnerGone } = require('./process-identity.cjs');

const SCHEMA = 'maple.runtime/1';
const MAX_RECORD_BYTES = 65536;
const RUN_ID_RE = /^[0-9a-f]{16,64}$/;
const ROLES = new Set(['supervisor', 'hub', 'ui', 'tunnel', 'native-child']);
const LIFECYCLES = new Set(['STARTING', 'RUNNING', 'RESTARTING', 'DEGRADED', 'STOPPING', 'STOPPED']);
const COMPONENT_KEYS = new Set(['role', 'pid', 'ppid', 'spawnedAtMs', 'port', 'version', 'entry', 'lifecycle']);
const RECORD_KEYS = new Set(['schema', 'runId', 'startedAtMs', 'updatedAtMs', 'generation', 'supervisorPid', 'components']);
const FORBIDDEN_FIELD_RE = /^(?:token|tokens|secret|secrets|password|passphrase|apikey|api_key|api-key|credential|credentials|privatekey|private_key|authorization|cookie|cookies|sessionid|session_id|commandline|cmdline|argv|args|env|environment|runtimekey)$/i;

function defaultRuntimeRegistryFile(stateDir) {
  return path.join(stateDir, 'runtime-current.json');
}

function assertNoForbiddenFields(value, trail = '$') {
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenFields(value[i], `${trail}[${i}]`);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_FIELD_RE.test(key)) throw new Error(`forbidden_field:${trail}.${key}`);
    assertNoForbiddenFields(value[key], `${trail}.${key}`);
  }
}

function validateComponent(comp) {
  if (comp === null || typeof comp !== 'object' || Array.isArray(comp)) return null;
  const keys = Object.keys(comp).sort().join(',');
  if (keys !== Array.from(COMPONENT_KEYS).sort().join(',')) return null;
  if (!ROLES.has(comp.role)) return null;
  if (!Number.isSafeInteger(comp.pid) || comp.pid <= 0) return null;
  if (!Number.isSafeInteger(comp.ppid) || comp.ppid < 0) return null;
  if (!Number.isFinite(comp.spawnedAtMs)) return null;
  if (comp.port !== null && comp.port !== undefined && (!Number.isInteger(comp.port) || comp.port < 0 || comp.port > 65535)) return null;
  if (comp.version !== null && comp.version !== undefined && (typeof comp.version !== 'string' || comp.version.length > 64)) return null;
  if (typeof comp.entry !== 'string' || comp.entry.length === 0 || comp.entry.length > 200 || comp.entry.includes('/') || comp.entry.includes('\\')) return null;
  if (!LIFECYCLES.has(comp.lifecycle)) return null;
  return comp;
}

function validateRecord(raw) {
  try {
    assertNoForbiddenFields(raw);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = Object.keys(raw).sort().join(',');
  if (keys !== Array.from(RECORD_KEYS).sort().join(',')) return null;
  if (raw.schema !== SCHEMA) return null;
  if (typeof raw.runId !== 'string' || !RUN_ID_RE.test(raw.runId)) return null;
  if (!Number.isFinite(raw.startedAtMs) || !Number.isFinite(raw.updatedAtMs)) return null;
  if (!Number.isInteger(raw.generation) || raw.generation < 1) return null;
  if (!Number.isSafeInteger(raw.supervisorPid) || raw.supervisorPid <= 0) return null;
  if (!Array.isArray(raw.components) || raw.components.length < 1 || raw.components.length > 8) return null;
  const roles = new Set();
  for (const comp of raw.components) {
    const validated = validateComponent(comp);
    if (!validated) return null;
    if (roles.has(validated.role)) return null;
    roles.add(validated.role);
  }
  return raw;
}

function createRuntimeRegistry({
  stateDir,
  file = null,
  writeAtomic = writeAtomicProtectedFile,
  lstat = fs.lstatSync,
  readFile = fs.readFileSync,
  now = () => Date.now(),
  isPidDeadFn = isSupervisorOwnerGone
} = {}) {
  const registryFile = file || defaultRuntimeRegistryFile(stateDir);

  function read() {
    let st;
    try {
      st = lstat(registryFile);
    } catch {
      return null;
    }
    if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_RECORD_BYTES) return null;
    let raw;
    try {
      raw = JSON.parse(readFile(registryFile, 'utf8'));
    } catch {
      return null;
    }
    return validateRecord(raw);
  }

  function write(record, { expectGeneration = null } = {}) {
    try {
      return withFileLock({
        lockPath: registryFile + '.lock',
        rank: LOCK_RANK.RUNTIME_REGISTRY,
        lockTimeoutMs: 2000,
        staleLockMs: 10000,
        isPidDeadFn
      }, () => {
        const current = read();
        if (expectGeneration !== null) {
          if (!current) return { ok: false, reason: 'registry_missing', generation: null };
          if (current.generation !== expectGeneration) {
            return { ok: false, reason: 'stale_generation', generation: current.generation };
          }
        }
        if (current && current.runId && record.runId && current.runId !== record.runId) {
          let previousSupervisorDead = false;
          try {
            previousSupervisorDead = isPidDeadFn(current.supervisorPid) === true;
          } catch {
            // Unknown liveness is treated as alive: never steal an uncertain owner's registry.
            previousSupervisorDead = false;
          }
          if (!previousSupervisorDead) {
            return { ok: false, reason: 'run_id_conflict', generation: current.generation };
          }
        }
        const generation = (current?.generation ?? 0) + 1;
        const next = { ...record, schema: SCHEMA, updatedAtMs: now(), generation };
        try {
          assertNoForbiddenFields(next);
        } catch (err) {
          return { ok: false, reason: err?.message || 'forbidden_field' };
        }
        if (!validateRecord(next)) return { ok: false, reason: 'invalid_record' };
        let serialized;
        try {
          serialized = JSON.stringify(next, null, 2) + '\n';
        } catch {
          return { ok: false, reason: 'serialize_failed' };
        }
        try {
          writeAtomic(registryFile, serialized);
        } catch (err) {
          return { ok: false, reason: 'write_failed', message: err?.message || 'registry_write_exception' };
        }
        return { ok: true, generation, runId: next.runId };
      });
    } catch (err) {
      return {
        ok: false,
        reason: err?.message === 'file_lock_timeout' ? 'registry_lock_timeout' : 'registry_lock_failed',
        message: err?.message || 'registry_lock_exception'
      };
    }
  }
  function update(updater, expectGeneration) {
    const current = read();
    if (!current) return { ok: false, reason: 'registry_missing', generation: null };
    if (expectGeneration !== current.generation) {
      return { ok: false, reason: 'stale_generation', generation: current.generation };
    }
    let next;
    try {
      next = updater(current);
    } catch {
      return { ok: false, reason: 'update_threw', generation: current.generation };
    }
    if (!next) return { ok: false, reason: 'no_update', generation: current.generation };
    return write(next, { expectGeneration });
  }

  function createRecord({ runId, startedAtMs, supervisorPid = process.pid, components = [] } = {}) {
    return { runId, startedAtMs, supervisorPid, components };
  }

  return Object.freeze({
    SCHEMA,
    file: registryFile,
    read,
    write,
    update,
    createRecord,
    validateRecord,
    validateComponent,
    assertNoForbiddenFields,
    defaultRuntimeRegistryFile
  });
}

function randomRunId() {
  return randomBytes(12).toString('hex');
}

module.exports = {
  SCHEMA,
  MAX_RECORD_BYTES,
  FORBIDDEN_FIELD_RE,
  defaultRuntimeRegistryFile,
  createRuntimeRegistry,
  validateRecord,
  validateComponent,
  assertNoForbiddenFields,
  randomRunId
};
