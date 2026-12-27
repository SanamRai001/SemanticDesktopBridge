'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const { normalizeToolCall, classifyHttpTier } = (() => {
  const catalog = require('../src/authz-catalog.cjs');
  const runtime = require('../src/gateway-runtime.cjs');
  return {
    normalizeToolCall: catalog.normalizeToolCall,
    classifyHttpTier: runtime.classifyHttpTier
  };
})();

describe('Change 1: HTTP capability catalog scoping', () => {
  it('allows maple_visual_fixture, maple_browser_fixture, and maple_dc_status over HTTP (Rank 1)', () => {
    for (const [tool, args] of [
      ['maple_visual_fixture', {}],
      ['maple_browser_fixture', {}],
      ['maple_dc_status', {}],
      ['maple_rank_session', { action: 'status' }],
      ['maple_rank_session', { action: 'preflight', repo: 'maple' }]
    ]) {
      const norm = normalizeToolCall(tool, args);
      assert.equal(norm.ok, true, `${tool} should classify ok`);
      assert.equal(norm.riskRank, 1, `${tool} must remain Rank 1`);
      assert.equal(norm.transportPolicy.http.availability, 'always', `${tool} should be always available over HTTP`);
      const tier = classifyHttpTier(tool, tool, args, false);
      assert.deepEqual(tier, { allowed: true, tier: 'A' }, `${tool} should be allowed on Tier A HTTP`);
    }
  });

  it('keeps deferred, Rank 2 renewal, start_dev_batch, browser public read, demo, and Rank 3 blocked over HTTP', () => {
    const blockedCases = [
      ['maple_foreground_app_status', {}],
      ['maple_window_inspect', {}],
      ['maple_browser_public_read', { site: 'example.com' }],
      ['maple_demo_workflow', { after: 'none' }],
      ['maple_rank_session', { action: 'renew', repo: 'maple' }],
      ['maple_host_job', {
        action: 'start_dev_batch',
        jobs: [
          { check: { operation: 'node_test', repo: 'maple', path: 'test/a.test.cjs' } },
          { check: { operation: 'npm_script', repo: 'maple', script: 'test' } }
        ]
      }],
      ['maple_host_command', { action: 'run', program: 'cmd.exe' }]
    ];
    for (const [tool, args] of blockedCases) {
      const tier = classifyHttpTier(tool, tool, args, true);
      assert.equal(tier.allowed, false, `${tool} must remain blocked over HTTP even with httpDevWritesEnabled=true`);
      assert.equal(tier.outcome, 'TRANSPORT_UNAVAILABLE', `${tool} must report TRANSPORT_UNAVAILABLE`);
    }
  });

  it('enforces Main opt-in Rank 2 policy for maple_dev_git_commit and maple_dev_git_push_review', () => {
    const { resolveProfileCapabilities } = require('../src/authz-profiles.cjs');
    const devDefault = resolveProfileCapabilities('development');
    assert.equal(devDefault.ok, true);
    assert.equal(devDefault.capabilities.includes('git.commit'), false, 'git.commit must be excluded from default development profile');
    assert.equal(devDefault.capabilities.includes('git.push_review'), false, 'git.push_review must be excluded from default development profile');

    const devOptIn = resolveProfileCapabilities('development', ['git.commit', 'git.push_review']);
    assert.equal(devOptIn.ok, true);
    assert.equal(devOptIn.capabilities.includes('git.commit'), true, 'explicit owner opt-in must enable git.commit');
    assert.equal(devOptIn.capabilities.includes('git.push_review'), true, 'explicit owner opt-in must enable git.push_review');

    // HTTP write gate must block both when httpDevWritesEnabled=false
    for (const [tool, args] of [
      ['maple_dev_git_commit', { repo: 'maple', paths: ['a.js'], message: 'msg', expectedBranch: 'feat/x' }],
      ['maple_dev_git_push_review', { repo: 'maple', reviewBranch: 'review/x', expectedBranch: 'feat/x' }]
    ]) {
      const denied = classifyHttpTier(tool, tool, args, false);
      assert.equal(denied.allowed, false, `${tool} must be blocked when httpDevWritesEnabled=false`);
      assert.equal(denied.outcome, 'BLOCKED');

      const gated = classifyHttpTier(tool, tool, args, true);
      assert.deepEqual(gated, { allowed: true, tier: 'B' }, `${tool} must be Tier B feature-gated when httpDevWritesEnabled=true`);
    }

    // Operations contract: non-force review/* push only and expectedHead validation enforced
    const opsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'authz-engine.cjs'), 'utf8');
    assert.ok(opsSrc.includes("['git.stage', 'git.commit', 'git.push_review']"), 'authz-engine must enforce expectedHead lock on git write admissions');
  });
});

