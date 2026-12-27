'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { invokeVisualFixture } = require('../src/child/lib/visual-fixture.cjs');
const { invokeBrowserFixture } = require('../src/child/lib/browser-fixture.cjs');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const VISUAL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'maple-owned-visual-fixture.cjs');
const BROWSER_SCRIPT = path.join(REPO_ROOT, 'scripts', 'maple-owned-browser-task.cjs');
const GATEWAY_ROOT = path.resolve(__dirname, '..');

describe('owned fixture path resolution and fail-closed safety', () => {
  it('visual-fixture resolves repo-root script, preserves gateway cwd, and rejects arguments', () => {
    assert.equal(fs.existsSync(VISUAL_SCRIPT), true, 'repo-root visual fixture script must exist');

    const badArgs = invokeVisualFixture({ url: 'https://example.com' });
    assert.equal(badArgs.isError, true);
    assert.equal(JSON.parse(badArgs.content[0].text).reason, 'arguments_not_allowed');

    let seenScript = null;
    let seenCwd = null;
    let seenFlags = null;
    const res = invokeVisualFixture({}, {
      run: (_node, args, opts) => {
        seenScript = args[0];
        seenFlags = args.slice(1);
        seenCwd = opts.cwd;
        return { status: 1, stdout: '', stderr: '' };
      }
    });
    assert.equal(seenScript, VISUAL_SCRIPT);
    assert.deepEqual(seenFlags, ['--permit-owned-visual-fixture']);
    assert.equal(seenCwd, GATEWAY_ROOT);
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).status, 'BLOCKED');
    assert.equal(JSON.parse(res.content[0].text).reason, 'owned_visual_unavailable');
  });

  it('browser-fixture resolves repo-root script, preserves gateway cwd, and rejects arguments', async () => {
    assert.equal(fs.existsSync(BROWSER_SCRIPT), true, 'repo-root browser fixture script must exist');

    const badArgs = await invokeBrowserFixture({ url: 'https://example.com' });
    assert.equal(badArgs.isError, true);
    assert.equal(JSON.parse(badArgs.content[0].text).reason, 'arguments_not_allowed');

    let seenScript = null;
    let seenCwd = null;
    let seenFlags = null;
    const res = await invokeBrowserFixture({}, {
      run: async (_node, args, opts) => {
        seenScript = args[0];
        seenFlags = args.slice(1);
        seenCwd = opts.cwd;
        return { launched: true, status: 1, stdout: '' };
      }
    });
    assert.equal(seenScript, BROWSER_SCRIPT);
    assert.deepEqual(seenFlags, ['--permit-owned-loopback-task', '--case=normal']);
    assert.equal(seenCwd, GATEWAY_ROOT);
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).status, 'UNKNOWN');
    assert.equal(JSON.parse(res.content[0].text).reason, 'fixture_effect_cannot_be_excluded');
  });

  it('visual-fixture fails closed on invalid or tampered receipt', () => {
    const res = invokeVisualFixture({}, {
      run: () => ({ status: 0, stdout: JSON.stringify({ isError: false, content: [{ type: 'text', text: '{}' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] }) })
    });
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).status, 'BLOCKED');
    assert.equal(JSON.parse(res.content[0].text).reason, 'visual_scope_invalid');
  });

  it('browser-fixture fails closed on unverified or tampered receipt', async () => {
    const res = await invokeBrowserFixture({}, {
      run: async () => ({ launched: true, status: 0, stdout: JSON.stringify({ schema: 'maple.owned-browser-task/0.1', status: 'VERIFIED', serverEffects: 2 }) })
    });
    assert.equal(res.isError, true);
    assert.equal(JSON.parse(res.content[0].text).status, 'UNKNOWN');
    assert.equal(JSON.parse(res.content[0].text).reason, 'fixture_postcondition_not_proven');
  });

  it('browser-fixture script fails closed when pinned Playwright 1.64.1 is absent', () => {
    const pkgPath = path.join(REPO_ROOT, 'tools', 'browser', 'node_modules', 'playwright', 'package.json');
    if (fs.existsSync(pkgPath)) return;
    const run = spawnSync(process.execPath, [BROWSER_SCRIPT, '--permit-owned-loopback-task', '--case=normal'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 5000
    });
    const parsed = JSON.parse((run.stdout || '{}').trim() || '{}');
    assert.equal(parsed.status, 'BLOCKED');
    assert.equal(parsed.reason, 'playwright_version_unavailable');
  });

  it('visual-fixture script fails closed when pinned Playwright 1.64.1 is absent', () => {
    const pkgPath = path.join(REPO_ROOT, 'tools', 'browser', 'node_modules', 'playwright', 'package.json');
    if (fs.existsSync(pkgPath)) return;
    const run = spawnSync(process.execPath, [VISUAL_SCRIPT, '--permit-owned-visual-fixture'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 5000
    });
    assert.notEqual(run.status, 0, 'visual fixture must fail closed without pinned Playwright');
  });

  it('visual-fixture script fails closed on wrong Playwright version check (source contract)', () => {
    const vSrc = fs.readFileSync(VISUAL_SCRIPT, 'utf8');
    const bSrc = fs.readFileSync(BROWSER_SCRIPT, 'utf8');
    assert.ok(vSrc.includes("manifest.version!=='1.64.1'"), 'visual script must enforce pinned version 1.64.1');
    assert.ok(vSrc.includes("reason:'pin_mismatch'"), 'visual script must return pin_mismatch on wrong version');
    assert.ok(bSrc.includes(".version!=='1.64.1'"), 'browser script must enforce pinned version 1.64.1');
    assert.ok(bSrc.includes("reason:'playwright_version_unavailable'"), 'browser script must return playwright_version_unavailable on wrong/missing version');
  });
});
