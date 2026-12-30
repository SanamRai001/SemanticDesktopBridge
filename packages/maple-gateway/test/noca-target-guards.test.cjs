'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { spawn } = require('node:child_process');

const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { createNocaDesktopController } = require('../src/adapters/noca-desktop-bridge.cjs');
const { createNocaBrowserController } = require('../src/adapters/noca-browser-bridge.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const { createMapleCodingAgent } = require('../src/modules/ai-agent/maple-coding-agent.cjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function makeTxOk(reqUrl, finalSuccessorStateId = 'st_succ_1') {
  return {
    ok: true,
    data: {
      transaction_id: 'tx_guard_1',
      base_state_id: 'st_pre_1',
      final_successor_state_id: finalSuccessorStateId,
      results: [
        {
          index: 0,
          action: reqUrl,
          admitted: true,
          grounded: true,
          dispatched: true,
          execution: { status: 'dispatched' },
          verification: { status: 'not_requested' },
          cleanup: { status: 'not_needed' },
          successor_state_id: finalSuccessorStateId,
        },
      ],
    },
  };
}

function makeBrowserGrantProvider(freefallController) {
  return ({ app, clientId }) => {
    const candidates = [];
    for (const c of [app, 'browser', 'chromium', 'chrome', 'msedge']) {
      if (typeof c === 'string' && c.trim()) {
        const norm = c.trim().toLowerCase();
        if (!candidates.includes(norm)) candidates.push(norm);
      }
    }
    let firstDenied = null;
    for (const candidate of candidates) {
      const chk = freefallController.checkControlGrant({ app: candidate, clientId });
      if (chk && chk.allowed === true) return chk;
      if (!firstDenied && chk) firstDenied = chk;
    }
    return firstDenied || freefallController.checkControlGrant({ app: candidates[0] || 'browser', clientId });
  };
}

async function withMockNocaDesktop(handler, fn) {
  const dir = makeTempDir('maple-noca-guards-dt-');
  const coordDir = path.join(dir, 'coord');
  const runtimeDir = path.join(dir, 'noca-runtime');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const probe = createNocaDesktopController({ runtimeDir, defaultPort: 65493 });
  await probe.getStatus();
  const certPem = fs.readFileSync(path.join(runtimeDir, 'cert.pem'));
  const keyPem = fs.readFileSync(path.join(runtimeDir, 'key.pem'));
  const token = fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim();

  const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      return sendJson(res, 401, { ok: false, error: { code: 'unauthorized' } });
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      if (req.method === 'GET' && req.url === '/health/ready') {
        return sendJson(res, 200, { ok: true, data: { ready: true, cleanup_unknown: false, components: [] } });
      }
      handler({ req, res, body, sendJson });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const freefallController = createFreefallController();
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['*'], ttlMs: 5 * 60 * 1000 });
    const nocaController = createNocaDesktopController({
      runtimeDir,
      defaultPort: port,
      controlGrantProvider: ({ app, clientId }) => freefallController.checkControlGrant({ app, clientId }),
      controlGrantReader: () => freefallController.getControlGrant(),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaController,
      receiptStore,
    });
    return await fn({ dir, coordDir, freefallController, nocaController, receiptStore, hub });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function withMockNocaBrowser(handler, fn) {
  const dir = makeTempDir('maple-noca-guards-br-');
  const coordDir = path.join(dir, 'coord');
  const runtimeDir = path.join(dir, 'noca-browser-rt');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const probe = createNocaBrowserController({ runtimeDir, defaultPort: 65494 });
  await probe.getStatus();
  const certPem = fs.readFileSync(path.join(runtimeDir, 'cert.pem'));
  const keyPem = fs.readFileSync(path.join(runtimeDir, 'key.pem'));
  const token = fs.readFileSync(path.join(runtimeDir, 'token.txt'), 'utf8').trim();

  const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      return sendJson(res, 401, { detail: 'unauthorized' });
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}
      if (req.method === 'GET' && req.url === '/health/ready') {
        return sendJson(res, 200, { ok: true, ready: true, active_sessions: 1 });
      }
      if (req.method === 'GET' && req.url === '/session/list') {
        return sendJson(res, 200, { sessions: [{ session_id: 'bs_guard_1' }], total_sessions: 1, max_sessions: 5 });
      }
      if (req.method === 'POST' && req.url === '/session/initiate') {
        return sendJson(res, 200, { session_id: 'bs_guard_1' });
      }
      handler({ req, res, body, sendJson });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const freefallController = createFreefallController();
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['browser'], ttlMs: 5 * 60 * 1000 });
    const nocaBrowserController = createNocaBrowserController({
      runtimeDir,
      defaultPort: port,
      controlGrantProvider: makeBrowserGrantProvider(freefallController),
    });
    const receiptStore = createReceiptStore({ coordinationDir: coordDir });
    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController,
      nocaBrowserController,
      receiptStore,
    });
    return await fn({ dir, coordDir, freefallController, nocaBrowserController, receiptStore, hub });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('Desktop Guard 1: requireForegroundApp blocks mismatched foreground app with TARGET_MISMATCH and 0 action requests', async () => {
  let windowsMode = 'mismatch'; // 'mismatch' | 'win_err'
  let actionCalls = 0;
  let shotCalls = 0;
  let snapCalls = 0;

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      if (windowsMode === 'win_err') {
        return sendJson(res, 500, { ok: false, error: { code: 'windows_unavailable' } });
      }
      return sendJson(res, 200, {
        ok: true,
        data: {
          roots: [
            {
              root_id: 'root_code_1',
              owner: 'Code.exe',
              app_name: 'code',
              title: 'editor.js - VS Code',
              focused: true,
              active: true,
              capabilities: ['visual_observe', 'visual_action'],
            },
            {
              root_id: 'root_ff_1',
              owner: 'firefox.exe',
              app_name: 'firefox',
              title: 'Mozilla Firefox',
              focused: false,
              active: false,
              capabilities: ['visual_observe', 'visual_action'],
            },
          ],
        },
      });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      shotCalls += 1;
      return sendJson(res, 200, {
        ok: true,
        data: { state: { header: { state_id: 'st_1' }, image: { sha256: 'sha_1' } } },
      });
    }
    if (req.method === 'POST' && req.url === '/accessibility/snapshot') {
      snapCalls += 1;
      return sendJson(res, 200, { ok: true, data: { state: { header: { state_id: 'st_s1' }, outline: [] } } });
    }
    if (req.method === 'POST' && (req.url.startsWith('/keyboard/') || req.url.startsWith('/mouse/'))) {
      actionCalls += 1;
      return sendJson(res, 200, makeTxOk(req.url));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ nocaController }) => {
    // 1. Default requireForegroundApp when app is provided fails closed before screenshot/snapshot/action
    const defaultMismatch = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
    });
    assert.equal(defaultMismatch.ok, false);
    assert.equal(defaultMismatch.status, 'TARGET_MISMATCH');
    assert.equal(defaultMismatch.errorCode, 'foreground_app_mismatch');
    assert.equal(defaultMismatch.expectedApp, 'firefox');
    assert.equal(defaultMismatch.actualApp, 'code');
    assert.equal(defaultMismatch.actualTitle, 'editor.js - VS Code');
    assert.equal(defaultMismatch.actualRootId, 'root_code_1');
    assert.equal(defaultMismatch.completed, 0);
    assert.deepEqual(defaultMismatch.results, []);
    assert.equal(actionCalls, 0);
    assert.equal(shotCalls, 0);
    assert.equal(snapCalls, 0);

    // 2. Explicit requireForegroundApp: true without app also fails closed
    const missingApp = await nocaController.act({
      requireForegroundApp: true,
      ownerApproved: true,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(missingApp.ok, false);
    assert.equal(missingApp.status, 'TARGET_MISMATCH');
    assert.equal(missingApp.errorCode, 'foreground_app_mismatch');
    assert.equal(missingApp.expectedApp, null);
    assert.equal(actionCalls, 0);

    // 3. listWindows failure during pre-action guard:
    // verifyAfter: false -> TARGET_MISMATCH / foreground_window_lookup_failed
    windowsMode = 'win_err';
    const lookupFailed = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyAfter: false,
      actions: [{ type: 'key', key: 'shift' }],
    });
    assert.equal(lookupFailed.ok, false);
    assert.equal(lookupFailed.status, 'TARGET_MISMATCH');
    assert.equal(lookupFailed.errorCode, 'foreground_window_lookup_failed');
    assert.equal(actionCalls, 0);

    // verifyAfter: true -> preserves VERIFICATION_FAILED / post_action_observation_failed
    const verifyLookupFailed = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyAfter: true,
      actions: [{ type: 'key', key: 'shift' }],
    });
    assert.equal(verifyLookupFailed.ok, false);
    assert.equal(verifyLookupFailed.status, 'VERIFICATION_FAILED');
    assert.equal(verifyLookupFailed.errorCode, 'post_action_observation_failed');
    assert.equal(actionCalls, 0);
  });
});

