'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const crypto = require('node:crypto');

const {
  createFreefallBridge,
  createFreefallController,
  isBlockedPasswordApp,
  isBlockedInteractiveApp,
  redactSensitiveText,
  filterAxElementsByDetail,
  MEDIA_KIND_SCREEN_FRAME
} = require('../src/adapters/freefall-bridge.cjs');

function encodeMaskedClientFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || '');
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function connectWsClient(port, path = '/v1/session') {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect({ host: '127.0.0.1', port });
    let headerDone = false;
    let buf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    const parseFrames = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        if (buf.length < offset + len) return;
        const payload = buf.subarray(offset, offset + len);
        buf = buf.subarray(offset + len);
        if (opcode === 0x1) {
          const parsed = JSON.parse(payload.toString('utf8'));
          if (waiters.length > 0) waiters.shift()(parsed);
          else messages.push(parsed);
        }
      }
    };

    socket.on('connect', () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });

    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      if (!headerDone) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const hdr = buf.subarray(0, idx).toString('utf8');
        buf = buf.subarray(idx + 4);
        headerDone = true;
        if (!hdr.startsWith('HTTP/1.1 101')) {
          reject(new Error(`unexpected_upgrade:${hdr.split('\r\n')[0]}`));
          socket.destroy();
          return;
        }
        resolve({
          socket,
          sendJson(type, data) {
            const msg = JSON.stringify({ type, id: crypto.randomUUID(), ts: Date.now() / 1000, data });
            socket.write(encodeMaskedClientFrame(0x1, Buffer.from(msg, 'utf8')));
          },
          sendBinary(b) {
            socket.write(encodeMaskedClientFrame(0x2, b));
          },
          nextJson(timeoutMs = 3000) {
            if (messages.length > 0) return Promise.resolve(messages.shift());
            return new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('ws_wait_timeout')), timeoutMs);
              waiters.push(m => { clearTimeout(t); res(m); });
            });
          },
          close() {
            socket.destroy();
          }
        });
      }
      parseFrames();
    });

    socket.on('error', reject);
  });
}

test('launchClient rejects unsupported drive mode and background without target app', async () => {
  const ctrl = createFreefallController();
  try {
    await assert.rejects(() => ctrl.launchClient({ mode: 'drive' }), /invalid_freefall_mode/);
    await assert.rejects(() => ctrl.launchClient({ mode: 'background' }), /background_mode_requires_target_app/);
  } finally {
    await ctrl.close();
  }
});

test('refuses non-loopback bind host', () => {
  assert.throws(() => createFreefallBridge({ host: '0.0.0.0', port: 0 }), /non_loopback_host_rejected/);
});

test('filterAxElementsByDetail defaults to controls_only and strips values and content rows', () => {
  const sample = [
    { role: 'button', title: 'Back', id: 'btn_back' },
    { role: 'menuitem', title: 'File' },
    { role: 'tab', title: 'Downloads' },
    { role: 'field', title: 'Address Bar', value: 'C:\\Users\\Alice\\Downloads' },
    { role: 'row', title: 'private-tax-return.pdf' },
    { role: 'cell', title: '2.4 MB' },
    { role: 'text', title: 'OneDrive - Personal' },
    { role: 'document', title: 'Report.docx' }
  ];
  const minimal = filterAxElementsByDetail(sample, 'controls_only');
  assert.deepEqual(minimal.map(e => e.role), ['button', 'menuitem', 'tab', 'field']);
  assert.equal(Object.hasOwn(minimal[3], 'value'), false);

  const full = filterAxElementsByDetail(sample, 'full');
  assert.equal(full.length, 8);
  assert.equal(full[3].value, 'C:\\Users\\Alice\\Downloads');
});

test('redactSensitiveText redacts credential filenames/titles and preserves normal titles', () => {
  assert.equal(redactSensitiveText('maple-control-bootstrap.token - Notepad'), '[REDACTED_SENSITIVE]');
  assert.equal(redactSensitiveText('.env - Visual Studio Code'), '[REDACTED_SENSITIVE]');
  assert.equal(redactSensitiveText('control-plane-tunnel.dpapi'), '[REDACTED_SENSITIVE]');
  assert.equal(redactSensitiveText('Downloads - File Explorer'), 'Downloads - File Explorer');
});

