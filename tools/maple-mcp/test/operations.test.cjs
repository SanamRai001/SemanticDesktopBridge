'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { invoke } = require('../lib/operations.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-mcp-v01-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'README.md'), '# Test Maple\nSecond line\nThird line\n');
  return root;
}

test('status exposes read-only capabilities only', () => {
  const v = invoke('maple_status', {});
  assert.equal(v.status, 'AVAILABLE');
  assert.equal(v.generalActEnabled, false);
  assert.equal(v.hostEnforcement, 'NOT_ATTESTED');
  assert.equal(v.ownerGrantAvailable, false);
  assert.equal(invoke('maple_status', { approved: true, hostEnforcement: 'VERIFIED' }).status, 'BLOCKED');
  assert.equal(invoke('maple_status', { extra: true }).status, 'BLOCKED');
});

test('reader binds to README and returns a full-file SHA-256', t => {
  const root = fixture(t);
  const bytes = fs.readFileSync(path.join(root, 'README.md'));
  const v = invoke('maple_read_project_file', { file: 'README.md', startLine: 2, maxLines: 1 }, { root });
  assert.equal(v.status, 'READONLY_OK');
  assert.equal(v.content, 'Second line');
  assert.equal(v.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(v.nextLine, 3);
  assert.equal(v.sourceBytes, bytes.length);
});

test('rejects traversal, other files and malformed ranges', t => {
  const root = fixture(t);
  for (const name of ['../README.md', '.env', 'docs/PROJECT_STATE.md', 'README.md/../../secrets', 'readme.md', 'README.md\\..\\.env']) {
    assert.equal(invoke('maple_read_project_file', { file: name }, { root }).status, 'BLOCKED');
  }
  for (const args of [
    { file: 'README.md', maxLines: 100 },
    { file: 'README.md', startLine: -1 },
    { file: 'README.md', unknown: 'value' },
    { file: 'README.md', startLine: '1' }
  ]) assert.equal(invoke('maple_read_project_file', args, { root }).status, 'BLOCKED');
});

test('rejects symlinks and oversize content, never leaking absolute paths', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'README.md'), 'a'.repeat(131073));
  assert.equal(invoke('maple_read_project_file', { file: 'README.md' }, { root }).reason, 'source_too_large');
  fs.rmSync(path.join(root, 'README.md'));
  const outside = path.join(root, 'sensitive.txt');
  fs.writeFileSync(outside, 'NO LEAK');
  try { fs.symlinkSync(outside, path.join(root, 'README.md'), 'file'); }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') return; throw error; }
  const result = invoke('maple_read_project_file', { file: 'README.md' }, { root });
  assert.equal(result.reason, 'source_type_denied');
  assert.ok(!JSON.stringify(result).includes('NO LEAK'));
  assert.ok(!JSON.stringify(result).includes(root));
});

test('repo status reuses existing entrypoint and checks its receipt', t => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'scripts'));
  const entry = path.join(root, 'scripts', 'maple-safe-entry.cjs');
  fs.writeFileSync(entry, `process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({schema:'maple.safe-entry/0.1',status:'READONLY_OK',execution:'READONLY_REPO_METADATA',branch:'feature',head:'${'a'.repeat(40)}',changedEntries:1,clean:false,fingerprint:'${'b'.repeat(64)}'})));`);
  const result = invoke('maple_repo_status', {}, { root });
  assert.equal(result.status, 'READONLY_OK');
  assert.equal(result.branch, 'feature');
  assert.equal(result.changedEntries, 1);
  fs.writeFileSync(entry, `console.log(JSON.stringify({schema:'maple.safe-entry/0.1',status:'AVAILABLE',execution:'NONE',branch:'feature',head:'${'a'.repeat(40)}',changedEntries:1,clean:false}));`);
  assert.equal(invoke('maple_repo_status', {}, { root }).status, 'BLOCKED');
});

test('long single line and out-of-bounds requests fail safely without repeated pagination', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'README.md'), 'x'.repeat(8193));
  assert.equal(invoke('maple_read_project_file', { file: 'README.md' }, { root }).reason, 'source_line_too_large');
  assert.equal(invoke('maple_read_project_file', { file: 'README.md', startLine: 3 }, { root }).reason, 'line_out_of_bounds');
});
