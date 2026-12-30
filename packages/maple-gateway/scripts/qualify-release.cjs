#!/usr/bin/env node
'use strict';
// Cross-platform Release Qualification CLI for Maple.
// Usage: node packages/maple-gateway/scripts/qualify-release.cjs [--json] [--synthetic-only]
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runQualificationChecks } = require('../src/qualification-runner.cjs');

const SERIAL_TIMEOUT_MS = 35 * 60 * 1000;
const UNIT_TIMEOUT_MS = 5 * 60 * 1000;

function listTestFiles(dirPath, ext, relPrefix) {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(ext))
    .map(entry => path.join(relPrefix, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function summarizeTail(stdout, stderr) {
  const combined = [stderr || '', stdout || '']
    .join('\n')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (combined.length === 0) return '';
  return combined.slice(-6).join(' | ').slice(0, 400);
}

function runNodeTestSuite({ name, cwd, args, timeoutMs }) {
  const started = Date.now();
  const res = spawnSync(process.execPath, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  });
  const elapsedSec = ((Date.now() - started) / 1000).toFixed(1);
  const passed = !res.error && res.signal === null && res.status === 0;
  if (passed) {
    return {
      name,
      passed: true,
      detail: `Passed in ${elapsedSec}s`
    };
  }
  const reasons = [];
  if (res.error) reasons.push(`error=${res.error.code || res.error.message}`);
  if (res.signal) reasons.push(`signal=${res.signal}`);
  if (typeof res.status === 'number') reasons.push(`exit=${res.status}`);
  const tail = summarizeTail(res.stdout, res.stderr);
  if (tail) reasons.push(tail);
  return {
    name,
    passed: false,
    detail: `Failed in ${elapsedSec}s (${reasons.join('; ') || 'unknown failure'})`
  };
}

function runCoreSuites() {
  const gatewayRoot = path.resolve(__dirname, '..');
  const controlCenterRoot = path.resolve(__dirname, '..', '..', 'maple-control-center');
  const results = [];

  const gatewayTestFiles = listTestFiles(path.join(gatewayRoot, 'test'), '.test.cjs', 'test');
  if (gatewayTestFiles.length === 0) {
    results.push({
      name: 'maple-gateway-test-serial',
      passed: false,
      detail: 'No .test.cjs files found in packages/maple-gateway/test'
    });
  } else {
    results.push(
      runNodeTestSuite({
        name: 'maple-gateway-test-serial',
        cwd: gatewayRoot,
        args: ['--test', '--test-concurrency=1', ...gatewayTestFiles],
        timeoutMs: SERIAL_TIMEOUT_MS
      })
    );
  }

  const durableJobFile = path.join('src', 'durable-job-command.test.cjs');
  if (!fs.existsSync(path.join(gatewayRoot, durableJobFile))) {
    results.push({
      name: 'maple-gateway-durable-job',
      passed: false,
      detail: 'Missing packages/maple-gateway/src/durable-job-command.test.cjs'
    });
  } else {
    results.push(
      runNodeTestSuite({
        name: 'maple-gateway-durable-job',
        cwd: gatewayRoot,
        args: ['--test', durableJobFile],
        timeoutMs: UNIT_TIMEOUT_MS
      })
    );
  }

  const controlCenterTestFiles = listTestFiles(path.join(controlCenterRoot, 'test'), '.test.mts', 'test');
  if (controlCenterTestFiles.length === 0) {
    results.push({
      name: 'maple-control-center-test',
      passed: false,
      detail: 'No .test.mts files found in packages/maple-control-center/test'
    });
  } else {
    results.push(
      runNodeTestSuite({
        name: 'maple-control-center-test',
        cwd: controlCenterRoot,
        args: ['--test', ...controlCenterTestFiles],
        timeoutMs: UNIT_TIMEOUT_MS
      })
    );
  }

  return results;
}

const asJson = process.argv.includes('--json');
const syntheticOnly = process.argv.includes('--synthetic-only');
const coreTestResults = syntheticOnly ? null : runCoreSuites();
const baseReport = runQualificationChecks({ coreTestResults });
const report = syntheticOnly
  ? {
      ...baseReport,
      syntheticOnly: true,
      notice: 'SYNTHETIC_ONLY: Core test suites were skipped; full qualification requires running without --synthetic-only.'
    }
  : baseReport;

if (asJson) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  console.log(`\nMaple Release Qualification Scorecard (${report.schema})`);
  if (syntheticOnly) {
    console.log('SYNTHETIC_ONLY: Core test suites were skipped. Re-run without --synthetic-only for full verification.');
  }
  console.log(`Host: ${report.platform} | Node: v${report.nodeVersion} | Overall: ${report.overall}`);
  console.log(`Summary: ${report.summary.passed} passed, ${report.summary.warned} warned, ${report.summary.failed} failed (${report.summary.total} gates)\n`);
  for (const gate of report.gates) {
    const passedChecks = gate.checks.filter(c => c.pass).length;
    console.log(`[${gate.status.padEnd(4)}] ${gate.name} (${gate.id}) — ${passedChecks}/${gate.checks.length} checks`);
    console.log(`       ${gate.detail}`);
    for (const chk of gate.checks) {
      if (!chk.pass) {
        console.log(`         - ${chk.name}: ${chk.detail}`);
      }
    }
  }
  console.log('');
}

process.exitCode = report.overall === 'FAIL' ? 1 : 0;