test('Desktop Guard 2: preTitleNotContains, preTitleContains, expectedRootId, and redacted/blocked title enforcement', async () => {
  let currentRoot = {
    root_id: 'root_ff_2',
    owner: 'firefox.exe',
    app_name: 'firefox',
    title: 'ChatGPT - Mozilla Firefox',
    focused: true,
    active: true,
    blocked: false,
    capabilities: ['visual_observe', 'visual_action'],
  };
  let actionCalls = 0;

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      return sendJson(res, 200, { ok: true, data: { roots: [currentRoot] } });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      return sendJson(res, 200, {
        ok: true,
        data: { state: { header: { state_id: 'st_pre_1' }, image: { sha256: 'sha_pre' } } },
      });
    }
    if (req.method === 'POST' && (req.url.startsWith('/keyboard/') || req.url.startsWith('/mouse/'))) {
      actionCalls += 1;
      return sendJson(res, 200, makeTxOk(req.url));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ nocaController }) => {
    // 1. preTitleNotContains (case-insensitive array and string)
    const blockedArray = await nocaController.act({
      app: 'firefox',
      preTitleNotContains: ['chatgpt'],
      ownerApproved: true,
      actions: [{ type: 'type', text: 'hello' }],
    });
    assert.equal(blockedArray.ok, false);
    assert.equal(blockedArray.status, 'TARGET_MISMATCH');
    assert.equal(blockedArray.errorCode, 'pre_title_mismatch');
    assert.equal(blockedArray.actualTitle, 'ChatGPT - Mozilla Firefox');
    assert.equal(actionCalls, 0);

    const blockedStr = await nocaController.act({
      app: 'firefox',
      preTitleNotContains: 'CHATGPT',
      ownerApproved: true,
      actions: [{ type: 'type', text: 'hello' }],
    });
    assert.equal(blockedStr.ok, false);
    assert.equal(blockedStr.status, 'TARGET_MISMATCH');
    assert.equal(blockedStr.errorCode, 'pre_title_mismatch');
    assert.equal(actionCalls, 0);

    // 2. expectedRootId mismatch
    const rootMismatch = await nocaController.act({
      app: 'firefox',
      expectedRootId: 'root_ff_1',
      ownerApproved: true,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(rootMismatch.ok, false);
    assert.equal(rootMismatch.status, 'TARGET_MISMATCH');
    assert.equal(rootMismatch.errorCode, 'expected_root_id_mismatch');
    assert.equal(rootMismatch.expectedRootId, 'root_ff_1');
    assert.equal(rootMismatch.actualRootId, 'root_ff_2');
    assert.equal(actionCalls, 0);

    // 3. preTitleContains mismatch
    const missingNeedles = await nocaController.act({
      app: 'firefox',
      preTitleContains: ['New Tab', 'Firefox'],
      ownerApproved: true,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(missingNeedles.ok, false);
    assert.equal(missingNeedles.status, 'TARGET_MISMATCH');
    assert.equal(missingNeedles.errorCode, 'pre_title_mismatch');
    assert.equal(actionCalls, 0);

    // 4. [REDACTED], [REDACTED_SENSITIVE], and blocked: true title blocking
    for (const badRoot of [
      { ...currentRoot, title: '[REDACTED]', blocked: false },
      { ...currentRoot, title: 'Bitwarden — [REDACTED_SENSITIVE]', blocked: false },
      { ...currentRoot, title: 'Normal Title', blocked: true },
    ]) {
      currentRoot = badRoot;
      const redactedRes = await nocaController.act({
        app: 'firefox',
        ownerApproved: true,
        actions: [{ type: 'type', text: 'secret' }],
      });
      assert.equal(redactedRes.ok, false);
      assert.equal(redactedRes.status, 'TARGET_MISMATCH');
      assert.equal(redactedRes.errorCode, 'redacted_title_blocked');
      assert.equal(actionCalls, 0);
    }

    // Explicit blockRedactedTitle: true triggers check even without app
    currentRoot = {
      root_id: 'root_unknown_1',
      owner: 'custom.exe',
      app_name: 'custom',
      title: '[REDACTED]',
      focused: true,
      active: true,
      blocked: false,
      capabilities: ['visual_observe', 'visual_action'],
    };
    const standaloneRedacted = await nocaController.act({
      blockRedactedTitle: true,
      ownerApproved: true,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(standaloneRedacted.ok, false);
    assert.equal(standaloneRedacted.status, 'TARGET_MISMATCH');
    assert.equal(standaloneRedacted.errorCode, 'redacted_title_blocked');
    assert.equal(actionCalls, 0);

    // 5. All pre-action guards pass when window matches
    currentRoot = {
      root_id: 'root_ff_2',
      owner: 'firefox.exe',
      app_name: 'firefox',
      title: 'New Tab — Mozilla Firefox',
      focused: true,
      active: true,
      blocked: false,
      capabilities: ['visual_observe', 'visual_action'],
    };
    const okRes = await nocaController.act({
      app: 'firefox',
      expectedRootId: 'root_ff_2',
      preTitleContains: ['new tab', 'FIREFOX'],
      preTitleNotContains: ['ChatGPT'],
      ownerApproved: true,
      actions: [{ type: 'key', key: 'enter' }],
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 'COMPLETED');
    assert.equal(actionCalls, 1);
  });
});

test('Desktop Guard 3: verifyExpect { titleChanged: true } fails despite screenshot SHA-256 change, passes on real title change, and auto-enables verifyAfter', async () => {
  let scenario = 'blink'; // 'blink' | 'tab_opened'
  let shotCount = 0;

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      const isPost = shotCount >= 1;
      const title = (scenario === 'tab_opened' && isPost)
        ? 'New Tab — Mozilla Firefox'
        : 'ChatGPT - Mozilla Firefox';
      return sendJson(res, 200, {
        ok: true,
        data: {
          roots: [
            {
              root_id: 'root_ff_1',
              owner: 'firefox.exe',
              app_name: 'firefox',
              title,
              focused: true,
              active: true,
              capabilities: ['visual_observe', 'visual_action'],
            },
          ],
        },
      });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      shotCount += 1;
      const sha = shotCount === 1 ? 'sha_before_cursor_off' : 'sha_after_cursor_on';
      const stId = shotCount === 1 ? 'st_pre_shot' : 'st_post_shot';
      return sendJson(res, 200, {
        ok: true,
        data: { state: { header: { state_id: stId }, image: { sha256: sha } } },
      });
    }
    if (req.method === 'POST' && req.url === '/keyboard/hotkey') {
      return sendJson(res, 200, makeTxOk(req.url, 'st_tx_succ'));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ nocaController }) => {
    // 1. Blinking cursor / streaming text: screenshot SHA-256 changes, title stays identical -> FAILS
    for (const verifyAfterArg of [true, undefined]) {
      scenario = 'blink';
      shotCount = 0;
      const res = await nocaController.act({
        app: 'firefox',
        ownerApproved: true,
        ...(verifyAfterArg !== undefined ? { verifyAfter: verifyAfterArg } : {}),
        verifyExpect: { titleChanged: true },
        actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'VERIFICATION_FAILED');
      assert.equal(res.errorCode, 'post_action_target_mismatch');
      assert.deepEqual(res.failedChecks, ['titleChanged']);
      assert.deepEqual(res.before, {
        app: 'firefox',
        title: 'ChatGPT - Mozilla Firefox',
        rootId: 'root_ff_1',
        screenshotSha256: 'sha_before_cursor_off',
      });
      assert.deepEqual(res.after, {
        app: 'firefox',
        title: 'ChatGPT - Mozilla Firefox',
        rootId: 'root_ff_1',
        screenshotSha256: 'sha_after_cursor_on',
      });
      assert.equal(res.verification.requested, true);
      assert.equal(res.verification.verified, false);
      assert.equal(res.verification.screenshotChanged, true);
      assert.equal(res.verification.titleChanged, false);
      assert.deepEqual(res.verification.failedChecks, ['titleChanged']);
    }

    // 2. Title actually changes with verifyAfter omitted -> auto-enables verifyAfter and PASSES
    scenario = 'tab_opened';
    shotCount = 0;
    const passRes = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyExpect: { titleChanged: true },
      actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
    });
    assert.equal(passRes.ok, true);
    assert.equal(passRes.status, 'COMPLETED');
    assert.equal(passRes.verification.requested, true);
    assert.equal(passRes.verification.verified, true);
    assert.equal(passRes.verification.titleChanged, true);
    assert.deepEqual(passRes.verification.failedChecks, []);
    assert.equal(passRes.verification.after.title, 'New Tab — Mozilla Firefox');

    // 3. Contradictory verifyAfter: false + non-empty verifyExpect rejects explicitly
    await assert.rejects(
      () => nocaController.act({
        app: 'firefox',
        ownerApproved: true,
        verifyAfter: false,
        verifyExpect: { titleChanged: true },
        actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
      }),
      /verify_expect_requires_verify_after/,
    );
  });
});

