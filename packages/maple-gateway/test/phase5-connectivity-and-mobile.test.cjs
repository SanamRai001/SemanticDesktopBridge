'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createPolicyStore } = require('../src/policy-store.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createMemoryStore } = require('../src/memory-store.cjs');
const { createTerminalAgent } = require('../src/modules/agents/terminal-agent.cjs');
const { createBrowserAgent } = require('../src/modules/agents/browser-agent.cjs');
const { createDesktopAgent } = require('../src/modules/agents/desktop-agent.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');
const { createPersonalWorkspaceStore } = require('../src/modules/workspace/personal-workspace.cjs');
const { createDeviceRegistry } = require('../src/modules/connectivity/device-registry.cjs');
const { createDevRankDispatcher } = require('../src/dev-rank-dispatcher.cjs');
const { createControlApiServer } = require('../src/control-api.cjs');

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers
    };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = data ? JSON.parse(data) : null; } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw: data });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('Phase 5 Device Registry: single-use codes, hashed tokens on disk, opt-in remote policy, and instant revocation', () => {
  const dir = mkTmpDir('maple-p5-reg-');
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const auditLogger = createAuditLogger({ coordinationDir: dir });
  const registry = createDeviceRegistry({ coordinationDir: dir, receiptStore, auditLogger });

  // 1. Remote access is strictly disabled by default
  const initialSettings = registry.getSettings();
  assert.equal(initialSettings.localWifiEnabled, true);
  assert.equal(initialSettings.remoteAccessEnabled, false);

  assert.throws(() => {
    registry.createPairingCode({ label: 'Remote Phone', transport: 'remote-tunnel' });
  }, /remote_access_disabled/);

  // 2. Local Wi-Fi pairing code works once and cannot be replayed
  const pairInfo = registry.createPairingCode({ label: 'Pixel 9', transport: 'local-wifi' });
  assert.ok(pairInfo.code.startsWith('MPD-'));
  const paired = registry.pairDevice({ code: pairInfo.code, deviceName: 'Pixel 9 Pro' });
  assert.ok(paired.deviceToken.startsWith('mdev_'));
  assert.equal(paired.device.label, 'Pixel 9 Pro');

  // Replay must fail
  assert.throws(() => {
    registry.pairDevice({ code: pairInfo.code, deviceName: 'Attacker' });
  }, /invalid_or_expired_pairing_code/);

  // Raw token must NEVER appear on disk (only SHA-256 hash stored)
  const rawDisk = fs.readFileSync(path.join(registry.baseDir, 'device-registry.json'), 'utf8');
  assert.equal(rawDisk.includes(paired.deviceToken), false);

  // Valid token authenticates
  const okAuth = registry.authenticateDeviceToken(paired.deviceToken, { requiredScope: 'workspace.read' });
  assert.equal(okAuth.ok, true);
  assert.equal(okAuth.device.deviceId, paired.device.deviceId);

  // Instant revocation blocks subsequent calls immediately
  const rev = registry.revokeDevice(paired.device.deviceId);
  assert.equal(rev.revoked, true);
  const afterRev = registry.authenticateDeviceToken(paired.deviceToken);
  assert.equal(afterRev.ok, false);
  assert.equal(afterRev.status, 401);
  assert.equal(afterRev.error, 'device_revoked');

  // 3. Opt-in remote access enables remote pairing; disabling later immediately blocks remote token
  registry.updateSettings({
    remoteAccessEnabled: true,
    remoteRelayUrl: 'https://maple-home.example.com'
  });
  const remoteCode = registry.createPairingCode({ label: 'Travel Phone', transport: 'remote-tunnel' });
  const remotePaired = registry.pairDevice({ code: remoteCode.code, deviceName: 'Travel Pixel' });
  assert.equal(registry.authenticateDeviceToken(remotePaired.deviceToken).ok, true);

  registry.updateSettings({ remoteAccessEnabled: false });
  const blockedRemote = registry.authenticateDeviceToken(remotePaired.deviceToken);
  assert.equal(blockedRemote.ok, false);
  assert.equal(blockedRemote.status, 403);
  assert.equal(blockedRemote.error, 'remote_access_disabled');
});