test('password manager stem matcher detects protected apps including full paths', () => {
  assert.equal(isBlockedPasswordApp('1Password.exe'), true);
  assert.equal(isBlockedPasswordApp('C:\\Program Files\\1Password\\1Password.exe'), true);
  assert.equal(isBlockedPasswordApp('KeePassXC'), true);
  assert.equal(isBlockedPasswordApp('bitwarden.exe'), true);
  assert.equal(isBlockedPasswordApp('notepad.exe'), false);
});

test('isBlockedInteractiveApp blocks shells, admin tools, and password managers', () => {
  for (const app of ['cmd', 'cmd.exe', 'powershell.exe', 'pwsh', 'WindowsTerminal.exe', 'wt', 'regedit', '1Password.exe', 'Bitwarden']) {
    assert.equal(isBlockedInteractiveApp(app), true, `expected ${app} to be blocked`);
  }
  for (const app of ['notepad', 'capcut', 'spotify']) {
    assert.equal(isBlockedInteractiveApp(app), false, `expected ${app} to be allowed`);
  }
});

test('controlGrant enforces TTL clamping, denylist, expiry, and revocation on stop', async () => {
  const ctrl = createFreefallController();
  assert.equal(ctrl.getControlGrant(), null);
  assert.throws(() => ctrl.grantControl({ apps: ['powershell'] }), /blocked_interactive_app/);
  assert.throws(() => ctrl.grantControl({ apps: ['cmd.exe'] }), /blocked_interactive_app/);
  assert.throws(() => ctrl.grantControl({ apps: ['1Password'] }), /blocked_interactive_app/);
  assert.throws(() => ctrl.grantControl({ apps: ['windowsterminal'] }), /blocked_interactive_app/);

  const clampedHigh = ctrl.grantControl({ clientId: 'chatgpt-tunnel', apps: ['Notepad.exe'], ttlMs: 999 * 60 * 1000, allowMediaControl: true });
  assert.equal(clampedHigh.active, true);
  assert.deepEqual(clampedHigh.apps, ['notepad']);
  assert.ok(clampedHigh.remainingMs <= 30 * 60 * 1000 && clampedHigh.remainingMs > 29 * 60 * 1000);

  const clampedLow = ctrl.grantControl({ clientId: 'chatgpt-tunnel', apps: ['notepad'], ttlMs: 500, allowMediaControl: false });
  assert.ok(clampedLow.remainingMs >= 55 * 1000 && clampedLow.remainingMs <= 60 * 1000);
  assert.equal(ctrl.checkMediaControlGrant({ clientId: 'chatgpt-tunnel' }).allowed, false);

  // Wildcard '*' allows all safe apps while keeping shells & password managers permanently blocked
  const wildcard = ctrl.grantControl({ clientId: 'chatgpt-tunnel', apps: ['*'], ttlMs: 5 * 60 * 1000, allowMediaControl: true });
  assert.deepEqual(wildcard.apps, ['*']);
  for (const app of ['firefox', 'notepad', 'capcut', 'spotify']) {
    assert.equal(ctrl.checkControlGrant({ clientId: 'chatgpt-tunnel', app }).allowed, true, `expected ${app} allowed under *`);
  }
  for (const app of ['powershell', 'cmd', 'windowsterminal', '1Password']) {
    assert.equal(ctrl.checkControlGrant({ clientId: 'chatgpt-tunnel', app }).reason, 'blocked_interactive_app', `expected ${app} blocked under *`);
  }

  await ctrl.stop();
  assert.equal(ctrl.getControlGrant(), null);
});

