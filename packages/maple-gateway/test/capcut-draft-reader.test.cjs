'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { listCapCutDrafts } = require('../src/adapters/capcut-draft-reader.cjs');

test('CapCut draft reader handles empty dirs, valid drafts, and malformed JSON safely', () => {
  const missing = listCapCutDrafts({ draftsDir: path.join(os.tmpdir(), 'definitely-no-capcut-dir-xyz') });
  assert.equal(missing.ok, true);
  assert.equal(missing.available, false);
  assert.equal(missing.count, 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-capcut-test-'));
  try {
    const empty = listCapCutDrafts({ draftsDir: dir });
    assert.equal(empty.ok, true);
    assert.equal(empty.available, true);
    assert.equal(empty.count, 0);

    const goodDir = path.join(dir, 'draft_1');
    fs.mkdirSync(goodDir);
    fs.writeFileSync(path.join(goodDir, 'draft_meta_info.json'), JSON.stringify({
      draft_name: 'Demo Reel',
      tm_duration: 12_500_000
    }));
    fs.writeFileSync(path.join(goodDir, 'draft_content.json'), JSON.stringify({
      tracks: [{ segments: [{}, {}] }, { segments: [{}] }]
    }));

    const badDir = path.join(dir, 'draft_bad');
    fs.mkdirSync(badDir);
    fs.writeFileSync(path.join(badDir, 'draft_content.json'), '{not-json');

    const res = listCapCutDrafts({ draftsDir: dir });
    assert.equal(res.ok, true);
    assert.equal(res.count, 2);
    const demo = res.drafts.find(d => d.name === 'Demo Reel');
    assert.ok(demo);
    assert.equal(demo.validDraft, true);
    assert.equal(demo.durationMs, 12500);
    assert.equal(demo.trackCount, 2);
    assert.equal(demo.clipCount, 3);
    const bad = res.drafts.find(d => d.folder === 'draft_bad');
    assert.ok(bad);
    assert.equal(bad.validDraft, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
