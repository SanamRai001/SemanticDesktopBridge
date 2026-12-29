'use strict';
// Dedicated Terminal Specialist Agent for Maple.
// Manages workspace-confined stateful terminal sessions and bounded background processes
// using strict path.resolve confinement and shell: false execution (zero shell injection).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { scrubSecrets } = require('../../provider-credential-store.cjs');

const MAX_SESSIONS = 12;
const MAX_BG_PROCESSES = 8;
const MAX_BG_LOG_LINES = 2000;
const MAX_OUTPUT_BYTES = 128 * 1024;
const MAX_LINE_CHARS = 16384;
const MIN_WAIT_MS = 100;
const MAX_WAIT_MS = 10000;
const DEFAULT_INTERACT_WAIT_MS = 1500;
const INTERACT_COALESCE_MS = 60;
const DEFAULT_TIMEOUT_MS = 20000;
const BASELINE_ENV_KEYS = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'NODE_ENV'];

function buildSafeEnv() {
  const out = {};
  for (const k of BASELINE_ENV_KEYS) {
    if (typeof process.env[k] === 'string') out[k] = process.env[k];
  }
  return out;
}

function validateExecutable(executable) {
  const exe = String(executable || '').trim();
  if (!exe || exe.length > 160 || /[\u0000-\u001f;&|`$<>]/.test(exe)) {
    throw new Error('invalid_terminal_executable');
  }
  return exe;
}

function validateArgs(args) {
  if (args === undefined || args === null) return [];
  if (!Array.isArray(args)) throw new Error('terminal_args_must_be_array');
  if (args.length > 64) throw new Error('too_many_terminal_args');
  return args.map(a => {
    const s = String(a);
    if (s.includes('\0') || s.length > 2048) throw new Error('invalid_terminal_arg');
    return s;
  });
}

function createTerminalAgent({ workspaceRoot = process.cwd() } = {}) {
  const rootDir = path.resolve(workspaceRoot);
  const sessions = new Map();
  const processes = new Map();

  function resolveWithinWorkspace(targetPath, baseCwd = rootDir) {
    const resolved = targetPath ? path.resolve(baseCwd, String(targetPath)) : path.resolve(baseCwd);
    if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
      throw new Error('path_outside_workspace_boundary');
    }
    const realRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : rootDir;
    if (fs.existsSync(resolved)) {
      const realResolved = fs.realpathSync(resolved);
      if (realResolved !== realRoot && !realResolved.startsWith(realRoot + path.sep)) {
        throw new Error('symlink_outside_workspace_boundary');
      }
      return realResolved;
    }
    return resolved;
  }

  function createSession({ label = 'Workspace Shell', cwd = null } = {}) {
    if (sessions.size >= MAX_SESSIONS) throw new Error('max_terminal_sessions_reached');
    const resolvedCwd = resolveWithinWorkspace(cwd, rootDir);
    if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
      throw new Error('terminal_cwd_not_directory');
    }
    const session = {
      sessionId: `term_${crypto.randomBytes(6).toString('hex')}`,
      label: scrubSecrets(String(label || 'Workspace Shell')).slice(0, 80),
      cwd: resolvedCwd,
      createdAt: new Date().toISOString(),
      lastCommandAt: null,
      history: []
    };
    sessions.set(session.sessionId, session);
    return { ...session };
  }

  function changeDirectory(sessionId, targetPath) {
    const session = sessions.get(sessionId);
    if (!session) throw new Error('terminal_session_not_found');
    const nextCwd = resolveWithinWorkspace(targetPath, session.cwd);
    if (!fs.existsSync(nextCwd) || !fs.statSync(nextCwd).isDirectory()) {
      throw new Error('terminal_cwd_not_directory');
    }
    session.cwd = nextCwd;
    return { status: 'COMPLETED', sessionId: session.sessionId, cwd: session.cwd };
  }

  function runCommand({ sessionId = null, executable, args = [], cwd = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
      let session = null;
      if (sessionId) {
        session = sessions.get(sessionId);
        if (!session) {
          reject(new Error('terminal_session_not_found'));
          return;
        }
      }

      let exe;
      let cleanArgs;
      let effectiveCwd;
      try {
        exe = validateExecutable(executable);
        cleanArgs = validateArgs(args);
        effectiveCwd = resolveWithinWorkspace(cwd || null, session ? session.cwd : rootDir);
      } catch (err) {
        reject(err);
        return;
      }

      const startedAt = Date.now();
      const child = spawn(exe, cleanArgs, {
        cwd: effectiveCwd,
        env: buildSafeEnv(),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGTERM'); } catch {}
        resolve({
          status: 'FAILED',
          reason: 'command_timed_out',
          exitCode: null,
          cwd: effectiveCwd,
          stdout: scrubSecrets(stdout),
          stderr: scrubSecrets(stderr),
          durationMs: Date.now() - startedAt
        });
      }, Math.max(500, Math.min(60000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS)));
      timer.unref?.();

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk;
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => {
        if (stderr.length < MAX_OUTPUT_BYTES) stderr += chunk;
      });

      child.on('error', err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          status: 'FAILED',
          reason: scrubSecrets(err.message || 'spawn_failed'),
          exitCode: null,
          cwd: effectiveCwd,
          stdout: scrubSecrets(stdout),
          stderr: scrubSecrets(stderr),
          durationMs: Date.now() - startedAt
        });
      });

      child.on('close', code => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const result = {
          status: code === 0 ? 'COMPLETED' : 'FAILED',
          exitCode: code,
          cwd: effectiveCwd,
          executable: exe,
          args: cleanArgs,
          stdout: scrubSecrets(stdout),
          stderr: scrubSecrets(stderr),
          durationMs: Date.now() - startedAt
        };
        if (session) {
          session.lastCommandAt = new Date().toISOString();
          session.history = [...session.history, {
            at: session.lastCommandAt,
            executable: exe,
            args: cleanArgs,
            exitCode: code,
            status: result.status
          }].slice(-40);
        }
        resolve(result);
      });
    });
  }

  function startBackgroundProcess({ label = 'Managed Process', executable, args = [], cwd = null } = {}) {
    if (processes.size >= MAX_BG_PROCESSES) throw new Error('max_background_processes_reached');
    const exe = validateExecutable(executable);
    const cleanArgs = validateArgs(args);
    const effectiveCwd = resolveWithinWorkspace(cwd, rootDir);
    const processId = `proc_${crypto.randomBytes(6).toString('hex')}`;

    const child = spawn(exe, cleanArgs, {
      cwd: effectiveCwd,
      env: buildSafeEnv(),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
    }

    const entry = {
      processId,
      label: scrubSecrets(String(label || exe)).slice(0, 80),
      executable: exe,
      args: cleanArgs,
      cwd: effectiveCwd,
      pid: child.pid || null,
      status: 'RUNNING',
      exitCode: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      baseOffset: 0,
      logLines: [],
      partialLine: '',
      totalChars: 0,
      chunkSeq: 0,
      _waiters: new Set(),
      _child: child
    };

    const notifyWaiters = () => {
      for (const fn of [...entry._waiters]) {
        try { fn(); } catch {}
      }
    };

    const enforceBounds = () => {
      while (entry.logLines.length > MAX_BG_LOG_LINES || entry.totalChars > MAX_OUTPUT_BYTES) {
        const removed = entry.logLines.shift();
        if (removed === undefined) break;
        entry.totalChars -= removed.length;
        entry.baseOffset += 1;
      }
      if (entry.totalChars < 0) entry.totalChars = 0;
    };

    const appendChunk = chunk => {
      if (chunk === null || chunk === undefined) return;
      const raw = String(chunk);
      if (raw.length === 0) return;
      const clean = scrubSecrets(raw).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const combined = entry.partialLine + clean;
      const parts = combined.split('\n');
      entry.partialLine = parts.pop().slice(0, MAX_LINE_CHARS);
      for (const part of parts) {
        const line = part.slice(0, MAX_LINE_CHARS);
        entry.logLines.push(line);
        entry.totalChars += line.length;
      }
      enforceBounds();
      entry.chunkSeq += 1;
      notifyWaiters();
    };

    entry._notifyWaiters = notifyWaiters;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', appendChunk);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', appendChunk);
    child.on('error', err => {
      entry.status = 'FAILED';
      entry.endedAt = new Date().toISOString();
      appendChunk(`\n[error] ${err.message}\n`);
    });
    child.on('close', code => {
      if (entry.partialLine.length > 0) {
        const finalLine = entry.partialLine.slice(0, MAX_LINE_CHARS);
        entry.logLines.push(finalLine);
        entry.totalChars += finalLine.length;
        entry.partialLine = '';
        enforceBounds();
      }
      entry.exitCode = code;
      if (entry.status === 'RUNNING') {
        entry.status = code === 0 ? 'COMPLETED' : 'FAILED';
      }
      entry.endedAt = new Date().toISOString();
      entry.chunkSeq += 1;
      notifyWaiters();
    });

    processes.set(processId, entry);
    return safeProcessView(entry);
  }

  function safeProcessView(p) {
    return {
      processId: p.processId,
      label: p.label,
      executable: p.executable,
      args: p.args,
      cwd: p.cwd,
      pid: p.pid,
      status: p.status,
      exitCode: p.exitCode,
      startedAt: p.startedAt,
      endedAt: p.endedAt
    };
  }

  function stopBackgroundProcess(processId) {
    const entry = processes.get(processId);
    if (!entry) return { status: 'FAILED', reason: 'process_not_found' };
    try {
      if (entry._child?.stdin && !entry._child.stdin.destroyed) {
        entry._child.stdin.end();
      }
    } catch {}
    try {
      if (entry.status === 'RUNNING' && entry._child && !entry._child.killed) {
        entry.status = 'CANCELLED';
        entry._child.kill('SIGTERM');
      }
    } catch {}
    if (typeof entry._notifyWaiters === 'function') entry._notifyWaiters();
    return { status: 'CANCELLED', process: safeProcessView(entry) };
  }

  async function interactProcess(processId, { input = '', appendNewline = true, waitMs = DEFAULT_INTERACT_WAIT_MS } = {}) {
    const entry = processes.get(processId);
    if (!entry) throw new Error('process_not_found');
    if (typeof input !== 'string' || input.length > MAX_LINE_CHARS || input.includes('\0')) {
      throw new Error('invalid_terminal_input');
    }
    const parsedWait = (waitMs === undefined || waitMs === null || waitMs === '') ? DEFAULT_INTERACT_WAIT_MS : Number(waitMs);
    const effectiveWaitMs = Number.isFinite(parsedWait)
      ? Math.max(MIN_WAIT_MS, Math.min(MAX_WAIT_MS, Math.trunc(parsedWait)))
      : DEFAULT_INTERACT_WAIT_MS;

    if (entry.status !== 'RUNNING' || !entry._child?.stdin?.writable) {
      return {
        status: 'COMPLETED',
        processId: entry.processId,
        processStatus: entry.status,
        output: '',
        exited: entry.status !== 'RUNNING',
        exitCode: entry.exitCode,
        nextOffset: entry.baseOffset + entry.logLines.length,
        hasPartialLine: Boolean(entry.partialLine.length > 0)
      };
    }

    const startOffset = entry.baseOffset + entry.logLines.length;
    const startChunkSeq = entry.chunkSeq;
    const payload = appendNewline !== false ? `${input}\n` : input;
    try {
      entry._child.stdin.write(payload, () => {});
    } catch {}

    await new Promise(resolve => {
      if (entry.status !== 'RUNNING') {
        resolve();
        return;
      }
      const deadlineAt = Date.now() + effectiveWaitMs;
      let settled = false;
      let deadlineTimer = null;
      let coalesceTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        entry._waiters.delete(onNotify);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (coalesceTimer) clearTimeout(coalesceTimer);
        resolve();
      };

      const onNotify = () => {
        if (settled) return;
        if (entry.status !== 'RUNNING') {
          finish();
          return;
        }
        const hasNewOutput = (entry.baseOffset + entry.logLines.length) > startOffset || entry.chunkSeq !== startChunkSeq;
        if (hasNewOutput && !coalesceTimer) {
          const remaining = Math.max(0, deadlineAt - Date.now());
          const delay = Math.min(INTERACT_COALESCE_MS, remaining);
          if (delay <= 0) {
            finish();
          } else {
            coalesceTimer = setTimeout(finish, delay);
          }
        }
      };

      entry._waiters.add(onNotify);
      deadlineTimer = setTimeout(finish, effectiveWaitMs);
    });

    const startIdx = Math.max(0, startOffset - entry.baseOffset);
    const lines = entry.logLines.slice(startIdx);
    if (entry.partialLine.length > 0 && entry.chunkSeq !== startChunkSeq) {
      lines.push(entry.partialLine);
    }

    return {
      status: 'COMPLETED',
      processId: entry.processId,
      processStatus: entry.status,
      output: scrubSecrets(lines.join('\n')).slice(0, MAX_OUTPUT_BYTES),
      exited: entry.status !== 'RUNNING',
      exitCode: entry.exitCode,
      nextOffset: entry.baseOffset + entry.logLines.length,
      hasPartialLine: Boolean(entry.partialLine.length > 0)
    };
  }

  function getProcessLogs(processId, { offset = 0, length = 200 } = {}) {
    const entry = processes.get(processId);
    if (!entry) throw new Error('process_not_found');
    const finalizedEnd = entry.baseOffset + entry.logLines.length;
    const rawHasPartial = entry.partialLine.length > 0;
    const effectiveLines = rawHasPartial ? [...entry.logLines, entry.partialLine] : entry.logLines;
    const totalLines = entry.baseOffset + effectiveLines.length;

    const numOffset = (offset === undefined || offset === null || offset === '') ? 0 : Number(offset);
    const rawOffset = Number.isFinite(numOffset) ? Math.trunc(numOffset) : 0;
    const numLength = (length === undefined || length === null || length === '') ? 200 : Number(length);
    const clampedLength = Math.max(1, Math.min(MAX_BG_LOG_LINES, Number.isFinite(numLength) && numLength > 0 ? Math.trunc(numLength) : 200));

    let startGlobal;
    if (rawOffset < 0) {
      startGlobal = Math.max(entry.baseOffset, totalLines + rawOffset);
    } else {
      startGlobal = Math.max(entry.baseOffset, Math.min(totalLines, rawOffset));
    }
    const endGlobal = Math.min(totalLines, startGlobal + clampedLength);
    const sliced = effectiveLines
      .slice(startGlobal - entry.baseOffset, endGlobal - entry.baseOffset)
      .map(l => scrubSecrets(l));
    const nextOffset = Math.min(endGlobal, finalizedEnd);

    return {
      status: 'COMPLETED',
      processId: entry.processId,
      processStatus: entry.status,
      offset: startGlobal,
      nextOffset,
      totalLines,
      exited: entry.status !== 'RUNNING',
      exitCode: entry.exitCode,
      truncatedHead: entry.baseOffset > 0,
      hasPartialLine: Boolean(rawHasPartial && endGlobal > finalizedEnd),
      lines: sliced,
      chunk: sliced.join('\n')
    };
  }

  function closeSession(sessionId) {
    const existed = sessions.delete(sessionId);
    return { status: existed ? 'COMPLETED' : 'FAILED', closed: existed, sessionId };
  }

  function getStatus() {
    return {
      id: 'terminal',
      name: 'Terminal Agent',
      domain: 'terminal',
      available: true,
      workspaceRoot: rootDir,
      activeSessions: sessions.size,
      activeProcesses: [...processes.values()].filter(p => p.status === 'RUNNING').length,
      sessions: [...sessions.values()].map(s => ({
        sessionId: s.sessionId,
        label: s.label,
        cwd: s.cwd,
        createdAt: s.createdAt,
        lastCommandAt: s.lastCommandAt,
        commandCount: s.history.length
      })),
      processes: [...processes.values()].map(safeProcessView)
    };
  }

  async function executeAction(action, args = {}) {
    switch (action) {
      case 'status':
        return { status: 'COMPLETED', ...getStatus() };
      case 'create_session':
        return { status: 'COMPLETED', session: createSession(args) };
      case 'list_sessions':
        return { status: 'COMPLETED', sessions: getStatus().sessions };
      case 'cd':
        return changeDirectory(args.sessionId, args.cwd || args.path);
      case 'close_session':
        return closeSession(args.sessionId);
      case 'run_command':
        return runCommand(args);
      case 'start_process':
        return { status: 'COMPLETED', process: startBackgroundProcess(args) };
      case 'interact_process':
        return interactProcess(args.processId, args);
      case 'list_processes':
        return { status: 'COMPLETED', processes: getStatus().processes };
      case 'process_logs':
        return getProcessLogs(args.processId, args);
      case 'stop_process':
        return stopBackgroundProcess(args.processId);
      default:
        return { status: 'FAILED', reason: `unknown_terminal_action:${action}` };
    }
  }

  function cancelAll() {
    for (const p of processes.values()) {
      try {
        if (p._child?.stdin && !p._child.stdin.destroyed) {
          p._child.stdin.end();
        }
      } catch {}
      if (p.status === 'RUNNING' && p._child && !p._child.killed) {
        p.status = 'CANCELLED';
        try { p._child.kill('SIGTERM'); } catch {}
      }
      if (typeof p._notifyWaiters === 'function') p._notifyWaiters();
    }
  }

  return Object.freeze({
    id: 'terminal',
    name: 'Terminal Agent',
    domain: 'terminal',
    riskRanks: Object.freeze({
      status: 0,
      list_sessions: 0,
      list_processes: 0,
      process_logs: 1,
      create_session: 1,
      cd: 1,
      close_session: 1,
      run_command: 2,
      start_process: 2,
      interact_process: 2,
      stop_process: 2
    }),
    capabilities: [
      'status', 'create_session', 'list_sessions', 'cd', 'close_session',
      'run_command', 'start_process', 'interact_process', 'list_processes', 'process_logs', 'stop_process'
    ],
    getStatus,
    executeAction,
    cancelAll
  });
}

module.exports = {
  createTerminalAgent
};