test('Desktop Guard 4: verifyExpect titleContains/titleNotContains/appEquals enforces post-action identity and rejects invalid shapes', async () => {
  let postTitle = 'New Tab — Mozilla Firefox';
  let postApp = 'firefox';
  let shotCount = 0;

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      const isPost = shotCount >= 1;
      return sendJson(res, 200, {
        ok: true,
        data: {
          roots: [
            {
              root_id: isPost ? 'root_post_1' : 'root_pre_1',
              owner: isPost ? `${postApp}.exe` : 'firefox.exe',
              app_name: isPost ? postApp : 'firefox',
              title: isPost ? postTitle : 'Mozilla Firefox',
              focused: true,
              active: true,
              capabilities: ['visual_observe', 'visual_action'],
            },
          ],
        },
      });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      shotCount += 1;
      return sendJson(res, 200, {
        ok: true,
        data: { state: { header: { state_id: `st_${shotCount}` }, image: { sha256: `sha_${shotCount}` } } },
      });
    }
    if (req.method === 'POST' && req.url === '/keyboard/hotkey') {
      return sendJson(res, 200, makeTxOk(req.url));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ nocaController }) => {
    // 1. Exact post-action match passes
    shotCount = 0;
    postApp = 'firefox';
    postTitle = 'New Tab — Mozilla Firefox';
    const pass = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyExpect: { titleContains: 'New Tab', titleNotContains: 'ChatGPT', appEquals: 'firefox' },
      actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
    });
    assert.equal(pass.ok, true);
    assert.equal(pass.status, 'COMPLETED');
    assert.equal(pass.verification.verified, true);

    // 2. Post-action title violates titleContains & titleNotContains, app shifts -> VERIFICATION_FAILED with exact failedChecks
    shotCount = 0;
    postApp = 'chrome';
    postTitle = 'ChatGPT - Google Chrome';
    const failAll = await nocaController.act({
      app: 'firefox',
      ownerApproved: true,
      verifyExpect: { titleContains: 'New Tab', titleNotContains: 'ChatGPT', appEquals: 'firefox' },
      actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
    });
    assert.equal(failAll.ok, false);
    assert.equal(failAll.status, 'VERIFICATION_FAILED');
    assert.equal(failAll.errorCode, 'post_action_target_mismatch');
    assert.deepEqual(failAll.failedChecks, ['titleContains', 'titleNotContains', 'appEquals']);
    assert.equal(failAll.before.app, 'firefox');
    assert.equal(failAll.after.app, 'chrome');
    assert.equal(failAll.after.title, 'ChatGPT - Google Chrome');

    // 3. Invalid verifyExpect shapes/keys/types reject with invalid_verify_expect
    for (const badVerifyExpect of [
      ['titleChanged'],
      'titleChanged',
      { unknownKey: true },
      { titleChanged: 'true' },
      { titleContains: [123] },
      { titleNotContains: { a: 1 } },
      { appEquals: 42 },
      { appEquals: '   ' },
    ]) {
      await assert.rejects(
        () => nocaController.act({
          app: 'firefox',
          ownerApproved: true,
          verifyExpect: badVerifyExpect,
          actions: [{ type: 'key', key: 'enter' }],
        }),
        /invalid_verify_expect/,
      );
    }
  });
});

