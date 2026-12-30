'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFreefallController } = require('../src/adapters/freefall-bridge.cjs');
const { sendWindowsMediaKey, MEDIA_ACTIONS } = require('../src/adapters/windows-media-keys.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');

test('checkHttpUnifiedApproval gates maple_freefall_act and maple_media_control strictly and keeps other write tools blocked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-ff-gate-'));
  try {
    const receiptStore = createReceiptStore({ coordinationDir: dir });
    const freefallController = createFreefallController();
    const sent = [];
    // Stub sendCommands on a wrapper to test hub gating + receipt scrubbing without launching an exe.
    const wrappedController = Object.freeze({
      ...freefallController,
      getStatus: () => ({ ...freefallController.getStatus(), connected: true, session: { mode: 'background', target_app: 'notepad' } }),
      sendCommands: async (cmds, opts) => {
        sent.push({ cmds, opts });
        return cmds.map((c, i) => ({ cmd_id: `c${i}`, ok: true }));
      }
    });

    const hub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController: wrappedController,
      receiptStore
    });

    // 1. No grant -> BLOCKED
    assert.deepEqual(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: { app: 'notepad' } }),
      { allowed: false, reason: 'freefall_rank3_grant_required' }
    );
    assert.deepEqual(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_media_control', clientId: 'chatgpt-tunnel', args: { action: 'play_pause' } }),
      { allowed: false, reason: 'freefall_rank3_grant_required' }
    );

    // 2. Grant chatgpt-tunnel for notepad only
    freefallController.grantControl({
      clientId: 'chatgpt-tunnel',
      apps: ['notepad'],
      ttlMs: 5 * 60 * 1000,
      allowMediaControl: true
    });

    // Wrong client -> BLOCKED
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'other-client', args: { app: 'notepad' } }).reason,
      'freefall_grant_client_mismatch'
    );
    // Non-granted app -> BLOCKED
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: { app: 'capcut' } }).reason,
      'freefall_grant_app_not_allowed'
    );
    // Denylisted apps -> BLOCKED
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: { app: 'powershell' } }).reason,
      'blocked_interactive_app'
    );
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: { app: '1Password' } }).reason,
      'blocked_interactive_app'
    );

    // Other Unified Hub write tool stays BLOCKED even while Freefall grant is active
    assert.deepEqual(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_workflows_run', clientId: 'chatgpt-tunnel', args: { workflowId: 'wf_1' } }),
      { allowed: false, reason: 'http_unified_write_requires_canonical_grant_tool' }
    );

    // Matching client + app -> ALLOWED
    const actAllowed = hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: { app: 'notepad' } });
    assert.equal(actAllowed.allowed, true);
    const mediaAllowed = hub.checkHttpUnifiedApproval({ toolName: 'maple_media_control', clientId: 'chatgpt-tunnel', args: { action: 'play_pause' } });
    assert.equal(mediaAllowed.allowed, true);

    // Execute maple_freefall_act with secret-like text and verify receipt never leaks typed text
    const res = await hub.executeTool({
      name: 'maple_freefall_act',
      args: { app: 'notepad', commands: [{ line: 'type super-secret-passphrase-123' }] },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true
    });
    assert.equal(res.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].opts.ownerApproved, true);
    const rec = receiptStore.listReceipts({ limit: 5 }).find(r => r.receiptId === res.receiptId);
    assert.ok(rec);
    assert.equal(rec.summary.includes('super-secret-passphrase-123'), false);
    assert.ok(rec.summary.includes('maple_freefall_act app=notepad (1/1)'));

    // Unapproved maple_media_control -> BLOCKED
    const unapprovedMedia = await hub.executeTool({
      name: 'maple_media_control',
      args: { action: 'play_pause' },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: false
    });
    assert.equal(unapprovedMedia.ok, false);
    assert.equal(unapprovedMedia.status, 'BLOCKED');

    // Invalid action throws/fails closed
    assert.equal(Object.hasOwn(MEDIA_ACTIONS, 'play_pause'), true);
    assert.throws(() => sendWindowsMediaKey({ action: 'exec; calc.exe' }), /invalid_media_action/);

    // Wildcard '*' grant + maple_freefall_open_app checks
    freefallController.revokeControl();
    assert.equal(
      hub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_open_app', clientId: 'chatgpt-tunnel', args: { app: 'firefox' } }).reason,
      'freefall_rank3_grant_required'
    );
    const wildcardHub = createUnifiedToolHub({
      workspaceRoot: dir,
      freefallController: Object.freeze({
        ...freefallController,
        getStatus: () => ({ ...freefallController.getStatus(), connected: false, session: null })
      }),
      receiptStore
    });
    freefallController.grantControl({ clientId: 'chatgpt-tunnel', apps: ['*'], ttlMs: 5 * 60 * 1000 });
    // resolveFreefallActApp must NOT return '*' as a target app
    assert.equal(
      wildcardHub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_act', clientId: 'chatgpt-tunnel', args: {} }).reason,
      'freefall_target_app_required'
    );
    assert.equal(
      wildcardHub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_open_app', clientId: 'chatgpt-tunnel', args: { app: 'firefox' } }).allowed,
      true
    );
    assert.equal(
      wildcardHub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_open_app', clientId: 'chatgpt-tunnel', args: { app: 'powershell' } }).reason,
      'blocked_interactive_app'
    );
    assert.equal(
      wildcardHub.checkHttpUnifiedApproval({ toolName: 'maple_freefall_open_app', clientId: 'chatgpt-tunnel', args: { app: '1Password' } }).reason,
      'blocked_interactive_app'
    );

    // Self-describing tool metadata includes inline usage example & top-level app rule
    const actDesc = hub.getToolDescriptor('maple_freefall_act');
    assert.ok(actDesc.description.includes('top-level "app"'));
    assert.ok(actDesc.description.includes('click 1480 28'));
    assert.ok(actDesc.description.includes('NO ctrl+/alt+ modifier shortcuts'));

    // Native child initialize reply includes concise Maple instructions
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'child', 'server.cjs')], {
      stdio: ['pipe', 'pipe', 'ignore']
    });
    const initReply = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('child_init_timeout')); }, 4000);
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          clearTimeout(timer);
          child.kill();
          resolve(JSON.parse(buf.slice(0, nl)));
        }
      });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
    });
    assert.equal(typeof initReply?.result?.instructions, 'string');
    assert.ok(initReply.result.instructions.includes('maple_noca_act'));
    assert.ok(initReply.result.instructions.includes('maple_noca_open_app'));
    assert.ok(!initReply.result.instructions.includes('maple_freefall_act'));
    assert.ok(initReply.result.instructions.includes('maple_media_control'));
    assert.ok(initReply.result.instructions.includes('maple_personal_upsert_task'));

    // Personal workspace write tools are allowed over HTTP strictly when personalWorkspaceStore is present
    const { createPersonalWorkspaceStore } = require('../src/modules/workspace/personal-workspace.cjs');
    const wsStore = createPersonalWorkspaceStore({ coordinationDir: dir });
    const personalHub = createUnifiedToolHub({
      workspaceRoot: dir,
      personalWorkspaceStore: wsStore,
      receiptStore
    });
    assert.equal(
      personalHub.checkHttpUnifiedApproval({ toolName: 'maple_personal_set_today', clientId: 'chatgpt-tunnel', args: {} }).allowed,
      true
    );
    assert.equal(
      personalHub.checkHttpUnifiedApproval({ toolName: 'maple_personal_upsert_task', clientId: 'chatgpt-tunnel', args: {} }).allowed,
      true
    );
    assert.deepEqual(
      personalHub.checkHttpUnifiedApproval({ toolName: 'maple_workflows_run', clientId: 'chatgpt-tunnel', args: {} }),
      { allowed: false, reason: 'http_unified_write_requires_canonical_grant_tool' }
    );
    const addedTask = await personalHub.executeTool({
      name: 'maple_personal_upsert_task',
      args: { title: 'Test from ChatGPT', priority: 'p1' },
      requester: 'mcp-http:chatgpt-tunnel',
      ownerApproved: true
    });
    assert.equal(addedTask.ok, true);
    assert.ok(wsStore.getSnapshot().tasks.some(t => t.title === 'Test from ChatGPT'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
