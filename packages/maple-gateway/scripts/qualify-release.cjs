#!/usr/bin/env node
'use strict';
// Cross-platform Release Qualification CLI for Maple.
// Usage: node packages/maple-gateway/scripts/qualify-release.cjs [--json]
const { runQualificationChecks } = require('../src/qualification-runner.cjs');

const asJson = process.argv.includes('--json');
const report = runQualificationChecks();

if (asJson) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  console.log(`\nMaple Release Qualification Scorecard (${report.schema})`);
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