test('Desktop Guard 5: requireForegroundApp: false allows global shortcuts and verifyExpect observes new foreground window without pinning stale preObs.rootId', async () => {
  let switched = false;
  let actionCalls = 0;
  const requestedShotRoots = [];

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      const roots = [
        {
          root_id: 'root_code_1',
          owner: 'Code.exe',
          app_name: 'code',
          title: 'editor.js - VS Code',
          focused: !switched,
          active: !switched,
          capabilities: ['visual_observe', 'visual_action'],
        },
        {
          root_id: 'root_ff_2',
          owner: 'firefox.exe',
          app_name: 'firefox',
          title: 'New Tab — Mozilla Firefox',
          focused: switched,
          active: switched,
          capabilities: ['visual_observe', 'visual_action'],
        },
      ];
      return sendJson(res, 200, { ok: true, data: { roots } });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      const urlObj = new URL(req.url, 'https://127.0.0.1');
      const rootParam = urlObj.searchParams.get('root_id');
      requestedShotRoots.push(rootParam);
      return sendJson(res, 200, {
        ok: true,
        data: {
          state: {
            header: { state_id: switched ? 'st_post_ff' : 'st_pre_code' },
            image: { sha256: switched ? 'sha_ff_2' : 'sha_code_1' },
          },
        },
      });
    }
    if (req.method === 'POST' && req.url === '/keyboard/hotkey') {
      actionCalls += 1;
      switched = true;
      return sendJson(res, 200, makeTxOk(req.url, 'st_alt_tab_succ'));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ nocaController }) => {
    // 1. Explicit requireForegroundApp: false with app + verifyExpect switching focus from code -> firefox
    const switchRes = await nocaController.act({
      app: 'firefox',
      requireForegroundApp: false,
      ownerApproved: true,
      verifyExpect: { appEquals: 'firefox', titleContains: 'New Tab' },
      actions: [{ type: 'hotkey', keys: ['alt', 'tab'] }],
    });
    assert.equal(switchRes.ok, true);
    assert.equal(switchRes.status, 'COMPLETED');
    assert.equal(switchRes.verification.verified, true);
    assert.equal(actionCalls, 1);
    assert.equal(switchRes.verification.before.app, 'code');
    assert.equal(switchRes.verification.before.rootId, 'root_code_1');
    assert.equal(switchRes.verification.after.app, 'firefox');
    assert.equal(switchRes.verification.after.rootId, 'root_ff_2');
    assert.equal(switchRes.verification.after.title, 'New Tab — Mozilla Firefox');
    // Post-action observation must NOT pin stale preObs.rootId ('root_code_1')
    assert.equal(requestedShotRoots.length, 2);
    assert.equal(requestedShotRoots[1], 'root_ff_2');

    // 2. Global shortcut without app when requireForegroundApp: false
    switched = false;
    const globalRes = await nocaController.act({
      requireForegroundApp: false,
      ownerApproved: true,
      actions: [{ type: 'hotkey', keys: ['win', 'd'] }],
    });
    assert.equal(globalRes.ok, true);
    assert.equal(globalRes.status, 'COMPLETED');
    assert.equal(actionCalls, 2);
  });
});

