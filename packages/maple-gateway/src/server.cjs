#!/usr/bin/env node
'use strict';
// Standalone STDIO MCP gateway entrypoint (backward-compatible with ChatGPT tunnel & stdio clients).
// Delegates core dispatch, tool catalog, and native child lifecycle to gateway-runtime.cjs.
const readline = require('node:readline');
const { createGatewayRuntime } = require('./gateway-runtime.cjs');

process.stdout.on('error', () => {});

const runtime = createGatewayRuntime({
  onChildExit: (code, cleanup) => {
    process.exit(cleanup?.cleanupVerified ? (code === null ? 1 : code) : 2);
  }
});

const output = message => {
  if (!message || process.stdout.destroyed || !process.stdout.writable) return false;
  try {
    return process.stdout.write(JSON.stringify(message) + '\n');
  } catch {
    return false;
  }
};

const STDIO_CTX = Object.freeze({
  transport: 'stdio',
  clientId: 'local-stdio',
  sessionId: null,
  authenticated: true
});

let pending = 0;
let stdinClosed = false;

function maybeFinishOnClose() {
  if (stdinClosed && pending === 0) {
    runtime.shutdownSync();
    void runtime.closeBrowser();
    runtime.endChildStdin();
  }
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  if (Buffer.byteLength(line) > 1024 * 1024) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
  pending += 1;
  void runtime.handleMessage(msg, STDIO_CTX)
    .then(reply => { if (reply) output(reply); })
    .catch(() => {})
    .finally(() => {
      pending -= 1;
      maybeFinishOnClose();
    });
});

input.on('close', () => {
  stdinClosed = true;
  // End child stdin once all already-queued child messages have been written.
  runtime.endChildStdin();
  maybeFinishOnClose();
});

process.on('SIGINT', () => {
  void runtime.shutdown({ killChild: true }).then(r => process.exit(r?.cleanupVerified ? 0 : 2));
});
process.on('SIGTERM', () => {
  void runtime.shutdown({ killChild: true }).then(r => process.exit(r?.cleanupVerified ? 0 : 2));
});

process.stderr.write(
  `[Maple Dev] Gateway v${runtime.gatewayVersion} ready (gateway-scoped Rank-2 approval opt-in; requester NOT attested). ` +
  `basePolicy.write=${runtime.grants.write} basePolicy.test=${runtime.grants.test} ` +
  `basePolicy.commit=${runtime.grants.commit} basePolicy.push=${runtime.grants.push}\n`
);
