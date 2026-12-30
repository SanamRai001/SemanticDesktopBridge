'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const {
  normalizeAppStem,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
} = require('../rank3-control-grant.cjs');
const { redactSensitiveText } = require('./freefall-bridge.cjs');

const DEFAULT_NOCA_PORT = 18000;
const LOOPBACK_HOST = '127.0.0.1';
const SUPPORTED_ACTION_TYPES = new Set([
  'click',
  'move',
  'drag',
  'scroll',
  'type',
  'key',
  'hotkey',
]);
const STALE_OBSERVATION_CODES = new Set([
  'state_stale',
  'state_expired',
  'state_not_found',
  'visual_target_stale',
  'visual_target_occluded',
  'visual_geometry_changed',
  'visual_focus_precondition_failed',
  'target_gone',
  'root_gone',
  'root_not_found',
  'native_look_stale',
  'wrong_service_instance',
]);
const CLEANUP_SEVERITY = {
  not_needed: 0,
  completed: 1,
  partial: 2,
  failed: 3,
  unknown: 4,
};

const UIPI_ELEVATION_ERROR_CODE = 'elevated_window_blocked_by_uipi';
const UIPI_ELEVATION_MESSAGE = 'Target window is elevated or on a secure desktop (Windows UIPI blocks SendInput). Perform this step manually or run the app non-elevated.';
const UIPI_ELEVATION_RE = /access\s+denied|0x80070005|higher[- ]integrity|secure\s+desktop|\buipi\b|\bprivilege\b/i;

function isElevationOrUipiError(value) {
  if (!value) return false;
  return UIPI_ELEVATION_RE.test(String(value));
}

function worstCleanupStatus(a, b) {
  const normA = typeof a === 'string' && Object.hasOwn(CLEANUP_SEVERITY, a) ? a : 'unknown';
  const normB = typeof b === 'string' && Object.hasOwn(CLEANUP_SEVERITY, b) ? b : 'unknown';
  return CLEANUP_SEVERITY[normA] >= CLEANUP_SEVERITY[normB] ? normA : normB;
}

function normalizeStringList(value, errCode = 'invalid_string_filter') {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string') {
        throw new Error(errCode);
      }
      const trimmed = item.trim().toLowerCase();
      if (trimmed.length > 0) {
        out.push(trimmed);
      }
    }
    return out;
  }
  throw new Error(errCode);
}

function matchesContains(haystack, filterList) {
  if (!Array.isArray(filterList) || filterList.length === 0) return true;
  const hay = String(haystack || '').toLowerCase();
  return filterList.every((needle) => hay.includes(needle));
}

function matchesNotContains(haystack, filterList) {
  if (!Array.isArray(filterList) || filterList.length === 0) return true;
  const hay = String(haystack || '').toLowerCase();
  return !filterList.some((needle) => hay.includes(needle));
}

function resolveNocaPackageDir() {
  return path.resolve(__dirname, '..', '..', '..', 'maple-noca-desktop');
}