test('Browser Guard 6: expectUrlContains / expectUrlNotContains / expectTitleContains block mutating actions and tabChanged verifies tab transitions', async () => {
  let stateMode = 'chatgpt'; // 'chatgpt' | 'todo' | 'pre_err' | 'post_err' | 'tab_unchanged' | 'tab_changed' | 'tab_changed_bad_url'
  let mutatingRequests = 0;
  let postActionPhase = false;

  await withMockNocaBrowser(({ req, res }) => {
    if (req.method === 'POST' && req.url === '/state/get_current_state') {
      if (stateMode === 'pre_err' && !postActionPhase) {
        return sendJson(res, 500, { detail: 'state_unavailable' });
      }
      if (stateMode === 'post_err' && postActionPhase) {
        return sendJson(res, 500, { detail: 'post_state_unavailable' });
      }
      if (stateMode === 'todo') {
        return sendJson(res, 200, {
          result: {
            url: 'https://demo.playwright.dev/todomvc/#/',
            title: 'React • TodoMVC',
            current_target_id: 'tab_todo',
            tab_count: 1,
            interactive_elements: '[1] input "What needs to be done?"',
            tabs: [{ target_id: 'tab_todo', url: 'https://demo.playwright.dev/todomvc/#/', title: 'React • TodoMVC' }],
          },
        });
      }
      if (stateMode === 'tab_unchanged') {
        return sendJson(res, 200, {
          result: {
            url: 'https://example.com/start',
            title: 'Start Page',
            current_target_id: 'tab_1',
            tab_count: 1,
            tabs: [{ target_id: 'tab_1', url: 'https://example.com/start', title: 'Start Page' }],
          },
        });
      }
      if (stateMode === 'tab_changed') {
        const isPost = postActionPhase;
        return sendJson(res, 200, {
          result: {
            url: isPost ? 'https://example.com/docs' : 'https://example.com/start',
            title: isPost ? 'Docs Page' : 'Start Page',
            current_target_id: isPost ? 'tab_2' : 'tab_1',
            tab_count: isPost ? 2 : 1,
            tabs: isPost
              ? [
                  { target_id: 'tab_1', url: 'https://example.com/start', title: 'Start Page' },
                  { target_id: 'tab_2', url: 'https://example.com/docs', title: 'Docs Page' },
                ]
              : [{ target_id: 'tab_1', url: 'https://example.com/start', title: 'Start Page' }],
          },
        });
      }
      if (stateMode === 'tab_changed_bad_url') {
        const isPost = postActionPhase;
        return sendJson(res, 200, {
          result: {
            url: isPost ? 'https://chatgpt.com/' : 'https://example.com/start',
            title: isPost ? 'ChatGPT' : 'Start Page',
            current_target_id: isPost ? 'tab_2' : 'tab_1',
            tab_count: isPost ? 2 : 1,
          },
        });
      }
      return sendJson(res, 200, {
        result: {
          url: 'https://chatgpt.com/c/abc',
          title: 'ChatGPT',
          current_target_id: 'tab_gpt',
          tab_count: 1,
          tabs: [{ target_id: 'tab_gpt', url: 'https://chatgpt.com/c/abc', title: 'ChatGPT' }],
        },
      });
    }
    if (req.method === 'POST' && req.url === '/session/cleanup') {
      return sendJson(res, 200, { result: { cleaned: true } });
    }
    if (req.method === 'POST' && (req.url.startsWith('/interaction/') || req.url.startsWith('/navigation/'))) {
      mutatingRequests += 1;
      postActionPhase = true;
      return sendJson(res, 200, { result: { ok: true } });
    }
    return sendJson(res, 404, { detail: 'not_found' });
  }, async ({ nocaBrowserController }) => {
    // 1. click and type blocked on wrong URL/title with 0 mutating requests
    stateMode = 'chatgpt';
    mutatingRequests = 0;
    postActionPhase = false;
    const clickBlocked = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      expectUrlContains: 'todomvc',
      expectUrlNotContains: ['chatgpt.com'],
      expectTitleContains: 'TodoMVC',
      ownerApproved: true,
    });
    assert.equal(clickBlocked.ok, false);
    assert.equal(clickBlocked.status, 'TARGET_MISMATCH');
    assert.equal(clickBlocked.errorCode, 'browser_target_mismatch');
    assert.equal(clickBlocked.actualUrl, 'https://chatgpt.com/c/abc');
    assert.equal(clickBlocked.actualTitle, 'ChatGPT');
    assert.deepEqual(clickBlocked.failedChecks, ['expectUrlContains', 'expectUrlNotContains', 'expectTitleContains']);
    assert.equal(clickBlocked.state, null);
    assert.equal(mutatingRequests, 0);

    const typeBlocked = await nocaBrowserController.act({
      action: 'type',
      index: 1,
      text: 'buy milk',
      expectUrlNotContains: 'chatgpt.com',
      ownerApproved: true,
    });
    assert.equal(typeBlocked.ok, false);
    assert.equal(typeBlocked.status, 'TARGET_MISMATCH');
    assert.deepEqual(typeBlocked.failedChecks, ['expectUrlNotContains']);
    assert.equal(mutatingRequests, 0);

    // 2. Read-only get_state is never blocked by pre-action URL/title guards
    const readOk = await nocaBrowserController.act({
      action: 'get_state',
      expectUrlContains: 'todomvc',
      ownerApproved: true,
    });
    assert.equal(readOk.ok, true);
    assert.equal(readOk.state.title, 'ChatGPT');

    // 3. Pre-action state lookup error fails closed with TARGET_MISMATCH / browser_state_lookup_failed
    stateMode = 'pre_err';
    postActionPhase = false;
    const preErr = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      expectUrlContains: 'todomvc',
      ownerApproved: true,
    });
    assert.equal(preErr.ok, false);
    assert.equal(preErr.status, 'TARGET_MISMATCH');
    assert.equal(preErr.errorCode, 'browser_state_lookup_failed');
    assert.equal(mutatingRequests, 0);

    // 4. Matching URL/title allows mutating click & type
    stateMode = 'todo';
    postActionPhase = false;
    const todoType = await nocaBrowserController.act({
      action: 'type',
      index: 1,
      text: 'write tests',
      pressEnter: true,
      expectUrlContains: ['todomvc', 'playwright.dev'],
      expectUrlNotContains: ['chatgpt.com'],
      expectTitleContains: 'todomvc',
      ownerApproved: true,
    });
    assert.equal(todoType.ok, true);
    assert.equal(todoType.state.title, 'React • TodoMVC');
    assert.equal(mutatingRequests, 2); // input_text + send_keys Enter

    // 5. tabChanged: true on new_tab & click
    // Unchanged -> VERIFICATION_FAILED / post_action_tab_not_changed
    stateMode = 'tab_unchanged';
    postActionPhase = false;
    const unchangedNewTab = await nocaBrowserController.act({
      action: 'new_tab',
      url: 'https://example.com/docs',
      tabChanged: true,
      ownerApproved: true,
    });
    assert.equal(unchangedNewTab.ok, false);
    assert.equal(unchangedNewTab.status, 'VERIFICATION_FAILED');
    assert.equal(unchangedNewTab.errorCode, 'post_action_tab_not_changed');
    assert.deepEqual(unchangedNewTab.failedChecks, ['tabChanged']);
    assert.equal(unchangedNewTab.before.currentTargetId, 'tab_1');
    assert.equal(unchangedNewTab.after.currentTargetId, 'tab_1');

    // Post-action state lookup fails -> VERIFICATION_FAILED / post_action_observation_failed
    stateMode = 'post_err';
    postActionPhase = false;
    const postErrTab = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      tabChanged: true,
      ownerApproved: true,
    });
    assert.equal(postErrTab.ok, false);
    assert.equal(postErrTab.status, 'VERIFICATION_FAILED');
    assert.equal(postErrTab.errorCode, 'post_action_observation_failed');
    assert.deepEqual(postErrTab.failedChecks, ['stateUnavailable']);
    assert.equal(postErrTab.after, null);

    // Tab changed, but post-action URL fails expectUrlNotContains -> VERIFICATION_FAILED / post_action_target_mismatch
    stateMode = 'tab_changed_bad_url';
    postActionPhase = false;
    const badPostTab = await nocaBrowserController.act({
      action: 'new_tab',
      url: 'https://example.com/docs',
      tabChanged: true,
      expectUrlNotContains: 'chatgpt.com',
      ownerApproved: true,
    });
    assert.equal(badPostTab.ok, false);
    assert.equal(badPostTab.status, 'VERIFICATION_FAILED');
    assert.equal(badPostTab.errorCode, 'post_action_target_mismatch');
    assert.deepEqual(badPostTab.failedChecks, ['expectUrlNotContains']);

    // Tab changed & post-action expectations hold -> ok: true
    stateMode = 'tab_changed';
    postActionPhase = false;
    const goodNewTab = await nocaBrowserController.act({
      action: 'new_tab',
      url: 'https://example.com/docs',
      tabChanged: true,
      expectUrlContains: 'example.com/docs',
      expectTitleContains: 'Docs',
      ownerApproved: true,
    });
    assert.equal(goodNewTab.ok, true);
    assert.equal(goodNewTab.state.url, 'https://example.com/docs');

    postActionPhase = false;
    const goodClickTab = await nocaBrowserController.act({
      action: 'click',
      index: 1,
      tabChanged: true,
      ownerApproved: true,
    });
    assert.equal(goodClickTab.ok, true);
    assert.equal(goodClickTab.state.tabCount, 2);
  });
});