test('responds to /v1/freefall-probe with WS close code 1008 (Policy) via standard WebSocket client', async () => {
  const bridge = createFreefallBridge({ port: 0 });
  const info = await bridge.start();
  try {
    const result = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${info.port}/v1/freefall-probe`);
      ws.onclose = ev => resolve({ code: ev.code, wasClean: ev.wasClean });
      ws.onerror = () => reject(new Error('ws_probe_error'));
    });
    assert.equal(result.code, 1008);
    assert.equal(result.wasClean, true);
  } finally {
    await bridge.close();
  }
});

test('rejects wrong upgrade path with 404', async () => {
  const bridge = createFreefallBridge({ port: 0 });
  const info = await bridge.start();
  try {
    await assert.rejects(() => connectWsClient(info.port, '/wrong'), /404 Not Found/);
  } finally {
    await bridge.close();
  }
});

test('full handshake, state, binary screen frame, and ax.query round-trip', async () => {
  const bridge = createFreefallBridge({ port: 0 });
  const info = await bridge.start();
  const client = await connectWsClient(info.port);
  try {
    client.sendJson('session.create', {
      mode: 'dry-run',
      modes: ['dry-run', 'background'],
      target_app: 'notepad',
      platform: 'windows',
      capabilities: ['ax.query']
    });
    const created = await client.nextJson();
    assert.equal(created.type, 'session.created');
    assert.equal(created.data.brain, 'maple');

    client.sendJson('client.state', { held: false, frontmost_app: 'notepad', pointer: [10, 20] });
    client.sendJson('media.frame.meta', { seq: 7, width: 800, height: 600, scale: 1 });

    const hdr = Buffer.alloc(13);
    hdr.writeUInt8(MEDIA_KIND_SCREEN_FRAME, 0);
    hdr.writeDoubleBE(1234.5, 1);
    hdr.writeUInt32BE(7, 9);
    client.sendBinary(Buffer.concat([hdr, Buffer.from([0xff, 0xd8, 0xff, 0xd9])]));

    const axPromise = bridge.queryAx({ app: 'notepad' });
    const axReq = await client.nextJson();
    assert.equal(axReq.type, 'ax.query');
    client.sendJson('ax.result', {
      query_id: axReq.data.query_id,
      app: 'notepad',
      elements: [{ role: 'TextField', x: 0, y: 0, w: 100, h: 30 }],
      windows: [{ title: 'Untitled - Notepad' }]
    });
    const axRes = await axPromise;
    assert.equal(axRes.app, 'notepad');
    assert.equal(axRes.elements.length, 1);

    const frame = bridge.getLatestFrame({ includeBase64: true });
    assert.equal(frame.seq, 7);
    assert.equal(frame.sizeBytes, 4);
    assert.equal(typeof frame.jpegBase64, 'string');
  } finally {
    client.close();
    await bridge.close();
  }
});

async function waitForDisconnect(bridge) {
  for (let i = 0; i < 40; i += 1) {
    if (!bridge.getStatus().connected) return;
    await new Promise(r => setTimeout(r, 15));
  }
}

test('dry-run commands allowed; background requires ownerApproved; password apps & WindowsTerminal blocked', async () => {
  const bridge = createFreefallBridge({ port: 0 });
  const info = await bridge.start();
  let client = await connectWsClient(info.port);
  try {
    client.sendJson('session.create', { mode: 'dry-run', modes: ['dry-run'], target_app: 'notepad' });
    await client.nextJson();

    const p = bridge.sendCommands([{ line: 'click "OK"' }]);
    const wire = await client.nextJson();
    assert.equal(wire.type, 'computer.commands');
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: wire.data.cmds[0].cmd_id, ok: true, at: Date.now() / 1000 }]
    });
    const [res] = await p;
    assert.equal(res.ok, true);
    client.close();
    await waitForDisconnect(bridge);

    // Background mode fails closed without ownerApproved
    client = await connectWsClient(info.port);
    client.sendJson('session.create', { mode: 'background', modes: ['background'], target_app: 'notepad' });
    await client.nextJson();
    await assert.rejects(() => bridge.sendCommands([{ line: 'click "Save"' }]), /freefall_owner_approval_required/);
    client.close();
    await waitForDisconnect(bridge);

    // WindowsTerminal blocked in background mode even with ownerApproved
    client = await connectWsClient(info.port);
    client.sendJson('session.create', { mode: 'background', modes: ['background'], target_app: 'WindowsTerminal' });
    await client.nextJson();
    await assert.rejects(
      () => bridge.sendCommands([{ line: 'type "echo hi"' }], { ownerApproved: true }),
      /blocked_interactive_app/
    );
    client.close();
    await waitForDisconnect(bridge);

    // Password manager blocked even with ownerApproved
    client = await connectWsClient(info.port);
    client.sendJson('session.create', { mode: 'background', modes: ['background'], target_app: '1Password.exe' });
    await client.nextJson();
    await assert.rejects(
      () => bridge.sendCommands([{ line: 'click "Copy"' }], { ownerApproved: true }),
      /blocked_password_manager_app/
    );
    client.close();
    await waitForDisconnect(bridge);

    // Batch limit (>20 rejected) & stopOnError halts on first failure
    client = await connectWsClient(info.port);
    client.sendJson('session.create', { mode: 'dry-run', modes: ['dry-run'], target_app: 'notepad' });
    await client.nextJson();
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ line: `key ${i}` }));
    await assert.rejects(() => bridge.sendCommands(tooMany), /freefall_too_many_commands/);

    const batchPromise = bridge.sendCommands([
      { line: 'key ctrl+b' },
      { line: 'click "Missing"' },
      { line: 'key delete' }
    ], { stopOnError: true });
    const c1 = await client.nextJson();
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: c1.data.cmds[0].cmd_id, ok: true, at: Date.now() / 1000 }]
    });
    const c2 = await client.nextJson();
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: c2.data.cmds[0].cmd_id, ok: false, error: 'not_found', at: Date.now() / 1000 }]
    });
    const batchRes = await batchPromise;
    assert.equal(batchRes.length, 2);
    assert.equal(batchRes[0].ok, true);
    assert.equal(batchRes[1].ok, false);

    // Phase 1 security tests: per-command mode cannot override sessionMeta.mode,
    // and duplicate cmd_id is rejected
    const overrideP = bridge.sendCommands([{ line: 'click "OK"', mode: 'background', cmd_id: 'dup_1' }]);
    const overrideWire = await client.nextJson();
    assert.equal(overrideWire.data.cmds[0].mode, 'dry-run');
    await assert.rejects(() => bridge.sendCommands([{ line: 'click "OK"', cmd_id: 'dup_1' }]), /freefall_duplicate_cmd_id/);
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: 'dup_1', ok: true, at: Date.now() / 1000 }]
    });
    await overrideP;

    // WireCommand.target omits string app names and serializes coordinate struct + element ref
    const strTargetP = bridge.sendCommands([{ line: 'key ctrl+t', target: 'firefox', cmd_id: 'wt_str' }]);
    const strTargetWire = await client.nextJson();
    assert.equal(Object.hasOwn(strTargetWire.data.cmds[0], 'target'), false);
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: 'wt_str', ok: true, at: Date.now() / 1000 }]
    });
    await strTargetP;

    const coordTargetP = bridge.sendCommands([{ line: 'click 100 200', target: { x: 100, y: 200, display: 1 }, cmd_id: 'wt_coord' }]);
    const coordTargetWire = await client.nextJson();
    assert.deepEqual(coordTargetWire.data.cmds[0].target, { x: 100, y: 200, display: 1 });
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: 'wt_coord', ok: true, at: Date.now() / 1000 }]
    });
    await coordTargetP;

    const elemTargetP = bridge.sendCommands([{ line: 'press #2', element: { table: 't1', n: 2 }, cmd_id: 'wt_elem' }]);
    const elemTargetWire = await client.nextJson();
    assert.deepEqual(elemTargetWire.data.cmds[0].element, { table: 't1', n: 2 });
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: 'wt_elem', ok: true, at: Date.now() / 1000 }]
    });
    await elemTargetP;

    // frame_seq is attached on both outer envelope and each WireCommand (prevents no_frame_mapping)
    client.sendJson('media.frame.meta', { seq: 42, width: 800, height: 600, scale: 1 });
    await new Promise(r => setTimeout(r, 30));
    const seqP = bridge.sendCommands([{ line: 'key ctrl+t', cmd_id: 'wt_seq' }]);
    const seqWire = await client.nextJson();
    assert.equal(seqWire.data.frame_seq, 42);
    assert.equal(seqWire.data.cmds[0].frame_seq, 42);
    client.sendJson('computer.command.results', {
      results: [{ cmd_id: 'wt_seq', ok: true, at: Date.now() / 1000 }]
    });
    await seqP;

    // Frame cleared when password manager becomes frontmost
    const hdr = Buffer.alloc(13);
    hdr.writeUInt8(MEDIA_KIND_SCREEN_FRAME, 0);
    hdr.writeDoubleBE(999.0, 1);
    hdr.writeUInt32BE(99, 9);
    client.sendBinary(Buffer.concat([hdr, Buffer.from([0xff, 0xd8, 0xff, 0xd9])]));
    await new Promise(r => setTimeout(r, 30));
    assert.ok(bridge.getLatestFrame());
    client.sendJson('client.state', { held: false, frontmost_app: '1Password.exe', pointer: [0, 0] });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(bridge.getLatestFrame(), null);
  } finally {
    client.close();
    await bridge.close();
  }
});
