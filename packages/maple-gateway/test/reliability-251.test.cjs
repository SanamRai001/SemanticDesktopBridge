'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  LOCK_RANK,
  withFileLock,
  releaseLockIfOwned,
  getHeldLockState
} = require('../src/file-lock.cjs');
const discovery = require('../src/discovery.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

test('Phase 2.5.1 file-lock: retries transient Windows unlink errors, preserves ownership invariants, and surfaces persistent release failures', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-251-lock-'));
  const lockPath = path.join(dir, 'authz-admission.lock');
  try {
    // 1. Transient unlink failures (EBUSY, EPERM, EACCES) followed by success
    let calls = 0;
    const transientCodes = ['EBUSY', 'EPERM', 'EACCES'];
    const val = withFileLock({
      lockPath,
      rank: LOCK_RANK.ADMISSION,
      releaseMaxAttempts: 5,
      releaseRetryDelayMs: 5,
      unlinkFn: p => {
        calls += 1;
        if (calls <= transientCodes.length) {
          throw Object.assign(new Error(transientCodes[calls - 1]), { code: transientCodes[calls - 1] });
        }
        fs.unlinkSync(p);
      }
    }, () => 'ok-after-retry');
    assert.equal(val, 'ok-after-retry');
    assert.equal(calls, 4);
    assert.equal(fs.existsSync(lockPath), false, 'lock file must be deleted after transient retry succeeds');
    assert.equal(getHeldLockState(lockPath), null, 'in-memory heldLocks must be cleared after confirmed release');

    // 2. Lock file already absent -> treated as released
    const absentRes = releaseLockIfOwned(lockPath, 'any-token');
    assert.equal(absentRes.released, true);
    assert.equal(absentRes.reason, 'already_absent');

    // 3. Ownership-token mismatch -> NEVER deletes another owner's lock file
    const otherPayload = { lockToken: 'other-owner-token-1234', pid: process.pid, createdAt: Date.now() };
    fs.writeFileSync(lockPath, JSON.stringify(otherPayload), 'utf8');
    let unlinkCalled = false;
    const mismatchRes = releaseLockIfOwned(lockPath, 'my-different-token-5678', {
      unlinkFn: () => { unlinkCalled = true; }
    });
    assert.equal(mismatchRes.released, false);
    assert.equal(mismatchRes.reason, 'ownership_mismatch');
    assert.equal(unlinkCalled, false, 'must never call unlink when lockToken does not match');
    assert.equal(fs.existsSync(lockPath), true, 'another owner lock file must remain untouched');
    fs.unlinkSync(lockPath);

    // 4. Persistent transient failures -> throws meaningful release failure, retains heldLocks entry with releaseFailed=true
    let persistAttempts = 0;
    assert.throws(() => {
      withFileLock({
        lockPath,
        rank: LOCK_RANK.ADMISSION,
        releaseMaxAttempts: 3,
        releaseRetryDelayMs: 2,
        unlinkFn: () => {
          persistAttempts += 1;
          throw Object.assign(new Error('persistent EPERM'), { code: 'EPERM' });
        }
      }, () => 'body-ran');
    }, /lock_release_failed:transient_unlink_exhausted:EPERM/);
    assert.equal(persistAttempts, 3);
    assert.equal(fs.existsSync(lockPath), true, 'lock file still on disk after persistent EPERM');
    const stuckState = getHeldLockState(lockPath);
    assert.ok(stuckState, 'in-memory heldLocks must NOT be cleared when release fails');
    assert.equal(stuckState.releaseFailed, true);

    // 5. Once transient condition clears, subsequent withFileLock recovers prior failed release cleanly
    const recoveredVal = withFileLock({
      lockPath,
      rank: LOCK_RANK.ADMISSION,
      releaseMaxAttempts: 3,
      releaseRetryDelayMs: 2
    }, () => 'recovered');
    assert.equal(recoveredVal, 'recovered');
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(getHeldLockState(lockPath), null);

    // 6. Original operation error is preserved even if cleanup ALSO fails
    assert.throws(() => {
      withFileLock({
        lockPath,
        rank: LOCK_RANK.ADMISSION,
        releaseMaxAttempts: 2,
        releaseRetryDelayMs: 2,
        unlinkFn: () => { throw Object.assign(new Error('cleanup EBUSY'), { code: 'EBUSY' }); }
      }, () => {
        throw new Error('original_operation_failure');
      });
    }, /original_operation_failure/);
    assert.equal(getHeldLockState(lockPath)?.releaseFailed, true);

    // Clean up stuck state before exiting test
    const cleanup = withFileLock({ lockPath, rank: LOCK_RANK.ADMISSION }, () => 'cleaned');
    assert.equal(cleanup, 'cleaned');
    assert.equal(getHeldLockState(lockPath), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 2.5.1 discovery: slow Windows drive probe exceeding maxMs does not starve BFS traversal while keeping elapsedMs accurate', () => {
  const base = path.resolve(__dirname, '..');
  const tmpRoot = fs.mkdtempSync(path.join(base, 'tmp-251-disc-'));
  const repoDir = path.join(tmpRoot, 'SlowProbeTargetRepo');
  try {
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# test\n');
    execFileSync('git', ['-C', repoDir, 'init', '-b', 'main'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'a@b.invalid'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoDir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });

    const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(tmpRoot)).root : '/';
    let probedOnce = false;
    const slowDriveProbe = () => {
      if (!probedOnce) {
        probedOnce = true;
        sleepSync(80); // Cold drive probe exceeds maxMs=40 before BFS starts
      }
      return [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
    };

    const res = discovery.scanRepositories(
      { enabled: true, dynamicLocalDrives: false, roots: [tmpRoot], maxDepth: 2 },
      { maxMs: 40, refresh: true, indexPath: null, driveProbe: slowDriveProbe }
    );

    const foundPaths = Object.values(res.repositories).map(r => r.path.toLowerCase());
    assert.ok(
      foundPaths.includes(fs.realpathSync.native(repoDir).toLowerCase()),
      `expected SlowProbeTargetRepo to be discovered despite slow driveProbe (visited=${res.visited}, truncated=${res.truncated})`
    );
    assert.ok(res.elapsedMs >= 70, `total elapsedMs (${res.elapsedMs}) must still include root resolution time`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