test('Browser Guard Regressions (Bug 2 & Bug 3): empty/null state fails closed post-action and null/empty URL fails closed for expectUrlNotContains', async () => {
  let preResult = { url: 'https://example.com/', title: 'Example', current_target_id: 't1', tab_count: 1 };
  let postPayload = { result: null };
  let postActionPhase = false;
  let mutatingRequests = 0;

  await withMockNocaBrowser(({ req, res }) => {
    if (req.method === 'POST' && req.url === '/state/get_current_state') {
      if (postActionPhase) {
        return sendJson(res, 200, postPayload);
      }
      return sendJson(res, 200, { result: preResult });
    }
    if (req.method === 'POST' && (req.url.startsWith('/interaction/') || req.url.startsWith('/navigation/'))) {
      mutatingRequests += 1;
      postActionPhase = true;
      return sendJson(res, 200, { result: { ok: true } });
    }
    return sendJson(res, 404, { detail: 'not_found' });
  }, async ({ nocaBrowserController }) => {
    // Bug 2: HTTP 200 { result: null } or { result: {} } post-action must fail closed
    for (const emptyPost of [{ result: null }, { result: {} }]) {
      preResult = { url: 'https://example.com/', title: 'Example', current_target_id: 't1', tab_count: 1 };
      postPayload = emptyPost;

      postActionPhase = false;
      const clickPostEmpty = await nocaBrowserController.act({
        action: 'click',
        index: 1,
        tabChanged: true,
        ownerApproved: true,
      });
      assert.equal(clickPostEmpty.ok, false);
      assert.equal(clickPostEmpty.status, 'VERIFICATION_FAILED');
      assert.equal(clickPostEmpty.errorCode, 'post_action_observation_failed');
      assert.deepEqual(clickPostEmpty.failedChecks, ['stateUnavailable']);

      postActionPhase = false;
      const newTabPostEmpty = await nocaBrowserController.act({
        action: 'new_tab',
        url: 'https://example.com/2',
        expectUrlNotContains: ['chatgpt.com'],
        ownerApproved: true,
      });
      assert.equal(newTabPostEmpty.ok, false);
      assert.equal(newTabPostEmpty.status, 'VERIFICATION_FAILED');
      assert.equal(newTabPostEmpty.errorCode, 'post_action_observation_failed');
      assert.deepEqual(newTabPostEmpty.failedChecks, ['stateUnavailable']);
    }

    // Bug 3: pre-action url: null or url: '' with expectUrlNotContains must fail closed with 0 mutating requests
    for (const unknownUrl of [null, '']) {
      mutatingRequests = 0;
      postActionPhase = false;
      preResult = { url: unknownUrl, title: 'Unknown', current_target_id: 't1', tab_count: 1 };
      const blockedUnknown = await nocaBrowserController.act({
        action: 'click',
        index: 1,
        expectUrlNotContains: ['chatgpt.com'],
        ownerApproved: true,
      });
      assert.equal(blockedUnknown.ok, false);
      assert.equal(blockedUnknown.status, 'TARGET_MISMATCH');
      assert.equal(blockedUnknown.errorCode, 'browser_target_mismatch');
      assert.equal(mutatingRequests, 0);
    }
  });
});

