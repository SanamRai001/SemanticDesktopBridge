'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { createHostFileRead } = require('../src/child/host-file-read.cjs');
const {
  createTaskReadGrants,
  directoryIdentity,
  directoryPlan,
  DIR_TTL_MS,
  DIR_USES,
  MAX_GRANTS
} = require('../src/child/task-read-grants.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { requestExactApproval, SOURCE: APPROVAL_SOURCE } = require('../src/ranked-exact-approval.cjs');

// Create temp fixtures under a non-denied base folder inside the workspace scratch/tmp
// Note: os.tmpdir() on Windows often includes 'Temp' or 'AppData', which DENIED_PART blocks by design!
function makeSafeBase() {
  const base = path.join(path.resolve(__dirname, '..'), 'test-fixture-' + Math.random().toString(16).slice(2, 10));
  fs.mkdirSync(base, { recursive: true });
  return base;
}

test('R1 directory read: positive flow, drift refusal, failed-read use preservation, and legacy 4-read compatibility', async () => {
  const base = makeSafeBase();
  const docDir = path.join(base, 'docs-review');
  const subDir = path.join(docDir, 'nested');
  fs.mkdirSync(subDir, { recursive: true });
  try {
    const f1 = path.join(docDir, 'alpha.md');
    const f2 = path.join(docDir, 'beta.txt');
    const fJson = path.join(docDir, 'config.json');
    const fYaml = path.join(docDir, 'settings.yaml');
    const fNested = path.join(subDir, 'inner.md');
    fs.writeFileSync(f1, 'line1\nline2\nline3\n');
    fs.writeFileSync(f2, 'hello world\nsecond line\n');
    fs.writeFileSync(fJson, '{"secret":true}\n');
    fs.writeFileSync(fYaml, 'key: value\n');
    fs.writeFileSync(fNested, 'nested content\n');

    let clock = 1000;
    let lastPrompt = '';
    const grants = createTaskReadGrants({
      now: () => clock,
      approve: async () => ({ status: 'APPROVED' }),
      approveDirectory: async (p) => { lastPrompt = p; return { status: 'APPROVED' }; }
    });
    const reader = createHostFileRead({ grants });

    // 1. Preview excludes .json/.yaml and nested subdirectories
    const prev1 = await grants.act({ action: 'preview_directory', directory: docDir });
    const prev2 = await grants.act({ action: 'preview_directory', directory: docDir });
    assert.equal(prev1.status, 'PREPARED');
    assert.equal(prev1.readCount, 2);
    assert.equal(prev1.planDigest, prev2.planDigest, 'planDigest must be deterministic');

    // 2. Start directory grant -> verify prompt discloses NOT_ATTESTED and exact files
    const started = await grants.act({ action: 'start_directory', directory: docDir });
    assert.equal(started.status, 'GRANTED');
    assert.equal(started.requesterIdentity, 'NOT_ATTESTED');
    assert.equal(started.commandsAllowed, false);
    assert.equal(started.remainingUses, DIR_USES);
    assert.match(lastPrompt, /NOT_ATTESTED/);
    assert.match(lastPrompt, /alpha\.md/);
    assert.match(lastPrompt, /beta\.txt/);
    assert.doesNotMatch(lastPrompt, /config\.json/);
    assert.doesNotMatch(lastPrompt, /settings\.yaml/);

    // 3. Read multiple files/ranges with grantId without re-prompting
    const r1 = await reader.handle({ file: f1, startLine: 1, maxLines: 2, grantId: started.grantId });
    assert.equal(r1.status, 'READONLY_OK');
    assert.equal(r1.sourceText, 'line1\nline2');
    const r2 = await reader.handle({ file: f2, startLine: 2, maxLines: 1, grantId: started.grantId });
    assert.equal(r2.status, 'READONLY_OK');
    assert.equal(r2.sourceText, 'second line');

    // 4. Failed reads (out-of-bounds line, excluded .json, nested file) do NOT consume uses
    const beforeFail = await grants.act({ action: 'status', grantId: started.grantId });
    assert.equal(beforeFail.remainingUses, DIR_USES - 2);
    const oob = await reader.handle({ file: f1, startLine: 99, maxLines: 5, grantId: started.grantId });
    assert.equal(oob.status, 'BLOCKED');
    assert.equal(oob.reason, 'line_out_of_bounds');
    const jsonRead = await reader.handle({ file: fJson, startLine: 1, maxLines: 5, grantId: started.grantId });
    assert.equal(jsonRead.status, 'BLOCKED');
    const nestedRead = await reader.handle({ file: fNested, startLine: 1, maxLines: 5, grantId: started.grantId });
    assert.equal(nestedRead.status, 'BLOCKED');
    const afterFail = await grants.act({ action: 'status', grantId: started.grantId });
    assert.equal(afterFail.remainingUses, DIR_USES - 2, 'failed reads must not consume uses');

    // 5. Modifying an approved file or adding a new file invalidates access
    const fNew = path.join(docDir, 'gamma.md');
    fs.writeFileSync(fNew, 'brand new\n');
    const newRead = await reader.handle({ file: fNew, startLine: 1, maxLines: 5, grantId: started.grantId });
    assert.equal(newRead.status, 'BLOCKED');
    fs.writeFileSync(f1, 'modified!\n');
    const modRead = await reader.handle({ file: f1, startLine: 1, maxLines: 5, grantId: started.grantId });
    assert.equal(modRead.status, 'BLOCKED');
    assert.equal(modRead.reason, 'task_grant_invalid_or_stale');

    // 6. Expiry after 30 minutes
    clock += DIR_TTL_MS + 1;
    const expired = await grants.act({ action: 'status', grantId: started.grantId });
    assert.equal(expired.status, 'BLOCKED');
    assert.equal(expired.reason, 'unknown_or_expired_grant');

    // 7. Legacy 4-read exact plan regression
    const legStart = await grants.act({
      action: 'start',
      reads: [{ file: f2, startLine: 1, maxLines: 2 }]
    });
    assert.equal(legStart.status, 'GRANTED');
    const legRead = await reader.handle({ file: f2, startLine: 1, maxLines: 2, grantId: legStart.grantId });
    assert.equal(legRead.status, 'READONLY_OK');
    const legRev = await grants.act({ action: 'revoke', grantId: legStart.grantId });
    assert.equal(legRev.status, 'REVOKED');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Option B Antigravity brain UUID exception allows exact UUID folder and rejects all escapes', async () => {
  const base = makeSafeBase();
  const fakeHome = path.join(base, 'fakeuser');
  const uuid = '2119c90f-cfef-4daa-850c-05f11a10afd0';
  const brainRoot = path.join(fakeHome, '.gemini', 'antigravity', 'brain');
  const uuidDir = path.join(brainRoot, uuid);
  const sysGenDir = path.join(uuidDir, '.system_generated');
  const scratchDir = path.join(uuidDir, 'scratch');
  const badNameDir = path.join(brainRoot, 'not-a-uuid');
  const dotSshDir = path.join(fakeHome, '.ssh');
  for (const d of [uuidDir, sysGenDir, scratchDir, badNameDir, dotSshDir]) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'note.md'), 'artifact text\n');
  }

  try {
    // Exact UUID directory is ALLOWED
    assert.ok(directoryIdentity(uuidDir, { userProfile: fakeHome }));
    const plan = directoryPlan(uuidDir, { userProfile: fakeHome });
    assert.ok(plan);
    assert.equal(plan.files.length, 1);

    // All non-exact paths are DENIED
    assert.equal(directoryIdentity(path.join(fakeHome, '.gemini'), { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(path.join(fakeHome, '.gemini', 'antigravity'), { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(brainRoot, { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(sysGenDir, { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(scratchDir, { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(badNameDir, { userProfile: fakeHome }), null);
    assert.equal(directoryIdentity(dotSshDir, { userProfile: fakeHome }), null);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Fail-closed on hardlinks, JSON-only dirs, drift during approval, revocation during approval, and MAX_GRANTS capacity', async () => {
  const base = makeSafeBase();
  const hardDir = path.join(base, 'hardlinks');
  const jsonOnlyDir = path.join(base, 'jsononly');
  const capDir = path.join(base, 'cap');
  for (const d of [hardDir, jsonOnlyDir, capDir]) fs.mkdirSync(d, { recursive: true });

  try {
    // Hardlink fail-closed
    const orig = path.join(base, 'outside.md');
    fs.writeFileSync(orig, 'outside\n');
    fs.linkSync(orig, path.join(hardDir, 'linked.md'));
    assert.equal(directoryPlan(hardDir), null, 'directory containing hardlink must fail closed');

    // JSON/YAML-only directory fails closed (0 eligible files)
    fs.writeFileSync(path.join(jsonOnlyDir, 'a.json'), '{}');
    fs.writeFileSync(path.join(jsonOnlyDir, 'b.yaml'), 'a: 1');
    assert.equal(directoryPlan(jsonOnlyDir), null, 'JSON/YAML-only directory must fail closed');

    // Drift during approval & revocation during approval
    const capFile = path.join(capDir, 'doc.md');
    fs.writeFileSync(capFile, 'v1\n');
    const grantsDrift = createTaskReadGrants({
      approveDirectory: async () => {
        fs.writeFileSync(capFile, 'v2-changed-mid-approval\n');
        return { status: 'APPROVED' };
      }
    });
    const drifted = await grantsDrift.act({ action: 'start_directory', directory: capDir });
    assert.equal(drifted.status, 'BLOCKED');
    assert.equal(drifted.reason, 'read_plan_changed_after_approval');

    let triggerRevoke;
    const grantsRev = createTaskReadGrants({
      approveDirectory: async () => {
        triggerRevoke();
        return { status: 'APPROVED' };
      }
    });
    triggerRevoke = () => grantsRev.revokeAll();
    const revDuring = await grantsRev.act({ action: 'start_directory', directory: capDir });
    assert.equal(revDuring.status, 'BLOCKED');
    assert.equal(revDuring.reason, 'grant_revoked_during_approval');

    // MAX_GRANTS=16 capacity + expired pruning
    let clock = 0;
    const grantsCap = createTaskReadGrants({
      now: () => clock,
      approveDirectory: async () => ({ status: 'APPROVED' })
    });
    for (let i = 0; i < MAX_GRANTS; i++) {
      const g = await grantsCap.act({ action: 'start_directory', directory: capDir });
      assert.equal(g.status, 'GRANTED');
    }
    const over = await grantsCap.act({ action: 'start_directory', directory: capDir });
    assert.equal(over.status, 'BLOCKED');
    assert.equal(over.reason, 'read_grant_capacity');

    // After TTL expires, expired grants are pruned before capacity check
    clock += DIR_TTL_MS + 1;
    const afterPrune = await grantsCap.act({ action: 'start_directory', directory: capDir });
    assert.equal(afterPrune.status, 'GRANTED');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Gateway schema exposes preview_directory/start_directory and audit log redacts grantId and raw paths', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-r1-gw-'));
  try {
    const fakeGrantId = 'a'.repeat(64);
    const fakePath = 'C:\\Users\\Owner\\Documents\\PrivateNotes\\plan.md';
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'maple_host_read_file', arguments: { file: fakePath, startLine: 1, maxLines: 5, grantId: fakeGrantId } } }
    ];
    const res = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'src', 'server.cjs')], {
      cwd: appData,
      env: { ...process.env, LOCALAPPDATA: appData, MAPLE_LONG_TASKS: '1', MAPLE_DURABLE_JOBS: '1', MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      shell: false
    });
    assert.equal(res.status, 0, res.stderr);
    const byId = new Map(res.stdout.trim().split(/\r?\n/).map(l => JSON.parse(l)).map(m => [m.id, m]));
    const tools = byId.get(1).result.tools;
    assert.equal(tools.length, 50);
    const readGrantTool = tools.find(t => t.name === 'maple_task_read_grant');
    assert.ok(readGrantTool.inputSchema.properties.action.enum.includes('preview_directory'));
    assert.ok(readGrantTool.inputSchema.properties.action.enum.includes('start_directory'));
    assert.equal(readGrantTool.inputSchema.properties.directory.type, 'string');

    // Verify audit log redacted grantId and minimized the raw file path
    const auditRaw = fs.readFileSync(path.join(appData, 'Maple', 'audit', 'events.jsonl'), 'utf8');
    assert.ok(!auditRaw.includes(fakeGrantId), 'grantId must never appear in audit log');
    assert.ok(!auditRaw.includes('PrivateNotes'), 'raw external folder name must not appear in audit log');
    const event = JSON.parse(auditRaw.trim());
    assert.equal(event.args.grantId, '<redacted>');
    assert.equal(event.args.file.scopeKind, 'external_path');
    assert.equal(event.args.file.ext, '.md');
    assert.match(event.args.file.pathHash, /^[a-f0-9]{16}$/);
  } finally {
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('ranked-exact-approval configures TopMost, preserves deny defaults, and propagates owner_approval_timed_out without issuing a grant', async () => {
  // 1. Source contract: TopMost immediately after ShowInTaskbar; Deny remains AcceptButton and CancelButton
  assert.match(APPROVAL_SOURCE, /\$form\.ShowInTaskbar = \$true\r?\n\$form\.TopMost = \$true/);
  assert.match(APPROVAL_SOURCE, /\$form\.AcceptButton = \$deny/);
  assert.match(APPROVAL_SOURCE, /\$form\.CancelButton = \$deny/);

  // 2. Simulated timeout (err.killed === true) returns BLOCKED: owner_approval_timed_out
  const timeoutRunner = (_exe, _args, _opts, cb) => {
    const fakeChild = { stdin: { on() {}, end() {} } };
    setImmediate(() => cb(Object.assign(new Error('Command timed out'), { killed: true, signal: 'SIGTERM' }), ''));
    return fakeChild;
  };
  const timeoutRes = await requestExactApproval('Approve test directory?', 'read_directory', { runner: timeoutRunner });
  assert.deepEqual(timeoutRes, { status: 'BLOCKED', reason: 'owner_approval_timed_out' });

  // 3. Simulated non-timeout launch failure remains BLOCKED: owner_approval_unavailable_or_expired
  const launchFailRunner = (_exe, _args, _opts, cb) => {
    const fakeChild = { stdin: { on() {}, end() {} } };
    setImmediate(() => cb(Object.assign(new Error('spawn ENOENT'), { killed: false }), ''));
    return fakeChild;
  };
  const failRes = await requestExactApproval('Approve test directory?', 'read_directory', { runner: launchFailRunner });
  assert.deepEqual(failRes, { status: 'BLOCKED', reason: 'owner_approval_unavailable_or_expired' });

  // 4. Simulated owner denial remains DENIED: owner_declined
  const denyRunner = (_exe, _args, _opts, cb) => {
    const fakeChild = { stdin: { on() {}, end() {} } };
    setImmediate(() => cb(null, 'MAPLE_EXACT_DENY'));
    return fakeChild;
  };
  const denyRes = await requestExactApproval('Approve test directory?', 'read_directory', { runner: denyRunner });
  assert.deepEqual(denyRes, { status: 'DENIED', reason: 'owner_declined' });

  // 5. task-read-grants propagates owner_approval_timed_out and issues NO grant
  const base = makeSafeBase();
  const dir = path.join(base, 'timeout-check');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sample.md'), 'hello\n');
  try {
    const grantsTimeout = createTaskReadGrants({
      approveDirectory: (prompt) => requestExactApproval(prompt, 'read_directory', { runner: timeoutRunner })
    });
    const tOut = await grantsTimeout.act({ action: 'start_directory', directory: dir });
    assert.equal(tOut.status, 'BLOCKED');
    assert.equal(tOut.reason, 'owner_approval_timed_out');
    assert.equal(tOut.granted, false);
    assert.equal(grantsTimeout.status().activeGrants, 0);

    // Launch failure still collapses to local_approval_unavailable, no grant issued
    const grantsFail = createTaskReadGrants({
      approveDirectory: (prompt) => requestExactApproval(prompt, 'read_directory', { runner: launchFailRunner })
    });
    const fOut = await grantsFail.act({ action: 'start_directory', directory: dir });
    assert.equal(fOut.status, 'BLOCKED');
    assert.equal(fOut.reason, 'local_approval_unavailable');
    assert.equal(fOut.granted, false);
    assert.equal(grantsFail.status().activeGrants, 0);

    // Owner denial stays DENIED: owner_declined, no grant issued
    const grantsDeny = createTaskReadGrants({
      approveDirectory: (prompt) => requestExactApproval(prompt, 'read_directory', { runner: denyRunner })
    });
    const dOut = await grantsDeny.act({ action: 'start_directory', directory: dir });
    assert.equal(dOut.status, 'DENIED');
    assert.equal(dOut.reason, 'owner_declined');
    assert.equal(dOut.granted, false);
    assert.equal(grantsDeny.status().activeGrants, 0);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
