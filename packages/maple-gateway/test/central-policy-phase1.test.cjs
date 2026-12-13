'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const { LOCK_RANK, withFileLock } = require('../src/file-lock.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { evaluatePolicy } = require('../src/policy-evaluator.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createAuditLogger } = require('../src/audit-log.cjs');
const { createAuthzEngine } = require('../src/authz-engine.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const { createDeferredJobQueue } = require('../src/deferred-job-queue.cjs');
const durableCommon = require('../src/durable-job-common.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function makeSafeDir(prefix) {
  const base = path.resolve(__dirname, '..');
  return fs.mkdtempSync(path.join(base, `.tmp-${prefix}-`));
}

function initGitRepo(repoDir, branch = 'main') {
  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'src', 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo\n');
  execFileSync('git', ['-C', repoDir, 'init', '-b', branch], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'add', '-A'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
  return fs.realpathSync.native(repoDir);
}

function httpPost(port, token, msg, sid = null) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(msg);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(sid ? { 'Mcp-Session-Id': sid } : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('Phase 1 Policy Evaluator: default-deny, explicit deny > allow, folder inheritance, expiry/revocation, protected locations, traversal, and NTFS junction defense', () => {
  const dir = makeSafeDir('p1-eval');
  const coordDir = path.join(dir, 'coord');
  const appDir = path.join(dir, 'MyApp');
  const childDir = path.join(appDir, 'sub');
  const otherDir = path.join(dir, 'OtherApp');
  const junctionDir = path.join(dir, 'JunctionToApp');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(childDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let clock = 1_700_000_000_000;

  try {
    const policyStore = createPolicyStore({
      storePath: path.join(coordDir, 'policy-store.json'),
      coordinationDir: coordDir,
      driveProbe: mockDrives,
      now: () => clock
    });

    // 1. Enable strict default-deny -> unconfigured folder denied
    policyStore.setStrictFolderDefaultDeny(true);
    const unconf = evaluatePolicy({
      snapshot: policyStore.getSnapshot(),
      tool: 'maple_dev_read_file',
      targetPath: path.join(otherDir, 'a.txt'),
      driveProbe: mockDrives,
      now: () => clock
    });
    assert.equal(unconf.decision, 'DENY');
    assert.equal(unconf.reason, 'default_deny_no_folder_rule');

    // 2. Add folder rule: read=allow, write=allow, delete=ask, execute=deny (create/list omitted -> deny!)
    const added = policyStore.addFolderRule({
      folderPath: appDir,
      capabilities: { read: 'allow', write: 'allow', delete: 'ask', execute: 'deny' },
      inherit: true
    });
    assert.equal(added.ok, true);

    const rRead = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(childDir, 'x.js'), driveProbe: mockDrives, now: () => clock });
    assert.equal(rRead.decision, 'ALLOW');

    // Read NEVER implies create, delete, or execute
    const rCreate = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_create_file', targetPath: path.join(childDir, 'new.js'), driveProbe: mockDrives, now: () => clock });
    assert.equal(rCreate.decision, 'DENY');
    assert.equal(rCreate.reason, 'folder_capability_denied:create');

    const rDelete = evaluatePolicy({ snapshot: policyStore.getSnapshot(), targetPath: path.join(childDir, 'x.js'), capability: 'delete', driveProbe: mockDrives, now: () => clock });
    assert.equal(rDelete.decision, 'ASK');

    const rExec = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_check', targetPath: childDir, driveProbe: mockDrives, now: () => clock });
    assert.equal(rExec.decision, 'DENY');
    assert.equal(rExec.reason, 'folder_capability_denied:execute');

    // 3. Explicit deny (blocked path / tool / command / domain / app) overrides folder allow!
    const blkPath = policyStore.addBlockedResource({ kind: 'path', pattern: childDir, reason: 'secret subfolder' });
    const rBlockedSub = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(childDir, 'x.js'), driveProbe: mockDrives, now: () => clock });
    assert.equal(rBlockedSub.decision, 'DENY');
    assert.equal(rBlockedSub.reason, 'blocked_path');
    policyStore.removeBlockedResource(blkPath.block.id);

    policyStore.addBlockedResource({ kind: 'command', pattern: 'powershell.exe' });
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_host_command', args: { command: 'C:\\Windows\\System32\\powershell.exe' }, driveProbe: mockDrives, now: () => clock }).reason,
      'blocked_command'
    );

    policyStore.addBlockedResource({ kind: 'domain', pattern: '*.evil.example' });
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_browser', args: { url: 'https://sub.evil.example/login' }, driveProbe: mockDrives, now: () => clock }).reason,
      'blocked_domain'
    );

    policyStore.addBlockedResource({ kind: 'app', pattern: 'Registry Editor' });
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_desktop', args: { appName: 'Registry Editor' }, driveProbe: mockDrives, now: () => clock }).reason,
      'blocked_app'
    );

    // 4. Protected OS locations & traversal (..) & UNC always denied
    assert.throws(() => policyStore.addFolderRule({ folderPath: 'C:\\Windows\\System32', capabilities: { read: 'allow' } }));
    const rUnc = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: '\\\\server\\share\\file.txt', driveProbe: mockDrives, now: () => clock });
    assert.equal(rUnc.decision, 'DENY');
    assert.equal(rUnc.reason, 'unc_path_blocked');

    // Path traversal escaping MyApp into OtherApp -> denied by strict default-deny
    const rTrav = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(appDir, '..', 'OtherApp', 'secret.txt'), driveProbe: mockDrives, now: () => clock });
    assert.equal(rTrav.decision, 'DENY');
    assert.equal(rTrav.reason, 'default_deny_no_folder_rule');

    // 5. Real Windows NTFS junction pointing to allowed folder is rejected
    if (process.platform === 'win32') {
      execFileSync('cmd.exe', ['/c', 'mklink', '/J', junctionDir, appDir], { stdio: 'ignore', windowsHide: true });
      const rJunc = evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(junctionDir, 'x.js'), driveProbe: mockDrives, now: () => clock });
      assert.equal(rJunc.decision, 'DENY');
      assert.match(rJunc.reason, /symlink/);
    }

    // 6. Expiry & revocation of folder rule
    const tempRule = policyStore.addFolderRule({
      folderPath: otherDir,
      capabilities: { read: 'allow' },
      inherit: false,
      expiresAt: clock + 5000
    });
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: otherDir, driveProbe: mockDrives, now: () => clock }).decision,
      'ALLOW'
    );
    // inherit: false -> child file inside otherDir does NOT inherit!
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(otherDir, 'nested.txt'), driveProbe: mockDrives, now: () => clock }).decision,
      'DENY'
    );
    clock += 6000; // expired!
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: otherDir, driveProbe: mockDrives, now: () => clock }).decision,
      'DENY'
    );

    // Revoke MyApp rule -> immediately denied
    policyStore.revokeFolderRule(added.rule.id);
    assert.equal(
      evaluatePolicy({ snapshot: policyStore.getSnapshot(), tool: 'maple_dev_read_file', targetPath: path.join(appDir, 'a.js'), driveProbe: mockDrives, now: () => clock }).decision,
      'DENY'
    );

    // 7. Lock ordering: POLICY_STORE (4) > ADMISSION (1); attempting ADMISSION while holding POLICY_STORE throws lock_order_violation
    assert.equal(LOCK_RANK.POLICY_STORE > LOCK_RANK.ADMISSION, true);
    assert.throws(() => {
      withFileLock({ lockPath: path.join(coordDir, 'policy-store.json.lock'), rank: LOCK_RANK.POLICY_STORE }, () => {
        withFileLock({ lockPath: path.join(coordDir, 'authz-admission.lock'), rank: LOCK_RANK.ADMISSION }, () => {});
      });
    }, /lock_order_violation/);
  } finally {
    try { fs.rmdirSync(junctionDir); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Phase 1 Cross-Transport Enforcement: centralized policy applies consistently across HTTP, stdio, child-process, execution-time revalidation, and deferred jobs', async () => {
  const dir = makeSafeDir('p1-xport');
  const coordDir = path.join(dir, 'coord');
  const auditDir = path.join(dir, 'audit');
  const jobsDir = path.join(dir, 'jobs');
  const repoDir = path.join(dir, 'DemoRepo');
  fs.mkdirSync(coordDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });
  fs.mkdirSync(jobsDir, { recursive: true });

  const prevAudit = process.env.MAPLE_AUDIT_DIR;
  process.env.MAPLE_AUDIT_DIR = auditDir;

  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];

  let runtime;
  let hub;
  try {
    const canonicalRepo = initGitRepo(repoDir, 'main');
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    const gemini = tokenStore.provisionClient({ clientId: 'gemini-web', name: 'Gemini Web' });

    runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      grantStore,
      policyStore,
      httpDevWritesEnabled: false,
      driveProbe: mockDrives
    });
    hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0 });
    const addr = await hub.listen();

    const initHttp = await httpPost(addr.port, gemini.token, {
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' }
    });
    assert.equal(initHttp.statusCode, 200);
    const sid = initHttp.headers['mcp-session-id'];

    // Baseline: HTTP read succeeds before policy block
    const httpReadOk = JSON.parse(JSON.parse((await httpPost(addr.port, gemini.token, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'maple_dev_read_file', arguments: { repo: canonicalRepo, path: 'src/app.cjs' } }
    }, sid)).body).result.content[0].text);
    assert.equal(httpReadOk.status, 'OK');

    // 1. Block repo path in centralized policyStore -> BOTH HTTP and stdio are immediately blocked!
    const pathBlock = policyStore.addBlockedResource({ kind: 'path', pattern: canonicalRepo, reason: 'quarantined' });

    const httpReadBlocked = JSON.parse(JSON.parse((await httpPost(addr.port, gemini.token, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'maple_dev_read_file', arguments: { repo: canonicalRepo, path: 'src/app.cjs' } }
    }, sid)).body).result.content[0].text);
    assert.equal(httpReadBlocked.status, 'DENIED');
    assert.equal(httpReadBlocked.reason, 'blocked_path');

    // Stdio (ChatGPT / local-stdio) calling maple_dev_read_file AND child-process maple_host_read_file -> BOTH blocked!
    const stdioReadBlocked = await runtime.handleMessage({
      jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'maple_dev_read_file', arguments: { repo: canonicalRepo, path: 'src/app.cjs' } }
    }, { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true });
    assert.equal(stdioReadBlocked.result.isError, true);
    assert.equal(JSON.parse(stdioReadBlocked.result.content[0].text).reason, 'blocked_path');

    const childReadBlocked = await runtime.handleMessage({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'maple_host_read_file', arguments: { path: path.join(canonicalRepo, 'README.md') } }
    }, { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true });
    assert.equal(childReadBlocked.result.isError, true);
    assert.equal(JSON.parse(childReadBlocked.result.content[0].text).reason, 'blocked_path');

    policyStore.removeBlockedResource(pathBlock.block.id);

    // 2. Disable feature 'browser' -> blocked on stdio immediately
    policyStore.setFeatureState('browser', 'disabled');
    const stdioBrowserBlocked = await runtime.handleMessage({
      jsonrpc: '2.0', id: 12, method: 'tools/call',
      params: { name: 'maple_browser', arguments: { action: 'status' } }
    }, { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true });
    assert.equal(stdioBrowserBlocked.result.isError, true);
    assert.equal(JSON.parse(stdioBrowserBlocked.result.content[0].text).reason, 'feature_disabled:browser');
    policyStore.setFeatureState('browser', 'enabled');

    // 3. Execution-time revalidation inside admitAndExecute: policy changes AFTER authorize() BEFORE execution!
    const authzReceipt = await runtime.authzEngine.authorize({
      tool: 'maple_dev_read_file',
      args: { repo: canonicalRepo, path: 'src/app.cjs' },
      target: { kind: 'repository', canonicalPath: canonicalRepo, branch: 'main' },
      ctx: { transport: 'http', clientId: 'gemini-web', sessionId: sid, authenticated: true }
    });
    assert.equal(authzReceipt.allowed, true);

    // Mutate policy BEFORE execution (TOCTOU window)
    const lateBlock = policyStore.addBlockedResource({ kind: 'path', pattern: canonicalRepo, reason: 'late_block' });
    let executed = false;
    const admitted = runtime.authzEngine.admitAndExecute({
      authzReceipt,
      resolvedContext: {
        canonicalTool: 'maple_dev_read_file',
        canonicalPath: canonicalRepo,
        branch: 'main',
        target: { kind: 'repository', canonicalPath: canonicalRepo, branch: 'main' },
        resolvedArgs: { repo: canonicalRepo, path: 'src/app.cjs' }
      },
      ctx: { transport: 'http', clientId: 'gemini-web', sessionId: sid, authenticated: true },
      executeSync: () => { executed = true; return 'SHOULD_NOT_RUN'; }
    });
    assert.equal(admitted.admitted, false, 'execution-time revalidation must block execution when policy changes mid-flight');
    assert.equal(admitted.reason, 'policy_version_mismatch', 'a stale authorization receipt must be rejected before dispatch');
    assert.equal(executed, false);
    policyStore.removeBlockedResource(lateBlock.block.id);

    // 4. Deferred job queue execution-time policy revalidation
    let dispatchedCount = 0;
    const queue = createDeferredJobQueue({
      root: jobsDir,
      common: durableCommon,
      canDispatch: () => {
        const p = runtime.authzEngine.evaluateCentralPolicy({ tool: 'maple_host_job', args: { action: 'start_dev' } });
        return p.decision !== 'DENY';
      }
    });
    const reqKey = crypto.randomBytes(16).toString('hex');
    const specHash = crypto.createHash('sha256').update('test-spec').digest('hex');
    const enq = queue.enqueue({
      requestKey: reqKey,
      specHash,
      waitReason: 'job_resource_busy',
      attempt: async () => { dispatchedCount += 1; return { status: 'OK', jobId: specHash }; }
    });
    assert.equal(enq.status, 'QUEUED');

    // Disable 'jobs' feature before queue drains -> job must NOT dispatch!
    policyStore.setFeatureState('jobs', 'disabled');
    await queue.drain();
    assert.equal(dispatchedCount, 0, 'deferred job must not dispatch after jobs feature is disabled');
    const qStatus = queue.status(enq.queueId);
    assert.equal(qStatus.status, 'NEEDS_RESUBMISSION');
    queue.shutdown();
  } finally {
    if (hub) await hub.close();
    if (runtime) runtime.shutdown();
    if (prevAudit === undefined) delete process.env.MAPLE_AUDIT_DIR;
    else process.env.MAPLE_AUDIT_DIR = prevAudit;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