test('Tool Hub Integration 7a: schema exposure, verifyAfter forwarding, blockRedactedTitle isolation, and receipt mapping', async () => {
  // Desktop hub integration
  let desktopScenario = 'redacted'; // 'redacted' | 'blink' | 'changed' | 'app_mismatch'
  let shotCount = 0;

  await withMockNocaDesktop(({ req, res }) => {
    if (req.method === 'GET' && req.url === '/accessibility/windows') {
      const isPost = shotCount >= 1;
      let appName = 'firefox';
      let title = 'Mozilla Firefox';
      if (desktopScenario === 'redacted') title = '[REDACTED]';
      else if (desktopScenario === 'app_mismatch') {
        appName = 'code';
        title = 'editor.js';
      } else if (desktopScenario === 'blink') {
        title = 'ChatGPT - Mozilla Firefox';
      } else if (desktopScenario === 'changed') {
        title = isPost ? 'New Tab — Mozilla Firefox' : 'Mozilla Firefox';
      }
      return sendJson(res, 200, {
        ok: true,
        data: {
          roots: [
            {
              root_id: 'root_1',
              owner: `${appName}.exe`,
              app_name: appName,
              title,
              focused: true,
              active: true,
              capabilities: ['visual_observe', 'visual_action'],
            },
          ],
        },
      });
    }
    if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
      shotCount += 1;
      return sendJson(res, 200, {
        ok: true,
        data: { state: { header: { state_id: `st_${shotCount}` }, image: { sha256: `sha_${shotCount}` } } },
      });
    }
    if (req.method === 'POST' && req.url === '/keyboard/hotkey') {
      return sendJson(res, 200, makeTxOk(req.url));
    }
    return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
  }, async ({ hub, receiptStore }) => {
    // Schema assertions for maple_noca_act & maple_noca_browser_act
    const nocaActDesc = hub.getToolDescriptor('maple_noca_act');
    for (const key of ['requireForegroundApp', 'preTitleContains', 'preTitleNotContains', 'expectedRootId', 'verifyExpect']) {
      assert.ok(Object.hasOwn(nocaActDesc.inputSchema.properties, key), `maple_noca_act missing schema prop ${key}`);
    }
    assert.equal(Object.hasOwn(nocaActDesc.inputSchema.properties, 'blockRedactedTitle'), false,
      'blockRedactedTitle must NOT be exposed on maple_noca_act schema');

    const browserActDesc = hub.getToolDescriptor('maple_noca_browser_act');
    for (const key of ['expectUrlContains', 'expectUrlNotContains', 'expectTitleContains', 'tabChanged']) {
      assert.ok(Object.hasOwn(browserActDesc.inputSchema.properties, key), `maple_noca_browser_act missing schema prop ${key}`);
    }

    // Hub refuses to forward blockRedactedTitle: false from args
    desktopScenario = 'redacted';
    shotCount = 0;
    const redactedBypassAttempt = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'firefox', blockRedactedTitle: false, actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(redactedBypassAttempt.ok, false);
    assert.equal(redactedBypassAttempt.status, 'TARGET_MISMATCH');
    assert.equal(redactedBypassAttempt.error, 'redacted_title_blocked');
    const redactedRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === redactedBypassAttempt.receiptId);
    assert.equal(redactedRcp.outcome, 'BLOCKED');
    assert.equal(redactedRcp.sideEffectCommitted, 'NO');
    assert.equal(redactedRcp.retryPolicy, 'DO_NOT_RETRY');
    assert.equal(redactedRcp.postcondition.verified, false);

    // TARGET_MISMATCH on foreground app mismatch -> receipt outcome BLOCKED, sideEffect NO
    desktopScenario = 'app_mismatch';
    shotCount = 0;
    const mismatchRes = await hub.executeTool({
      name: 'maple_noca_act',
      args: { app: 'firefox', actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.status, 'TARGET_MISMATCH');
    assert.equal(mismatchRes.error, 'foreground_app_mismatch');
    const mismatchRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === mismatchRes.receiptId);
    assert.equal(mismatchRcp.outcome, 'BLOCKED');
    assert.equal(mismatchRcp.sideEffectCommitted, 'NO');
    assert.equal(mismatchRcp.postcondition.verified, false);

    // Omitting verifyAfter while passing verifyExpect forwards undefined so verifyExpect auto-enables
    desktopScenario = 'blink';
    shotCount = 0;
    const blinkRes = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'firefox',
        verifyExpect: { titleChanged: true },
        actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(blinkRes.ok, false);
    assert.equal(blinkRes.status, 'VERIFICATION_FAILED');
    assert.equal(blinkRes.error, 'post_action_target_mismatch');
    const blinkRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === blinkRes.receiptId);
    assert.equal(blinkRcp.outcome, 'OBSERVED_DIFFERENT');
    assert.equal(blinkRcp.sideEffectCommitted, 'YES');
    assert.equal(blinkRcp.postcondition.verified, false);

    desktopScenario = 'changed';
    shotCount = 0;
    const changedRes = await hub.executeTool({
      name: 'maple_noca_act',
      args: {
        app: 'firefox',
        verifyExpect: { titleChanged: true, titleContains: 'New Tab' },
        actions: [{ type: 'hotkey', keys: ['ctrl', 't'] }],
      },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(changedRes.ok, true);
    assert.equal(changedRes.status, 'VERIFIED');
    const changedRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === changedRes.receiptId);
    assert.equal(changedRcp.outcome, 'OBSERVED_EXPECTED');
    assert.equal(changedRcp.postcondition.verified, true);
  });

  // Browser hub integration & receipt mapping
  let browserMode = 'wrong_url'; // 'wrong_url' | 'tab_unchanged'
  await withMockNocaBrowser(({ req, res }) => {
    if (req.method === 'POST' && req.url === '/state/get_current_state') {
      if (browserMode === 'wrong_url') {
        return sendJson(res, 200, {
          result: { url: 'https://chatgpt.com/', title: 'ChatGPT', current_target_id: 't1', tab_count: 1 },
        });
      }
      return sendJson(res, 200, {
        result: { url: 'https://example.com/', title: 'Example', current_target_id: 't1', tab_count: 1 },
      });
    }
    if (req.method === 'POST' && req.url === '/navigation/create_new_tab') {
      return sendJson(res, 200, { result: { ok: true } });
    }
    return sendJson(res, 404, { detail: 'not_found' });
  }, async ({ hub, receiptStore }) => {
    browserMode = 'wrong_url';
    const brMismatch = await hub.executeTool({
      name: 'maple_noca_browser_act',
      args: { action: 'click', index: 0, expectUrlContains: 'example.com' },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(brMismatch.ok, false);
    assert.equal(brMismatch.status, 'TARGET_MISMATCH');
    assert.equal(brMismatch.error, 'browser_target_mismatch');
    const brMismatchRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === brMismatch.receiptId);
    assert.equal(brMismatchRcp.outcome, 'BLOCKED');
    assert.equal(brMismatchRcp.sideEffectCommitted, 'NO');
    assert.equal(brMismatchRcp.postcondition.verified, false);
    assert.equal(brMismatchRcp.evidence.url, 'https://chatgpt.com/');

    browserMode = 'tab_unchanged';
    const brVerFail = await hub.executeTool({
      name: 'maple_noca_browser_act',
      args: { action: 'new_tab', url: 'https://example.com/2', tabChanged: true },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true,
    });
    assert.equal(brVerFail.ok, false);
    assert.equal(brVerFail.status, 'VERIFICATION_FAILED');
    assert.equal(brVerFail.error, 'post_action_tab_not_changed');
    const brVerFailRcp = receiptStore.listReceipts({ limit: 5 }).find((r) => r.receiptId === brVerFail.receiptId);
    assert.equal(brVerFailRcp.outcome, 'OBSERVED_DIFFERENT');
    assert.equal(brVerFailRcp.sideEffectCommitted, 'YES');
    assert.equal(brVerFailRcp.postcondition.verified, false);
    assert.equal(brVerFailRcp.evidence.url, 'https://example.com/');
  });
});

