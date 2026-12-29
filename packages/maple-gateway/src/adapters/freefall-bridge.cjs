'use strict';
// Loopback-only WebSocket "brain" bridge for walidboulanouar/freefall (MIT).
// Speaks protocol/freefall-protocol.v1.json so `freefall-windows` can connect
// directly to Maple without running Freefall's Python brain.
//
// Security invariants:
// - Loopback-only binding (127.0.0.1 / ::1 / localhost).
// - Fail-closed command execution: non-dry-run commands require explicit ownerApproved === true.
// - Blocks known password-manager executables and WindowsTerminal in background mode.
// - Never logs typed text, clipboard contents, or raw frame bytes.
// - Zero external dependencies (Node built-in http + crypto RFC 6455 framing).

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SESSION_PATH = '/v1/session';
const PROBE_PATH = '/v1/freefall-probe';
const WS_CLOSE_POLICY = 1008; // RFC 6455 CloseCode::Policy expected by Freefall's owner::listener probe
const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB hard cap per frame
const MEDIA_HEADER_BYTES = 13; // >BdI: uint8 kind, float64 ts, uint32 seq
const MEDIA_KIND_SCREEN_FRAME = 1;

// Password-manager executable stems (inspired by Freefall's PasswordManagers.swift).
const BLOCKED_PASSWORD_APPS = new Set([
  '1password',
  '1password7',
  '1password8',
  'bitwarden',
  'keepass',
  'keepassxc',
  'dashlane',
  'lastpass',
  'enpass',
  'nordpass',
  'protonpass',
  'proton pass',
  'authy',
  'roboform',
  'keeper',
  'keychain',
  'credentialuibroker'
]);

function normalizeAppStem(name) {
  if (typeof name !== 'string') return '';
  const base = path.win32.basename(name.trim()).replace(/\.exe$/i, '');
  return path.posix.basename(base).trim().toLowerCase();
}

const SENSITIVE_TEXT_RE = /(?:\.(?:token|env|dpapi|pem|key|pfx|p12)\b|\b(?:id_rsa|id_ed25519|bootstrap|credentials?|secrets?|passwords?|api[_-]?key|bearer\s+[a-z0-9._-]{8,})\b)/i;

function redactSensitiveText(value, maxLen = 160) {
  if (typeof value !== 'string') return value;
  const trimmed = value.slice(0, maxLen);
  if (SENSITIVE_TEXT_RE.test(trimmed)) {
    return '[REDACTED_SENSITIVE]';
  }
  return trimmed;
}

function sanitizeAxElements(elements) {
  if (!Array.isArray(elements)) return [];
  return elements.slice(0, 500).map(el => {
    if (!el || typeof el !== 'object') return el;
    const copy = { ...el };
    if (typeof copy.title === 'string') copy.title = redactSensitiveText(copy.title);
    if (typeof copy.label === 'string') copy.label = redactSensitiveText(copy.label);
    if (typeof copy.value === 'string') copy.value = redactSensitiveText(copy.value);
    return copy;
  });
}

const CONTROL_ROLES = new Set([
  'button',
  'menuitem',
  'tab',
  'field',
  'textfield',
  'checkbox',
  'radio',
  'combobox',
  'slider',
  'link',
  'window'
]);

function filterAxElementsByDetail(elements, detail = 'controls_only') {
  const list = Array.isArray(elements) ? elements : [];
  if (detail === 'full') return list;
  const filtered = [];
  for (const el of list) {
    if (!el || typeof el !== 'object') continue;
    const role = String(el.role || '').toLowerCase();
    if (!CONTROL_ROLES.has(role)) continue;
    const copy = { ...el };
    delete copy.value;
    filtered.push(copy);
  }
  return filtered;
}

function sanitizeAxWindows(windows) {
  if (!Array.isArray(windows)) return [];
  return windows.slice(0, 100).map(w => {
    if (!w || typeof w !== 'object') return w;
    const copy = { ...w };
    if (typeof copy.title === 'string') copy.title = redactSensitiveText(copy.title);
    return copy;
  });
}

const BLOCKED_INTERACTIVE_APPS = new Set([
  'windowsterminal',
  'wt',
  'cmd',
  'powershell',
  'pwsh',
  'conhost',
  'regedit',
  'mmc',
  'taskmgr',
  'secpol',
  'gpedit'
]);

const MAX_CONTROL_TTL_MS = 30 * 60 * 1000;
const MIN_CONTROL_TTL_MS = 60 * 1000;
const GRANT_CLIENT_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

function isBlockedPasswordApp(name) {
  const stem = normalizeAppStem(name);
  if (!stem) return false;
  return BLOCKED_PASSWORD_APPS.has(stem);
}

function isBlockedInteractiveApp(name) {
  const stem = normalizeAppStem(name);
  if (!stem) return false;
  return BLOCKED_PASSWORD_APPS.has(stem) || BLOCKED_INTERACTIVE_APPS.has(stem);
}

function validateLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(h)) {
    throw new Error('non_loopback_host_rejected');
  }
  return h;
}

function encodeWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function parseMediaFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MEDIA_HEADER_BYTES) return null;
  const kind = buf.readUInt8(0);
  const ts = buf.readDoubleBE(1);
  const seq = buf.readUInt32BE(9);
  const payload = buf.subarray(MEDIA_HEADER_BYTES);
  return { kind, ts, seq, payload };
}

function sanitizeClientState(data) {
  if (!data || typeof data !== 'object') return null;
  return {
    held: Boolean(data.held),
    frontmost_app: typeof data.frontmost_app === 'string' ? data.frontmost_app.slice(0, 128) : null,
    frontmost_bundle: typeof data.frontmost_bundle === 'string' ? data.frontmost_bundle.slice(0, 128) : null,
    pointer: Array.isArray(data.pointer) && data.pointer.length === 2
      ? [Number(data.pointer[0]) || 0, Number(data.pointer[1]) || 0]
      : null,
    drive_consent: Boolean(data.drive_consent),
    ax_focus: Boolean(data.ax_focus),
    frames_held: Boolean(data.frames_held)
  };
}

