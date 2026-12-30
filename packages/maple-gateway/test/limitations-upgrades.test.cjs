'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const {
  createRank3ControlGrant,
  MAX_REMOTE_TERMINAL_TTL_MS
} = require('../src/rank3-control-grant.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const {
  UIPI_ELEVATION_ERROR_CODE,
  UIPI_ELEVATION_MESSAGE,
  isElevationOrUipiError,
  createNocaDesktopController
} = require('../src/adapters/noca-desktop-bridge.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { parseProbe } = require('../src/child/lib/media-status.cjs');
const {
  BACKUP_FILENAME,
  editCapCutDraft
} = require('../src/adapters/capcut-draft-editor.cjs');

test('L1: maple_media_ffmpeg is exposed over HTTP approval gate and enforces allowedRoots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-l1-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-l1-outside-'));
  try {
    const hub = createUnifiedToolHub({
      getActiveWorkspace: () => ({ id: 'ws1', path: tmpDir })
    });
    const desc = hub.getToolDescriptor('maple_media_ffmpeg');
    assert.ok(desc, 'maple_media_ffmpeg descriptor must exist');
    assert.equal(desc.riskRank, 2);
    assert.equal(desc.requiresApproval, true);

    const approval = hub.checkHttpUnifiedApproval({
      toolName: 'maple_media_ffmpeg',
      clientId: 'chatgpt-tunnel',
      args: {}
    });
    assert.equal(approval.allowed, true);
    assert.equal(approval.reason, 'media_ffmpeg_http_enabled');

    // Verify gateway-runtime exposes it in HTTP tools/list when httpDevWritesEnabled=true
    const runtimeSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/gateway-runtime.cjs'),
      'utf8'
    );
    assert.match(runtimeSrc, /'maple_media_ffmpeg'/);

    // Executing with input/output outside allowedRoots must fail closed
    const outsideInput = path.join(outsideDir, 'in.mp4');
    const outsideOutput = path.join(outsideDir, 'out.mp4');
    fs.writeFileSync(outsideInput, 'not-a-real-video');
    const res = await hub.executeTool({
      name: 'maple_media_ffmpeg',
      args: { operation: 'thumbnail', input: outsideInput, output: outsideOutput },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true
    });
    assert.equal(res.ok, false);
    assert.match(String(res.error || res.data?.reason || ''), /outside_allowed_roots|root|path/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('L2: remote background terminal grant is OFF by default, clamps TTL to 15 min, and revokes immediately', () => {
  const rank3 = createRank3ControlGrant({ reasonPrefix: 'rank3' });

  // Without grant
  assert.equal(rank3.checkRemoteTerminalGrant({ clientId: 'chatgpt-tunnel' }).allowed, false);

  // With grant but default allowRemoteTerminal=false
  const defaultGrant = rank3.grantControl({
    clientId: 'chatgpt-tunnel',
    apps: ['notepad'],
    ttlMs: 30 * 60 * 1000
  });
  assert.equal(defaultGrant.allowRemoteTerminal, false);
  assert.ok(defaultGrant.remainingMs > MAX_REMOTE_TERMINAL_TTL_MS);
  const denied = rank3.checkRemoteTerminalGrant({ clientId: 'chatgpt-tunnel' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'remote_terminal_not_enabled_in_grant');

  // UnifiedToolHub HTTP gate blocks all three bg terminal tools
  const hub = createUnifiedToolHub({ rank3ControlGrant: rank3 });
  for (const toolName of ['maple_terminal_bg_start', 'maple_terminal_bg_input', 'maple_terminal_bg_stop']) {
    const check = hub.checkHttpUnifiedApproval({ toolName, clientId: 'chatgpt-tunnel', args: {} });
    assert.equal(check.allowed, false, `${toolName} must be blocked when toggle is OFF`);
    assert.equal(check.reason, 'remote_terminal_not_enabled_in_grant');
  }

  // Enable allowRemoteTerminal=true with 30 min requested -> clamped to 15 min
  const optInGrant = rank3.grantControl({
    clientId: 'chatgpt-tunnel',
    apps: ['notepad'],
    ttlMs: 30 * 60 * 1000,
    allowRemoteTerminal: true
  });
  assert.equal(optInGrant.allowRemoteTerminal, true);
  assert.ok(optInGrant.remainingMs <= MAX_REMOTE_TERMINAL_TTL_MS + 1000);
  for (const toolName of ['maple_terminal_bg_start', 'maple_terminal_bg_input', 'maple_terminal_bg_stop']) {
    const check = hub.checkHttpUnifiedApproval({ toolName, clientId: 'chatgpt-tunnel', args: {} });
    assert.equal(check.allowed, true, `${toolName} must be allowed when toggle is ON`);
    assert.equal(check.reason, 'remote_terminal_grant_active');
  }

  // Wrong clientId is rejected
  const wrongClient = rank3.checkRemoteTerminalGrant({ clientId: 'other-client' });
  assert.equal(wrongClient.allowed, false);
  assert.equal(wrongClient.reason, 'rank3_grant_client_mismatch');

  // Revoking blocks immediately
  rank3.revokeControl();
  for (const toolName of ['maple_terminal_bg_start', 'maple_terminal_bg_input', 'maple_terminal_bg_stop']) {
    const check = hub.checkHttpUnifiedApproval({ toolName, clientId: 'chatgpt-tunnel', args: {} });
    assert.equal(check.allowed, false, `${toolName} must be blocked immediately after revoke`);
  }
});

test('L3: UIPI elevation error mapping, delay_ms batching, and additive enforcement metadata', async () => {
  // Elevation matcher
  assert.equal(isElevationOrUipiError('Access denied (0x80070005)'), true);
  assert.equal(isElevationOrUipiError('higher-integrity window'), true);
  assert.equal(isElevationOrUipiError('secure desktop active'), true);
  assert.equal(isElevationOrUipiError('blocked by UIPI'), true);
  assert.equal(isElevationOrUipiError('missing privilege'), true);
  assert.equal(isElevationOrUipiError('state_stale'), false);

  // Additive enforcement metadata in receipt-store
  const receiptDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-l3-rcp-'));
  try {
    const store = createReceiptStore({ coordinationDir: receiptDir });
    const rec = store.recordReceipt({ tool: 'maple_media_probe', riskRank: 0, outcome: 'OK' });
    assert.deepEqual(rec.enforcement, {
      mode: 'GATEWAY_POLICY',
      loopbackOnly: true,
      rank3Denylist: true,
      dpapiSecrets: true,
      osSandbox: false
    });
  } finally {
    fs.rmSync(receiptDir, { recursive: true, force: true });
  }

  // Additive enforcement metadata in media-status while preserving hostEnforcement: 'NOT_ATTESTED'
  const mediaRes = parseProbe({
    started: true,
    code: 0,
    signal: null,
    timedOut: false,
    overflow: false,
    stdout: JSON.stringify({
      schema: 'maple.safe-entry/0.1',
      status: 'NO_FIREFOX_SESSION',
      execution: 'READONLY_MEDIA_STATUS',
      source: 'windows-gsmtc',
      trustedGrant: false,
      generalActEnabled: false,
      autoplayVerified: false,
      firefoxSessionCount: 0,
      playbackStatus: 'UNKNOWN'
    })
  });
  assert.equal(mediaRes.hostEnforcement, 'NOT_ATTESTED');
  assert.deepEqual(mediaRes.enforcement, {
    mode: 'GATEWAY_POLICY',
    loopbackOnly: true,
    rank3Denylist: true,
    dpapiSecrets: true,
    osSandbox: false
  });

  // Real loopback HTTPS mock NOCA server to verify UIPI error mapping and per-step delay_ms batching
  const nocaRuntimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-l3-noca-'));
  const probe = createNocaDesktopController({ runtimeDir: nocaRuntimeDir, defaultPort: 65493 });
  await probe.getStatus();
  const certPem = fs.readFileSync(path.join(nocaRuntimeDir, 'cert.pem'));
  const keyPem = fs.readFileSync(path.join(nocaRuntimeDir, 'key.pem'));

  const calls = [];
  let mode = 'ok';
  const server = https.createServer({ cert: certPem, key: keyPem }, (req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      if (req.url === '/health/ready') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { ready: true } }));
        return;
      }
      calls.push({ t: Date.now(), method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null });
      if (mode === 'uipi') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          error: { code: 'win32_error', message: 'Access denied (0x80070005)' }
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        data: {
          final_successor_state_id: `st_${calls.length}`,
          results: [{ admitted: true, grounded: true, dispatched: true, execution: { status: 'dispatched' } }]
        }
      }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const ctrl = createNocaDesktopController({ runtimeDir: nocaRuntimeDir, defaultPort: port });

  try {
    // Verify delay_ms batching
    const okRes = await ctrl.act({
      ownerApproved: true,
      app: 'notepad',
      stateId: 'st_0',
      actions: [
        { type: 'key', key: 'enter' },
        { type: 'key', key: 'a', delay_ms: 80 }
      ]
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.completed, 2);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].t - calls[0].t >= 60, `expected >=60ms gap between steps, got ${calls[1].t - calls[0].t}ms`);

    // Verify UIPI error mapping
    mode = 'uipi';
    const uipiRes = await ctrl.act({
      ownerApproved: true,
      app: 'notepad',
      stateId: 'st_0',
      actions: [{ type: 'key', key: 'enter' }]
    });
    assert.equal(uipiRes.ok, false);
    assert.equal(uipiRes.errorCode, UIPI_ELEVATION_ERROR_CODE);
    assert.equal(uipiRes.message, UIPI_ELEVATION_MESSAGE);
    assert.equal(uipiRes.results[0].error, UIPI_ELEVATION_ERROR_CODE);
    assert.equal(uipiRes.results[0].message, UIPI_ELEVATION_MESSAGE);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(nocaRuntimeDir, { recursive: true, force: true });
  }
});