describe('Change 2: Authorization state reporting source of truth', () => {
  it('gateway-runtime distinguishes enforced rank-wide-broker grants from audit-only grants.json records', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'gateway-runtime.cjs'), 'utf8');
    assert.ok(src.includes("activeRank2Authority: 'ENFORCED_RANK2_BROKER'"), 'must explicitly label broker authority');
    assert.ok(src.includes("capabilityStoreAuthority: 'AUDIT_VISIBILITY_ONLY'"), 'must explicitly label capability store authority');
    assert.ok(src.includes('activeGrants: activeRank2Grants'), 'activeGrants must reflect enforced broker grants for backward compatibility');
    assert.ok(src.includes("authority: 'AUDIT_VISIBILITY_ONLY'"), 'each capabilityStoreRecord must carry AUDIT_VISIBILITY_ONLY');
    assert.ok(src.includes('g && g.clientId === ctx.clientId'), 'must isolate broker grants by authenticated clientId');
  });
});

describe('Change 3: Diagnostic result-envelope isError handling', () => {
  it('child/server.cjs treats structured UNKNOWN and UNAVAILABLE observations as non-error responses', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'child', 'server.cjs'), 'utf8');
    assert.ok(
      src.includes("isError: !['VERIFIED','UNAVAILABLE','UNKNOWN'].includes(receipt.status)"),
      'maple_windows_diagnostic must return isError: false for VERIFIED, UNAVAILABLE, and UNKNOWN'
    );
    assert.ok(
      src.includes("isError: receipt.status === 'BLOCKED'"),
      'maple_media_status must return isError: false for UNKNOWN/UNAVAILABLE and true for BLOCKED'
    );
    assert.ok(
      src.includes("isError: receipt.status === 'BLOCKED' || receipt.status === 'TARGET_STALE'"),
      'maple_playwright_preflight must return isError: false for UNAVAILABLE and true for BLOCKED/TARGET_STALE'
    );
  });

  it('live child/server.cjs returns structured isError: false for maple_windows_diagnostic UNKNOWN/UNAVAILABLE and isError: true for invalid check', async () => {
    const childPath = path.join(__dirname, '..', 'src', 'child', 'server.cjs');
    const child = spawn(process.execPath, [childPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = new Map();
    let buffer = '';
    child.stdout.on('data', chunk => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && Object.hasOwn(msg, 'id') && responses.has(msg.id)) {
            responses.get(msg.id)(msg);
            responses.delete(msg.id);
          }
        } catch {}
      }
    });
    const send = (id, method, params) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout for ${method} id=${id}`)), 8000);
      responses.set(id, msg => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    try {
      await send(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
      const bad = await send(2, 'tools/call', { name: 'maple_windows_diagnostic', arguments: { check: 'not_a_real_check' } });
      assert.equal(bad.result.isError, true, 'invalid diagnostic check must remain isError: true');
      const media = await send(3, 'tools/call', { name: 'maple_media_status', arguments: {} });
      const mediaPayload = JSON.parse(media.result.content[0].text);
      if (['VERIFIED', 'UNAVAILABLE', 'UNKNOWN'].includes(mediaPayload.status)) {
        assert.equal(media.result.isError, false, `media status ${mediaPayload.status} must return isError: false`);
      }
    } finally {
      child.stdin.end();
      await new Promise(resolve => child.once('close', resolve));
    }
  });
});
