#!/usr/bin/env node
'use strict';
// One-command setup for Maple's optional NVIDIA NOCA Python virtualenvs.
// Zero external npm dependencies. Supports --dry-run / --preview.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runLocalDoctor, formatReport } = require('./doctor-local.cjs');

const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../../..');

function hasCommand(cmd, args = ['--version']) {
  const res = spawnSync(cmd, args, { shell: false, windowsHide: true, stdio: 'ignore', timeout: 8000 });
  return !res.error && res.status === 0;
}

function buildPlan(repoRoot) {
  const useUv = hasCommand('uv');
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const targets = [
    {
      name: 'maple-noca-desktop',
      dir: path.join(repoRoot, 'packages', 'maple-noca-desktop'),
      requirements: path.join(repoRoot, 'packages', 'maple-noca-desktop', 'computer_controller', 'requirements.txt'),
    },
    {
      name: 'maple-noca-browser',
      dir: path.join(repoRoot, 'packages', 'maple-noca-browser'),
      requirements: path.join(repoRoot, 'packages', 'maple-noca-browser', 'requirements.txt'),
    },
  ].filter((t) => fs.existsSync(t.requirements));

  const steps = [];
  for (const t of targets) {
    const venvDir = path.join(t.dir, '.venv');
    const venvPy = process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python');
    if (useUv) {
      if (!fs.existsSync(venvPy)) {
        steps.push({ target: t.name, cmd: 'uv', args: ['venv', venvDir, '--python', '3.13'] });
      }
      steps.push({ target: t.name, cmd: 'uv', args: ['pip', 'install', '--python', venvPy, '-r', t.requirements] });
    } else {
      if (!fs.existsSync(venvPy)) {
        steps.push({ target: t.name, cmd: pyCmd, args: ['-m', 'venv', venvDir] });
      }
      steps.push({ target: t.name, cmd: venvPy, args: ['-m', 'pip', 'install', '-r', t.requirements] });
    }
  }
  return { useUv, targets, steps };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run') || process.argv.includes('--preview');
  const plan = buildPlan(DEFAULT_REPO_ROOT);

  if (dryRun) {
    process.stdout.write(`Setup plan (tool=${plan.useUv ? 'uv' : 'python-venv+pip'}, dry-run=true):\n`);
    for (const s of plan.steps) {
      process.stdout.write(`  [${s.target}] ${s.cmd} ${s.args.join(' ')}\n`);
    }
    return;
  }

  for (const s of plan.steps) {
    process.stdout.write(`==> [${s.target}] ${s.cmd} ${s.args.join(' ')}\n`);
    const res = spawnSync(s.cmd, s.args, { stdio: 'inherit', shell: false });
    if (res.error || res.status !== 0) {
      process.stderr.write(`Step failed (${s.target}): ${res.error?.message || `exit ${res.status}`}\n`);
      process.exitCode = 1;
      return;
    }
  }

  const report = await runLocalDoctor({ repoRoot: DEFAULT_REPO_ROOT });
  process.stdout.write('\n' + formatReport(report) + '\n');
  process.exitCode = report.ok ? 0 : 1;
}

if (require.main === module) {
  void main();
}

module.exports = { buildPlan };
