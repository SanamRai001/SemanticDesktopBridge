'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const {
  normalizeAppStem,
  redactSensitiveText,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
} = require('./freefall-bridge.cjs');

const DEFAULT_NOCA_PORT = 18000;
const LOOPBACK_HOST = '127.0.0.1';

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
  const blocked = Boolean(stem && (isBlockedPasswordApp(stem) || isBlockedInteractiveApp(stem)));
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
  controlGrantProvider = null,
} = {}) {
  let proc = null;
  let port = defaultPort;
  let creds = null;
  let startedAt = null;
  let lastError = null;
  let startPromise = null;
  let lastStderr = '';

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

  async function waitUntilReady(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    let lastProbeErr = null;
    while (Date.now() < deadline) {
      if (proc && proc.exitCode !== null) {
        throw new Error(`noca_exited_early:${proc.exitCode}:${lastStderr.slice(-300)}`);
      }
      try {
        const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 4000 });
        if (res.ok && res.data?.data?.ready) {
          return res.data.data;
        }
        lastProbeErr = `ready_false_${res.status}`;
      } catch (err) {
        lastProbeErr = err?.message || 'probe_failed';
      }
      await new Promise((r) => setTimeout(r, 400));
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
            NOCA_SERVICE_TLS_CERT_FILE: c.certFile,
            NOCA_SERVICE_TLS_KEY_FILE: c.keyFile,
            NOCA_SERVICE_AUTH_TOKEN_FILE: c.tokenFile,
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
        });
        child.on('error', (err) => {
          lastError = err?.message || 'spawn_error';
          if (proc === child) proc = null;
        });

        await waitUntilReady(25000);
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
    if (!proc) return { stopped: true, wasRunning: false };
    const child = proc;
    proc = null;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', done);
      try { child.kill(); } catch { done(); }
      setTimeout(done, 3000);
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
    try {
      const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 2500 });
      if (res.ok && res.data?.ok) {
        ready = Boolean(res.data.data?.ready);
        components = Array.isArray(res.data.data?.components)
          ? res.data.data.components.map((c) => ({ name: c.name, status: c.status }))
          : [];
        serviceInstanceId = res.data.data?.service_instance_id || null;
      }
    } catch {
      ready = false;
    }
    return {
      backend: 'noca',
      platform: process.platform,
      host: LOOPBACK_HOST,
      port,
      running,
      pid: proc?.pid || null,
      ready,
      startedAt,
      serviceInstanceId,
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
      if (found) return found;
    }
    if (app) {
      const want = normalizeAppStem(app);
      const match = roots.find(
        (r) => r.app && r.app.includes(want) && r.capabilities.includes(needCap),
      );
      if (match) return match;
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
    const payload = state.payload || state.image || null;
    const out = {
      backend: 'noca',
      stateId: header.state_id || null,
      root,
      capturedAt: header.captured_at || header.created_at || null,
      expiresAt: header.expires_at || null,
      width: payload?.width || state.width || root.bounds?.width || null,
      height: payload?.height || state.height || root.bounds?.height || null,
      mimeType: payload?.mime_type || state.mime_type || 'image/png',
    };
    if (includeBase64 && (payload?.data_base64 || state.image_base64 || payload?.base64)) {
      out.imageBase64 = payload?.data_base64 || state.image_base64 || payload?.base64;
    }
    return out;
  }

  async function snapshot({ rootId = null, app = null, detail = 'controls_only', maxNodes = 150 } = {}) {
    await ensureReady();
    const scope = rootId
      ? { type: 'root', root_id: rootId }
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
      nodeCount: Array.isArray(nodes) ? nodes.length : 0,
      counts: state.counts || null,
      truncation: state.truncation || null,
      nodes: sanitizeNodes(nodes, detail),
    };
  }

  function assertActionAllowed({ app = null, clientId = null } = {}) {
    const stem = normalizeAppStem(app || '');
    if (stem && (isBlockedPasswordApp(stem) || isBlockedInteractiveApp(stem))) {
      return { allowed: false, reason: 'blocked_interactive_app' };
    }
    if (typeof controlGrantProvider === 'function') {
      const check = controlGrantProvider({ app: stem || app, clientId });
      if (check && check.allowed === false) return check;
    }
    return { allowed: true, reason: 'allowed' };
  }

  async function executeSingleAction(action, stateId, timeoutMs) {
    const type = String(action?.type || '').toLowerCase();
    const targetRef = typeof action?.ref === 'string' ? { ref: action.ref } : null;
    const focusedTarget = { focused: true };

    if (type === 'click') {
      const target = targetRef || { point: { x: Math.round(Number(action.x)), y: Math.round(Number(action.y)) } };
      return requestJson('POST', '/mouse/click', {
        state_id: stateId,
        target,
        button: action.button || 'left',
        count: Math.min(Math.max(Number(action.count) || 1, 1), 3),
      }, { timeoutMs });
    }
    if (type === 'move') {
      return requestJson('POST', '/mouse/moveTo', {
        state_id: stateId,
        target: targetRef || { point: { x: Math.round(Number(action.x)), y: Math.round(Number(action.y)) } },
        duration_ms: Math.min(Math.max(Number(action.duration_ms) || 100, 0), 2000),
      }, { timeoutMs });
    }
    if (type === 'drag') {
      return requestJson('POST', '/mouse/drag', {
        state_id: stateId,
        from: { point: { x: Math.round(Number(action.fromX ?? action.x)), y: Math.round(Number(action.fromY ?? action.y)) } },
        to: { point: { x: Math.round(Number(action.toX)), y: Math.round(Number(action.toY)) } },
        button: action.button || 'left',
        duration_ms: Math.min(Math.max(Number(action.duration_ms) || 250, 50), 3000),
        steps: Math.min(Math.max(Number(action.steps) || 12, 2), 60),
      }, { timeoutMs });
    }
    if (type === 'scroll') {
      return requestJson('POST', '/mouse/scroll', {
        state_id: stateId,
        target: targetRef || { point: { x: Math.round(Number(action.x || 0)), y: Math.round(Number(action.y || 0)) } },
        direction: action.direction || 'down',
        amount: Math.min(Math.max(Number(action.amount) || 3, 1), 20),
      }, { timeoutMs });
    }
    if (type === 'type') {
      return requestJson('POST', '/keyboard/type', {
        state_id: stateId,
        target: targetRef || focusedTarget,
        text: String(action.text || ''),
        replace: Boolean(action.replace),
      }, { timeoutMs });
    }
    if (type === 'key') {
      return requestJson('POST', '/keyboard/keyPress', {
        state_id: stateId,
        target: focusedTarget,
        key: String(action.key || ''),
        presses: Math.min(Math.max(Number(action.presses) || 1, 1), 10),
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
      }, { timeoutMs });
    }
    throw new Error(`unsupported_noca_action:${type}`);
  }

  async function act({
    stateId = null,
    rootId = null,
    app = null,
    actions = [],
    clientId = null,
    stopOnError = true,
    timeoutMs = 15000,
  } = {}) {
    if (!Array.isArray(actions) || actions.length === 0) {
      throw new Error('noca_actions_required');
    }
    if (actions.length > 20) {
      throw new Error('noca_too_many_actions');
    }
    const auth = assertActionAllowed({ app, clientId });
    if (!auth.allowed) {
      return { ok: false, status: 'DENIED', reason: auth.reason, completed: 0, total: actions.length, results: [] };
    }
    await ensureReady();

    let currentStateId = stateId;
    if (!currentStateId) {
      const hasSemanticRef = actions.some((a) => typeof a?.ref === 'string');
      if (hasSemanticRef) {
        const snap = await snapshot({ rootId, app });
        currentStateId = snap.stateId;
      } else {
        const shot = await screenshot({ rootId, app });
        currentStateId = shot.stateId;
      }
    }
    if (!currentStateId) {
      throw new Error('noca_missing_state_id');
    }

    const results = [];
    let completed = 0;
    for (const action of actions) {
      const res = await executeSingleAction(action, currentStateId, timeoutMs);
      const ok = Boolean(res.ok && res.data?.ok);
      if (ok) {
        completed += 1;
        const nextStateId = res.data?.data?.successor_state?.header?.state_id
          || res.data?.data?.state?.header?.state_id
          || null;
        if (nextStateId) currentStateId = nextStateId;
      }
      results.push({
        type: action?.type || null,
        ok,
        status: res.status,
        error: ok ? null : (res.data?.error?.code || `http_${res.status}`),
        message: ok ? null : (res.data?.error?.message || null),
      });
      if (!ok && stopOnError) break;
    }

    return {
      ok: completed === actions.length,
      backend: 'noca',
      status: completed === actions.length ? 'COMPLETED' : 'PARTIAL_FAILURE',
      completed,
      total: actions.length,
      stateId: currentStateId,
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
  };
}

module.exports = {
  DEFAULT_NOCA_PORT,
  createNocaDesktopController,
};