test('Instructions 7b: server.cjs MCP initialize and maple-coding-agent.cjs Rule #7 include target-verified guardrails', async () => {
  // 1. server.cjs MCP initialize instructions
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'child', 'server.cjs')], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const initReply = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('child_init_timeout')); }, 4000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        child.kill();
        resolve(JSON.parse(buf.slice(0, nl)));
      }
    });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  });

  const instr = initReply?.result?.instructions || '';
  assert.equal(typeof instr, 'string');
  for (const required of [
    'maple_noca_act',
    'maple_noca_open_app',
    'maple_media_control',
    'maple_personal_upsert_task',
    'maple_noca_browser_',
    'expectUrlContains',
    'expectUrlNotContains',
    'expectTitleContains',
    'tabChanged',
    'requireForegroundApp',
    'preTitleNotContains',
    'verifyExpect',
    'TARGET_MISMATCH',
  ]) {
    assert.ok(instr.includes(required), `server.cjs instructions missing "${required}"`);
  }
  assert.equal(instr.includes('maple_freefall_act'), false);
  assert.match(instr, /ctrl\+t/i);
  assert.match(instr, /pixel/i);

  // 2. maple-coding-agent.cjs buildSystemInstruction() Rule #7 via local provider system prompt
  const dir = makeTempDir('maple-noca-guards-agent-');
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const hub = createUnifiedToolHub({ workspaceRoot: dir });
    let capturedSystemPrompt = '';
    const agent = createMapleCodingAgent({
      coordinationDir: dir,
      unifiedToolHub: hub,
      workspaceRoot: dir,
      providerRouter: {
        executeCompletion: async ({ messages }) => {
          const sys = messages.find((m) => m.role === 'system');
          capturedSystemPrompt = sys?.content || '';
          return {
            ok: true,
            providerKind: 'ollama',
            model: 'mock',
            assistantText: JSON.stringify({ action: 'final', answer: 'ok' }),
          };
        },
      },
    });
    const session = await agent.sendMessage({ text: 'Check instructions', engineMode: 'auto', scope: 'all' });
    assert.equal(session.status, 'completed');
    for (const required of [
      'maple_noca_browser_',
      'expectUrlContains',
      'expectUrlNotContains',
      'expectTitleContains',
      'tabChanged',
      'requireForegroundApp',
      'preTitleNotContains',
      'verifyExpect',
      'TARGET_MISMATCH',
    ]) {
      assert.ok(capturedSystemPrompt.includes(required), `coding-agent Rule #7 missing "${required}"`);
    }
    assert.match(capturedSystemPrompt, /ctrl\+t/i);
    assert.match(capturedSystemPrompt, /pixel/i);
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NOCA desktop resolveRoot never falls back to Program Manager when app or rootId is missing', async () => {
  await withMockNocaDesktop(
    ({ req, res }) => {
      if (req.method === 'GET' && req.url === '/accessibility/windows') {
        return sendJson(res, 200, {
          ok: true,
          data: {
            roots: [
              {
                root_id: 'root_pm_1',
                owner: 'explorer.exe',
                app_name: 'explorer',
                title: 'Program Manager',
                focused: true,
                active: true,
                capabilities: ['visual_observe', 'visual_action'],
              },
              {
                root_id: 'root_calc_exact',
                owner: 'calculator.exe',
                app_name: 'calculator',
                title: 'Calculator',
                focused: false,
                active: false,
                capabilities: ['visual_observe', 'visual_action', 'semantic_observe'],
              },
            ],
          },
        });
      }
      if (req.method === 'POST' && req.url === '/accessibility/snapshot') {
        return sendJson(res, 200, {
          ok: true,
          data: {
            state: {
              header: { state_id: 'st_snap_calc' },
              view: 'actionable',
              outline: [],
            },
          },
        });
      }
      if (req.method === 'GET' && req.url.startsWith('/screenshot/')) {
        const u = new URL(req.url, 'https://127.0.0.1');
        const rid = u.searchParams.get('root_id');
        return sendJson(res, 200, {
          ok: true,
          data: {
            state: {
              header: { state_id: `st_${rid}` },
              image: { sha256: 'abc', media_type: 'image/png' },
            },
          },
        });
      }
      return sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
    },
    async ({ nocaController, freefallController }) => {
      await assert.rejects(
        () => nocaController.screenshot({ app: 'notepad' }),
        /target_not_found:notepad/,
      );
      await assert.rejects(
        () => nocaController.snapshot({ app: 'notepad' }),
        /target_not_found:notepad/,
      );
      await assert.rejects(
        () => nocaController.screenshot({ rootId: 'root_missing_99' }),
        /target_root_not_found:root_missing_99/,
      );
      const exact = await nocaController.screenshot({ app: 'calculator' });
      assert.equal(exact.root.root_id, 'root_calc_exact');
      const snap = await nocaController.snapshot({ app: 'calculator' });
      assert.equal(snap.scope.root_id, 'root_calc_exact');

      // getStatus reports actionReady accurately against the active Rank 3 grant
      const stAuthorized = await nocaController.getStatus();
      assert.equal(stAuthorized.ready, true);
      assert.equal(stAuthorized.actionReady, true);
      assert.equal(stAuthorized.authorizationReason, 'ready_and_authorized');
      freefallController.revokeControl();
      const stUnauthorized = await nocaController.getStatus();
      assert.equal(stUnauthorized.ready, true);
      assert.equal(stUnauthorized.actionReady, false);
      assert.equal(stUnauthorized.authorizationReason, 'rank3_control_grant_required');
    },
  );
});