test('Phase 5 Control API & Mobile Companion HTTP round-trip + workspace-grants & dev preview Bearer resilience', async () => {
  const dir = mkTmpDir('maple-p5-api-');
  const workspaceDir = mkTmpDir('maple-p5-work-');
  const policyStore = createPolicyStore({ coordinationDir: dir });
  const grantStore = createGrantStore({ coordinationDir: dir });
  const tokenStore = createHubTokenStore({ coordinationDir: dir });
  const auditLogger = createAuditLogger({ coordinationDir: dir });
  const authzEngine = createAuthzEngine({ policyStore, grantStore, tokenStore, auditLogger });
  const receiptStore = createReceiptStore({ coordinationDir: dir });
  const memoryStore = createMemoryStore({ coordinationDir: dir });

  const terminalAgent = createTerminalAgent({ workspaceRoot: workspaceDir, authzEngine, receiptStore, auditLogger });
  const browserAgent = createBrowserAgent({ authzEngine, receiptStore, auditLogger });
  const desktopAgent = createDesktopAgent({ authzEngine, receiptStore, auditLogger });
  const agentOrchestrator = createAgentOrchestrator({
    terminalAgent,
    browserAgent,
    desktopAgent,
    authzEngine,
    receiptStore,
    auditLogger
  });

  const personalWorkspaceStore = createPersonalWorkspaceStore({
    coordinationDir: dir,
    memoryStore,
    receiptStore
  });
  const deviceRegistry = createDeviceRegistry({
    coordinationDir: dir,
    receiptStore,
    auditLogger
  });
  const workspaceGrantDispatcher = createDevRankDispatcher({
    invoke: () => ({ status: 'BLOCKED', reason: 'test_only' }),
    repoConfig: { repositories: {} },
    approve: async () => ({ approved: false }),
    approveTest: async () => ({ approved: false })
  });

  const server = createControlApiServer({
    policyStore,
    grantStore,
    tokenStore,
    authzEngine,
    auditLogger,
    receiptStore,
    memoryStore,
    agentOrchestrator,
    personalWorkspaceStore,
    deviceRegistry,
    workspaceGrantDispatcher,
    allowDevPreviewSession: true,
    host: '127.0.0.1',
    port: 0
  });

  const addr = await server.listen();
  try {
    // 1. Dev preview session returns ephemeral sessionToken usable via Bearer (for cross-site iframe preview)
    const prevLogin = await httpJson(addr.port, 'POST', '/api/v1/auth/preview-session', { body: {} });
    assert.equal(prevLogin.status, 200);
    assert.ok(typeof prevLogin.json.sessionToken === 'string' && prevLogin.json.sessionToken.length > 20);

    const ownerHeaders = {
      Authorization: `Bearer ${prevLogin.json.sessionToken}`,
      'X-Maple-Csrf': prevLogin.json.csrfToken,
      Origin: `http://127.0.0.1:${addr.port}`
    };

    // 2. Regression check: /api/v1/security/workspace-grants returns 200 (never 503)
    const grantsRes = await httpJson(addr.port, 'GET', '/api/v1/security/workspace-grants', { headers: ownerHeaders });
    assert.equal(grantsRes.status, 200);

    // 2b. LAN endpoint auto-discovery is exposed on GET /api/v1/devices
    const devicesRes = await httpJson(addr.port, 'GET', '/api/v1/devices', { headers: ownerHeaders });
    assert.equal(devicesRes.status, 200);
    assert.ok(Array.isArray(devicesRes.json.lanEndpoints));

    // 3. Owner creates a pairing code for Maple Android
    const codeRes = await httpJson(addr.port, 'POST', '/api/v1/devices/pair-code', {
      headers: ownerHeaders,
      body: { label: 'Maple Android', transport: 'local-wifi' }
    });
    assert.equal(codeRes.status, 201);
    const pairCode = codeRes.json.pairing.code;
    assert.ok(codeRes.json.pairing.qrPayload.includes('maple.device-pair/1'));

    // 4. Android pairs over /api/v1/mobile/pair
    const pairRes = await httpJson(addr.port, 'POST', '/api/v1/mobile/pair', {
      body: { code: pairCode, deviceName: 'Pixel Companion' }
    });
    assert.equal(pairRes.status, 200);
    const deviceToken = pairRes.json.deviceToken;
    const deviceId = pairRes.json.device.deviceId;
    const mobileHeaders = { Authorization: `Bearer ${deviceToken}` };

    // 5. Android reads device status & Today workspace, then syncs an offline task
    const devStatus = await httpJson(addr.port, 'GET', '/api/v1/mobile/device', { headers: mobileHeaders });
    assert.equal(devStatus.status, 200);
    assert.equal(devStatus.json.device.label, 'Pixel Companion');

    const todayBefore = await httpJson(addr.port, 'GET', '/api/v1/mobile/today', { headers: mobileHeaders });
    assert.equal(todayBefore.status, 200);

    const syncRes = await httpJson(addr.port, 'POST', '/api/v1/mobile/today/sync', {
      headers: mobileHeaders,
      body: {
        snapshot: {
          version: 1,
          updatedAt: new Date().toISOString(),
          tasks: [
            {
              id: 'mobile_t1',
              title: 'Verify Android companion sync',
              status: 'todo',
              priority: 'p1',
              dueDate: null,
              projectId: null,
              updatedAt: new Date().toISOString()
            }
          ]
        }
      }
    });
    assert.equal(syncRes.status, 200);
    assert.ok(syncRes.json.workspace.tasks.some(t => t.title === 'Verify Android companion sync'));

    // 6. Ask endpoint: safe read executes immediately; mutating action queues approval card (202) with frozen executionPlan
    const safeAsk = await httpJson(addr.port, 'POST', '/api/v1/mobile/ask', {
      headers: mobileHeaders,
      body: { prompt: 'Check terminal status', agentId: 'terminal', action: 'status' }
    });
    assert.equal(safeAsk.status, 200);
    assert.equal(safeAsk.json.status, 'COMPLETED');

    const mutAsk = await httpJson(addr.port, 'POST', '/api/v1/mobile/ask', {
      headers: mobileHeaders,
      body: { prompt: 'Run build script on host', agentId: 'terminal', action: 'run_command', args: { command: 'echo ok' } }
    });
    assert.equal(mutAsk.status, 202);
    assert.equal(mutAsk.json.status, 'WAITING_APPROVAL');
    const approvalId = mutAsk.json.approval.approvalId;

    // 7. Activity shows pending approval; approving it auto-executes the frozen plan ONCE and blocks replay
    const actBefore = await httpJson(addr.port, 'GET', '/api/v1/mobile/activity', { headers: mobileHeaders });
    assert.equal(actBefore.status, 200);
    assert.equal(actBefore.json.pendingApprovals.length, 1);

    const resolved = await httpJson(addr.port, 'POST', `/api/v1/mobile/approvals/${approvalId}/resolve`, {
      headers: mobileHeaders,
      body: { decision: 'approved', note: 'Approved from Android companion' }
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.json.approval.status, 'approved');
    assert.ok(resolved.json.executionResult && typeof resolved.json.executionResult.status === 'string');
    assert.ok(typeof resolved.json.approval.executionStatus === 'string' && resolved.json.approval.executionStatus.length > 0);

    // Replay resolve MUST fail so approved plans can never double-execute
    const replayResolve = await httpJson(addr.port, 'POST', `/api/v1/mobile/approvals/${approvalId}/resolve`, {
      headers: mobileHeaders,
      body: { decision: 'approved', note: 'Replay attempt' }
    });
    assert.equal(replayResolve.status, 400);
    assert.equal(replayResolve.json.error, 'approval_already_resolved');

    const actAfter = await httpJson(addr.port, 'GET', '/api/v1/mobile/activity', { headers: mobileHeaders });
    assert.equal(actAfter.status, 200);
    assert.equal(actAfter.json.pendingApprovals.length, 0);
    assert.ok(actAfter.json.receipts.length >= 1);

    // 8. Owner revokes device -> Android immediately gets 401 device_revoked
    const delRes = await httpJson(addr.port, 'DELETE', `/api/v1/devices/${deviceId}`, { headers: ownerHeaders });
    assert.equal(delRes.status, 200);

    const afterRevoke = await httpJson(addr.port, 'GET', '/api/v1/mobile/device', { headers: mobileHeaders });
    assert.equal(afterRevoke.status, 401);
    assert.equal(afterRevoke.json.error, 'device_revoked');
  } finally {
    await server.close();
  }
});