function createFreefallBridge({
  host = '127.0.0.1',
  port = 8765,
  sessionPath = SESSION_PATH,
  onEvent = () => {},
  onLog = () => {}
} = {}) {
  const boundHost = validateLoopbackHost(host);
  let server = null;
  let boundPort = null;
  let activeSocket = null;
  let sessionId = null;
  let sessionMeta = null;
  let latestState = null;
  let latestFrameMeta = null;
  let latestScreenFrame = null; // { seq, ts, bytes, updatedAtMs }
  let pendingAx = new Map();
  let pendingCmds = new Map();
  let closed = false;

  function clearPending(reason) {
    for (const [, p] of pendingAx) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pendingAx.clear();
    for (const [, p] of pendingCmds) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pendingCmds.clear();
  }

  function resetSession() {
    clearPending('freefall_client_disconnected');
    activeSocket = null;
    sessionId = null;
    sessionMeta = null;
    latestState = null;
    latestFrameMeta = null;
    latestScreenFrame = null;
  }

  function sendJson(type, data) {
    if (!activeSocket || activeSocket.destroyed || !activeSocket.writable) {
      throw new Error('freefall_client_not_connected');
    }
    const envelope = {
      type,
      id: crypto.randomUUID(),
      session: sessionId || 'pending',
      ts: Date.now() / 1000,
      data: data || {}
    };
    const frame = encodeWsFrame(0x1, Buffer.from(JSON.stringify(envelope), 'utf8'));
    activeSocket.write(frame);
    return envelope;
  }

  function handleEnvelope(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    const type = msg.type;
    const data = msg.data && typeof msg.data === 'object' ? msg.data : {};

    if (type === 'session.create') {
      sessionId = `ff_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      sessionMeta = {
        mode: typeof data.mode === 'string' ? data.mode : 'dry-run',
        modes: Array.isArray(data.modes) ? data.modes.filter(x => typeof x === 'string') : ['dry-run'],
        target_app: typeof data.target_app === 'string' ? data.target_app.slice(0, 128) : null,
        platform: typeof data.platform === 'string' ? data.platform.slice(0, 64) : null,
        capabilities: Array.isArray(data.capabilities) ? data.capabilities.filter(x => typeof x === 'string') : [],
        displays: Array.isArray(data.displays) ? data.displays : [],
        connectedAtMs: Date.now()
      };
      sendJson('session.created', {
        session: sessionId,
        brain: 'maple',
        provider: 'maple-hub',
        decider: 'owner-gated-mcp',
        voice_local: false,
        screen_local: true
      });
      onLog(`[Freefall Bridge] Session created: ${sessionId} (mode=${sessionMeta.mode}, target=${sessionMeta.target_app || 'fullscreen'})`);
      onEvent({ type: 'session.created', sessionId, meta: sessionMeta });
      return;
    }

    if (type === 'client.state') {
      latestState = sanitizeClientState(data);
      if (latestState?.frontmost_app && isBlockedPasswordApp(latestState.frontmost_app)) {
        latestScreenFrame = null;
      }
      onEvent({ type: 'client.state', state: latestState });
      return;
    }

    if (type === 'media.frame.meta') {
      latestFrameMeta = {
        seq: Number(data.seq) || 0,
        width: Number(data.width) || 0,
        height: Number(data.height) || 0,
        display: data.display ?? null,
        scale: Number(data.scale) || 1,
        captured: data.captured !== false
      };
      onEvent({ type: 'media.frame.meta', meta: latestFrameMeta });
      return;
    }

    if (type === 'ax.result') {
      const qid = data.query_id;
      const waiter = qid && pendingAx.get(qid);
      if (waiter) {
        clearTimeout(waiter.timer);
        pendingAx.delete(qid);
        waiter.resolve({
          query_id: qid,
          app: typeof data.app === 'string' ? data.app.slice(0, 128) : null,
          elements: sanitizeAxElements(data.elements),
          windows: sanitizeAxWindows(data.windows),
          covers: Array.isArray(data.covers) ? data.covers : [],
          frame: data.frame ?? null
        });
      }
      onEvent({ type: 'ax.result', query_id: qid });
      return;
    }

    if (type === 'computer.command.results') {
      const results = Array.isArray(data.results) ? data.results : [];
      for (const r of results) {
        if (!r || typeof r.cmd_id !== 'string') continue;
        const waiter = pendingCmds.get(r.cmd_id);
        if (waiter) {
          clearTimeout(waiter.timer);
          pendingCmds.delete(r.cmd_id);
          waiter.resolve({
            cmd_id: r.cmd_id,
            ok: Boolean(r.ok),
            at: r.at ?? null,
            error: typeof r.error === 'string' ? r.error : null,
            observed: r.observed ?? null
          });
        }
      }
      onEvent({ type: 'computer.command.results', count: results.length });
    }
  }

  function handleBinary(buf) {
    const media = parseMediaFrame(buf);
    if (!media) return;
    if (media.kind === MEDIA_KIND_SCREEN_FRAME && media.payload.length > 0 && media.payload.length <= MAX_FRAME_BYTES) {
      latestScreenFrame = {
        seq: media.seq,
        ts: media.ts,
        bytes: Buffer.from(media.payload),
        updatedAtMs: Date.now()
      };
      onEvent({ type: 'screen_frame', seq: media.seq, sizeBytes: media.payload.length });
    }
  }

  function attachSocket(socket) {
    if (activeSocket && !activeSocket.destroyed) {
      try {
        socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        socket.end();
      } catch {}
      return;
    }
    activeSocket = socket;
    let buffer = Buffer.alloc(0);
    let fragOpcode = null;
    let fragChunks = [];
    let fragBytes = 0;

    const closeWithProtocolError = () => {
      try {
        if (!socket.destroyed) socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        socket.destroy();
      } catch {}
    };

    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (!masked) {
          // RFC 6455 requires all client-to-server frames to be masked.
          closeWithProtocolError();
          return;
        }
        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          const bigLen = buffer.readBigUInt64BE(2);
          if (bigLen > BigInt(MAX_FRAME_BYTES)) {
            closeWithProtocolError();
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }
        if (payloadLen > MAX_FRAME_BYTES) {
          closeWithProtocolError();
          return;
        }
        const totalLen = offset + 4 + payloadLen;
        if (buffer.length < totalLen) return;

        const maskKey = buffer.subarray(offset, offset + 4);
        const rawPayload = buffer.subarray(offset + 4, totalLen);
        buffer = buffer.subarray(totalLen);

        const payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = rawPayload[i] ^ maskKey[i & 3];
        }

        if (opcode === 0x8) { // close
          try { socket.write(encodeWsFrame(0x8, Buffer.alloc(0))); } catch {}
          socket.end();
          return;
        }
        if (opcode === 0x9) { // ping -> pong
          try { socket.write(encodeWsFrame(0xa, payload)); } catch {}
          continue;
        }
        if (opcode === 0xa) { // pong
          continue;
        }

        if (opcode === 0x0) {
          if (fragOpcode === null) {
            closeWithProtocolError();
            return;
          }
          fragBytes += payload.length;
          if (fragBytes > MAX_FRAME_BYTES) {
            closeWithProtocolError();
            return;
          }
          fragChunks.push(payload);
          if (!fin) continue;
          const full = Buffer.concat(fragChunks);
          const effective = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          fragBytes = 0;
          if (effective === 0x1) {
            try { handleEnvelope(JSON.parse(full.toString('utf8'))); } catch {}
          } else if (effective === 0x2) {
            handleBinary(full);
          }
          continue;
        }

        if (fragOpcode !== null) {
          closeWithProtocolError();
          return;
        }

        if (!fin) {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragBytes = payload.length;
          continue;
        }

        if (opcode === 0x1) {
          try { handleEnvelope(JSON.parse(payload.toString('utf8'))); } catch {}
        } else if (opcode === 0x2) {
          handleBinary(payload);
        }
      }
    });

    socket.on('end', () => {
      if (activeSocket === socket) {
        onLog(`[Freefall Bridge] Client ended stream (${sessionId || 'no-session'})`);
        try { socket.destroy(); } catch {}
        resetSession();
      }
    });
    socket.on('close', () => {
      if (activeSocket === socket) {
        onLog(`[Freefall Bridge] Client disconnected (${sessionId || 'no-session'})`);
        resetSession();
      }
    });
    socket.on('error', () => {
      if (activeSocket === socket) {
        try { socket.destroy(); } catch {}
        resetSession();
      }
    });
  }

  function start() {
    if (closed) return Promise.reject(new Error('freefall_bridge_closed'));
    if (server) return Promise.resolve({ host: boundHost, port: boundPort, url: `ws://${boundHost}:${boundPort}${sessionPath}` });

    return new Promise((resolve, reject) => {
      const srv = http.createServer((_req, res) => {
        res.writeHead(426, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'websocket_upgrade_required' }));
      });

      srv.on('upgrade', (req, socket) => {
        let reqUrl;
        try {
          reqUrl = new URL(req.url || '/', `http://${boundHost}`);
        } catch {
          socket.destroy();
          return;
        }
        if (reqUrl.pathname === PROBE_PATH) {
          const probeKey = req.headers['sec-websocket-key'];
          if (typeof probeKey !== 'string' || !probeKey.trim()) {
            socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
          const probeAccept = crypto.createHash('sha1').update(probeKey.trim() + WS_MAGIC).digest('base64');
          socket.on('error', () => {});
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${probeAccept}\r\n\r\n`
          );
          const closePayload = Buffer.allocUnsafe(2);
          closePayload.writeUInt16BE(WS_CLOSE_POLICY, 0);
          let destroyTimer = null;
          const closeTimer = setTimeout(() => {
            if (!socket.destroyed && socket.writable) {
              try {
                socket.write(encodeWsFrame(0x8, closePayload));
                socket.end();
                destroyTimer = setTimeout(() => { try { socket.destroy(); } catch {} }, 50);
                destroyTimer.unref?.();
              } catch {}
            }
          }, 15);
          closeTimer.unref?.();
          socket.once('close', () => {
            clearTimeout(closeTimer);
            if (destroyTimer) clearTimeout(destroyTimer);
          });
          return;
        }
        if (reqUrl.pathname !== sessionPath) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const origin = req.headers.origin;
        if (typeof origin === 'string' && origin.trim()) {
          let okOrigin = false;
          try {
            const parsedOrigin = new URL(origin.trim());
            okOrigin = parsedOrigin.protocol === 'http:' && LOOPBACK_HOSTS.has(parsedOrigin.hostname.toLowerCase());
          } catch {}
          if (!okOrigin) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
        }
        const key = req.headers['sec-websocket-key'];
        if (typeof key !== 'string' || !key.trim()) {
          socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        if (activeSocket && !activeSocket.destroyed) {
          socket.write('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const accept = crypto.createHash('sha1').update(key.trim() + WS_MAGIC).digest('base64');
        socket.on('error', () => {});
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        attachSocket(socket);
      });

      srv.once('error', reject);
      srv.listen(port, boundHost, () => {
        srv.removeListener('error', reject);
        server = srv;
        const addr = srv.address();
        boundPort = addr && typeof addr === 'object' ? addr.port : port;
        resolve({
          host: boundHost,
          port: boundPort,
          url: `ws://${boundHost}:${boundPort}${sessionPath}`
        });
      });
    });
  }

  function close() {
    closed = true;
    if (activeSocket && !activeSocket.destroyed) {
      try { activeSocket.write(encodeWsFrame(0x8, Buffer.alloc(0))); } catch {}
      try { activeSocket.destroy(); } catch {}
    }
    resetSession();
    if (!server) return Promise.resolve();
    const srv = server;
    server = null;
    if (typeof srv.closeAllConnections === 'function') {
      try { srv.closeAllConnections(); } catch {}
    }
    return new Promise(resolve => srv.close(() => resolve()));
  }

  function getStatus() {
    return {
      listening: Boolean(server),
      url: boundPort !== null ? `ws://${boundHost}:${boundPort}${sessionPath}` : null,
      connected: Boolean(activeSocket && !activeSocket.destroyed && sessionId),
      sessionId,
      session: sessionMeta,
      state: latestState,
      frameMeta: latestFrameMeta,
      hasFrame: Boolean(latestScreenFrame),
      frameBytes: latestScreenFrame ? latestScreenFrame.bytes.length : 0
    };
  }

  function getLatestFrame({ includeBase64 = false, maxAgeMs = 30_000 } = {}) {
    if (!latestScreenFrame) return null;
    if (latestState?.frontmost_app && isBlockedPasswordApp(latestState.frontmost_app)) {
      latestScreenFrame = null;
      return null;
    }
    if (Date.now() - latestScreenFrame.updatedAtMs > maxAgeMs) {
      latestScreenFrame = null;
      return null;
    }
    const out = {
      seq: latestScreenFrame.seq,
      ts: latestScreenFrame.ts,
      sizeBytes: latestScreenFrame.bytes.length,
      updatedAtMs: latestScreenFrame.updatedAtMs
    };
    if (includeBase64) out.jpegBase64 = latestScreenFrame.bytes.toString('base64');
    return out;
  }

  function queryAx({ app = null, windowsOnly = false, detail = 'controls_only', timeoutMs = 8000 } = {}) {
    if (!activeSocket || activeSocket.destroyed || !sessionId) {
      return Promise.reject(new Error('freefall_client_not_connected'));
    }
    if (app && isBlockedPasswordApp(app)) {
      return Promise.reject(new Error('blocked_password_manager_app'));
    }
    const modeDetail = detail === 'full' ? 'full' : 'controls_only';
    const queryId = `ax_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAx.delete(queryId);
        reject(new Error('freefall_ax_timeout'));
      }, timeoutMs);
      pendingAx.set(queryId, {
        resolve: raw => {
          const allElements = Array.isArray(raw?.elements) ? raw.elements : [];
          const filtered = filterAxElementsByDetail(allElements, modeDetail);
          resolve({
            ...raw,
            elements: filtered,
            detail: modeDetail,
            omittedContentCount: Math.max(0, allElements.length - filtered.length)
          });
        },
        reject,
        timer
      });
      try {
        sendJson('ax.query', {
          query_id: queryId,
          ...(app ? { app: String(app) } : {}),
          ...(windowsOnly ? { windows_only: true } : {})
        });
      } catch (err) {
        clearTimeout(timer);
        pendingAx.delete(queryId);
        reject(err);
      }
    });
  }

  async function sendCommands(cmds, { ownerApproved = false, stopOnError = true, timeoutMs = 15000 } = {}) {
    if (!activeSocket || activeSocket.destroyed || !sessionId || !sessionMeta) {
      throw new Error('freefall_client_not_connected');
    }
    if (!Array.isArray(cmds) || cmds.length === 0) {
      throw new Error('freefall_empty_commands');
    }
    if (cmds.length > 20) {
      throw new Error('freefall_too_many_commands');
    }
    if (sessionMeta.mode !== 'dry-run' && ownerApproved !== true) {
      throw new Error('freefall_owner_approval_required');
    }
    if (sessionMeta.target_app && isBlockedPasswordApp(sessionMeta.target_app)) {
      throw new Error('blocked_password_manager_app');
    }
    if (latestState?.frontmost_app && isBlockedPasswordApp(latestState.frontmost_app) && sessionMeta.mode !== 'background') {
      throw new Error('blocked_password_manager_foreground');
    }
    if (sessionMeta.mode === 'background' && isBlockedInteractiveApp(sessionMeta.target_app)) {
      throw new Error('blocked_interactive_app');
    }

    const expectedSessionId = sessionId;
    const seenCmdIds = new Set();
    const wireCmds = cmds.map(c => {
      if (!c || typeof c.line !== 'string' || !c.line.trim()) {
        throw new Error('freefall_invalid_command_line');
      }
      if (typeof c.target === 'string' && isBlockedPasswordApp(c.target)) {
        throw new Error('blocked_password_manager_app');
      }
      if (sessionMeta.mode === 'background' && typeof c.target === 'string' && isBlockedInteractiveApp(c.target)) {
        throw new Error('blocked_interactive_app');
      }
      let wireTarget = null;
      if (c.target && typeof c.target === 'object' && !Array.isArray(c.target)) {
        const tx = Number(c.target.x);
        const ty = Number(c.target.y);
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          wireTarget = {
            x: tx,
            y: ty,
            ...(Number.isInteger(c.target.display) ? { display: c.target.display } : {})
          };
        }
      }
      let wireElement = null;
      if (
        c.element &&
        typeof c.element === 'object' &&
        !Array.isArray(c.element) &&
        typeof c.element.table === 'string' &&
        c.element.table.trim() &&
        Number.isInteger(c.element.n) &&
        c.element.n >= 1
      ) {
        wireElement = {
          table: c.element.table.trim(),
          n: c.element.n
        };
      }
      const cmdId = typeof c.cmd_id === 'string' && c.cmd_id.trim()
        ? c.cmd_id.trim()
        : `cmd_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
      if (pendingCmds.has(cmdId) || seenCmdIds.has(cmdId)) {
        throw new Error(`freefall_duplicate_cmd_id:${cmdId}`);
      }
      seenCmdIds.add(cmdId);
      const rawDelay = c.delay_ms === undefined ? 0 : Number(c.delay_ms);
      const delayMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(2000, Math.floor(rawDelay))) : 0;
      return {
        delayMs,
        wire: {
          cmd_id: cmdId,
          line: c.line,
          // Never allow per-command mode to override the session's authorized mode.
          mode: sessionMeta.mode,
          ...(wireTarget ? { target: wireTarget } : {}),
          ...(wireElement ? { element: wireElement } : {}),
          ...(typeof c.ax_only === 'boolean' ? { ax_only: c.ax_only } : {}),
          ...(ownerApproved === true ? { confirmed: true } : {})
        }
      };
    });

    // If no step specifies a delay and stopOnError is disabled, dispatch in one batch.
    const hasDelay = wireCmds.some(item => item.delayMs > 0);
    if (!hasDelay && !stopOnError) {
      const waiters = wireCmds.map(({ wire }) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCmds.delete(wire.cmd_id);
          reject(new Error(`freefall_command_timeout:${wire.cmd_id}`));
        }, timeoutMs);
        pendingCmds.set(wire.cmd_id, { resolve, reject, timer });
      }));
      const seq = latestFrameMeta && Number.isInteger(latestFrameMeta.seq) ? latestFrameMeta.seq : null;
      sendJson('computer.commands', {
        cmds: wireCmds.map(w => (seq !== null ? { ...w.wire, frame_seq: seq } : w.wire)),
        ...(seq !== null ? { frame_seq: seq } : {})
      });
      return Promise.all(waiters);
    }

    // Sequential dispatch with optional per-step delay and stop-on-first-failure.
    const results = [];
    for (const { wire, delayMs } of wireCmds) {
      if (delayMs > 0) {
        await new Promise(r => setTimeout(r, delayMs));
      }
      if (!activeSocket || activeSocket.destroyed || sessionId !== expectedSessionId) {
        throw new Error('freefall_session_changed');
      }
      const res = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCmds.delete(wire.cmd_id);
          reject(new Error(`freefall_command_timeout:${wire.cmd_id}`));
        }, timeoutMs);
        pendingCmds.set(wire.cmd_id, { resolve, reject, timer });
        try {
          const seq = latestFrameMeta && Number.isInteger(latestFrameMeta.seq) ? latestFrameMeta.seq : null;
          sendJson('computer.commands', {
            cmds: [seq !== null ? { ...wire, frame_seq: seq } : wire],
            ...(seq !== null ? { frame_seq: seq } : {})
          });
        } catch (err) {
          clearTimeout(timer);
          pendingCmds.delete(wire.cmd_id);
          reject(err);
        }
      });
      results.push(res);
      if (stopOnError && (!res || !res.ok)) break;
    }
    return results;
  }

  return Object.freeze({
    start,
    close,
    getStatus,
    getLatestFrame,
    queryAx,
    sendCommands
  });
}

