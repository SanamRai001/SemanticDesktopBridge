'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const { normalizeAppStem, isBlockedInteractiveApp } = require('../rank3-control-grant.cjs');
const { scrubSecrets } = require('../provider-credential-store.cjs');

const DEFAULT_NOCA_BROWSER_PORT = 8001;
const LOOPBACK_HOST = '127.0.0.1';
const ALLOWED_HTTP_SCHEMES = new Set(['http:', 'https:']);
const DEFAULT_CLICK_SETTLE_MS = 400;
const MAX_SETTLE_MS = 5000;
const MAX_DIALOG_PROMPT_CHARS = 512;
const MAX_DIALOG_MESSAGE_CHARS = 500;
const MAX_ELEMENT_VALUE_CHARS = 1024;

function resolveNocaBrowserPackageDir() {
  return path.resolve(__dirname, '..', '..', '..', 'maple-noca-browser');
}

function resolveRuntimeDir() {
  const base = process.env.MAPLE_NOCA_BROWSER_STATE_DIR
    || (process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Maple', 'noca-browser')
      : path.join(os.homedir(), '.maple', 'noca-browser'));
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
  if (process.env.MAPLE_NOCA_BROWSER_PYTHON && fs.existsSync(process.env.MAPLE_NOCA_BROWSER_PYTHON)) {
    return process.env.MAPLE_NOCA_BROWSER_PYTHON;
  }
  const winVenv = path.join(packageDir, '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(packageDir, '.venv', 'bin', 'python');
  if (fs.existsSync(nixVenv)) return nixVenv;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function findPlaywrightChromium() {
  const bases = [];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    bases.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'));
  } else {
    bases.push(path.join(os.homedir(), '.cache', 'ms-playwright'));
  }
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    const chromiumDirs = entries
      .filter((e) => e.isDirectory() && e.name.startsWith('chromium-'))
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const dirName of chromiumDirs) {
      const candidates = process.platform === 'win32'
        ? [
            path.join(base, dirName, 'chrome-win64', 'chrome.exe'),
            path.join(base, dirName, 'chrome-win', 'chrome.exe'),
          ]
        : [
            path.join(base, dirName, 'chrome-linux', 'chrome'),
            path.join(base, dirName, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
          ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function findBrowserExecutable() {
  const envExe = process.env.MAPLE_NOCA_BROWSER_EXE || process.env.BROWSER_EXECUTABLE_PATH;
  if (envExe && fs.existsSync(envExe)) return envExe;

  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';

    const chromeCandidates = [
      path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData ? [path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
    ];
    for (const candidate of chromeCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }

    const playwrightChromium = findPlaywrightChromium();
    if (playwrightChromium) return playwrightChromium;

    const edgeCandidates = [
      path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    for (const candidate of edgeCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  const nixCandidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
  for (const candidate of nixCandidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return findPlaywrightChromium();
}

function ensureTlsAndToken(runtimeDir) {
  fs.mkdirSync(runtimeDir, { recursive: true });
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

function validateBrowserUrl(url) {
  if (typeof url !== 'string' || !url.trim()) {
    return { allowed: false, reason: 'blocked_browser_url_scheme' };
  }
  const trimmed = url.trim();
  if (trimmed.toLowerCase() === 'about:blank') {
    return { allowed: true, normalizedUrl: 'about:blank' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: 'blocked_browser_url_scheme' };
  }
  const proto = String(parsed.protocol || '').toLowerCase();
  if (!ALLOWED_HTTP_SCHEMES.has(proto)) {
    return { allowed: false, reason: 'blocked_browser_url_scheme' };
  }
  return { allowed: true, normalizedUrl: parsed.href };
}

const READ_ACTIONS = new Set([
  'get_state',
  'get_content',
  'get_dropdown_options',
  'read_input_value',
]);

const IN_PAGE_MUTATING_ACTIONS = new Set([
  'click',
  'type',
  'press_key',
  'scroll',
  'scroll_to_text',
  'select_dropdown',
]);

const TAB_OR_NAV_ACTIONS = new Set([
  'new_tab',
  'switch_tab',
  'close_tab',
  'back',
  'refresh',
]);

const MUTATING_ACTIONS = new Set([
  ...IN_PAGE_MUTATING_ACTIONS,
  ...TAB_OR_NAV_ACTIONS,
  'cleanup',
]);

function normalizeStringList(value, errCode) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string') {
        throw new Error(errCode);
      }
      const trimmed = item.trim().toLowerCase();
      if (trimmed) out.push(trimmed);
    }
    return out;
  }
  throw new Error(errCode);
}

function matchesContains(haystack, filterList) {
  if (filterList.length === 0) return true;
  const hay = String(haystack || '').toLowerCase();
  return filterList.every((needle) => hay.includes(needle));
}

function matchesNotContains(haystack, filterList) {
  if (filterList.length === 0) return true;
  const hay = String(haystack || '').toLowerCase();
  return !filterList.some((needle) => hay.includes(needle));
}

function extractTabSnapshot(st) {
  if (!st || typeof st !== 'object') {
    return {
      url: null,
      title: null,
      currentTargetId: null,
      tabCount: null,
    };
  }
  return {
    url: st.url || null,
    title: st.title || null,
    currentTargetId: st.current_target_id || null,
    tabCount: st.tab_count ?? (Array.isArray(st.tabs) ? st.tabs.length : null),
  };
}

function hasObservedTabState(stateObj) {
  if (!stateObj || typeof stateObj !== 'object') return false;
  return (
    Boolean(String(stateObj.url || '').trim())
    || Boolean(String(stateObj.title || '').trim())
    || Boolean(String(stateObj.current_target_id || '').trim())
    || (Array.isArray(stateObj.tabs) && stateObj.tabs.length > 0)
    || typeof stateObj.tab_count === 'number'
  );
}

function hasObservedUrl(url) {
  return typeof url === 'string' && url.trim().length > 0;
}

function didTabStateChange(before, after) {
  if (before?.currentTargetId && after?.currentTargetId) {
    return after.currentTargetId !== before.currentTargetId;
  }
  return (
    (before?.tabCount !== null && after?.tabCount !== null && after.tabCount !== before.tabCount)
    || after?.url !== before?.url
    || after?.title !== before?.title
  );
}

function isValidElementIndex(index) {
  if (index === null || index === undefined || typeof index === 'boolean') return false;
  if (typeof index === 'string' && !index.trim()) return false;
  const num = Number(index);
  return Number.isInteger(num) && num >= 0;
}

function normalizeDialogAction(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error('invalid_noca_browser_dialog_action');
  }
  const norm = value.trim().toLowerCase();
  if (norm !== 'dismiss' && norm !== 'accept') {
    throw new Error('invalid_noca_browser_dialog_action');
  }
  return norm;
}

function normalizeDialogPromptText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_DIALOG_PROMPT_CHARS) {
    throw new Error('invalid_noca_browser_dialog_prompt_text');
  }
  return value;
}

function normalizeSettleMs(value, actName) {
  if (value === null || value === undefined) {
    return actName === 'click' ? DEFAULT_CLICK_SETTLE_MS : 0;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('invalid_noca_browser_settle_ms');
  }
  return Math.min(MAX_SETTLE_MS, Math.round(value));
}

function normalizeDialogs(rawDialogs) {
  if (!Array.isArray(rawDialogs)) return [];
  const out = [];
  for (const item of rawDialogs) {
    if (!item || typeof item !== 'object') continue;
    const rawMsg = item.message === null || item.message === undefined ? '' : String(item.message);
    out.push({
      type: typeof item.type === 'string' ? item.type : 'unknown',
      message: scrubSecrets(rawMsg).slice(0, MAX_DIALOG_MESSAGE_CHARS),
      actionTaken: typeof item.actionTaken === 'string' ? item.actionTaken : null,
      timestamp: typeof item.timestamp === 'string' ? item.timestamp : null,
    });
  }
  return out;
}

function sanitizeElementValueResult(rawResult) {
  if (!rawResult || typeof rawResult !== 'object') return rawResult ?? null;
  if (typeof rawResult.value !== 'string') {
    return { ...rawResult };
  }
  const scrubbed = scrubSecrets(rawResult.value);
  const wasRedacted = scrubbed !== rawResult.value;
  const wasTruncated = scrubbed.length > MAX_ELEMENT_VALUE_CHARS;
  return {
    ...rawResult,
    value: scrubbed.slice(0, MAX_ELEMENT_VALUE_CHARS),
    ...(wasRedacted ? { redacted: true } : {}),
    ...(wasTruncated ? { truncated: true } : {}),
  };
}

function computeStateSettled(stateOut, stateFetchFailed) {
  if (stateFetchFailed || !stateOut || !hasObservedTabState(stateOut)) {
    return false;
  }
  if (typeof stateOut.pending_request_count === 'number' && stateOut.pending_request_count > 0) {
    return false;
  }
  if (typeof stateOut.ready_state === 'string' && stateOut.ready_state && stateOut.ready_state !== 'complete') {
    return false;
  }
  if (typeof stateOut.state_settled === 'boolean') {
    return stateOut.state_settled;
  }
  return true;
}

function createNocaBrowserController({
  packageDir = resolveNocaBrowserPackageDir(),
  runtimeDir = resolveRuntimeDir(),
  defaultPort = Number(process.env.MAPLE_NOCA_BROWSER_PORT) || DEFAULT_NOCA_BROWSER_PORT,
  controlGrant = null,
  controlGrantProvider = null,
} = {}) {
  let proc = null;
  let port = defaultPort;
  let creds = null;
  let startedAt = null;
  let lastError = null;
  let startPromise = null;
  let lastStderr = '';
  let activeSessionId = null;
  let executablePath = findBrowserExecutable();
  let stopEpoch = 0;
  let activeWaitAbort = null;

  function getCreds() {
    if (!creds) creds = ensureTlsAndToken(runtimeDir);
    return creds;
  }

  function requestJson(method, routePath, body = null, { timeoutMs = 20000 } = {}) {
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
        req.destroy(new Error(`noca_browser_request_timeout:${routePath}`));
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async function waitUntilReady(timeoutMs = 45000, child = proc, startEpoch = stopEpoch) {
    const deadline = Date.now() + timeoutMs;
    let lastProbeErr = null;
    while (Date.now() < deadline) {
      if (stopEpoch !== startEpoch) {
        throw new Error('noca_browser_stopped_during_start');
      }
      if (child && (child.exitCode !== null || child.killed)) {
        throw new Error(`noca_browser_exited_early:${child.exitCode}:${lastStderr.slice(-300)}`);
      }
      try {
        const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 4000 });
        if (stopEpoch !== startEpoch) {
          throw new Error('noca_browser_stopped_during_start');
        }
        if (res.ok && res.data?.ready === true) {
          return res.data;
        }
        lastProbeErr = `ready_false_${res.status}`;
      } catch (err) {
        if (stopEpoch !== startEpoch) {
          throw new Error('noca_browser_stopped_during_start');
        }
        lastProbeErr = err?.message || 'probe_failed';
      }
      await new Promise((resolve) => {
        if (stopEpoch !== startEpoch) {
          resolve();
          return;
        }
        let timer = null;
        const abortSleep = () => {
          if (timer) clearTimeout(timer);
          if (activeWaitAbort === abortSleep) activeWaitAbort = null;
          resolve();
        };
        activeWaitAbort = abortSleep;
        timer = setTimeout(abortSleep, 400);
        timer.unref?.();
      });
    }
    if (stopEpoch !== startEpoch) {
      throw new Error('noca_browser_stopped_during_start');
    }
    throw new Error(`noca_browser_ready_timeout:${lastProbeErr || 'unknown'}`);
  }

  async function start({ targetPort = port, headless = null } = {}) {
    const p = Number(targetPort) || defaultPort;
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      throw new Error('invalid_noca_browser_port');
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
        activeSessionId = null;
        executablePath = findBrowserExecutable();

        if (!fs.existsSync(path.join(packageDir, 'run_server.py'))) {
          throw new Error('noca_browser_package_missing');
        }
        const c = getCreds();
        const pythonBin = findPythonBinary(packageDir);
        const headlessFlag = typeof headless === 'boolean'
          ? (headless ? 'true' : 'false')
          : (process.env.MAPLE_NOCA_BROWSER_HEADLESS === 'true' ? 'true' : 'false');

        const childEnv = {
          ...process.env,
          NOCA_BROWSER_HOST: LOOPBACK_HOST,
          NOCA_BROWSER_PORT: String(port),
          NOCA_BROWSER_ROOT: path.join(runtimeDir, 'profile'),
          BROWSER_USER_DATA_DIR: path.join(runtimeDir, 'profile', 'default'),
          BROWSER_DOWNLOADS_PATH: path.join(runtimeDir, 'downloads'),
          NOCA_LOG_DIR: runtimeDir,
          BROWSER_HEADLESS: headlessFlag,
          NOCA_SERVICE_TLS_CERT_FILE: c.certFile,
          NOCA_SERVICE_TLS_KEY_FILE: c.keyFile,
          NOCA_SERVICE_AUTH_TOKEN_FILE: c.tokenFile,
          NOCA_SERVICE_AUTH_PUBLIC_DOCS: 'false',
        };
        if (executablePath && !process.env.BROWSER_CDP_URL) {
          childEnv.BROWSER_EXECUTABLE_PATH = executablePath;
        }

        const startEpoch = stopEpoch;
        const child = spawn(pythonBin, ['run_server.py'], {
          cwd: packageDir,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env: childEnv,
        });
        proc = child;
        startedAt = new Date().toISOString();
        child.stderr.on('data', (chunk) => {
          lastStderr = (lastStderr + chunk.toString('utf8')).slice(-2000);
        });
        child.on('exit', (code) => {
          if (proc === child) {
            proc = null;
            activeSessionId = null;
            if (code && code !== 0) lastError = `exit_${code}`;
          }
          if (activeWaitAbort) activeWaitAbort();
        });
        child.on('error', (err) => {
          lastError = err?.message || 'spawn_error';
          if (proc === child) {
            proc = null;
            activeSessionId = null;
          }
          if (activeWaitAbort) activeWaitAbort();
        });

        await waitUntilReady(45000, child, startEpoch);
        return getStatus();
      } catch (err) {
        lastError = err?.message || 'noca_browser_start_failed';
        if (proc && proc.exitCode === null) {
          try { proc.kill(); } catch {}
        }
        proc = null;
        activeSessionId = null;
        throw err;
      } finally {
        startPromise = null;
      }
    })();

    return startPromise;
  }

  async function stop() {
    stopEpoch += 1;
    if (activeWaitAbort) {
      activeWaitAbort();
      activeWaitAbort = null;
    }
    if (!proc) {
      activeSessionId = null;
      return { stopped: true, wasRunning: false };
    }
    const child = proc;
    const startingInFlight = Boolean(startPromise && !activeSessionId);
    // Best-effort cleanup of active browser sessions before terminating the controller
    if (child.exitCode === null && !startingInFlight) {
      try {
        const listRes = await requestJson('GET', '/session/list', null, { timeoutMs: 2500 });
        const sessions = Array.isArray(listRes.data?.sessions) ? listRes.data.sessions : [];
        for (const s of sessions) {
          if (s?.session_id) {
            await requestJson('POST', '/session/cleanup', { session_id: s.session_id }, { timeoutMs: 5000 }).catch(() => {});
          }
        }
      } catch {}
    }
    proc = null;
    activeSessionId = null;
    await new Promise((resolve) => {
      let settled = false;
      let fallbackTimer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        resolve();
      };
      if (child.exitCode !== null) {
        done();
        return;
      }
      child.once('exit', done);
      try { child.kill(); } catch { done(); }
      fallbackTimer = setTimeout(done, 3000);
      fallbackTimer.unref?.();
    });
    return { stopped: true, wasRunning: true };
  }

  async function close() {
    return stop();
  }

  async function getStatus() {
    const running = Boolean(proc && proc.exitCode === null);
    let ready = false;
    let activeSessions = null;
    let maxSessions = 5;
    try {
      const res = await requestJson('GET', '/health/ready', null, { timeoutMs: 2500 });
      if (res.ok && res.data) {
        ready = Boolean(res.data.ready);
        if (typeof res.data.active_sessions === 'number') {
          activeSessions = res.data.active_sessions;
        }
      }
      if (ready) {
        const listRes = await requestJson('GET', '/session/list', null, { timeoutMs: 2500 });
        if (listRes.ok && listRes.data) {
          if (typeof listRes.data.total_sessions === 'number') {
            activeSessions = listRes.data.total_sessions;
          }
          if (typeof listRes.data.max_sessions === 'number') {
            maxSessions = listRes.data.max_sessions;
          }
        }
      }
    } catch {
      ready = false;
    }
    const grant = controlGrant && typeof controlGrant.getControlGrant === 'function'
      ? controlGrant.getControlGrant()
      : null;
    const grantActive = Boolean(grant && grant.active);
    const actionReady = Boolean(ready && grantActive);
    const authorizationReason = !grantActive
      ? 'rank3_control_grant_required'
      : !ready
        ? 'noca_browser_controller_not_ready'
        : 'ready_and_authorized';
    return {
      backend: 'noca-browser',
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
        ? { hint: 'Idle — auto-starts on first maple_noca_browser_tabs, maple_noca_browser_navigate, or maple_noca_browser_act call.' }
        : {}),
      startedAt,
      activeSessions,
      maxSessions,
      executablePath,
      lastError,
    };
  }

  function checkControlGrant({ clientId = null, app = null } = {}) {
    if (controlGrant && typeof controlGrant.checkBrowserControlGrant === 'function') {
      return controlGrant.checkBrowserControlGrant({ clientId, app, executablePath });
    }
    if (typeof controlGrantProvider !== 'function') {
      return { allowed: false, reason: 'control_grant_provider_missing' };
    }
    const exeStem = executablePath ? normalizeAppStem(executablePath) : '';
    const appStem = app ? (normalizeAppStem(app) || String(app).trim().toLowerCase()) : '';
    if ((appStem && isBlockedInteractiveApp(appStem)) || (exeStem && isBlockedInteractiveApp(exeStem))) {
      return { allowed: false, reason: 'blocked_interactive_app' };
    }
    const candidates = [];
    for (const candidate of [appStem, 'browser', 'chromium', 'chrome', 'msedge', exeStem]) {
      if (candidate && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }
    let firstDenied = null;
    for (const candidate of candidates) {
      const check = controlGrantProvider({ app: candidate, clientId });
      if (check && check.allowed === true) {
        return check;
      }
      if (!firstDenied && check) {
        firstDenied = check;
      }
    }
    return firstDenied || { allowed: false, reason: 'browser_control_grant_required' };
  }

  function assertBrowserActionAllowed({
    clientId = null,
    ownerApproved = false,
    action = null,
    url = null,
  } = {}) {
    if (action === 'navigate' || (url !== null && url !== undefined)) {
      const urlCheck = validateBrowserUrl(url);
      if (!urlCheck.allowed) {
        return { allowed: false, reason: urlCheck.reason };
      }
    }
    if (ownerApproved === true) {
      return { allowed: true, reason: 'owner_approved' };
    }
    const grant = checkControlGrant({ clientId });
    if (!grant || grant.allowed !== true) {
      return { allowed: false, reason: grant?.reason || 'browser_control_grant_required' };
    }
    return { allowed: true, reason: grant.reason || 'allowed', action };
  }

  async function ensureReady() {
    const st = await getStatus();
    if (!st.ready) {
      await start({ targetPort: port });
    }
  }

  async function ensureSession({ sessionId = null } = {}) {
    await ensureReady();
    const candidate = sessionId || activeSessionId;
    if (candidate) {
      const listRes = await requestJson('GET', '/session/list', null, { timeoutMs: 5000 });
      const sessions = Array.isArray(listRes.data?.sessions) ? listRes.data.sessions : [];
      if (sessions.some((s) => s?.session_id === candidate)) {
        activeSessionId = candidate;
        return candidate;
      }
    }
    const initRes = await requestJson('POST', '/session/initiate', {
      browser_args: ['--autoplay-policy=no-user-gesture-required'],
    }, { timeoutMs: 15000 });
    if (!initRes.ok || !initRes.data?.session_id) {
      throw new Error(initRes.data?.detail || `noca_browser_session_init_http_${initRes.status}`);
    }
    activeSessionId = initRes.data.session_id;
    return activeSessionId;
  }

  async function fetchCurrentState(sid, { settleMs = 0 } = {}) {
    const payload = settleMs > 0
      ? { session_id: sid, settle_ms: settleMs }
      : { session_id: sid };
    const res = await requestJson('POST', '/state/get_current_state', payload, { timeoutMs: 30000 });
    if (!res.ok) {
      throw new Error(res.data?.detail || `noca_browser_state_http_${res.status}`);
    }
    return {
      state: res.data?.result && typeof res.data.result === 'object' ? res.data.result : {},
      screenshot: res.data?.screenshot || null,
    };
  }

  function isStaleSessionError(err) {
    const msg = String(err?.message || err || '');
    return /no close frame|connection closed|target closed|browser has been closed|session.*closed|websocket/i.test(msg);
  }

  async function listTabs({ sessionId = null } = {}) {
    let sid = await ensureSession({ sessionId });
    let recoveredFromStaleSession = false;
    let state;
    try {
      ({ state } = await fetchCurrentState(sid));
    } catch (err) {
      if (sessionId || !isStaleSessionError(err)) throw err;
      try {
        await requestJson('POST', '/session/cleanup', { session_id: sid }, { timeoutMs: 10000 });
      } catch {}
      if (activeSessionId === sid) activeSessionId = null;
      sid = await ensureSession({});
      ({ state } = await fetchCurrentState(sid));
      recoveredFromStaleSession = true;
    }
    const listRes = await requestJson('GET', '/session/list', null, { timeoutMs: 5000 });
    return {
      ok: true,
      backend: 'noca-browser',
      sessionId: sid,
      ...(recoveredFromStaleSession ? { recoveredFromStaleSession: true } : {}),
      sessions: Array.isArray(listRes.data?.sessions) ? listRes.data.sessions : [],
      currentTab: {
        url: state.url || null,
        title: state.title || null,
        currentTargetId: state.current_target_id || null,
      },
      tabs: Array.isArray(state.tabs) ? state.tabs : [],
    };
  }

  async function tabs({
    action = 'list',
    sessionId = null,
    url = null,
    targetId = null,
    clientId = null,
    ownerApproved = false,
  } = {}) {
    const actName = String(action || 'list').trim().toLowerCase();
    if (actName === 'list') {
      return listTabs({ sessionId });
    }
    if (actName === 'cleanup') {
      const sid = sessionId || activeSessionId;
      if (!sid) {
        return { ok: true, backend: 'noca-browser', action: 'cleanup', sessionId: null, result: 'no_active_session' };
      }
      await ensureReady();
      const res = await requestJson('POST', '/session/cleanup', { session_id: sid }, { timeoutMs: 15000 });
      if (activeSessionId === sid) activeSessionId = null;
      if (!res.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          action: 'cleanup',
          sessionId: sid,
          errorCode: `http_${res.status}`,
          message: res.data?.detail || res.raw,
        };
      }
      return { ok: true, backend: 'noca-browser', action: 'cleanup', sessionId: sid, result: res.data?.result || null };
    }

    if (actName === 'create' || actName === 'new' || actName === 'new_tab') {
      const auth = assertBrowserActionAllowed({ clientId, ownerApproved, action: 'new_tab', url });
      if (!auth.allowed) {
        return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: auth.reason, errorCode: auth.reason };
      }
      const sid = await ensureSession({ sessionId });
      const payload = { session_id: sid };
      if (url && String(url).trim()) payload.url = validateBrowserUrl(url).normalizedUrl;
      const res = await requestJson('POST', '/navigation/create_new_tab', payload, { timeoutMs: 30000 });
      if (!res.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          sessionId: sid,
          errorCode: `http_${res.status}`,
          message: res.data?.detail || res.raw,
        };
      }
      return { ok: true, backend: 'noca-browser', action: 'create', sessionId: sid, result: res.data?.result || null };
    }

    if (actName === 'switch' || actName === 'switch_tab') {
      const auth = assertBrowserActionAllowed({ clientId, ownerApproved, action: 'switch_tab' });
      if (!auth.allowed) {
        return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: auth.reason, errorCode: auth.reason };
      }
      if (!targetId || typeof targetId !== 'string') {
        throw new Error('noca_browser_target_id_required');
      }
      const sid = await ensureSession({ sessionId });
      const res = await requestJson('POST', '/navigation/switch_tab', { session_id: sid, target_id: targetId }, { timeoutMs: 15000 });
      if (!res.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          sessionId: sid,
          errorCode: `http_${res.status}`,
          message: res.data?.detail || res.raw,
        };
      }
      return { ok: true, backend: 'noca-browser', action: 'switch', sessionId: sid, result: res.data?.result || null };
    }

    if (actName === 'close' || actName === 'close_tab') {
      const auth = assertBrowserActionAllowed({ clientId, ownerApproved, action: 'close_tab' });
      if (!auth.allowed) {
        return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: auth.reason, errorCode: auth.reason };
      }
      if (!targetId || typeof targetId !== 'string') {
        throw new Error('noca_browser_target_id_required');
      }
      const sid = await ensureSession({ sessionId });
      const res = await requestJson('POST', '/navigation/close_tab', { session_id: sid, target_id: targetId }, { timeoutMs: 15000 });
      if (!res.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          sessionId: sid,
          errorCode: `http_${res.status}`,
          message: res.data?.detail || res.raw,
        };
      }
      return { ok: true, backend: 'noca-browser', action: 'close', sessionId: sid, result: res.data?.result || null };
    }

    throw new Error(`unsupported_noca_browser_tab_action:${actName}`);
  }

  async function navigate({
    url,
    sessionId = null,
    clientId = null,
    ownerApproved = false,
    includeState = true,
  } = {}) {
    const checked = validateBrowserUrl(url);
    if (!checked.allowed) {
      return {
        ok: false,
        backend: 'noca-browser',
        status: 'DENIED',
        reason: checked.reason || 'blocked_browser_url_scheme',
        errorCode: checked.reason || 'blocked_browser_url_scheme',
      };
    }
    const auth = assertBrowserActionAllowed({ clientId, ownerApproved, action: 'navigate', url: checked.normalizedUrl });
    if (!auth.allowed) {
      return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: auth.reason, errorCode: auth.reason };
    }
    const targetUrl = checked.normalizedUrl;
    const sid = await ensureSession({ sessionId });
    const navRes = await requestJson(
      'POST',
      '/navigation/go_to_url',
      { session_id: sid, url: targetUrl },
      { timeoutMs: 45000 },
    );
    if (!navRes.ok) {
      return {
        ok: false,
        backend: 'noca-browser',
        status: 'FAILED',
        sessionId: sid,
        errorCode: `http_${navRes.status}`,
        message: navRes.data?.detail || navRes.raw,
      };
    }

    let state = null;
    if (includeState !== false) {
      ({ state } = await fetchCurrentState(sid));
    }

    return {
      ok: true,
      backend: 'noca-browser',
      sessionId: sid,
      url: state?.url || targetUrl,
      title: state?.title || null,
      tabCount: state?.tab_count ?? (Array.isArray(state?.tabs) ? state.tabs.length : null),
      tabs: Array.isArray(state?.tabs) ? state.tabs : [],
      result: navRes.data?.result ?? null,
    };
  }

  async function act({
    action,
    sessionId = null,
    index = null,
    text = null,
    key = null,
    pressEnter = false,
    x = null,
    y = null,
    optionIndex = null,
    targetId = null,
    url = null,
    dialogAction = null,
    dialogPromptText = null,
    settleMs = null,
    includeScreenshot = false,
    expectUrlContains = null,
    expectUrlNotContains = null,
    expectTitleContains = null,
    tabChanged = false,
    clientId = null,
    ownerApproved = false,
  } = {}) {
    const actName = String(action || '').trim().toLowerCase();
    if (!actName) {
      throw new Error('noca_browser_action_required');
    }

    const expectUrlContainsList = normalizeStringList(expectUrlContains, 'invalid_browser_target_expect');
    const expectUrlNotContainsList = normalizeStringList(expectUrlNotContains, 'invalid_browser_target_expect');
    const expectTitleContainsList = normalizeStringList(expectTitleContains, 'invalid_browser_target_expect');
    const normalizedDialogAction = normalizeDialogAction(dialogAction);
    const normalizedDialogPromptText = normalizeDialogPromptText(dialogPromptText);
    const effectiveSettleMs = normalizeSettleMs(settleMs, actName);
    const wantTabChanged = tabChanged === true;
    const hasExpectChecks = (
      expectUrlContainsList.length > 0
      || expectUrlNotContainsList.length > 0
      || expectTitleContainsList.length > 0
    );
    const isReadAction = READ_ACTIONS.has(actName);
    const isInPageMutating = IN_PAGE_MUTATING_ACTIONS.has(actName);
    const isTabOrNav = TAB_OR_NAV_ACTIONS.has(actName);

    if (isReadAction) {
      if (url !== null && url !== undefined && String(url).trim() !== '') {
        const urlCheck = validateBrowserUrl(url);
        if (!urlCheck.allowed) {
          return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: urlCheck.reason, errorCode: urlCheck.reason };
        }
      }
    } else if (MUTATING_ACTIONS.has(actName)) {
      const auth = assertBrowserActionAllowed({ clientId, ownerApproved, action: actName, url });
      if (!auth.allowed) {
        return { ok: false, backend: 'noca-browser', status: 'DENIED', reason: auth.reason, errorCode: auth.reason };
      }
    } else {
      throw new Error(`unsupported_noca_browser_action:${actName}`);
    }

    if (actName === 'cleanup') {
      const sid = sessionId || activeSessionId;
      if (!sid) {
        return { ok: true, backend: 'noca-browser', action: 'cleanup', sessionId: null, result: 'no_active_session', state: null, dialogs: [], dialogHandled: false };
      }
      await ensureReady();
      const res = await requestJson('POST', '/session/cleanup', { session_id: sid }, { timeoutMs: 15000 });
      if (activeSessionId === sid) activeSessionId = null;
      if (!res.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          action: 'cleanup',
          sessionId: sid,
          errorCode: `http_${res.status}`,
          message: res.data?.detail || res.raw,
          state: null,
        };
      }
      const cleanupDialogs = normalizeDialogs(res.data?.dialogs);
      return {
        ok: true,
        backend: 'noca-browser',
        action: 'cleanup',
        sessionId: sid,
        result: res.data?.result ?? null,
        state: null,
        dialogs: cleanupDialogs,
        dialogHandled: cleanupDialogs.length > 0,
      };
    }

    const sid = await ensureSession({ sessionId });

    if (actName === 'get_state') {
      const { state, screenshot } = await fetchCurrentState(sid, { settleMs: effectiveSettleMs });
      return {
        ok: true,
        backend: 'noca-browser',
        action: 'get_state',
        sessionId: sid,
        result: state,
        state: {
          url: state.url || null,
          title: state.title || null,
          interactiveElements: state.interactive_elements || '',
          tabCount: state.tab_count ?? (Array.isArray(state.tabs) ? state.tabs.length : 0),
        },
        dialogs: [],
        dialogHandled: false,
        ...(includeScreenshot && screenshot ? { screenshotBase64: screenshot } : {}),
      };
    }

    let route = null;
    let payload = null;
    if (actName === 'get_content') {
      route = '/state/get_page_content';
      payload = { session_id: sid };
    } else if (actName === 'get_dropdown_options') {
      if (!isValidElementIndex(index)) throw new Error('noca_browser_element_index_required');
      route = '/interaction/get_dropdown_options';
      payload = { session_id: sid, index: Number(index) };
    } else if (actName === 'read_input_value') {
      if (!isValidElementIndex(index)) throw new Error('noca_browser_element_index_required');
      route = '/interaction/get_element_value';
      payload = { session_id: sid, index: Number(index) };
    } else if (actName === 'click') {
      if (!isValidElementIndex(index)) throw new Error('noca_browser_element_index_required');
      route = '/interaction/click_element';
      payload = { session_id: sid, index: Number(index) };
    } else if (actName === 'type') {
      if (!isValidElementIndex(index)) throw new Error('noca_browser_element_index_required');
      route = '/interaction/input_text';
      payload = { session_id: sid, index: Number(index), text: String(text ?? '') };
    } else if (actName === 'press_key') {
      if (typeof key !== 'string' || !key.trim()) throw new Error('noca_browser_key_required');
      route = '/interaction/send_keys';
      payload = { session_id: sid, key: key.trim() };
    } else if (actName === 'scroll') {
      route = '/interaction/scroll';
      payload = { session_id: sid, x: Number(x) || 0, y: y === null || y === undefined ? 500 : Number(y) };
    } else if (actName === 'scroll_to_text') {
      if (typeof text !== 'string' || !text.trim()) throw new Error('noca_browser_text_required');
      route = '/navigation/scroll_to_text';
      payload = { session_id: sid, text };
    } else if (actName === 'back') {
      route = '/navigation/go_back';
      payload = { session_id: sid };
    } else if (actName === 'refresh') {
      route = '/navigation/refresh';
      payload = { session_id: sid };
    } else if (actName === 'select_dropdown') {
      if (!isValidElementIndex(index)) throw new Error('noca_browser_element_index_required');
      if (optionIndex === null || optionIndex === undefined) throw new Error('noca_browser_option_index_required');
      route = '/interaction/select_dropdown_option';
      payload = { session_id: sid, index: Number(index), option_index: String(optionIndex) };
    } else if (actName === 'new_tab') {
      route = '/navigation/create_new_tab';
      payload = { session_id: sid };
      if (url && String(url).trim()) payload.url = validateBrowserUrl(url).normalizedUrl;
    } else if (actName === 'switch_tab') {
      if (!targetId || typeof targetId !== 'string') throw new Error('noca_browser_target_id_required');
      route = '/navigation/switch_tab';
      payload = { session_id: sid, target_id: targetId };
    } else if (actName === 'close_tab') {
      if (!targetId || typeof targetId !== 'string') throw new Error('noca_browser_target_id_required');
      route = '/navigation/close_tab';
      payload = { session_id: sid, target_id: targetId };
    }

    if (normalizedDialogAction !== null) {
      payload.dialog_action = normalizedDialogAction;
    }
    if (normalizedDialogPromptText !== null) {
      payload.dialog_prompt_text = normalizedDialogPromptText;
    }

    let before = null;
    if (isInPageMutating && (hasExpectChecks || wantTabChanged)) {
      let preState = null;
      try {
        const fetchedPre = await fetchCurrentState(sid);
        preState = fetchedPre.state;
      } catch {
        preState = null;
      }
      if (!preState || !hasObservedTabState(preState)) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'TARGET_MISMATCH',
          reason: 'browser_state_lookup_failed',
          errorCode: 'browser_state_lookup_failed',
          action: actName,
          sessionId: sid,
          actualUrl: null,
          actualTitle: null,
          failedChecks: ['stateUnavailable'],
          state: null,
        };
      }
      before = extractTabSnapshot(preState);
      if (hasExpectChecks) {
        const failedChecks = [];
        const observedPreUrl = hasObservedUrl(preState.url) ? preState.url : null;
        if (expectUrlContainsList.length > 0 && (!observedPreUrl || !matchesContains(observedPreUrl, expectUrlContainsList))) {
          failedChecks.push('expectUrlContains');
        }
        if (expectUrlNotContainsList.length > 0 && (!observedPreUrl || !matchesNotContains(observedPreUrl, expectUrlNotContainsList))) {
          failedChecks.push('expectUrlNotContains');
        }
        if (expectTitleContainsList.length > 0 && !matchesContains(preState.title, expectTitleContainsList)) {
          failedChecks.push('expectTitleContains');
        }
        if (failedChecks.length > 0) {
          return {
            ok: false,
            backend: 'noca-browser',
            status: 'TARGET_MISMATCH',
            reason: 'browser_target_mismatch',
            errorCode: 'browser_target_mismatch',
            action: actName,
            sessionId: sid,
            actualUrl: preState.url || null,
            actualTitle: preState.title || null,
            failedChecks,
            state: null,
          };
        }
      }
    } else if (isTabOrNav && (wantTabChanged || hasExpectChecks)) {
      let preState = null;
      try {
        const fetchedPre = await fetchCurrentState(sid);
        preState = fetchedPre.state;
      } catch {
        preState = null;
      }
      if (!preState || !hasObservedTabState(preState)) {
        if (wantTabChanged) {
          return {
            ok: false,
            backend: 'noca-browser',
            status: 'TARGET_MISMATCH',
            reason: 'browser_state_lookup_failed',
            errorCode: 'browser_state_lookup_failed',
            action: actName,
            sessionId: sid,
            actualUrl: null,
            actualTitle: null,
            failedChecks: ['stateUnavailable'],
            state: null,
          };
        }
        preState = null;
      }
      before = extractTabSnapshot(preState);
    }

    const res = await requestJson('POST', route, payload, { timeoutMs: 30000 });
    if (!res.ok) {
      return {
        ok: false,
        backend: 'noca-browser',
        status: 'FAILED',
        action: actName,
        sessionId: sid,
        errorCode: `http_${res.status}`,
        message: res.data?.detail || res.raw,
        state: null,
      };
    }

    const dialogs = normalizeDialogs(res.data?.dialogs);

    if (actName === 'type' && pressEnter === true) {
      const enterPayload = {
        session_id: sid,
        key: 'Enter',
        ...(normalizedDialogAction !== null ? { dialog_action: normalizedDialogAction } : {}),
        ...(normalizedDialogPromptText !== null ? { dialog_prompt_text: normalizedDialogPromptText } : {}),
      };
      const enterRes = await requestJson('POST', '/interaction/send_keys', enterPayload, { timeoutMs: 15000 });
      if (!enterRes.ok) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'FAILED',
          action: actName,
          sessionId: sid,
          errorCode: `enter_http_${enterRes.status}`,
          message: enterRes.data?.detail || enterRes.raw,
          state: null,
        };
      }
      dialogs.push(...normalizeDialogs(enterRes.data?.dialogs));
    }

    let stateOut = null;
    let screenshot = null;
    let stateFetchFailed = false;
    if (actName !== 'get_content' && actName !== 'get_dropdown_options' && actName !== 'read_input_value') {
      try {
        const fetched = await fetchCurrentState(sid, { settleMs: effectiveSettleMs });
        stateOut = fetched.state;
        screenshot = fetched.screenshot;
      } catch {
        stateFetchFailed = true;
      }
    }

    const stateSettled = !isReadAction ? computeStateSettled(stateOut, stateFetchFailed) : null;

    const needPostVerification = (isInPageMutating && wantTabChanged) || (isTabOrNav && (wantTabChanged || hasExpectChecks));
    if (needPostVerification) {
      if (!stateOut || !hasObservedTabState(stateOut)) {
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'VERIFICATION_FAILED',
          reason: 'post_action_observation_failed',
          errorCode: 'post_action_observation_failed',
          action: actName,
          sessionId: sid,
          before,
          after: null,
          failedChecks: ['stateUnavailable'],
          result: res.data?.result ?? null,
          state: null,
          dialogs,
          dialogHandled: dialogs.length > 0,
          actionCompleted: true,
          stateSettled: false,
          settleMs: effectiveSettleMs,
        };
      }

      const after = extractTabSnapshot(stateOut);
      const failedChecks = [];
      if (wantTabChanged && !didTabStateChange(before, after)) {
        failedChecks.push('tabChanged');
      }
      if (isTabOrNav) {
        const observedPostUrl = hasObservedUrl(stateOut.url) ? stateOut.url : null;
        if (expectUrlContainsList.length > 0 && (!observedPostUrl || !matchesContains(observedPostUrl, expectUrlContainsList))) {
          failedChecks.push('expectUrlContains');
        }
        if (expectUrlNotContainsList.length > 0 && (!observedPostUrl || !matchesNotContains(observedPostUrl, expectUrlNotContainsList))) {
          failedChecks.push('expectUrlNotContains');
        }
        if (expectTitleContainsList.length > 0 && !matchesContains(stateOut.title, expectTitleContainsList)) {
          failedChecks.push('expectTitleContains');
        }
      }

      if (failedChecks.length > 0) {
        const errCode = (failedChecks.length === 1 && failedChecks[0] === 'tabChanged')
          ? 'post_action_tab_not_changed'
          : 'post_action_target_mismatch';
        return {
          ok: false,
          backend: 'noca-browser',
          status: 'VERIFICATION_FAILED',
          reason: errCode,
          errorCode: errCode,
          action: actName,
          sessionId: sid,
          before,
          after,
          failedChecks,
          result: res.data?.result ?? null,
          state: {
            url: stateOut.url || null,
            title: stateOut.title || null,
            interactiveElements: stateOut.interactive_elements || '',
            tabCount: after.tabCount ?? 0,
          },
          dialogs,
          dialogHandled: dialogs.length > 0,
          actionCompleted: true,
          stateSettled,
          settleMs: effectiveSettleMs,
        };
      }
    }

    const actionResult = actName === 'read_input_value'
      ? sanitizeElementValueResult(res.data?.result)
      : (res.data?.result ?? null);

    return {
      ok: true,
      backend: 'noca-browser',
      action: actName,
      sessionId: sid,
      result: actionResult,
      state: stateOut ? {
        url: stateOut.url || null,
        title: stateOut.title || null,
        interactiveElements: stateOut.interactive_elements || '',
        tabCount: stateOut.tab_count ?? (Array.isArray(stateOut.tabs) ? stateOut.tabs.length : 0),
      } : null,
      dialogs,
      dialogHandled: dialogs.length > 0,
      ...(!isReadAction ? {
        actionCompleted: true,
        stateSettled,
        settleMs: effectiveSettleMs,
      } : {}),
      ...(includeScreenshot && screenshot ? { screenshotBase64: screenshot } : {}),
    };
  }

  return {
    start,
    stop,
    close,
    getStatus,
    checkControlGrant,
    assertBrowserActionAllowed,
    ensureSession,
    listTabs,
    tabs,
    navigate,
    act,
  };
}

module.exports = {
  DEFAULT_NOCA_BROWSER_PORT,
  findBrowserExecutable,
  validateBrowserUrl,
  createNocaBrowserController,
};