function resolveRuntimeDir() {
  const base = process.env.MAPLE_NOCA_STATE_DIR
    || (process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Maple', 'noca')
      : path.join(os.homedir(), '.maple', 'noca'));
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function findOpenSslBinary() {
  if (process.env.MAPLE_OPENSSL_BIN && fs.existsSync(process.env.MAPLE_OPENSSL_BIN)) {
    return process.env.MAPLE_OPENSSL_BIN;
  }
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
      'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe',
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  return 'openssl';
}

function findPythonBinary(packageDir) {
  if (process.env.MAPLE_NOCA_PYTHON && fs.existsSync(process.env.MAPLE_NOCA_PYTHON)) {
    return process.env.MAPLE_NOCA_PYTHON;
  }
  const winVenv = path.join(packageDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(packageDir, '.venv', 'bin', 'python');
  if (fs.existsSync(nixVenv)) return nixVenv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function ensureTlsAndToken(runtimeDir) {
  const certFile = path.join(runtimeDir, 'cert.pem');
  const keyFile = path.join(runtimeDir, 'key.pem');
  const tokenFile = path.join(runtimeDir, 'token.txt');

  if (!fs.existsSync(certFile) || !fs.existsSync(keyFile)) {
    const openssl = findOpenSslBinary();
    execFileSync(
      openssl,
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', keyFile,
        '-out', certFile,
        '-days', '365',
        '-subj', '/CN=127.0.0.1',
        '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { stdio: 'pipe', windowsHide: true },
    );
  }

  if (!fs.existsSync(tokenFile)) {
    const token = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  }

  return {
    certFile,
    keyFile,
    tokenFile,
    caPem: fs.readFileSync(certFile),
    token: fs.readFileSync(tokenFile, 'utf8').trim(),
  };
}

function sanitizeRoot(root) {
  if (!root || typeof root !== 'object') return null;
  const rawApp = root.owner || root.app_name || root.application_id || '';
  const stem = normalizeAppStem(rawApp);
  const blocked = Boolean(root.blocked) || Boolean(stem && (isBlockedPasswordApp(stem) || isBlockedInteractiveApp(stem)));
  return {
    root_id: root.root_id || null,
    root_generation: root.root_generation ?? null,
    kind: root.kind || null,
    provider: root.provider || null,
    app: stem || null,
    application_id: rawApp || null,
    title: blocked ? '[REDACTED]' : redactSensitiveText(root.title || '', 160),
    pid: root.pid ?? null,
    bounds: root.bounds || null,
    active: Boolean(root.active),
    focused: Boolean(root.focused),
    transient: Boolean(root.transient),
    capabilities: Array.isArray(root.capabilities) ? root.capabilities : [],
    blocked,
  };
}

function unwrapField(field) {
  if (field === null || field === undefined) return '';
  if (typeof field === 'string') return field;
  if (typeof field === 'object' && field.status === 'present' && typeof field.value === 'string') {
    return field.value;
  }
  return '';
}

function sanitizeNodes(nodes, detail = 'controls_only') {
  if (!Array.isArray(nodes)) return [];
  const out = [];
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    const role = String(n.role || n.control_type || '').toLowerCase();
    const rawName = unwrapField(n.name);
    const item = {
      ref: n.ref || null,
      depth: typeof n.depth === 'number' ? n.depth : null,
      role: role || null,
      name: redactSensitiveText(rawName, 120),
      bounds: n.bounds || null,
      states: Array.isArray(n.states) ? n.states : [],
      actions: Array.isArray(n.actions) ? n.actions : [],
    };
    if (detail === 'full') {
      const val = unwrapField(n.value);
      const desc = unwrapField(n.description);
      const txt = unwrapField(n.text);
      item.value = val ? redactSensitiveText(val, 120) : null;
      item.description = desc ? redactSensitiveText(desc, 160) : null;
      item.text = txt ? redactSensitiveText(txt, 160) : null;
    }
    out.push(item);
    if (out.length >= 250) break;
  }
  return out;
}

function createNocaDesktopController({
  packageDir = resolveNocaPackageDir(),
  runtimeDir = resolveRuntimeDir(),
  defaultPort = Number(process.env.MAPLE_NOCA_PORT) || DEFAULT_NOCA_PORT,
  controlGrant = null,
  controlGrantProvider = null,
  controlGrantReader = null,
} = {}) {
  let proc = null;
  let port = defaultPort;
  let creds = null;
  let startedAt = null;
  let lastError = null;
  let startPromise = null;
  let lastStderr = '';
  let stopEpoch = 0;
  let readySleepCancel = null;

  function getCreds() {
    if (!creds) creds = ensureTlsAndToken(runtimeDir);
    return creds;
  }

  function requestJson(method, routePath, body = null, { timeoutMs = 15000 } = {}) {
    const c = getCreds();
    return new Promise((resolve, reject) => {
      const payload = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = https.request(
        {
          hostname: LOOPBACK_HOST,
          port,
          path: routePath,
          method,
          ca: c.caPem,
          timeout: timeoutMs,
          headers: {
            Authorization: `Bearer ${c.token}`,
            Accept: 'application/json',
            ...(payload ? {
              'Content-Type': 'application/json',
              'Content-Length': String(payload.length),
            } : {}),
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
            resolve({
              status: res.statusCode || 0,
              ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
              data: json,
              raw,
            });
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error(`noca_request_timeout:${routePath}`));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function waitUntilReady(timeoutMs = 20000, child = proc, startEpoch = stopEpoch) {
    const deadline = Date.now() + timeoutMs;
    let lastProbeErr = null;
    while (Date.now() < deadline) {
      if (stopEpoch !== startEpoch) {
        throw new Error('noca_stopped_during_start');
      }
      if (!child || proc !== child || child.exitCode !== null) {
        throw new Error(`noca_exited_early:${child?.exitCode}:${lastStderr.slice(-300)}`);
      }
      try {
        const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 4000 });
        if (stopEpoch !== startEpoch) {
          throw new Error('noca_stopped_during_start');
        }
        if (res.ok && res.data?.data?.ready) {
          return res.data.data;
        }
        lastProbeErr = `ready_false_${res.status}`;
      } catch (err) {
        if (stopEpoch !== startEpoch) {
          throw new Error('noca_stopped_during_start');
        }
        lastProbeErr = err?.message || 'probe_failed';
      }
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          readySleepCancel = null;
          resolve();
        }, 400);
        t.unref?.();
        readySleepCancel = () => {
          clearTimeout(t);
          readySleepCancel = null;
          resolve();
        };
      });
    }
    throw new Error(`noca_ready_timeout:${lastProbeErr || 'unknown'}`);
  }

  async function start({ targetPort = port } = {}) {
    const p = Number(targetPort) || defaultPort;
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      throw new Error('invalid_noca_port');
    }
    if (proc && proc.exitCode === null && port === p) {
      return getStatus();
    }
    if (startPromise) return startPromise;

    startPromise = (async () => {
      try {
        if (proc && proc.exitCode === null) await stop();
        const startEpoch = stopEpoch;
        port = p;
        lastError = null;
        lastStderr = '';
        if (!fs.existsSync(path.join(packageDir, 'computer_controller', 'run_server.py'))) {
          throw new Error('noca_package_missing');
        }
        const c = getCreds();
        const pythonBin = findPythonBinary(packageDir);
        const child = spawn(pythonBin, ['-m', 'computer_controller.run_server'], {
          cwd: packageDir,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env: {
            ...process.env,
            COMPUTER_INTERACTION_HOST: LOOPBACK_HOST,
            COMPUTER_INTERACTION_PORT: String(port),
            NOCA_LOG_DIR: runtimeDir,
            NOCA_SERVICE_TLS_CERT_FILE: c.certFile,
            NOCA_SERVICE_TLS_KEY_FILE: c.keyFile,
            NOCA_SERVICE_AUTH_TOKEN_FILE: c.tokenFile,
            NOCA_SERVICE_AUTH_PUBLIC_DOCS: 'false',
          },
        });
        proc = child;
        startedAt = new Date().toISOString();
        child.stderr.on('data', (chunk) => {
          lastStderr = (lastStderr + chunk.toString('utf8')).slice(-2000);
        });
        child.on('exit', (code) => {
          if (proc === child) {
            proc = null;
            if (code && code !== 0) lastError = `exit_${code}`;
          }
          if (readySleepCancel) readySleepCancel();
        });
        child.on('error', (err) => {
          lastError = err?.message || 'spawn_error';
          if (proc === child) proc = null;
          if (readySleepCancel) readySleepCancel();
        });

        await waitUntilReady(25000, child, startEpoch);
        return getStatus();
      } catch (err) {
        lastError = err?.message || 'noca_start_failed';
        if (proc && proc.exitCode === null) {
          try { proc.kill(); } catch {}
        }
        proc = null;
        throw err;
      } finally {
        startPromise = null;
      }
    })();

    return startPromise;
  }

  async function stop() {
    stopEpoch += 1;
    if (!proc) {
      if (readySleepCancel) readySleepCancel();
      return { stopped: true, wasRunning: false };
    }
    const child = proc;
    proc = null;
    if (readySleepCancel) readySleepCancel();
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      if (child.exitCode !== null) {
        done();
        return;
      }
      child.once('exit', done);
      try { child.kill(); } catch { done(); }
      const t = setTimeout(done, 3000);
      t.unref?.();
    });
    return { stopped: true, wasRunning: true };
  }

  async function close() {
    return stop();
  }

  async function getStatus() {
    const running = Boolean(proc && proc.exitCode === null);
    let ready = false;
    let components = [];
    let serviceInstanceId = null;
    let cleanupUnknown = false;
    try {
      const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 2500 });
      if ((res.status === 200 || res.status === 503) && res.data?.data) {
        const readyData = res.data.data;
        ready = Boolean(res.ok && readyData.ready);
        cleanupUnknown = Boolean(readyData.cleanup_unknown);
        components = Array.isArray(readyData.components)
          ? readyData.components.map((c) => ({
              name: c.name,
              status: c.status,
              ...(c.code ? { code: c.code } : {}),
              ...(c.message ? { message: c.message } : {}),
            }))
          : [];
        serviceInstanceId = readyData.service_instance_id || null;
      }
    } catch {
      ready = false;
    }
    const grant = getControlGrant();
    const grantActive = Boolean(grant && grant.active);
    const actionReady = Boolean(ready && !cleanupUnknown && grantActive);
    const authorizationReason = cleanupUnknown
      ? 'cleanup_unknown_reconcile_required'
      : !grantActive
        ? 'rank3_control_grant_required'
        : !ready
          ? 'noca_controller_not_ready'
          : 'ready_and_authorized';
    return {
      backend: 'noca',
      platform: process.platform,
      host: LOOPBACK_HOST,
      port,
      running,
      pid: proc?.pid || null,
      ready,
      autoStart: true,
      actionReady,
      authorizationReason,
      controlGrant: grant,
      ...(!running && !ready
        ? { hint: 'Idle — auto-starts on first maple_noca_windows, maple_noca_screenshot, maple_noca_snapshot, or maple_noca_act call.' }
        : {}),
      startedAt,
      serviceInstanceId,
      cleanupUnknown,
      components,
      lastError,
      capabilities: [
        'visual_observe',
        'visual_action',
        'semantic_observe',
        'semantic_action',
        'modifier_hotkeys',
        'state_bound_actions',
      ],
    };
  }

  async function listWindows({ app = null } = {}) {
    await ensureReady();
    const res = await requestJson('GET', '/accessibility/windows', null, { timeoutMs: 10000 });
    if (!res.ok || !res.data?.ok) {
      throw new Error(res.data?.error?.code || `noca_windows_http_${res.status}`);
    }
    const rawRoots = res.data.data?.roots || [];
    const want = app ? normalizeAppStem(app) : null;
    const roots = rawRoots
      .map(sanitizeRoot)
      .filter(Boolean)
      .filter((r) => !want || (r.app && r.app.includes(want)));
    return {
      backend: 'noca',
      count: roots.length,
      roots,
    };
  }

  async function ensureReady() {
    const st = await getStatus();
    if (!st.ready) {
      await start({ targetPort: port });
    }
  }

  async function resolveRoot({ rootId = null, app = null, needCap = 'visual_observe' } = {}) {
    const { roots } = await listWindows();
    if (rootId) {
      const found = roots.find((r) => r.root_id === rootId);
      if (!found) throw new Error(`target_root_not_found:${rootId}`);
      if (!found.capabilities.includes(needCap)) throw new Error(`target_missing_capability:${needCap}`);
      return found;
    }
    if (app) {
      const want = normalizeAppStem(app);
      if (!want) throw new Error('invalid_app_name');
      const exact = roots.find(
        (r) => r.app && r.app === want && r.capabilities.includes(needCap),
      );
      if (exact) return exact;
      const partial = roots.find(
        (r) => r.app && r.app.includes(want) && r.capabilities.includes(needCap),
      );
      if (partial) return partial;
      throw new Error(`target_not_found:${want}`);
    }
    const focused = roots.find((r) => r.focused && r.capabilities.includes(needCap));
    if (focused) return focused;
    const first = roots.find((r) => r.capabilities.includes(needCap));
    if (!first) throw new Error(`noca_no_root_with_${needCap}`);
    return first;
  }

  async function screenshot({ rootId = null, app = null, includeBase64 = false } = {}) {
    await ensureReady();
    const root = await resolveRoot({ rootId, app, needCap: 'visual_observe' });
    if (root.blocked) throw new Error('blocked_interactive_app');
    const q = encodeURIComponent(root.root_id);
    const res = await requestJson('GET', `/screenshot/?root_id=${q}`, null, { timeoutMs: 15000 });
    if (!res.ok || !res.data?.ok) {
      throw new Error(res.data?.error?.code || `noca_screenshot_http_${res.status}`);
    }
    const state = res.data.data?.state || {};
    const header = state.header || {};
    const image = state.image || state.payload || null;
    const geometry = state.geometry || null;
    const out = {
      backend: 'noca',
      stateId: header.state_id || null,
      root,
      capturedAt: header.captured_at || header.created_at || null,
      expiresAt: header.expires_at || null,
      width: geometry?.image_width_px || image?.width || state.width || root.bounds?.width || null,
      height: geometry?.image_height_px || image?.height || state.height || root.bounds?.height || null,
      mimeType: image?.media_type || image?.mime_type || state.mime_type || 'image/png',
      sha256: image?.sha256 || state.sha256 || null,
      artifactId: image?.artifact_id || null,
    };
    const b64 = image?.base64 || image?.data_base64 || state.image_base64 || null;
    if (includeBase64 && b64) {
      out.imageBase64 = b64;
    }
    return out;
  }

  async function snapshot({ rootId = null, app = null, detail = 'controls_only', maxNodes = 150 } = {}) {
    await ensureReady();
    let targetRoot = null;
    if (rootId || app) {
      targetRoot = await resolveRoot({ rootId, app, needCap: 'semantic_observe' });
      if (targetRoot.blocked) throw new Error('blocked_interactive_app');
    }
    const scope = targetRoot
      ? { type: 'root', root_id: targetRoot.root_id }
      : { type: 'active_window' };
    const body = { scope, max_nodes: Math.min(Math.max(Number(maxNodes) || 150, 10), 400) };
    const res = await requestJson('POST', '/accessibility/snapshot', body, { timeoutMs: 15000 });
    if (!res.ok || !res.data?.ok) {
      throw new Error(res.data?.error?.code || `noca_snapshot_http_${res.status}`);
    }
    const state = res.data.data?.state || {};
    const header = state.header || {};
    const nodes = state.outline || state.nodes || state.elements || res.data.data?.nodes || [];
    return {
      backend: 'noca',
      stateId: header.state_id || null,
      view: state.view || null,
      scope,
      ...(targetRoot ? { root: targetRoot } : {}),
      nodeCount: Array.isArray(nodes) ? nodes.length : 0,
      counts: state.counts || null,
      truncation: state.truncation || null,
      nodes: sanitizeNodes(nodes, detail),
    };
  }

  function getControlGrant() {
    if (controlGrant && typeof controlGrant.getControlGrant === 'function') {
      return controlGrant.getControlGrant();
    }
    if (typeof controlGrantReader === 'function') {
      return controlGrantReader();
    }
    return null;
  }

  function checkControlGrant({ clientId = null, app = null } = {}) {
    const stem = normalizeAppStem(app || '');
    if (stem && (isBlockedPasswordApp(stem) || isBlockedInteractiveApp(stem))) {
      return { allowed: false, reason: 'blocked_interactive_app' };
    }
    if (controlGrant && typeof controlGrant.checkControlGrant === 'function') {
      return controlGrant.checkControlGrant({ clientId, app: stem || app });
    }
    if (typeof controlGrantProvider !== 'function') {
      return { allowed: false, reason: 'noca_rank3_grant_required' };
    }
    const check = controlGrantProvider({ app: stem || app, clientId });
    if (!check || check.allowed !== true) {
      return check && typeof check === 'object' ? check : { allowed: false, reason: 'noca_rank3_grant_required' };
    }
    return check;
  }

  function assertActionAllowed({ app = null, clientId = null, ownerApproved = false } = {}) {
    const stem = normalizeAppStem(app || '');
    if (stem && (isBlockedPasswordApp(stem) || isBlockedInteractiveApp(stem))) {
      return { allowed: false, reason: 'blocked_interactive_app' };
    }
    if (ownerApproved === true) {
      return { allowed: true, reason: 'owner_approved' };
    }
    return checkControlGrant({ app: stem || app, clientId });
  }

  async function executeSingleAction(
    action,
    stateId,
    timeoutMs,
    { idempotencyKey = null, expect = null, deadlineMs = null } = {},
  ) {
    const type = String(action?.type || '').toLowerCase();
    const targetRef = typeof action?.ref === 'string' ? { ref: action.ref } : null;
    const focusedTarget = { focused: true };
    const extras = {};
    if (idempotencyKey) extras.idempotency_key = idempotencyKey;
    if (deadlineMs !== null && deadlineMs !== undefined) extras.deadline_ms = deadlineMs;
    if (expect) extras.expect = expect;

    if (type === 'click') {
      const target = targetRef || {
        point: {
          space: action.space || 'desktop_px',
          x: Math.round(Number(action.x)),
          y: Math.round(Number(action.y)),
        },
      };
      return requestJson('POST', '/mouse/click', {
        state_id: stateId,
        target,
        button: action.button || 'left',
        count: Math.min(Math.max(Number(action.count) || 1, 1), 3),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'move') {
      return requestJson('POST', '/mouse/moveTo', {
        state_id: stateId,
        target: targetRef || {
          point: {
            space: action.space || 'desktop_px',
            x: Math.round(Number(action.x)),
            y: Math.round(Number(action.y)),
          },
        },
        duration_ms: Math.min(Math.max(Number(action.duration_ms) || 100, 0), 2000),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'drag') {
      return requestJson('POST', '/mouse/drag', {
        state_id: stateId,
        from: {
          point: {
            space: action.fromSpace || action.space || 'desktop_px',
            x: Math.round(Number(action.fromX ?? action.x)),
            y: Math.round(Number(action.fromY ?? action.y)),
          },
        },
        to: {
          point: {
            space: action.toSpace || action.space || 'desktop_px',
            x: Math.round(Number(action.toX)),
            y: Math.round(Number(action.toY)),
          },
        },
        button: action.button || 'left',
        duration_ms: Math.min(Math.max(Number(action.duration_ms) || 250, 50), 3000),
        steps: Math.min(Math.max(Number(action.steps) || 12, 2), 60),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'scroll') {
      return requestJson('POST', '/mouse/scroll', {
        state_id: stateId,
        target: targetRef || {
          point: {
            space: action.space || 'desktop_px',
            x: Math.round(Number(action.x || 0)),
            y: Math.round(Number(action.y || 0)),
          },
        },
        direction: action.direction || 'down',
        amount: Math.min(Math.max(Number(action.amount) || 3, 1), 20),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'type') {
      return requestJson('POST', '/keyboard/type', {
        state_id: stateId,
        target: targetRef || focusedTarget,
        text: String(action.text || ''),
        replace: Boolean(action.replace),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'key') {
      return requestJson('POST', '/keyboard/keyPress', {
        state_id: stateId,
        target: focusedTarget,
        key: String(action.key || ''),
        presses: Math.min(Math.max(Number(action.presses) || 1, 1), 10),
        ...extras,
      }, { timeoutMs });
    }
    if (type === 'hotkey') {
      const keys = Array.isArray(action.keys)
        ? action.keys.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
        : [];
      if (!keys.length) throw new Error('hotkey_keys_required');
      return requestJson('POST', '/keyboard/hotkey', {
        state_id: stateId,
        target: focusedTarget,
        keys,
        ...extras,
      }, { timeoutMs });
    }
    throw new Error(`unsupported_noca_action:${type}`);
  }

  async function captureVerificationObservation({
    rootId = null,
    app = null,
    includeSemantic = false,
    requireSemantic = false,
    preFetchedRoots = null,
  } = {}) {
    let roots;
    if (Array.isArray(preFetchedRoots)) {
      roots = preFetchedRoots;
    } else {
      const winRes = await listWindows();
      roots = Array.isArray(winRes?.roots) ? winRes.roots : [];
    }
    const focusedRoot = roots.find((r) => r.focused) || null;
    const focusedApp = focusedRoot?.app || null;
    const focusedRootId = focusedRoot?.root_id || null;
    const wantApp = app ? normalizeAppStem(app) : null;
    const matchedRoot = (rootId ? roots.find((r) => r.root_id === rootId) : null)
      || (wantApp
        ? (roots.find((r) => r.focused && r.app === wantApp) || roots.find((r) => r.app === wantApp))
        : null)
      || focusedRoot
      || roots[0]
      || null;
    const observedRootId = matchedRoot?.root_id || rootId || null;

    const shot = await screenshot({ rootId: observedRootId, app, includeBase64: false });
    const effectiveRoot = shot?.root || matchedRoot;
    const title = focusedRoot ? focusedRoot.title : (shot?.root?.title ?? matchedRoot?.title ?? null);
    const screenshotSha256 = shot?.sha256 || null;
    const screenshotStateId = shot?.stateId || null;

    let nodeDigest = null;
    let semanticStateId = null;
    const supportsSemantic = !Array.isArray(effectiveRoot?.capabilities)
      || effectiveRoot.capabilities.includes('semantic_observe');
    if (includeSemantic && (requireSemantic || supportsSemantic)) {
      const runSnapshot = async () => {
        const snap = await snapshot({
          rootId: shot?.root?.root_id || observedRootId,
          app,
          detail: 'controls_only',
          maxNodes: 80,
        });
        semanticStateId = snap?.stateId || null;
        const compactNodes = Array.isArray(snap?.nodes)
          ? snap.nodes.slice(0, 80).map((n) => ({
              ref: n.ref || null,
              role: n.role || null,
              name: n.name || null,
              value: n.value ?? null,
              states: Array.isArray(n.states) ? n.states : [],
            }))
          : [];
        if (compactNodes.length > 0) {
          nodeDigest = crypto.createHash('sha256').update(JSON.stringify(compactNodes), 'utf8').digest('hex');
        }
      };
      if (requireSemantic) {
        await runSnapshot();
      } else {
        try {
          await runSnapshot();
        } catch {
          // Best-effort semantic observation when no semantic refs were used.
        }
      }
    }

    return {
      rootId: shot?.root?.root_id || observedRootId,
      focusedApp,
      focusedRootId,
      title,
      screenshotSha256,
      screenshotStateId,
      nodeDigest,
      semanticStateId,
      afterStateId: screenshotStateId || semanticStateId || null,
    };
  }

  async function act({
    stateId = null,
    rootId = null,
    app = null,
    actions = [],
    clientId = null,
    ownerApproved = false,
    stopOnError = true,
    timeoutMs = 15000,
    idempotency_key = undefined,
    idempotencyKey = undefined,
    expect = undefined,
    deadline_ms = undefined,
    deadlineMs = undefined,
    verifyAfter = undefined,
    requireForegroundApp = undefined,
    preTitleContains = null,
    preTitleNotContains = null,
    expectedRootId = null,
    blockRedactedTitle = undefined,
    verifyExpect = null,
  } = {}) {
    if (!Array.isArray(actions) || actions.length === 0) {
      throw new Error('noca_actions_required');
    }
    if (actions.length > 20) {
      throw new Error('noca_too_many_actions');
    }

    const rawIdemKey = idempotency_key !== undefined ? idempotency_key : idempotencyKey;
    let normalizedIdemKey = null;
    if (rawIdemKey !== undefined && rawIdemKey !== null) {
      if (typeof rawIdemKey !== 'string' || rawIdemKey.trim().length === 0 || rawIdemKey.length > 128) {
        throw new Error('invalid_idempotency_key');
      }
      normalizedIdemKey = rawIdemKey;
    }

    const hasTopExpect = expect !== undefined && expect !== null;
    const hasStepExpect = actions.some((a) => a && typeof a === 'object' && a.expect !== undefined && a.expect !== null);
    if (hasTopExpect && hasStepExpect) {
      throw new Error('mixed_expectation_placement');
    }
    if (hasTopExpect && (typeof expect !== 'object' || Array.isArray(expect))) {
      throw new Error('invalid_expectation');
    }

    const rawDeadline = deadline_ms !== undefined ? deadline_ms : deadlineMs;
    let clampedDeadlineMs = null;
    if (rawDeadline !== undefined && rawDeadline !== null) {
      const numDeadline = Number(rawDeadline);
      if (!Number.isFinite(numDeadline)) {
        throw new Error('invalid_deadline_ms');
      }
      clampedDeadlineMs = Math.min(120000, Math.max(100, Math.floor(numDeadline)));
    }

    for (const action of actions) {
      const type = String(action?.type || '').toLowerCase();
      if (!SUPPORTED_ACTION_TYPES.has(type)) {
        throw new Error(`unsupported_noca_action:${type}`);
      }
      if (type === 'hotkey') {
        const keys = Array.isArray(action.keys)
          ? action.keys.map((k) => String(k).trim().toLowerCase()).filter(Boolean)
          : [];
        if (!keys.length) throw new Error('hotkey_keys_required');
      }
    }

    const preTitleContainsList = normalizeStringList(preTitleContains, 'invalid_pre_title_contains');
    const preTitleNotContainsList = normalizeStringList(preTitleNotContains, 'invalid_pre_title_not_contains');

    let postTitleContainsList = [];
    let postTitleNotContainsList = [];
    let postAppEquals = null;
    if (verifyExpect !== undefined && verifyExpect !== null) {
      if (typeof verifyExpect !== 'object' || Array.isArray(verifyExpect)) {
        throw new Error('invalid_verify_expect');
      }
      const allowedVerifyExpectKeys = new Set([
        'titleChanged',
        'titleContains',
        'titleNotContains',
        'appEquals',
      ]);
      for (const key of Object.keys(verifyExpect)) {
        if (!allowedVerifyExpectKeys.has(key)) {
          throw new Error('invalid_verify_expect');
        }
      }
      if (verifyExpect.titleChanged !== undefined && typeof verifyExpect.titleChanged !== 'boolean') {
        throw new Error('invalid_verify_expect');
      }
      postTitleContainsList = normalizeStringList(verifyExpect.titleContains, 'invalid_verify_expect');
      postTitleNotContainsList = normalizeStringList(verifyExpect.titleNotContains, 'invalid_verify_expect');
      if (verifyExpect.appEquals !== undefined && verifyExpect.appEquals !== null) {
        if (typeof verifyExpect.appEquals !== 'string') {
          throw new Error('invalid_verify_expect');
        }
        const normalizedPostApp = normalizeAppStem(verifyExpect.appEquals);
        if (!normalizedPostApp) {
          throw new Error('invalid_verify_expect');
        }
        postAppEquals = normalizedPostApp;
      }
    }
    const hasVerifyExpect = Boolean(
      verifyExpect
      && (
        verifyExpect.titleChanged === true
        || postTitleContainsList.length > 0
        || postTitleNotContainsList.length > 0
        || postAppEquals
      ),
    );
    if (hasVerifyExpect && verifyAfter === false) {
      throw new Error('verify_expect_requires_verify_after');
    }

    const auth = assertActionAllowed({ app, clientId, ownerApproved });
    if (!auth.allowed) {
      return {
        ok: false,
        backend: 'noca',
        status: 'DENIED',
        reason: auth.reason,
        errorCode: auth.reason,
        nocaErrorCode: null,
        completed: 0,
        total: actions.length,
        stateId: stateId || null,
        successorStateId: null,
        replayedResult: false,
        staleObservation: false,
        cleanupUnknown: false,
        cleanupStatus: 'not_needed',
        results: [],
      };
    }
    await ensureReady();

    const wantVerifyAfter = verifyAfter === true || (verifyAfter !== false && hasVerifyExpect);
    const expectedApp = normalizeAppStem(app || '') || null;
    const wantForegroundApp = requireForegroundApp === true
      || (requireForegroundApp !== false && Boolean(expectedApp));
    const hasPreTitleContains = preTitleContainsList.length > 0;
    const hasPreTitleNotContains = preTitleNotContainsList.length > 0;
    const hasExpectedRootId = typeof expectedRootId === 'string' && expectedRootId.trim().length > 0;
    const cleanExpectedRootId = hasExpectedRootId ? expectedRootId.trim() : null;
    const wantBlockRedacted = blockRedactedTitle === true
      || (blockRedactedTitle !== false && (wantForegroundApp || hasPreTitleContains || hasPreTitleNotContains || hasExpectedRootId));
    const needPreTargetGuard = wantForegroundApp
      || hasPreTitleContains
      || hasPreTitleNotContains
      || hasExpectedRootId
      || blockRedactedTitle === true;

    let preFetchedRoots = null;
    if (needPreTargetGuard) {
      let winRes;
      try {
        winRes = await listWindows();
      } catch (err) {
        if (wantVerifyAfter) {
          return {
            ok: false,
            backend: 'noca',
            status: 'VERIFICATION_FAILED',
            reason: err?.message || 'post_action_observation_failed',
            errorCode: 'post_action_observation_failed',
            nocaErrorCode: null,
            completed: 0,
            total: actions.length,
            stateId: stateId || null,
            successorStateId: null,
            replayedResult: false,
            staleObservation: false,
            cleanupUnknown: false,
            cleanupStatus: 'not_needed',
            verification: {
              requested: true,
              verified: false,
              changed: false,
              afterStateId: null,
              titleChanged: false,
              screenshotChanged: false,
              semanticChanged: false,
              beforeTitle: null,
              afterTitle: null,
              beforeScreenshotSha256: null,
              afterScreenshotSha256: null,
              summary: 'pre_action_observation_failed',
            },
            results: [],
          };
        }
        return {
          ok: false,
          backend: 'noca',
          status: 'TARGET_MISMATCH',
          reason: 'foreground_window_lookup_failed',
          errorCode: 'foreground_window_lookup_failed',
          expectedApp,
          actualApp: null,
          actualTitle: null,
          actualRootId: null,
          expectedRootId: cleanExpectedRootId,
          nocaErrorCode: null,
          completed: 0,
          total: actions.length,
          stateId: stateId || null,
          successorStateId: null,
          replayedResult: false,
          staleObservation: false,
          cleanupUnknown: false,
          cleanupStatus: 'not_needed',
          results: [],
        };
      }

      preFetchedRoots = Array.isArray(winRes?.roots) ? winRes.roots : [];
      const focusedRoot = preFetchedRoots.find((r) => r.focused) || null;
      const targetMismatch = (errorCode) => ({
        ok: false,
        backend: 'noca',
        status: 'TARGET_MISMATCH',
        reason: errorCode,
        errorCode,
        expectedApp,
        actualApp: focusedRoot?.app || null,
        actualTitle: focusedRoot?.title ?? null,
        actualRootId: focusedRoot?.root_id || null,
        expectedRootId: cleanExpectedRootId,
        nocaErrorCode: null,
        completed: 0,
        total: actions.length,
        stateId: stateId || null,
        successorStateId: null,
        replayedResult: false,
        staleObservation: false,
        cleanupUnknown: false,
        cleanupStatus: 'not_needed',
        results: [],
      });

      if (wantForegroundApp) {
        if (!focusedRoot || !expectedApp || focusedRoot.app !== expectedApp) {
          return targetMismatch('foreground_app_mismatch');
        }
      }
      if (hasExpectedRootId) {
        if (!focusedRoot || focusedRoot.root_id !== cleanExpectedRootId) {
          return targetMismatch('expected_root_id_mismatch');
        }
      }
      if (!focusedRoot && (wantBlockRedacted || hasPreTitleContains || hasPreTitleNotContains)) {
        return targetMismatch('no_focused_window');
      }
      if (wantBlockRedacted && focusedRoot) {
        if (Boolean(focusedRoot.blocked) || /\[REDACTED(?:_SENSITIVE)?\]/i.test(String(focusedRoot.title || ''))) {
          return targetMismatch('redacted_title_blocked');
        }
      }
      if (hasPreTitleContains && !matchesContains(focusedRoot?.title, preTitleContainsList)) {
        return targetMismatch('pre_title_mismatch');
      }
      if (hasPreTitleNotContains && !matchesNotContains(focusedRoot?.title, preTitleNotContainsList)) {
        return targetMismatch('pre_title_mismatch');
      }
    }

    const hasSemanticRef = actions.some((a) => typeof a?.ref === 'string');
    const includeSemanticObs = Boolean(hasSemanticRef || rootId);
    let preObs = null;
    if (wantVerifyAfter) {
      try {
        preObs = await captureVerificationObservation({
          rootId,
          app,
          includeSemantic: includeSemanticObs,
          requireSemantic: hasSemanticRef,
          preFetchedRoots,
        });
      } catch (err) {
        if (err?.message === 'blocked_interactive_app') {
          return {
            ok: false,
            backend: 'noca',
            status: 'DENIED',
            reason: 'blocked_interactive_app',
            errorCode: 'blocked_interactive_app',
            nocaErrorCode: null,
            completed: 0,
            total: actions.length,
            stateId: stateId || null,
            successorStateId: null,
            replayedResult: false,
            staleObservation: false,
            cleanupUnknown: false,
            cleanupStatus: 'not_needed',
            results: [],
          };
        }
        return {
          ok: false,
          backend: 'noca',
          status: 'VERIFICATION_FAILED',
          reason: err?.message || 'post_action_observation_failed',
          errorCode: 'post_action_observation_failed',
          nocaErrorCode: null,
          completed: 0,
          total: actions.length,
          stateId: stateId || null,
          successorStateId: null,
          replayedResult: false,
          staleObservation: false,
          cleanupUnknown: false,
          cleanupStatus: 'not_needed',
          verification: {
            requested: true,
            verified: false,
            changed: false,
            afterStateId: null,
            titleChanged: false,
            screenshotChanged: false,
            semanticChanged: false,
            beforeTitle: null,
            afterTitle: null,
            beforeScreenshotSha256: null,
            afterScreenshotSha256: null,
            summary: 'pre_action_observation_failed',
          },
          results: [],
        };
      }
    }

    let currentStateId = stateId;
    if (!currentStateId && preObs) {
      currentStateId = hasSemanticRef ? preObs.semanticStateId : preObs.screenshotStateId;
    }
    if (!currentStateId) {
      try {
        if (hasSemanticRef) {
          const snap = await snapshot({ rootId, app });
          currentStateId = snap.stateId;
        } else {
          const shot = await screenshot({ rootId, app });
          currentStateId = shot.stateId;
        }
      } catch (err) {
        if (err?.message === 'blocked_interactive_app') {
          return {
            ok: false,
            backend: 'noca',
            status: 'DENIED',
            reason: 'blocked_interactive_app',
            errorCode: 'blocked_interactive_app',
            nocaErrorCode: null,
            completed: 0,
            total: actions.length,
            stateId: null,
            successorStateId: null,
            replayedResult: false,
            staleObservation: false,
            cleanupUnknown: false,
            cleanupStatus: 'not_needed',
            results: [],
          };
        }
        throw err;
      }
    }
    if (!currentStateId) {
      throw new Error('noca_missing_state_id');
    }

    const batchStartMs = Date.now();
    const results = [];
    let completed = 0;
    let lastSuccessorStateId = null;
    let replayedResult = false;
    let overallStaleObservation = false;
    let overallCleanupUnknown = false;
    let overallExecutionUnknown = false;
    let overallCleanupStatus = 'not_needed';
    let firstErrorCode = null;
    let firstNocaErrorCode = null;
    let firstErrorMessage = null;
    let firstRetryable = null;

    for (let idx = 0; idx < actions.length; idx += 1) {
      const action = actions[idx];
      const rawDelay = Number(action?.delay_ms);
      const stepDelayMs = Number.isFinite(rawDelay) && rawDelay > 0
        ? Math.min(2000, Math.floor(rawDelay))
        : 0;
      if (stepDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, stepDelayMs));
      }
      const stepIdemKey = normalizedIdemKey
        ? (actions.length === 1
            ? normalizedIdemKey
            : (normalizedIdemKey.length <= 118
                ? `${normalizedIdemKey}#${idx}`
                : `${normalizedIdemKey.slice(0, 100)}#${crypto.createHash('sha256').update(normalizedIdemKey, 'utf8').digest('hex').slice(0, 16)}#${idx}`))
        : null;
      const stepExpect = hasTopExpect
        ? (idx === actions.length - 1 ? expect : null)
        : (action && typeof action === 'object' && action.expect ? action.expect : null);
      const remainingDeadline = clampedDeadlineMs !== null
        ? Math.max(100, clampedDeadlineMs - (Date.now() - batchStartMs))
        : null;

      let res;
      try {
        res = await executeSingleAction(action, currentStateId, timeoutMs, {
          idempotencyKey: stepIdemKey,
          expect: stepExpect,
          deadlineMs: remainingDeadline,
        });
      } catch (err) {
        const rawErrMsg = err?.message || 'noca_dispatch_uncertain';
        const isUipi = isElevationOrUipiError(rawErrMsg);
        const mappedErrCode = isUipi ? UIPI_ELEVATION_ERROR_CODE : rawErrMsg;
        const mappedErrMsg = isUipi ? UIPI_ELEVATION_MESSAGE : rawErrMsg;
        if (!isUipi) {
          overallCleanupUnknown = true;
          overallExecutionUnknown = true;
          overallCleanupStatus = worstCleanupStatus(overallCleanupStatus, 'unknown');
        }
        if (!firstErrorCode) firstErrorCode = mappedErrCode;
        if (!firstErrorMessage) firstErrorMessage = mappedErrMsg;
        results.push({
          index: idx,
          type: action?.type || null,
          ok: false,
          httpStatus: 0,
          admitted: null,
          grounded: null,
          dispatched: isUipi ? false : null,
          executionStatus: isUipi ? 'refused' : 'unknown',
          verificationStatus: null,
          cleanupStatus: isUipi ? 'not_needed' : 'unknown',
          cleanupUnknown: !isUipi,
          successorStateId: null,
          replayedResult: false,
          staleObservation: false,
          error: mappedErrCode,
          nocaErrorCode: null,
          message: mappedErrMsg,
        });
        break;
      }

      if (res.ok && res.data?.ok) {
        const txData = res.data.data || {};
        const txResults = Array.isArray(txData.results) ? txData.results : [];
        const stepTx = txResults.length > 0 ? txResults[txResults.length - 1] : null;
        const stepReplayed = Boolean(txData.replayed_result);
        if (stepReplayed) replayedResult = true;

        const admitted = typeof stepTx?.admitted === 'boolean' ? stepTx.admitted : true;
        const grounded = typeof stepTx?.grounded === 'boolean' ? stepTx.grounded : true;
        const dispatched = typeof stepTx?.dispatched === 'boolean' ? stepTx.dispatched : true;
        const executionStatus = stepTx?.execution?.status || 'dispatched';
        const verificationStatus = txData.batch_verification?.status || stepTx?.verification?.status || 'not_requested';
        const cleanupStatus = stepTx?.cleanup?.status || txData.cleanup?.status || 'not_needed';
        const stepCleanupUnknown = cleanupStatus === 'unknown';
        const stepExecUnknown = executionStatus === 'unknown';
        const stepSuccessorId = txData.final_successor_state_id
          || txData.final_successor?.state_id
          || stepTx?.successor_state_id
          || stepTx?.successor?.state_id
          || txData.successor_state?.header?.state_id
          || txData.state?.header?.state_id
          || null;
        const stepErrObj = stepTx?.error || null;
        const stepNocaCode = stepErrObj?.code || null;
        const stepIsUipi = isElevationOrUipiError(`${stepNocaCode || ''} ${stepErrObj?.message || ''}`);
        const stepStale = Boolean(!stepIsUipi && stepNocaCode && STALE_OBSERVATION_CODES.has(stepNocaCode));

        if (stepCleanupUnknown) overallCleanupUnknown = true;
        if (stepExecUnknown) overallExecutionUnknown = true;
        if (stepStale) overallStaleObservation = true;
        overallCleanupStatus = worstCleanupStatus(overallCleanupStatus, cleanupStatus);

        const executionOk = dispatched !== false
          && !['not_dispatched', 'unknown', 'refused', 'failed', 'not_run'].includes(executionStatus);
        const verificationOk = verificationStatus !== 'failed';
        const cleanupOk = cleanupStatus === 'not_needed' || cleanupStatus === 'completed';
        const stepOk = Boolean(executionOk && verificationOk && cleanupOk && !stepNocaCode);

        if (stepSuccessorId) {
          currentStateId = stepSuccessorId;
          lastSuccessorStateId = stepSuccessorId;
        }
        if (stepOk) {
          completed += 1;
        } else {
          const stepErr = stepIsUipi
            ? UIPI_ELEVATION_ERROR_CODE
            : (stepStale
              ? 'stale_observation'
              : (stepNocaCode || (!cleanupOk ? `cleanup_${cleanupStatus}` : (!verificationOk ? 'verification_failed' : `execution_${executionStatus}`))));
          if (!firstErrorCode) firstErrorCode = stepErr;
          if (!firstErrorMessage && stepIsUipi) firstErrorMessage = UIPI_ELEVATION_MESSAGE;
          if (!firstNocaErrorCode && stepNocaCode) firstNocaErrorCode = stepNocaCode;
          if (stepStale || stepIsUipi) firstRetryable = false;
        }

        results.push({
          index: idx,
          type: action?.type || null,
          ok: stepOk,
          httpStatus: res.status,
          admitted,
          grounded,
          dispatched,
          executionStatus,
          verificationStatus,
          cleanupStatus,
          cleanupUnknown: stepCleanupUnknown,
          successorStateId: stepSuccessorId,
          replayedResult: stepReplayed,
          staleObservation: stepStale,
          error: stepOk ? null : (stepIsUipi ? UIPI_ELEVATION_ERROR_CODE : (stepStale ? 'stale_observation' : (stepNocaCode || `cleanup_${cleanupStatus}`))),
          nocaErrorCode: stepNocaCode,
          message: stepIsUipi ? UIPI_ELEVATION_MESSAGE : (stepErrObj?.message || null),
        });
        if (!stepOk && stopOnError) break;
      } else {
        const errObj = res.data?.error || null;
        const nocaCode = errObj?.code || null;
        const errCleanupStatus = res.data?.cleanup?.status || res.data?.data?.cleanup?.status || 'not_needed';
        const stepCleanupUnknown = errCleanupStatus === 'unknown';
        const isUipi = isElevationOrUipiError(`${nocaCode || ''} ${errObj?.message || ''} ${res.data?.detail || ''} ${res.data?.message || ''}`);
        const isStale = Boolean(!isUipi && nocaCode && STALE_OBSERVATION_CODES.has(nocaCode));
        const mappedError = isUipi ? UIPI_ELEVATION_ERROR_CODE : (isStale ? 'stale_observation' : (nocaCode || `http_${res.status}`));

        if (stepCleanupUnknown) overallCleanupUnknown = true;
        if (isStale) overallStaleObservation = true;
        overallCleanupStatus = worstCleanupStatus(overallCleanupStatus, errCleanupStatus);
        if (!firstErrorCode) firstErrorCode = mappedError;
        if (!firstErrorMessage && isUipi) firstErrorMessage = UIPI_ELEVATION_MESSAGE;
        if (!firstNocaErrorCode && nocaCode) firstNocaErrorCode = nocaCode;
        if (isStale || isUipi) firstRetryable = false;
        else if (firstRetryable === null && typeof errObj?.retryable === 'boolean') firstRetryable = errObj.retryable;

        results.push({
          index: idx,
          type: action?.type || null,
          ok: false,
          httpStatus: res.status,
          admitted: false,
          grounded: false,
          dispatched: false,
          executionStatus: 'refused',
          verificationStatus: null,
          cleanupStatus: errCleanupStatus,
          cleanupUnknown: stepCleanupUnknown,
          successorStateId: null,
          replayedResult: false,
          staleObservation: isStale,
          error: mappedError,
          nocaErrorCode: nocaCode,
          message: isUipi ? UIPI_ELEVATION_MESSAGE : (errObj?.message || null),
          ...(errObj?.details ? { details: errObj.details } : {}),
        });
        if (stopOnError) break;
      }
    }

    const cleanupClean = overallCleanupStatus === 'not_needed' || overallCleanupStatus === 'completed';
    let topStatus;
    if (overallCleanupUnknown || overallExecutionUnknown) {
      topStatus = 'UNKNOWN';
    } else if (overallStaleObservation) {
      topStatus = completed > 0 ? 'PARTIAL_FAILURE' : 'STALE_OBSERVATION';
    } else if (completed === actions.length && cleanupClean) {
      topStatus = 'COMPLETED';
    } else if (completed > 0) {
      topStatus = 'PARTIAL_FAILURE';
    } else {
      topStatus = 'FAILED';
    }

    const topOk = Boolean(
      completed === actions.length
      && !overallCleanupUnknown
      && !overallExecutionUnknown
      && !overallStaleObservation
      && cleanupClean,
    );

    let verification = null;
    let finalOk = topOk;
    let finalStatus = topStatus;
    let finalErrorCode = topOk ? null : (firstErrorCode || (!cleanupClean ? `cleanup_${overallCleanupStatus}` : 'noca_act_failed'));

    if (wantVerifyAfter && topOk && preObs) {
      try {
        const postObs = await captureVerificationObservation({
          rootId,
          app,
          includeSemantic: includeSemanticObs,
          requireSemantic: hasSemanticRef,
        });
        const titleChanged = Boolean(
          (preObs.title !== null || postObs.title !== null) && postObs.title !== preObs.title,
        );
        const screenshotChanged = Boolean(
          preObs.screenshotSha256 && postObs.screenshotSha256 && preObs.screenshotSha256 !== postObs.screenshotSha256,
        );
        const semanticChanged = Boolean(
          preObs.nodeDigest && postObs.nodeDigest && preObs.nodeDigest !== postObs.nodeDigest,
        );
        const changed = Boolean(titleChanged || screenshotChanged || semanticChanged);
        const before = {
          app: preObs.focusedApp || null,
          title: preObs.title ?? null,
          rootId: preObs.focusedRootId || preObs.rootId || null,
          screenshotSha256: preObs.screenshotSha256 || null,
        };
        const after = {
          app: postObs.focusedApp || null,
          title: postObs.title ?? null,
          rootId: postObs.focusedRootId || postObs.rootId || null,
          screenshotSha256: postObs.screenshotSha256 || null,
        };
        const failedChecks = [];
        if (hasVerifyExpect) {
          if (verifyExpect.titleChanged === true && !titleChanged) {
            failedChecks.push('titleChanged');
          }
          if (postTitleContainsList.length > 0 && !matchesContains(postObs.title, postTitleContainsList)) {
            failedChecks.push('titleContains');
          }
          if (postTitleNotContainsList.length > 0 && !matchesNotContains(postObs.title, postTitleNotContainsList)) {
            failedChecks.push('titleNotContains');
          }
          if (postAppEquals && postObs.focusedApp !== postAppEquals) {
            failedChecks.push('appEquals');
          }
        }
        const summaryParts = [];
        if (titleChanged) summaryParts.push('title_changed');
        if (screenshotChanged) summaryParts.push('screenshot_changed');
        if (semanticChanged) summaryParts.push('semantic_changed');

        if (failedChecks.length > 0) {
          finalOk = false;
          finalStatus = 'VERIFICATION_FAILED';
          finalErrorCode = 'post_action_target_mismatch';
          verification = {
            requested: true,
            verified: false,
            changed,
            afterStateId: postObs.afterStateId || null,
            titleChanged,
            screenshotChanged,
            semanticChanged,
            beforeTitle: preObs.title,
            afterTitle: postObs.title,
            beforeScreenshotSha256: preObs.screenshotSha256,
            afterScreenshotSha256: postObs.screenshotSha256,
            before,
            after,
            failedChecks,
            summary: `post_action_target_mismatch:${failedChecks.join(',')}`,
          };
        } else if (verifyAfter === true && !changed) {
          verification = {
            requested: true,
            verified: false,
            changed: false,
            afterStateId: postObs.afterStateId || null,
            titleChanged,
            screenshotChanged,
            semanticChanged,
            beforeTitle: preObs.title,
            afterTitle: postObs.title,
            beforeScreenshotSha256: preObs.screenshotSha256,
            afterScreenshotSha256: postObs.screenshotSha256,
            ...(hasVerifyExpect ? { before, after, failedChecks: [] } : {}),
            summary: 'no_observable_change_detected',
          };
          finalOk = false;
          finalStatus = 'VERIFICATION_FAILED';
          finalErrorCode = 'post_action_verification_failed';
        } else {
          verification = {
            requested: true,
            verified: true,
            changed,
            afterStateId: postObs.afterStateId || null,
            titleChanged,
            screenshotChanged,
            semanticChanged,
            beforeTitle: preObs.title,
            afterTitle: postObs.title,
            beforeScreenshotSha256: preObs.screenshotSha256,
            afterScreenshotSha256: postObs.screenshotSha256,
            ...(hasVerifyExpect ? { before, after, failedChecks: [] } : {}),
            summary: changed ? summaryParts.join(',') : 'verify_expect_passed',
          };
        }
      } catch {
        const before = {
          app: preObs.focusedApp || null,
          title: preObs.title ?? null,
          rootId: preObs.focusedRootId || preObs.rootId || null,
          screenshotSha256: preObs.screenshotSha256 || null,
        };
        verification = {
          requested: true,
          verified: false,
          changed: false,
          afterStateId: null,
          titleChanged: false,
          screenshotChanged: false,
          semanticChanged: false,
          beforeTitle: preObs.title,
          afterTitle: null,
          beforeScreenshotSha256: preObs.screenshotSha256,
          afterScreenshotSha256: null,
          ...(hasVerifyExpect ? { before, after: null, failedChecks: ['observationFailed'] } : {}),
          summary: 'post_action_observation_failed',
        };
        finalOk = false;
        finalStatus = 'VERIFICATION_FAILED';
        finalErrorCode = 'post_action_observation_failed';
      }
    }

    return {
      ok: finalOk,
      backend: 'noca',
      status: finalStatus,
      completed,
      total: actions.length,
      stateId: lastSuccessorStateId || currentStateId,
      successorStateId: lastSuccessorStateId,
      replayedResult,
      staleObservation: overallStaleObservation,
      cleanupUnknown: overallCleanupUnknown,
      cleanupStatus: overallCleanupStatus,
      errorCode: finalErrorCode,
      nocaErrorCode: finalOk ? null : firstNocaErrorCode,
      ...(firstErrorMessage && !finalOk ? { message: firstErrorMessage } : {}),
      ...(verification ? { verification } : {}),
      ...(verification?.before !== undefined ? { before: verification.before } : {}),
      ...(verification?.after !== undefined ? { after: verification.after } : {}),
      ...(Array.isArray(verification?.failedChecks) ? { failedChecks: verification.failedChecks } : {}),
      ...(overallStaleObservation ? { retryable: false } : (firstRetryable !== null ? { retryable: firstRetryable } : {})),
      results,
    };
  }

  return {
    start,
    stop,
    close,
    getStatus,
    listWindows,
    screenshot,
    snapshot,
    act,
    checkControlGrant,
    getControlGrant,
  };
}

module.exports = {
  DEFAULT_NOCA_PORT,
  UIPI_ELEVATION_ERROR_CODE,
  UIPI_ELEVATION_MESSAGE,
  isElevationOrUipiError,
  createNocaDesktopController,
};
