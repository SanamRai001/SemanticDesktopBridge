'use strict';
// Targeted repository identity resolution, independent of authorization.
// Discovering or validating an exact checkout NEVER grants edit, test, or command authority.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const volumePolicy = require('./volume-policy.cjs');

const run = promisify(execFile);
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
const equal = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const reply = (status, reason = null, extra = {}) => ({ schema: 'maple.project-selection/1', status, reason, ...extra });

function canonicalDirectory(input, opts = {}) {
  return volumePolicy.validateRepositoryPath(input, opts);
}

function environment() {
  const allow = new Set([
    'path', 'pathext', 'systemroot', 'windir', 'systemdrive', 'comspec',
    'home', 'userprofile', 'homedrive', 'homepath', 'appdata', 'localappdata',
    'temp', 'tmp', 'programfiles', 'programfiles(x86)', 'programw6432'
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => allow.has(k.toLowerCase())));
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' };
}

async function git(root, args) {
  const r = await run('git', ['-C', root, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 3500,
    maxBuffer: 16384,
    env: environment()
  });
  return r.stdout.trim();
}

function safeRemote(raw) {
  try {
    const url = new URL(raw.startsWith('git@github.com:') ? 'https://github.com/' + raw.slice('git@github.com:'.length) : raw);
    if (!['https:', 'ssh:'].includes(url.protocol) || url.hostname.toLowerCase() !== 'github.com' || url.password ||
      (url.username && !(url.protocol === 'ssh:' && url.username === 'git')) || url.search || url.hash) return null;
    const id = 'github.com' + url.pathname.replace(/\.git$/, '').replace(/\/$/, '');
    return /^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

function createProjectSelection({ repoConfig, discovery, refresh, gitRead = git, driveProbe } = {}) {
  if (!plain(repoConfig?.repositories) || typeof discovery?.identifier !== 'function' ||
    typeof refresh !== 'function') throw TypeError('trusted_project_dependencies_required');
  let pending = false, closed = false;
  const automaticIds = new Set();

  function policyOpts() {
    return {
      allowRemovable: repoConfig.discovery?.allowRemovableDrives === true,
      exclusions: Array.isArray(repoConfig.discovery?.exclusions) ? repoConfig.discovery.exclusions : [],
      ...(driveProbe ? { driveProbe } : {})
    };
  }

  async function inspect(input) {
    if (repoConfig.discovery?.enabled === false) throw Error('project_discovery_disabled');
    const dir = canonicalDirectory(input, policyOpts());
    const dot = fs.lstatSync(path.join(dir, '.git'));
    if (dot.isSymbolicLink() || !(dot.isDirectory() || dot.isFile())) throw Error('invalid_git_metadata');
    const top = path.resolve((await gitRead(dir, ['rev-parse', '--show-toplevel'])).replaceAll('/', path.sep));
    if (!equal(top, dir)) throw Error('not_exact_git_checkout');
    const branch = await gitRead(dir, ['branch', '--show-current']);
    const head = await gitRead(dir, ['rev-parse', 'HEAD']);
    if (!/^[a-f0-9]{40}$/.test(head)) throw Error('git_head_unverified');
    let remote = null;
    try { remote = safeRemote(await gitRead(dir, ['remote', 'get-url', 'origin'])); } catch {}
    let clean = null;
    try { clean = (await gitRead(dir, ['status', '--porcelain'])).length === 0; } catch {}
    const existing = Object.entries(repoConfig.repositories).find(([, v]) => typeof v.path === 'string' && equal(path.resolve(v.path), dir));
    if (existing && existing[1].expectedRemote && remote?.toLowerCase() !== existing[1].expectedRemote.toLowerCase()) {
      throw Error('remote_identity_mismatch');
    }
    return {
      id: existing?.[0] || discovery.identifier(dir),
      name: path.basename(dir),
      path: dir,
      branch,
      head,
      remote,
      clean,
      registered: !!existing,
      readAccess: 'AVAILABLE',
      editAuthorization: 'RANK_2_REQUIRED_PER_REPO_BRANCH',
      testAuthorization: 'FRESH_EXACT_APPROVAL_REQUIRED'
    };
  }

  async function resolve(input) {
    if (closed || pending) return reply('BLOCKED', 'project_resolution_unavailable');
    pending = true;
    try {
      let before;
      try { before = await inspect(input); } catch (e) {
        return reply('BLOCKED', e.code === 'ENOENT' ? 'checkout_or_git_metadata_missing' : /^[a-z_]{1,80}$/.test(e.message) ? e.message : 'git_identity_unverified');
      }
      if (closed) return reply('BLOCKED', 'project_resolution_unavailable');
      if (before.registered) return reply('OK', null, { project: before, executionAuthorized: false, configStatus: repoConfig.configStatus || null });
      if (automaticIds.size >= 256) return reply('BLOCKED', 'project_identity_cache_limit');
      if (Object.hasOwn(repoConfig.repositories, before.id)) return reply('BLOCKED', 'project_id_collision');
      // Internal routing metadata only. Existing gateway policy decides every
      // operation; resolving a path never calls or satisfies an approval.
      repoConfig.repositories[before.id] = { path: before.path, ...(before.remote ? { expectedRemote: before.remote } : {}) };
      try { await refresh(); } catch { delete repoConfig.repositories[before.id]; return reply('BLOCKED', 'registry_refresh_failed'); }
      automaticIds.add(before.id);
      return reply('OK', null, {
        project: { ...before, registered: true },
        persistence: 'GATEWAY_PROCESS_ONLY',
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null
      });
    } finally {
      pending = false;
    }
  }

  async function handle(x) {
    if (!plain(x)) return reply('BLOCKED', 'invalid_project_selection');
    if (x.action === 'find') {
      const keys = Object.keys(x);
      if (keys.some(k => !['action', 'query', 'refresh'].includes(k)) || typeof x.query !== 'string') {
        return reply('BLOCKED', 'invalid_project_selection');
      }
      if (closed) return reply('BLOCKED', 'project_resolution_unavailable');
      if (typeof discovery.findRepositories !== 'function') return reply('BLOCKED', 'find_unavailable');
      const res = discovery.findRepositories(x.query, repoConfig.discovery, {
        refresh: x.refresh === true,
        ...(driveProbe ? { driveProbe } : {})
      });
      return reply(res.status, res.reason || null, {
        ...res,
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null,
        configWarning: repoConfig.configWarning || null
      });
    }
    if (Object.keys(x).sort().join(',') !== 'action,path' || !['lookup', 'select'].includes(x.action)) {
      return reply('BLOCKED', 'invalid_project_selection');
    }
    if (x.action === 'select') return resolve(x.path);
    if (closed) return reply('BLOCKED', 'project_resolution_unavailable');
    try {
      return reply('OK', null, {
        project: await inspect(x.path),
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null,
        configWarning: repoConfig.configWarning || null
      });
    } catch (e) {
      return reply('BLOCKED', e.code === 'ENOENT' ? 'checkout_or_git_metadata_missing' : /^[a-z_]{1,80}$/.test(e.message) ? e.message : 'git_identity_unverified');
    }
  }

  return Object.freeze({ handle, resolve, shutdown: () => { closed = true; } });
}

// Per-client repository overlay manager (Milestone 2.3.1).
// Base startup repositories are snapshotted & deeply frozen so HTTP clients NEVER mutate
// shared repoConfig.repositories. Overlays are keyed by authenticated clientId (independent
// of MCP sessionId, so disconnecting one session never clears another session of the same client).
function createClientOverlayManager({
  repoConfig,
  discovery,
  gitRead = git,
  driveProbe,
  maxPerClient = 64,
  entryTtlMs = 2 * 60 * 60 * 1000,
  now = () => Date.now()
} = {}) {
  if (!plain(repoConfig?.repositories) || typeof discovery?.identifier !== 'function') {
    throw TypeError('trusted_overlay_dependencies_required');
  }
  const baseSnapshot = Object.freeze(
    Object.fromEntries(
      Object.entries(repoConfig.repositories)
        .filter(([, v]) => v && typeof v.path === 'string')
        .map(([k, v]) => [k, Object.freeze({ path: v.path, ...(v.expectedRemote ? { expectedRemote: v.expectedRemote } : {}) })])
    )
  );
  const overlays = new Map();
  const clientGenerations = new Map();
  const clientEpochs = new Map();
  const inFlight = new Map(); // `${clientId}\0${normalizedTarget}` -> { promise, epoch }
  let closed = false;

  function bumpClientEpoch(clientId) {
    clientEpochs.set(clientId, (clientEpochs.get(clientId) || 0) + 1);
  }

  function normalizeTargetKey(input) {
    if (typeof input !== 'string') return null;
    const trimmed = input.trim();
    if (!trimmed || trimmed.includes('\0')) return null;
    const resolved = path.resolve(trimmed);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  function awaitWithCancel(promise, { signal = null, timeoutMs = null } = {}) {
    if (!signal && !(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
      return promise;
    }
    if (signal?.aborted) {
      return Promise.resolve({ ok: false, reason: 'project_resolution_cancelled' });
    }
    return new Promise(resolve => {
      let settled = false;
      let timer = null;
      const done = val => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve(val);
      };
      const onAbort = signal ? () => done({ ok: false, reason: 'project_resolution_cancelled' }) : null;
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => done({ ok: false, reason: 'project_resolution_timed_out' }), timeoutMs);
        timer.unref?.();
      }
      promise.then(done, () => done({ ok: false, reason: 'git_identity_unverified' }));
    });
  }

  function policyOpts() {
    return {
      allowRemovable: repoConfig.discovery?.allowRemovableDrives === true,
      exclusions: Array.isArray(repoConfig.discovery?.exclusions) ? repoConfig.discovery.exclusions : [],
      ...(driveProbe ? { driveProbe } : {})
    };
  }

  function pruneClient(clientId, currentNow = now()) {
    const map = overlays.get(clientId);
    if (!map) return;
    for (const [id, entry] of map) {
      if (currentNow - entry.updatedAt > entryTtlMs) {
        map.delete(id);
      }
    }
    if (map.size === 0) overlays.delete(clientId);
  }

  async function inspectForClient(clientId, input) {
    if (repoConfig.discovery?.enabled === false) throw Error('project_discovery_disabled');
    const dir = canonicalDirectory(input, policyOpts());
    const dot = fs.lstatSync(path.join(dir, '.git'));
    if (dot.isSymbolicLink() || !(dot.isDirectory() || dot.isFile())) throw Error('invalid_git_metadata');
    const top = path.resolve((await gitRead(dir, ['rev-parse', '--show-toplevel'])).replaceAll('/', path.sep));
    if (!equal(top, dir)) throw Error('not_exact_git_checkout');
    const branch = await gitRead(dir, ['branch', '--show-current']);
    const head = await gitRead(dir, ['rev-parse', 'HEAD']);
    if (!/^[a-f0-9]{40}$/.test(head)) throw Error('git_head_unverified');
    let remote = null;
    try { remote = safeRemote(await gitRead(dir, ['remote', 'get-url', 'origin'])); } catch {}
    let clean = null;
    try { clean = (await gitRead(dir, ['status', '--porcelain'])).length === 0; } catch {}

    pruneClient(clientId);
    const clientMap = overlays.get(clientId);
    const existingBase = Object.entries(baseSnapshot).find(([, v]) => equal(path.resolve(v.path), dir));
    const existingOverlay = clientMap ? [...clientMap.entries()].find(([, v]) => equal(path.resolve(v.path), dir)) : null;
    const existing = existingOverlay || existingBase;
    if (existing && existing[1].expectedRemote && remote?.toLowerCase() !== existing[1].expectedRemote.toLowerCase()) {
      throw Error('remote_identity_mismatch');
    }
    return {
      id: existing?.[0] || discovery.identifier(dir),
      name: path.basename(dir),
      path: dir,
      branch,
      head,
      remote,
      clean,
      registered: !!existing,
      readAccess: 'AVAILABLE',
      editAuthorization: 'RANK_2_REQUIRED_PER_REPO_BRANCH',
      testAuthorization: 'FRESH_EXACT_APPROVAL_REQUIRED'
    };
  }

  async function resolveForClient(clientId, input, { admitCommit = null, signal = null, timeoutMs = null } = {}) {
    if (typeof clientId !== 'string' || !clientId.trim()) return reply('BLOCKED', 'invalid_client_id');
    if (closed) return reply('BLOCKED', 'project_resolution_unavailable');

    const startEpoch = clientEpochs.get(clientId) || 0;
    const targetKey = normalizeTargetKey(input);
    const flightKey = targetKey !== null ? `${clientId}\0${targetKey}` : null;

    let flight = flightKey !== null ? inFlight.get(flightKey) : null;
    if (!flight || flight.epoch !== startEpoch) {
      const inspectPromise = (async () => {
        try {
          const before = await inspectForClient(clientId, input);
          return { ok: true, before };
        } catch (e) {
          const reason = e?.code === 'ENOENT'
            ? 'checkout_or_git_metadata_missing'
            : /^[a-z_]{1,80}$/.test(e?.message || '') ? e.message : 'git_identity_unverified';
          return { ok: false, reason };
        }
      })();
      const entry = { promise: inspectPromise, epoch: startEpoch };
      if (flightKey !== null) {
        inFlight.set(flightKey, entry);
        inspectPromise.finally(() => {
          if (inFlight.get(flightKey) === entry) {
            inFlight.delete(flightKey);
          }
        });
      }
      flight = entry;
    }

    const result = await awaitWithCancel(flight.promise, { signal, timeoutMs });
    if (!result || !result.ok) {
      return reply('BLOCKED', result?.reason || 'git_identity_unverified');
    }
    if (closed || (clientEpochs.get(clientId) || 0) !== startEpoch) {
      return reply('BLOCKED', 'project_resolution_unavailable');
    }

    const before = result.before;
    const commit = () => {
      pruneClient(clientId);
      let clientMap = overlays.get(clientId);
      if (Object.hasOwn(baseSnapshot, before.id)) {
        return reply('OK', null, { project: { ...before, registered: true }, persistence: 'BASE_IMMUTABLE', executionAuthorized: false, configStatus: repoConfig.configStatus || null });
      }
      if (clientMap && clientMap.has(before.id)) {
        const cur = clientMap.get(before.id);
        clientMap.set(before.id, { ...cur, updatedAt: now() });
        return reply('OK', null, { project: { ...before, registered: true }, persistence: 'CLIENT_OVERLAY_ONLY', executionAuthorized: false, configStatus: repoConfig.configStatus || null });
      }
      if (!clientMap) {
        clientMap = new Map();
        overlays.set(clientId, clientMap);
      }
      if (clientMap.size >= maxPerClient) {
        return reply('BLOCKED', 'client_project_overlay_limit');
      }
      clientMap.set(before.id, {
        id: before.id,
        path: before.path,
        expectedRemote: before.remote || null,
        updatedAt: now()
      });
      return reply('OK', null, {
        project: { ...before, registered: true },
        persistence: 'CLIENT_OVERLAY_ONLY',
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null
      });
    };
    if (typeof admitCommit === 'function') {
      const res = admitCommit(commit);
      if (!res || res.admitted !== true) {
        return reply('BLOCKED', res?.reason || 'client_not_active');
      }
      return res.value;
    }
    return commit();
  }

  async function handleForClient(clientId, x, { admitCommit = null } = {}) {
    if (!plain(x)) return reply('BLOCKED', 'invalid_project_selection');
    if (x.action === 'find') {
      const keys = Object.keys(x);
      if (keys.some(k => !['action', 'query', 'refresh'].includes(k)) || typeof x.query !== 'string') {
        return reply('BLOCKED', 'invalid_project_selection');
      }
      if (closed) return reply('BLOCKED', 'project_resolution_unavailable');
      if (typeof discovery.findRepositories !== 'function') return reply('BLOCKED', 'find_unavailable');
      const res = discovery.findRepositories(x.query, repoConfig.discovery, {
        refresh: x.refresh === true,
        ...(driveProbe ? { driveProbe } : {})
      });
      return reply(res.status, res.reason || null, {
        ...res,
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null,
        configWarning: repoConfig.configWarning || null
      });
    }
    if (Object.keys(x).sort().join(',') !== 'action,path' || !['lookup', 'select'].includes(x.action)) {
      return reply('BLOCKED', 'invalid_project_selection');
    }
    if (x.action === 'select') return resolveForClient(clientId, x.path, { admitCommit });
    if (closed) return reply('BLOCKED', 'project_resolution_unavailable');
    try {
      return reply('OK', null, {
        project: await inspectForClient(clientId, x.path),
        executionAuthorized: false,
        configStatus: repoConfig.configStatus || null,
        configWarning: repoConfig.configWarning || null
      });
    } catch (e) {
      return reply('BLOCKED', e.code === 'ENOENT' ? 'checkout_or_git_metadata_missing' : /^[a-z_]{1,80}$/.test(e.message) ? e.message : 'git_identity_unverified');
    }
  }

  function lookup(clientId, repoId) {
    if (typeof repoId !== 'string' || !repoId) return null;
    pruneClient(clientId);
    const clientMap = overlays.get(clientId);
    if (clientMap && clientMap.has(repoId)) {
      const e = clientMap.get(repoId);
      return Object.freeze({ id: repoId, path: e.path, expectedRemote: e.expectedRemote || null });
    }
    if (Object.hasOwn(baseSnapshot, repoId)) {
      const b = baseSnapshot[repoId];
      return Object.freeze({ id: repoId, path: b.path, expectedRemote: b.expectedRemote || null });
    }
    return null;
  }

  function clearClient(clientId) {
    bumpClientEpoch(clientId);
    clientGenerations.delete(clientId);
    const existed = overlays.delete(clientId);
    return { cleared: existed, clientId };
  }

  function syncClientGeneration(clientId, generation) {
    if (typeof clientId !== 'string' || !clientId || !Number.isInteger(generation) || generation < 1) {
      return { cleared: false };
    }
    const prev = clientGenerations.get(clientId);
    if ((prev !== undefined && prev !== generation) || (prev === undefined && overlays.has(clientId))) {
      bumpClientEpoch(clientId);
      overlays.delete(clientId);
      clientGenerations.set(clientId, generation);
      return { cleared: true, previousGeneration: prev ?? null, generation };
    }
    clientGenerations.set(clientId, generation);
    return { cleared: false, generation };
  }

  function pruneInactiveClients(isActiveFn) {
    if (typeof isActiveFn !== 'function') return 0;
    let cleared = 0;
    for (const clientId of [...overlays.keys()]) {
      if (!isActiveFn(clientId)) {
        bumpClientEpoch(clientId);
        overlays.delete(clientId);
        clientGenerations.delete(clientId);
        cleared += 1;
      }
    }
    return cleared;
  }

  function clearAll() {
    const count = overlays.size;
    for (const clientId of [...overlays.keys(), ...clientEpochs.keys()]) {
      bumpClientEpoch(clientId);
    }
    overlays.clear();
    clientGenerations.clear();
    return { clearedClients: count };
  }

  function getClientOverlayCount(clientId) {
    pruneClient(clientId);
    return overlays.get(clientId)?.size ?? 0;
  }

  return Object.freeze({
    baseSnapshot,
    resolveForClient,
    handleForClient,
    lookup,
    clearClient,
    syncClientGeneration,
    pruneInactiveClients,
    clearAll,
    getClientOverlayCount,
    shutdown: () => { closed = true; overlays.clear(); clientGenerations.clear(); inFlight.clear(); }
  });
}

module.exports = { createProjectSelection, createClientOverlayManager, canonicalDirectory, safeRemote };