test('L4: capcut-draft-editor supports inspect, trim, remove, update_text, backup, and rejects traversal/symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-l4-capcut-'));
  const projDir = path.join(root, 'MyEdit');
  fs.mkdirSync(projDir, { recursive: true });
  const draftPath = path.join(projDir, 'draft_content.json');
  const fixture = {
    duration: 10_000_000,
    tracks: [
      {
        id: 'trk_video',
        type: 'video',
        segments: [
          {
            id: 'seg_1',
            material_id: 'mat_v1',
            target_timerange: { start: 0, duration: 5_000_000 },
            source_timerange: { start: 0, duration: 5_000_000 }
          },
          {
            id: 'seg_2',
            material_id: 'mat_v2',
            target_timerange: { start: 5_000_000, duration: 5_000_000 },
            source_timerange: { start: 0, duration: 5_000_000 }
          }
        ]
      },
      {
        id: 'trk_text',
        type: 'text',
        segments: [
          {
            id: 'seg_txt_1',
            material_id: 'mat_t1',
            target_timerange: { start: 0, duration: 3_000_000 }
          }
        ]
      }
    ],
    materials: {
      texts: [
        { id: 'mat_t1', content: JSON.stringify({ text: 'Hello World' }) }
      ]
    }
  };
  fs.writeFileSync(draftPath, JSON.stringify(fixture, null, 2), 'utf8');

  try {
    // Traversal / invalid folder rejection
    assert.equal(editCapCutDraft({ folder: '../escape', operation: 'inspect_tracks', draftsDir: root }).ok, false);
    assert.equal(editCapCutDraft({ folder: 'sub/nested', operation: 'inspect_tracks', draftsDir: root }).ok, false);
    assert.equal(editCapCutDraft({ folder: '.hidden', operation: 'inspect_tracks', draftsDir: root }).ok, false);

    // inspect_tracks (read-only, no backup written)
    const insp = editCapCutDraft({ folder: 'MyEdit', operation: 'inspect_tracks', draftsDir: root });
    assert.equal(insp.ok, true);
    assert.equal(insp.trackCount, 2);
    assert.equal(insp.tracks[1].segments[0].text, 'Hello World');
    assert.equal(fs.existsSync(path.join(projDir, BACKUP_FILENAME)), false);

    // trim_segment creates backup first
    const trim = editCapCutDraft({
      folder: 'MyEdit',
      operation: 'trim_segment',
      segmentId: 'seg_1',
      durationMs: 2500,
      startMs: 500,
      draftsDir: root
    });
    assert.equal(trim.ok, true);
    assert.equal(trim.durationMs, 2500);
    assert.equal(trim.startMs, 500);
    assert.equal(fs.existsSync(path.join(projDir, BACKUP_FILENAME)), true);
    const bakJson = JSON.parse(fs.readFileSync(path.join(projDir, BACKUP_FILENAME), 'utf8'));
    assert.equal(bakJson.tracks[0].segments[0].target_timerange.duration, 5_000_000);

    // update_text
    const upd = editCapCutDraft({
      folder: 'MyEdit',
      operation: 'update_text',
      materialId: 'mat_t1',
      text: 'Updated Caption',
      draftsDir: root
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.text, 'Updated Caption');

    // remove_segment
    const rem = editCapCutDraft({
      folder: 'MyEdit',
      operation: 'remove_segment',
      segmentId: 'seg_2',
      draftsDir: root
    });
    assert.equal(rem.ok, true);
    assert.equal(rem.removedCount, 1);

    // Verify final state via inspect_tracks
    const after = editCapCutDraft({ folder: 'MyEdit', operation: 'inspect_tracks', draftsDir: root });
    assert.equal(after.tracks[0].segments.length, 1);
    assert.equal(after.tracks[0].segments[0].durationMs, 2500);
    assert.equal(after.tracks[0].segments[0].startMs, 500);
    assert.equal(after.tracks[1].segments[0].text, 'Updated Caption');

    // Symlink rejection (when OS permits symlink creation)
    const linkDir = path.join(root, 'SymlinkEdit');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(projDir, linkDir, 'junction');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const symRes = editCapCutDraft({ folder: 'SymlinkEdit', operation: 'inspect_tracks', draftsDir: root });
      assert.equal(symRes.ok, false);
      assert.equal(symRes.error, 'capcut_draft_symlink_or_invalid');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Review regressions: capcut missing dir/ADS, gateway-runtime httpDevWrites gate, and UIPI detail/unknown preservation', async () => {
  // 1. Missing draftsDir returns clean error without leaking filesystem path
  const missingDir = path.join(os.tmpdir(), `maple-capcut-missing-${Date.now()}`);
  const missingRes = editCapCutDraft({
    folder: 'MyEdit',
    operation: 'inspect_tracks',
    draftsDir: missingDir
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.error, 'capcut_drafts_dir_unavailable');

  // 2. Windows drive-relative / NTFS ADS colon folder name rejected
  const colonRes = editCapCutDraft({
    folder: 'MyEdit:stream',
    operation: 'inspect_tracks',
    draftsDir: os.tmpdir()
  });
  assert.equal(colonRes.ok, false);
  assert.equal(colonRes.error, 'invalid_capcut_folder');

  // 3. gateway-runtime fails closed for maple_media_ffmpeg & maple_capcut_edit when httpDevWritesEnabled=false
  const runtimeSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/gateway-runtime.cjs'),
    'utf8'
  );
  assert.match(runtimeSrc, /requiresDevWrites\s*&&\s*!effectiveHttpDevWrites/);
  assert.match(runtimeSrc, /http_dev_writes_disabled/);

  // 4. noca-desktop-bridge preserves overallCleanupUnknown/overallExecutionUnknown on catch UIPI & maps detail field
  const nocaSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/adapters/noca-desktop-bridge.cjs'),
    'utf8'
  );
  assert.doesNotMatch(nocaSrc, /overallCleanupUnknown\s*=\s*!isUipi/);
  assert.doesNotMatch(nocaSrc, /overallExecutionUnknown\s*=\s*!isUipi/);
  assert.match(nocaSrc, /res\.data\?\.detail/);
});