function listOpenWindowsWindows() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(resolve => {
    const ps = 'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName } | Select-Object ProcessName,Id,MainWindowTitle | ConvertTo-Json -Compress';
    let out = '';
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve([]); }, 5000);
    timer.unref?.();
    child.stdout.on('data', c => { if (out.length < 128 * 1024) out += c.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); resolve([]); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out.trim() || '[]');
        const list = Array.isArray(parsed) ? parsed : [parsed];
        const windows = list
          .filter(p => p && typeof p.ProcessName === 'string' && !isBlockedPasswordApp(p.ProcessName))
          .slice(0, 100)
          .map(p => ({
            app: p.ProcessName,
            pid: Number(p.Id) || null,
            title: typeof p.MainWindowTitle === 'string' ? redactSensitiveText(p.MainWindowTitle, 160) : ''
          }));
        resolve(windows);
      } catch {
        resolve([]);
      }
    });
  });
}

function createFreefallController() {
  let instance = null;
  let startingPromise = null;
  let clientChild = null;
  let clientInfo = { running: false, pid: null, app: null, mode: null, lastLine: null, exitCode: null, failed: false };
  const ALLOWED_MODES = new Set(['dry-run', 'background', 'guide']);
  const APP_NAME_RE = /^[a-zA-Z0-9_.\- ]{1,64}$/;
  let controlGrant = null;

  function activeGrant() {
    if (!controlGrant) return null;
    if (Date.now() >= controlGrant.expiresAt) {
      controlGrant = null;
      return null;
    }
    return controlGrant;
  }

  function getControlGrant() {
    const g = activeGrant();
    if (!g) return null;
    return {
      active: true,
      grantId: g.grantId,
      clientId: g.clientId,
      apps: [...g.apps],
      allowMediaControl: g.allowMediaControl,
      grantedAt: g.grantedAt,
      expiresAt: g.expiresAt,
      remainingMs: Math.max(0, g.expiresAt - Date.now())
    };
  }

  const emptyStatus = () => ({
    listening: false,
    url: null,
    connected: false,
    sessionId: null,
    session: null,
    state: null,
    frameMeta: null,
    hasFrame: false,
    frameBytes: 0,
    clientProc: { ...clientInfo },
    controlGrant: getControlGrant()
  });

  function stopClientProc() {
    if (clientChild) {
      const proc = clientChild;
      const pid = proc.pid;
      clientChild = null;
      try { proc.kill(); } catch {}
      if (process.platform === 'win32' && pid) {
        try {
          const tk = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
          tk.unref?.();
        } catch {}
      }
    }
    clientInfo = { running: false, pid: null, app: null, mode: null, lastLine: null, exitCode: null, failed: false };
    return { ...clientInfo };
  }

  async function ensureListening(port) {
    if (instance && instance.getStatus().listening) {
      return { alreadyRunning: true, status: instance.getStatus() };
    }
    if (!startingPromise) {
      startingPromise = (async () => {
        const next = createFreefallBridge({ host: '127.0.0.1', port });
        await next.start();
        instance = next;
        return next.getStatus();
      })().finally(() => {
        startingPromise = null;
      });
    }
    const status = await startingPromise;
    return { alreadyRunning: false, status };
  }

  const apiObj = Object.freeze({
    getStatus: () => (instance ? { ...instance.getStatus(), clientProc: { ...clientInfo }, controlGrant: getControlGrant() } : emptyStatus()),
    getControlGrant,
    grantControl: ({ clientId = 'chatgpt-tunnel', apps = [], ttlMs = 15 * 60 * 1000, allowMediaControl = true } = {}) => {
      const cleanClient = typeof clientId === 'string' ? clientId.trim() : '';
      if (!GRANT_CLIENT_RE.test(cleanClient)) throw new Error('invalid_grant_client_id');
      if (!Array.isArray(apps) || apps.length === 0 || apps.length > 10) {
        throw new Error('invalid_grant_apps');
      }
      const hasWildcard = apps.some(rawApp => typeof rawApp === 'string' && rawApp.trim() === '*');
      const seen = new Set();
      let normalizedApps = [];
      if (hasWildcard) {
        normalizedApps = ['*'];
      } else {
        for (const rawApp of apps) {
          const clean = typeof rawApp === 'string' ? rawApp.trim() : '';
          if (!clean || !APP_NAME_RE.test(clean)) throw new Error('invalid_app_name');
          const stem = normalizeAppStem(clean);
          if (!stem) throw new Error('invalid_app_name');
          if (isBlockedInteractiveApp(stem)) throw new Error(`blocked_interactive_app:${stem}`);
          if (!seen.has(stem)) {
            seen.add(stem);
            normalizedApps.push(stem);
          }
        }
      }
      if (normalizedApps.length === 0) throw new Error('invalid_grant_apps');
      const numTtl = Number(ttlMs);
      if (!Number.isFinite(numTtl)) throw new Error('invalid_grant_ttl');
      const clampedTtl = Math.max(MIN_CONTROL_TTL_MS, Math.min(MAX_CONTROL_TTL_MS, Math.floor(numTtl)));
      const now = Date.now();
      controlGrant = {
        grantId: `ffg_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
        clientId: cleanClient,
        apps: normalizedApps,
        allowMediaControl: allowMediaControl !== false,
        grantedAt: new Date(now).toISOString(),
        expiresAt: now + clampedTtl
      };
      return getControlGrant();
    },
    revokeControl: () => {
      controlGrant = null;
      return null;
    },
    checkControlGrant: ({ clientId, app } = {}) => {
      const g = activeGrant();
      if (!g) return { allowed: false, reason: 'freefall_rank3_grant_required' };
      if (!clientId || g.clientId !== clientId) return { allowed: false, reason: 'freefall_grant_client_mismatch' };
      const stem = normalizeAppStem(app || '');
      if (!stem) return { allowed: false, reason: 'freefall_target_app_required' };
      if (isBlockedInteractiveApp(stem)) return { allowed: false, reason: 'blocked_interactive_app' };
      if (!g.apps.includes('*') && !g.apps.includes(stem)) return { allowed: false, reason: 'freefall_grant_app_not_allowed' };
      return { allowed: true, reason: 'freefall_rank3_grant_active', grant: getControlGrant(), app: stem };
    },
    checkMediaControlGrant: ({ clientId } = {}) => {
      const g = activeGrant();
      if (!g) return { allowed: false, reason: 'freefall_rank3_grant_required' };
      if (!clientId || g.clientId !== clientId) return { allowed: false, reason: 'freefall_grant_client_mismatch' };
      if (!g.allowMediaControl) return { allowed: false, reason: 'media_control_not_enabled_in_grant' };
      return { allowed: true, reason: 'media_control_grant_active', grant: getControlGrant() };
    },
    start: async ({ port = 8765 } = {}) => {
      const { alreadyRunning, status } = await ensureListening(port);
      return { ...(alreadyRunning ? { alreadyRunning: true } : {}), ...status, clientProc: { ...clientInfo }, controlGrant: getControlGrant() };
    },
    launchClient: async ({ app = null, mode = 'guide', seconds = null, port = 8765 } = {}) => {
      const cleanApp = typeof app === 'string' && app.trim() ? app.trim() : null;
      if (cleanApp && !APP_NAME_RE.test(cleanApp)) throw new Error('invalid_app_name');
      if (cleanApp && isBlockedPasswordApp(cleanApp)) throw new Error('blocked_password_manager_app');
      const cleanMode = String(mode || 'guide').trim();
      if (!ALLOWED_MODES.has(cleanMode)) throw new Error('invalid_freefall_mode');
      if (cleanMode === 'background' && !cleanApp) {
        throw new Error('background_mode_requires_target_app');
      }
      if (cleanMode === 'background' && cleanApp && isBlockedInteractiveApp(cleanApp)) {
        throw new Error('blocked_interactive_app');
      }

      await ensureListening(port);
      const bridgeUrl = instance.getStatus().url;
      stopClientProc();

      const candidates = [
        process.env.MAPLE_FREEFALL_BIN,
        process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Freefall', 'bin', 'freefall-windows.exe') : null,
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Freefall', 'bin', 'freefall-windows.exe') : null,
        process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Freefall', 'bin', 'freefall-windows.exe') : null
      ].filter(Boolean);
      const exe = candidates.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || 'freefall-windows.exe';
      const args = [
        '--brain', bridgeUrl,
        '--mode', cleanMode,
        ...(cleanApp ? ['--private', cleanApp] : []),
        '--text', 'inspect'
      ];
      const cleanSeconds = (seconds !== null && seconds !== undefined && Number.isFinite(Number(seconds)))
        ? Math.max(30, Math.min(86400, Math.floor(Number(seconds))))
        : 86400; // freefall-windows.exe enforces a short internal default when --seconds is omitted
      args.push('--seconds', String(cleanSeconds));
      let consentSent = false;
      let rollingTail = '';
      const proc = spawn(exe, args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      clientChild = proc;
      clientInfo = { running: true, pid: proc.pid ?? null, app: cleanApp || 'desktop', mode: cleanMode, lastLine: 'Launching…', exitCode: null, failed: false };

      const handleChunk = chunk => {
        const text = chunk.toString('utf8');
        rollingTail = (rollingTail + text).slice(-512);
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (lines.length > 0 && clientChild === proc) {
          clientInfo.lastLine = lines[lines.length - 1].slice(0, 200);
        }
        if (!consentSent && /Press Enter to accept/i.test(rollingTail)) {
          consentSent = true;
          try { proc.stdin.write('\n'); } catch {}
        }
      };
      proc.stdout?.on('data', handleChunk);
      proc.stderr?.on('data', handleChunk);
      proc.on('error', err => {
        if (clientChild === proc) {
          clientChild = null;
          clientInfo = {
            running: false,
            pid: null,
            app: cleanApp || 'desktop',
            mode: cleanMode,
            lastLine: err?.message || 'spawn_failed',
            exitCode: -1,
            failed: true
          };
        }
      });
      proc.on('exit', code => {
        if (clientChild === proc) {
          clientChild = null;
          clientInfo = {
            running: false,
            pid: null,
            app: cleanApp || 'desktop',
            mode: cleanMode,
            lastLine: clientInfo.lastLine || `exited (${code ?? 'unknown'})`,
            exitCode: code ?? null,
            failed: code !== 0 && code !== null
          };
        }
      });

      return { ...instance.getStatus(), clientProc: { ...clientInfo } };
    },
    stopClient: async () => {
      controlGrant = null;
      stopClientProc();
      return instance ? { ...instance.getStatus(), clientProc: { ...clientInfo }, controlGrant: getControlGrant() } : emptyStatus();
    },
    stop: async () => {
      controlGrant = null;
      stopClientProc();
      if (instance) {
        const old = instance;
        instance = null;
        try { await old.close(); } catch {}
      }
      return emptyStatus();
    },
    queryAx: async ({ app = null, windowsOnly = false, detail = 'controls_only', timeoutMs = 8000 } = {}) => {
      const modeDetail = detail === 'full' ? 'full' : 'controls_only';
      const cleanApp = typeof app === 'string' && app.trim() ? app.trim() : null;
      if (cleanApp && isBlockedPasswordApp(cleanApp)) {
        throw new Error('blocked_password_manager_app');
      }

      // If caller asks for the open window list, query Freefall first and fall back
      // to real Windows process/window discovery when full-screen guide mode returns 0.
      if (windowsOnly === true) {
        if (instance && instance.getStatus().connected) {
          try {
            const res = await instance.queryAx({ app: null, windowsOnly: true, detail: modeDetail, timeoutMs });
            if (Array.isArray(res?.windows) && res.windows.length > 0) return res;
          } catch {}
        }
        const discovered = await listOpenWindowsWindows();
        return {
          query_id: `win_${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`,
          app: null,
          windows: discovered,
          elements: [],
          covers: [],
          frame: null,
          detail: modeDetail,
          omittedContentCount: 0,
          source: 'windows_process_list'
        };
      }

      // Auto-rebind Freefall to the requested app when not already bound to it,
      // because freefall-windows.exe v0.3.2 only exposes UIA trees for --private <app>.
      if (cleanApp) {
        const curStatus = instance ? instance.getStatus() : null;
        const curTarget = normalizeAppStem(curStatus?.session?.target_app || '');
        const wantTarget = normalizeAppStem(cleanApp);
        if (!curStatus?.connected || curTarget !== wantTarget) {
          await apiObj.launchClient({ app: cleanApp, mode: 'dry-run', seconds: 86400 });
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            const st = instance ? instance.getStatus() : null;
            if (st?.connected && normalizeAppStem(st.session?.target_app || '') === wantTarget) {
              break;
            }
            if (!clientChild && clientInfo.failed) {
              throw new Error(clientInfo.lastLine || 'freefall_rebind_failed');
            }
            await new Promise(r => setTimeout(r, 200));
          }
        }
      }

      if (!instance || !instance.getStatus().connected) {
        throw new Error('freefall_client_not_connected');
      }
      const res = await instance.queryAx({ app: cleanApp, windowsOnly: false, detail: modeDetail, timeoutMs });
      if (!cleanApp && (!res?.windows || res.windows.length === 0) && (!res?.elements || res.elements.length === 0)) {
        const discovered = await listOpenWindowsWindows();
        return {
          ...res,
          windows: discovered,
          source: 'windows_process_list',
          note: 'Pass app="<name>" (e.g. "notepad", "chrome", "capcut") to inspect that app\'s UI elements.'
        };
      }
      return res;
    },
    getLatestFrame: ({ includeBase64 = false } = {}) => (instance ? instance.getLatestFrame({ includeBase64 }) : null),
    sendCommands: async (cmds, { app = null, ownerApproved = false, stopOnError = true, timeoutMs = 15000 } = {}) => {
      const cleanApp = typeof app === 'string' && app.trim() ? app.trim() : null;
      if (cleanApp && isBlockedInteractiveApp(cleanApp)) {
        throw new Error('blocked_interactive_app');
      }
      if (ownerApproved === true && cleanApp) {
        const curStatus = instance ? instance.getStatus() : null;
        const wantTarget = normalizeAppStem(cleanApp);
        const curTarget = normalizeAppStem(curStatus?.session?.target_app || '');
        if (!curStatus?.connected || curStatus?.session?.mode !== 'background' || curTarget !== wantTarget) {
          await apiObj.launchClient({ app: cleanApp, mode: 'background', seconds: 86400 });
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            const st = instance ? instance.getStatus() : null;
            if (
              st?.connected &&
              st.session?.mode === 'background' &&
              normalizeAppStem(st.session?.target_app || '') === wantTarget &&
              st.frameMeta &&
              Number.isInteger(st.frameMeta.seq)
            ) {
              break;
            }
            if (!clientChild && clientInfo.failed) {
              throw new Error(clientInfo.lastLine || 'freefall_rebind_failed');
            }
            await new Promise(r => setTimeout(r, 200));
          }
        } else if (!curStatus?.frameMeta || !Number.isInteger(curStatus.frameMeta.seq)) {
          const deadline = Date.now() + 4000;
          while (Date.now() < deadline) {
            const st = instance ? instance.getStatus() : null;
            if (st?.frameMeta && Number.isInteger(st.frameMeta.seq)) {
              break;
            }
            if (!clientChild && clientInfo.failed) {
              throw new Error(clientInfo.lastLine || 'freefall_rebind_failed');
            }
            await new Promise(r => setTimeout(r, 100));
          }
        }
      }
      if (!instance || !instance.getStatus().connected) {
        throw new Error('freefall_client_not_connected');
      }
      return instance.sendCommands(cmds, { ownerApproved, stopOnError, timeoutMs });
    },
    openApp: async ({ app } = {}) => {
      const cleanApp = typeof app === 'string' ? app.trim() : '';
      if (!cleanApp || !APP_NAME_RE.test(cleanApp)) {
        throw new Error('invalid_app_name');
      }
      const stem = normalizeAppStem(cleanApp);
      if (!stem) throw new Error('invalid_app_name');
      if (isBlockedInteractiveApp(stem)) {
        throw new Error('blocked_interactive_app');
      }
      if (process.platform !== 'win32') {
        return { ok: false, status: 'UNAVAILABLE', reason: 'windows_only', app: stem };
      }
      // Static script reading $env:MAPLE_LAUNCH_APP (zero string interpolation).
      const script = [
        "$ErrorActionPreference = 'Stop';",
        '$name = [string]$env:MAPLE_LAUNCH_APP;',
        'if ([string]::IsNullOrWhiteSpace($name)) { throw "invalid_app_name"; }',
        '$target = $null;',
        'foreach ($hive in @("HKLM", "HKCU")) {',
        '  $regPath = "${hive}:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}.exe";',
        '  if (Test-Path -LiteralPath $regPath) {',
        '    $val = (Get-ItemProperty -LiteralPath $regPath)."(default)";',
        '    if (-not [string]::IsNullOrWhiteSpace($val)) { $target = [string]$val; break; }',
        '  }',
        '}',
        'if (-not $target) {',
        '  $cmd = Get-Command -Name "${name}.exe" -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1;',
        '  if (-not $cmd) { $cmd = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; }',
        '  if ($cmd -and $cmd.Source) { $target = [string]$cmd.Source; }',
        '}',
        'if (-not $target) { throw "app_not_found"; }',
        'Start-Process -FilePath $target | Out-Null;'
      ].join(' ');
      return new Promise(resolve => {
        let settled = false;
        let stderr = '';
        const finish = payload => {
          if (settled) return;
          settled = true;
          resolve(payload);
        };
        let proc;
        try {
          proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
            shell: false,
            windowsHide: true,
            env: { ...process.env, MAPLE_LAUNCH_APP: stem },
            stdio: ['ignore', 'ignore', 'pipe']
          });
        } catch (err) {
          finish({ ok: false, status: 'FAILED', app: stem, reason: err?.message || 'app_launch_spawn_failed' });
          return;
        }
        const timer = setTimeout(() => {
          try { proc.kill(); } catch {}
          finish({ ok: false, status: 'FAILED', app: stem, reason: 'app_launch_timeout' });
        }, 8000);
        timer.unref?.();
        proc.stderr?.on('data', chunk => {
          if (stderr.length < 1024) stderr += chunk.toString('utf8');
        });
        proc.on('error', err => {
          clearTimeout(timer);
          finish({ ok: false, status: 'FAILED', app: stem, reason: err?.message || 'app_launch_error' });
        });
        proc.on('close', code => {
          clearTimeout(timer);
          if (code === 0) {
            finish({ ok: true, status: 'COMPLETED', app: stem, launched: true });
          } else {
            const msg = stderr.includes('app_not_found') ? 'app_not_found' : (stderr.trim().slice(0, 200) || `app_launch_exit_${code ?? 'unknown'}`);
            finish({ ok: false, status: 'FAILED', app: stem, reason: msg });
          }
        });
      });
    },
    close: async () => {
      controlGrant = null;
      stopClientProc();
      if (instance) {
        const old = instance;
        instance = null;
        try { await old.close(); } catch {}
      }
    }
  });
  return apiObj;
}

module.exports = {
  createFreefallBridge,
  createFreefallController,
  encodeWsFrame,
  parseMediaFrame,
  normalizeAppStem,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
  redactSensitiveText,
  filterAxElementsByDetail,
  BLOCKED_PASSWORD_APPS,
  BLOCKED_INTERACTIVE_APPS,
  SESSION_PATH,
  MEDIA_KIND_SCREEN_FRAME
};
