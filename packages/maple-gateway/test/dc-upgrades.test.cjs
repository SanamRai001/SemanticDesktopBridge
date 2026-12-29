'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');
const { applySmartEdit, detectEol, findClosestBlock } = require('../src/modules/ai-agent/smart-edit.cjs');
const {
  readDocumentFile,
  readDocxBuffer,
  readXlsxBuffer,
  readPdfBuffer,
  MAX_ENTRY_UNCOMPRESSED_BYTES
} = require('../src/modules/ai-agent/document-reader.cjs');
const { createSearchSessionManager, compileFileGlob } = require('../src/modules/ai-agent/search-sessions.cjs');
const { createTerminalAgent } = require('../src/modules/agents/terminal-agent.cjs');
const { createAgentOrchestrator } = require('../src/modules/agents/agent-orchestrator.cjs');
const { createReceiptStore } = require('../src/receipt-store.cjs');
const { createGatewayRuntime } = require('../src/gateway-runtime.cjs');
const { createHubTokenStore } = require('../src/hub-tokens.cjs');
const { createGrantStore } = require('../src/grant-store.cjs');
const { createPolicyStore } = require('../src/policy-store.cjs');
const { createTaskStore } = require('../src/task-store.cjs');
const { createTaskEngine } = require('../src/task-engine.cjs');
const { createExtensionBridge } = require('../src/modules/extension-bridge/extension-bridge.cjs');
const volumePolicy = require('../src/volume-policy.cjs');

// Synthetic secrets constructed dynamically so tests exercise scrubSecrets() without embedding literal tokens.
const FAKE_SK_SECRET = `sk-${'testdummy9876543210'}`;
const FAKE_MHUB_SECRET = `mhub_${'0123456789abcdef0123456789abcdef'}`;

function makeTempEnv(prefix = 'maple-dc-upgrades-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const repoDir = path.join(dir, 'workspace');
  const coordDir = path.join(dir, 'coord');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(coordDir, { recursive: true });
  return { dir, repoDir, coordDir };
}

function makeHub(repoDir, coordDir) {
  const receiptStore = createReceiptStore({ coordinationDir: coordDir });
  const terminalAgent = createTerminalAgent({ workspaceRoot: repoDir });
  const agentOrchestrator = createAgentOrchestrator({ terminalAgent, receiptStore });
  const hub = createUnifiedToolHub({
    workspaceRoot: repoDir,
    agentOrchestrator,
    receiptStore
  });
  return { hub, terminalAgent, agentOrchestrator, receiptStore };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const item of entries) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const rawBuf = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data), 'utf8');
    const method = item.method === 0 ? 0 : 8;
    const compBuf = method === 0 ? rawBuf : zlib.deflateRawSync(rawBuf);
    const sum = crc32(rawBuf);
    const useDD = item.useDataDescriptor === true;
    const flags = (useDD ? 0x08 : 0) | (item.encrypted ? 0x01 : 0);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(useDD ? 0 : sum, 14);
    lfh.writeUInt32LE(useDD ? 0 : compBuf.length, 18);
    lfh.writeUInt32LE(useDD ? 0 : rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const dd = useDD ? Buffer.alloc(16) : Buffer.alloc(0);
    if (useDD) {
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(sum, 4);
      dd.writeUInt32LE(compBuf.length, 8);
      dd.writeUInt32LE(rawBuf.length, 12);
    }

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(flags, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(sum, 16);
    cdh.writeUInt32LE(item.cdCompressedSize ?? compBuf.length, 20);
    cdh.writeUInt32LE(item.cdUncompressedSize ?? rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBuf, compBuf, dd);
    cdParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length + dd.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildPdfBuffer({ streams = [], encrypted = false } = {}) {
  const chunks = [Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n', 'latin1')];
  let objId = 3;
  for (const st of streams) {
    const raw = Buffer.isBuffer(st.data) ? st.data : Buffer.from(String(st.data || ''), 'latin1');
    const payload = st.flate ? zlib.deflateSync(raw) : raw;
    const filterDecl = st.flate
      ? (st.arrayFilter ? '/Filter [/FlateDecode] ' : '/Filter /FlateDecode ')
      : '';
    chunks.push(Buffer.from(`${objId} 0 obj << ${filterDecl}/Length ${payload.length} >>\nstream\n`, 'latin1'));
    chunks.push(payload);
    chunks.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
    objId += 1;
  }
  const encryptDecl = encrypted ? '/Encrypt 99 0 R ' : '';
  chunks.push(Buffer.from(`trailer << /Size ${objId} ${encryptDecl}>>\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
}

// =============================================================================
// M1: Smart Edit (maple_code_edit_file + smart-edit.cjs)
// =============================================================================

test('M1: maple_code_edit_file preserves CRLF and LF line endings when oldText/newText use opposite EOL', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m1-eol-');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    const crlfPath = path.join(repoDir, 'crlf.txt');
    const lfPath = path.join(repoDir, 'lf.txt');

    fs.writeFileSync(crlfPath, 'alpha\r\nbeta\r\ngamma\r\n', 'utf8');
    fs.writeFileSync(lfPath, 'one\ntwo\nthree\n', 'utf8');

    const crlfRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: { path: 'crlf.txt', oldText: 'beta\ngamma', newText: 'BETA\nGAMMA' },
      requester: 'test-m1'
    });
    assert.equal(crlfRes.ok, true);
    assert.equal(crlfRes.status, 'VERIFIED');
    assert.equal(crlfRes.data.eol, 'CRLF');
    assert.equal(crlfRes.data.replacements, 1);
    assert.deepEqual(crlfRes.data.matchLines, [2]);

    const afterCrlf = fs.readFileSync(crlfPath, 'utf8');
    assert.equal(afterCrlf, 'alpha\r\nBETA\r\nGAMMA\r\n');
    assert.equal(detectEol(afterCrlf), '\r\n');

    const lfRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: { path: 'lf.txt', oldText: 'two\r\nthree', newText: 'TWO\r\nTHREE' },
      requester: 'test-m1'
    });
    assert.equal(lfRes.ok, true);
    assert.equal(lfRes.data.eol, 'LF');
    const afterLf = fs.readFileSync(lfPath, 'utf8');
    assert.equal(afterLf, 'one\nTWO\nTHREE\n');
    assert.equal(afterLf.includes('\r'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: expectedReplacements enforces exact count and leaves disk untouched on mismatch', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m1-count-');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    const filePath = path.join(repoDir, 'multi.js');
    const original = [
      'function a() {',
      '  return "TARGET";',
      '}',
      'function b() {',
      '  return "TARGET";',
      '}'
    ].join('\n');
    fs.writeFileSync(filePath, original, 'utf8');

    for (const badCount of [1, 3]) {
      const res = await hub.executeTool({
        name: 'maple_code_edit_file',
        args: {
          path: 'multi.js',
          oldText: 'return "TARGET";',
          newText: 'return "REPLACED";',
          expectedReplacements: badCount
        },
        requester: 'test-m1'
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'FAILED');
      assert.equal(res.data.expectedReplacements, badCount);
      assert.equal(res.data.actualReplacements, 2);
      assert.deepEqual(res.data.matchLines, [2, 5]);
      assert.equal(res.data.closestMatch, null);
      assert.equal(fs.readFileSync(filePath, 'utf8'), original, 'file must not mutate on count mismatch');
    }

    const okRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: {
        path: 'multi.js',
        oldText: 'return "TARGET";',
        newText: 'return "REPLACED";',
        expectedReplacements: 2
      },
      requester: 'test-m1'
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 'VERIFIED');
    assert.equal(okRes.data.replacements, 2);
    assert.deepEqual(okRes.data.matchLines, [2, 5]);
    assert.equal(
      fs.readFileSync(filePath, 'utf8'),
      original.replace(/TARGET/g, 'REPLACED')
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: failed exact match returns diagnostic closestMatch without mutation and scrubs secrets', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m1-fuzzy-');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    const filePath = path.join(repoDir, 'config.js');
    const original = [
      'const header = "start";',
      'function connectGateway(host, port) {',
      `  const token = "${FAKE_SK_SECRET}";`,
      '  return `${host}:${port}`;',
      '}',
      'const footer = "end";'
    ].join('\n');
    fs.writeFileSync(filePath, original, 'utf8');

    // Near-miss needle (port -> timeout) that does not exist verbatim
    const missRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: {
        path: 'config.js',
        oldText: [
          'function connectGateway(host, port) {',
          `  const token = "${FAKE_SK_SECRET}";`,
          '  return `${host}:${timeout}`;',
          '}'
        ].join('\n'),
        newText: 'function connectGateway() {}'
      },
      requester: 'test-m1'
    });

    assert.equal(missRes.ok, false);
    assert.equal(missRes.status, 'FAILED');
    assert.equal(missRes.data.errorCode, 'oldText_not_found_in_file');
    assert.equal(missRes.data.actualReplacements, 0);
    assert.ok(missRes.data.closestMatch, 'expected closestMatch diagnostic');
    assert.equal(Number.isInteger(missRes.data.closestMatch.startLine), true);
    assert.equal(Number.isInteger(missRes.data.closestMatch.endLine), true);
    assert.ok(missRes.data.closestMatch.startLine >= 1 && missRes.data.closestMatch.endLine >= missRes.data.closestMatch.startLine);
    assert.ok(missRes.data.closestMatch.score > 0.5 && missRes.data.closestMatch.score < 1);
    assert.match(missRes.data.closestMatch.diffHint, /@@/);
    assert.equal(missRes.data.closestMatch.diffHint.includes(FAKE_SK_SECRET), false, 'closestMatch.diffHint must redact secrets');
    assert.equal(missRes.data.closestMatch.matchedText.includes(FAKE_SK_SECRET), false, 'closestMatch.matchedText must redact secrets');
    assert.match(missRes.data.closestMatch.diffHint, /<redacted>/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), original, 'closestMatch must never mutate target file');

    // Verify diff redacts secrets on successful exact edit as well
    const editRes = await hub.executeTool({
      name: 'maple_code_edit_file',
      args: {
        path: 'config.js',
        oldText: `  const token = "${FAKE_SK_SECRET}";`,
        newText: `  const token = "${FAKE_MHUB_SECRET}";`
      },
      requester: 'test-m1'
    });
    assert.equal(editRes.ok, true);
    assert.equal(editRes.data.diff.includes(FAKE_SK_SECRET), false);
    assert.equal(editRes.data.diff.includes(FAKE_MHUB_SECRET), false);
    assert.match(editRes.data.diff, /<redacted>/);

    // Direct helper check for >60-line needle clamping
    const longNeedle = Array.from({ length: 70 }, (_, idx) => `line_${idx}`).join('\n');
    const longFile = Array.from({ length: 70 }, (_, idx) => idx === 5 ? 'line_5_diff' : `line_${idx}`).join('\n');
    const clampedClosest = findClosestBlock(longFile, longNeedle, { relPath: 'long.txt' });
    assert.ok(clampedClosest && clampedClosest.score > 0.9);
    const badExpected = applySmartEdit({ fileText: 'abc', oldText: 'a', newText: 'b', expectedReplacements: 0 });
    assert.equal(badExpected.ok, false);
    assert.equal(badExpected.errorCode, 'invalid_expected_replacements');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M1: isSensitivePath and workspace boundary remain blocked on maple_code_edit_file', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m1-sec-');
  const outsideFile = path.join(dir, 'outside.txt');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    fs.writeFileSync(path.join(repoDir, '.env'), 'API_KEY=secret\n', 'utf8');
    fs.writeFileSync(outsideFile, 'outside content\n', 'utf8');

    for (const badPath of ['.env', '../outside.txt']) {
      const res = await hub.executeTool({
        name: 'maple_code_edit_file',
        args: { path: badPath, oldText: 'secret', newText: 'hacked' },
        requester: 'test-m1'
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'BLOCKED');
    }
    assert.equal(fs.readFileSync(path.join(repoDir, '.env'), 'utf8'), 'API_KEY=secret\n');
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside content\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// M2: Interactive Terminal Stdin & Paginated Logs
// =============================================================================

test('M2: live interactive node REPL via maple_terminal_bg_start/input/output/stop handles appendNewline, repeated prompts, and pagination', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m2-repl-');
  const { hub, terminalAgent } = makeHub(repoDir, coordDir);
  try {
    const startRes = await hub.executeTool({
      name: 'maple_terminal_bg_start',
      args: { label: 'Node REPL', executable: process.execPath, args: ['-i'] },
      requester: 'test-m2'
    });
    assert.equal(startRes.ok, true);
    const processId = startRes.data.process.processId;
    assert.ok(processId);

    // Send expression with appendNewline: true
    const eval1 = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '10 + 32', appendNewline: true, waitMs: 2500 },
      requester: 'test-m2'
    });
    assert.equal(eval1.ok, true);
    assert.equal(eval1.data.exited, false);
    assert.equal(eval1.data.exitCode, null);
    assert.equal(Number.isInteger(eval1.data.nextOffset), true);
    assert.match(eval1.data.output, /42/);

    // Send partial input with appendNewline: false, then complete with appendNewline: true
    const part1 = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '6 * ', appendNewline: false, waitMs: 250 },
      requester: 'test-m2'
    });
    assert.equal(part1.ok, true);
    assert.equal(part1.data.exited, false);

    const part2 = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '7 + 1', appendNewline: true, waitMs: 2000 },
      requester: 'test-m2'
    });
    assert.equal(part2.ok, true);
    assert.match(part2.data.output, /43/);

    // Repeated empty/prompt interactions must not stall or hang beyond bounded waitMs
    const t0 = Date.now();
    const empty1 = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '', appendNewline: true, waitMs: 250 },
      requester: 'test-m2'
    });
    const empty2 = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '', appendNewline: true, waitMs: 250 },
      requester: 'test-m2'
    });
    assert.equal(empty1.ok, true);
    assert.equal(empty2.ok, true);
    assert.ok(Date.now() - t0 < 3000, 'repeated empty prompt interactions should complete quickly without stalling');

    // Verify nextOffset consistency between interact and logs
    const logsFromNext = await hub.executeTool({
      name: 'maple_terminal_bg_output',
      args: { processId, offset: empty2.data.nextOffset, length: 50 },
      requester: 'test-m2'
    });
    assert.equal(logsFromNext.ok, true);
    assert.equal(logsFromNext.data.offset, empty2.data.nextOffset);

    // Cleanly exit REPL via .exit
    const exitRes = await hub.executeTool({
      name: 'maple_terminal_bg_input',
      args: { processId, input: '.exit', appendNewline: true, waitMs: 3000 },
      requester: 'test-m2'
    });
    assert.equal(exitRes.ok, true);
    assert.equal(exitRes.data.exited, true);
    assert.equal(exitRes.data.exitCode, 0);
  } finally {
    terminalAgent.cancelAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: maple_terminal_bg_output positive pagination, negative tail offset, and scrubSecrets', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m2-logs-');
  const { hub, terminalAgent } = makeHub(repoDir, coordDir);
  try {
    const script = `for (let i = 1; i <= 12; i++) console.log('line-' + i + ' ' + (i === 12 ? '${FAKE_SK_SECRET}' : 'ok'));`;
    const startRes = await hub.executeTool({
      name: 'maple_terminal_bg_start',
      args: { label: 'Log Emitter', executable: process.execPath, args: ['-e', script] },
      requester: 'test-m2'
    });
    assert.equal(startRes.ok, true);
    const processId = startRes.data.process.processId;

    // Wait for process exit cleanly
    let statusRes = null;
    for (let i = 0; i < 40; i += 1) {
      statusRes = await hub.executeTool({
        name: 'maple_terminal_bg_output',
        args: { processId, offset: 0, length: 200 },
        requester: 'test-m2'
      });
      if (statusRes.data.exited && statusRes.data.totalLines >= 12) break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(statusRes.data.exited, true);
    assert.equal(statusRes.data.totalLines, 12);

    const p1 = await hub.executeTool({
      name: 'maple_terminal_bg_output',
      args: { processId, offset: 0, length: 5 },
      requester: 'test-m2'
    });
    assert.equal(p1.data.offset, 0);
    assert.equal(p1.data.nextOffset, 5);
    assert.equal(p1.data.lines.length, 5);
    assert.match(p1.data.lines[0], /^line-1 /);
    assert.match(p1.data.lines[4], /^line-5 /);

    const p2 = await hub.executeTool({
      name: 'maple_terminal_bg_output',
      args: { processId, offset: p1.data.nextOffset, length: 5 },
      requester: 'test-m2'
    });
    assert.equal(p2.data.offset, 5);
    assert.equal(p2.data.nextOffset, 10);
    assert.equal(p2.data.lines.length, 5);
    assert.match(p2.data.lines[0], /^line-6 /);

    const tail = await hub.executeTool({
      name: 'maple_terminal_bg_output',
      args: { processId, offset: -3, length: 10 },
      requester: 'test-m2'
    });
    assert.equal(tail.data.offset, 9);
    assert.equal(tail.data.nextOffset, 12);
    assert.equal(tail.data.lines.length, 3);
    assert.match(tail.data.lines[0], /^line-10 /);
    assert.match(tail.data.lines[2], /^line-12 <redacted>$/);
    assert.equal(tail.data.chunk.includes(FAKE_SK_SECRET), false);
  } finally {
    terminalAgent.cancelAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M2: maple_terminal_bg_input enforces Rank 2 gating parity across HTTP, control-center-agent, and ExtensionBridge', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m2-rank-');
  const driveRoot = process.platform === 'win32' ? path.win32.parse(path.resolve(dir)).root : '/';
  const mockDrives = () => [{ root: driveRoot, driveType: volumePolicy.DRIVE_TYPE.FIXED, isReady: true }];
  let runtime = null;

  try {
    const { hub, terminalAgent } = makeHub(repoDir, coordDir);
    assert.equal(terminalAgent.riskRanks.interact_process, 2);
    assert.ok(terminalAgent.capabilities.includes('interact_process'));

    const bgStartDesc = hub.getToolDescriptor('maple_terminal_bg_start');
    const bgInputDesc = hub.getToolDescriptor('maple_terminal_bg_input');
    const bgOutDesc = hub.getToolDescriptor('maple_terminal_bg_output');
    assert.equal(bgInputDesc.riskRank, bgStartDesc.riskRank);
    assert.equal(bgInputDesc.riskRank, 2);
    assert.equal(bgInputDesc.requiresApproval, true);
    assert.equal(bgOutDesc.riskRank, 0);

    // Direct hub HTTP approval helper parity
    const startCheck = hub.checkHttpUnifiedApproval({ toolName: 'maple_terminal_bg_start', clientId: 'c1', args: {} });
    const inputCheck = hub.checkHttpUnifiedApproval({ toolName: 'maple_terminal_bg_input', clientId: 'c1', args: {} });
    assert.deepEqual(inputCheck, startCheck);
    assert.equal(inputCheck.allowed, false);
    assert.equal(inputCheck.reason, 'http_unified_write_requires_canonical_grant_tool');

    // ExtensionBridge blocks without explicit owner approval
    const bridge = createExtensionBridge({ coordinationDir: coordDir, unifiedToolHub: hub });
    const extBlocked = await bridge.executeToolRequest({
      session: { sessionId: 'ext_m2' },
      tool: 'maple_terminal_bg_input',
      args: { processId: 'proc_missing', input: 'ls' },
      siteId: 'chatgpt',
      ownerApproved: false
    });
    assert.equal(extBlocked.status, 'BLOCKED');
    assert.equal(extBlocked.reason, 'owner_approval_required_in_side_panel');

    // Live gateway-runtime HTTP & control-center-agent parity
    const tokenStore = createHubTokenStore({ storePath: path.join(coordDir, 'hub-clients.json'), coordinationDir: coordDir });
    const grantStore = createGrantStore({ storePath: path.join(coordDir, 'grants.json'), coordinationDir: coordDir });
    const policyStore = createPolicyStore({ storePath: path.join(coordDir, 'policy-store.json'), coordinationDir: coordDir, driveProbe: mockDrives });
    tokenStore.provisionClient({ clientId: 'http-client-m2', name: 'M2 Test Client' });

    let bindAgentDispatcher = null;
    runtime = createGatewayRuntime({
      onStderr: () => {},
      settingsPath: path.join(coordDir, 'settings.json'),
      tokenStore,
      grantStore,
      policyStore,
      driveProbe: mockDrives,
      httpDevWritesEnabled: true,
      onInternalDispatcher: fn => { bindAgentDispatcher = fn; }
    });
    runtime.setUnifiedToolHub(hub);

    const httpCtx = { transport: 'http', clientId: 'http-client-m2', sessionId: 'http-sess-m2', authenticated: true };
    const httpListReply = await runtime.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, httpCtx);
    const httpToolMap = new Map(httpListReply.result.tools.map(t => [t.name, t]));
    assert.equal(httpToolMap.has('maple_terminal_bg_start'), false);
    assert.equal(httpToolMap.has('maple_terminal_bg_input'), false);
    assert.equal(httpToolMap.has('maple_terminal_bg_stop'), false);
    assert.equal(httpToolMap.has('maple_terminal_bg_output'), true);
    assert.ok(httpToolMap.get('maple_terminal_bg_output').inputSchema.properties.offset);
    assert.ok(httpToolMap.get('maple_terminal_bg_output').inputSchema.properties.length);

    for (const blockedTool of ['maple_terminal_bg_start', 'maple_terminal_bg_input']) {
      const httpCall = await runtime.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: blockedTool,
          arguments: blockedTool === 'maple_terminal_bg_start'
            ? { executable: 'node', args: ['-i'] }
            : { processId: 'proc_fake', input: '1+1' }
        }
      }, httpCtx);
      assert.equal(httpCall.result.isError, true);
      const body = JSON.parse(httpCall.result.content[0].text);
      assert.equal(body.status, 'BLOCKED');
      assert.equal(body.reason, 'http_unified_write_requires_canonical_grant_tool');
    }

    const taskStore = createTaskStore({ coordinationDir: coordDir });
    const taskEngine = createTaskEngine({ taskStore, auditLogger: runtime.auditLogger });
    const createdTask = taskEngine.createTask(
      { goal: 'Test agent gating' },
      { ownerClientId: 'owner-control-center', source: 'control_center_chat' }
    ).task;
    const dispatchAgentTool = bindAgentDispatcher(taskEngine);

    const agentCall = await dispatchAgentTool({
      taskId: createdTask.taskId,
      ownerClientId: 'owner-control-center',
      method: 'tools/call',
      params: {
        name: 'maple_terminal_bg_input',
        arguments: { processId: 'proc_fake', input: '1+1' }
      }
    });
    assert.equal(agentCall.result.isError, true);
    const agentBody = JSON.parse(agentCall.result.content[0].text);
    assert.equal(agentBody.status, 'BLOCKED');
    assert.equal(agentBody.reason, 'agent_unified_write_requires_explicit_approval');
  } finally {
    if (runtime) await runtime.shutdown({ killChild: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// M3: Multi-Format & Tail File Reading
// =============================================================================

test('M3: negative startLine tail read and endLine validation on text files', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m3-tail-');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    const lines = Array.from({ length: 10 }, (_, idx) => `row-${idx + 1}`);
    fs.writeFileSync(path.join(repoDir, 'lines.txt'), lines.join('\n'), 'utf8');

    const tail5 = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'lines.txt', startLine: -5 },
      requester: 'test-m3'
    });
    assert.equal(tail5.ok, true);
    assert.equal(tail5.data.totalLines, 10);
    assert.equal(tail5.data.startLine, 6);
    assert.equal(tail5.data.endLine, 10);
    assert.match(tail5.data.content, /6: row-6/);
    assert.match(tail5.data.content, /10: row-10/);

    // Explicit endLine: null must behave as omitted rather than coercing to 0
    const nullEnd = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'lines.txt', startLine: -50, endLine: null },
      requester: 'test-m3'
    });
    assert.equal(nullEnd.ok, true);
    assert.equal(nullEnd.data.startLine, 1);
    assert.equal(nullEnd.data.endLine, 10);

    // Invalid endLine < 1 rejected
    const badEnd = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'lines.txt', startLine: 1, endLine: 0 },
      requester: 'test-m3'
    });
    assert.equal(badEnd.ok, false);
    assert.equal(badEnd.status, 'FAILED');
    assert.match(badEnd.error, /invalid_end_line/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M3: pure-Node .docx and .xlsx parsing (bit-3 data descriptors, STORED media skipped, scrubSecrets, tail read)', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m3-office-');
  try {
    const { hub } = makeHub(repoDir, coordDir);

    // .docx with header, document (with bit-3 data descriptor), and >8MiB STORED media entry that must be skipped
    const docxBuf = buildZipBuffer([
      {
        name: 'word/header1.xml',
        data: '<?xml version="1.0"?><w:hdr><w:p><w:r><w:t>Header Title</w:t></w:r></w:p></w:hdr>'
      },
      {
        name: 'word/document.xml',
        useDataDescriptor: true,
        data: [
          '<?xml version="1.0"?>',
          '<w:document><w:body>',
          '<w:p><w:r><w:t>Alpha &amp; Omega</w:t></w:r></w:p>',
          `<w:p><w:r><w:t>Token:</w:t><w:tab/><w:t>${FAKE_SK_SECRET}</w:t></w:r></w:p>`,
          '<w:p><w:r><w:t>Last Paragraph</w:t></w:r></w:p>',
          '</w:body></w:document>'
        ].join('')
      },
      {
        name: 'word/media/large-image.bin',
        method: 0,
        data: Buffer.alloc(MAX_ENTRY_UNCOMPRESSED_BYTES + 262144, 0x55)
      }
    ]);
    fs.writeFileSync(path.join(repoDir, 'spec.docx'), docxBuf);

    const docxRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'spec.docx' },
      requester: 'test-m3'
    });
    assert.equal(docxRes.ok, true);
    assert.equal(docxRes.data.format, 'docx');
    assert.match(docxRes.data.content, /Header Title/);
    assert.match(docxRes.data.content, /Alpha & Omega/);
    assert.match(docxRes.data.content, /Token:\t<redacted>/);
    assert.equal(docxRes.data.content.includes(FAKE_SK_SECRET), false);

    const docxTail = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'spec.docx', startLine: -1 },
      requester: 'test-m3'
    });
    assert.equal(docxTail.ok, true);
    assert.match(docxTail.data.content, /Last Paragraph/);

    // .xlsx with sharedStrings, workbook sheet names, inlineStr, numbers, booleans, and secrets
    const xlsxBuf = buildZipBuffer([
      {
        name: 'xl/workbook.xml',
        data: '<workbook><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Metrics" sheetId="2" r:id="rId2"/></sheets></workbook>'
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'
      },
      {
        name: 'xl/sharedStrings.xml',
        data: `<sst><si><t>Service</t></si><si><t>${FAKE_MHUB_SECRET}</t></si></sst>`
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Active</t></is></c><c r="C1" t="b"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>'
      },
      {
        name: 'xl/worksheets/sheet2.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>OK</v></c></row></sheetData></worksheet>'
      }
    ]);
    fs.writeFileSync(path.join(repoDir, 'report.xlsx'), xlsxBuf);

    const xlsxRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'report.xlsx' },
      requester: 'test-m3'
    });
    assert.equal(xlsxRes.ok, true);
    assert.equal(xlsxRes.data.format, 'xlsx');
    assert.match(xlsxRes.data.content, /--- Sheet: Summary ---/);
    assert.match(xlsxRes.data.content, /Service\tActive\tTRUE/);
    assert.match(xlsxRes.data.content, /<redacted>\t42/);
    assert.match(xlsxRes.data.content, /--- Sheet: Metrics ---/);
    assert.equal(xlsxRes.data.content.includes(FAKE_MHUB_SECRET), false);
    assert.equal(readXlsxBuffer(xlsxBuf).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M3: zip-bomb and decompressed size caps reject malicious archives cleanly', () => {
  // 1 MiB zeroed payload compresses to ~1 KiB (>100x ratio, >64 KiB threshold)
  const highRatioXml = Buffer.alloc(1024 * 1024, 0x41);
  const ratioBomb = buildZipBuffer([{ name: 'word/document.xml', data: highRatioXml }]);
  assert.throws(() => readDocxBuffer(ratioBomb), /zip_bomb_detected/);

  // >8 MiB uncompressed entry
  const oversizedXml = Buffer.alloc(MAX_ENTRY_UNCOMPRESSED_BYTES + 4096, 0x42);
  const sizeBomb = buildZipBuffer([{ name: 'word/document.xml', data: oversizedXml }]);
  assert.throws(() => readDocxBuffer(sizeBomb), /zip_bomb_detected|zip_entry_exceeds_size_limit/);
});

test('M3: .pdf text extraction (including FlateDecode), pdf_extractor_unavailable fallback, binary & sensitive blocks', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m3-pdf-');
  try {
    const { hub } = makeHub(repoDir, coordDir);

    // 1. Readable PDF with uncompressed and FlateDecode streams + secret
    const readablePdf = buildPdfBuffer({
      streams: [
        { data: 'BT /F1 12 Tf 72 720 Td (Hello PDF World) Tj ET', flate: false },
        { data: `BT /F1 12 Tf 72 700 Td (Flate Secret: ${FAKE_SK_SECRET}) Tj ET`, flate: true, arrayFilter: true }
      ]
    });
    fs.writeFileSync(path.join(repoDir, 'doc.pdf'), readablePdf);

    const pdfRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'doc.pdf' },
      requester: 'test-m3'
    });
    assert.equal(pdfRes.ok, true);
    assert.equal(pdfRes.data.format, 'pdf');
    assert.match(pdfRes.data.content, /Hello PDF World/);
    assert.match(pdfRes.data.content, /Flate Secret: <redacted>/);
    assert.equal(pdfRes.data.content.includes(FAKE_SK_SECRET), false);

    // 2. Encrypted PDF fallback
    const encryptedPdf = buildPdfBuffer({
      streams: [{ data: 'BT (Hidden) Tj ET', flate: false }],
      encrypted: true
    });
    fs.writeFileSync(path.join(repoDir, 'locked.pdf'), encryptedPdf);
    const encRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'locked.pdf' },
      requester: 'test-m3'
    });
    assert.equal(encRes.ok, false);
    assert.equal(encRes.status, 'UNAVAILABLE');
    assert.equal(encRes.error, 'pdf_extractor_unavailable');
    assert.equal(encRes.data.fallback, 'pdf_extractor_unavailable');
    assert.equal(encRes.data.reason, 'pdf_encrypted');

    // 3. Scanned / image-only PDF (no extractable text) fallback
    const scannedPdf = buildPdfBuffer({
      streams: [{ data: 'q 100 0 0 100 0 0 cm /Im1 Do Q', flate: false }]
    });
    fs.writeFileSync(path.join(repoDir, 'scanned.pdf'), scannedPdf);
    const scanRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'scanned.pdf' },
      requester: 'test-m3'
    });
    assert.equal(scanRes.ok, false);
    assert.equal(scanRes.status, 'UNAVAILABLE');
    assert.equal(scanRes.error, 'pdf_extractor_unavailable');
    assert.equal(scanRes.data.reason, 'pdf_no_extractable_text');
    assert.equal(readPdfBuffer(scannedPdf).errorCode, 'pdf_extractor_unavailable');

    // 4. Arbitrary binary with NUL bytes blocked
    fs.writeFileSync(path.join(repoDir, 'blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    const binRes = await hub.executeTool({
      name: 'maple_code_read_file',
      args: { path: 'blob.bin' },
      requester: 'test-m3'
    });
    assert.equal(binRes.ok, false);
    assert.match(binRes.error, /binary_file_not_readable_as_text/);

    // 5. Sensitive paths blocked for both text and document reader
    for (const sens of ['.env', 'id_rsa', 'cert.pem', 'hub-clients.json']) {
      const p = path.join(repoDir, sens);
      fs.writeFileSync(p, 'TOP_SECRET=1\n', 'utf8');
      const r = await hub.executeTool({
        name: 'maple_code_read_file',
        args: { path: sens },
        requester: 'test-m3'
      });
      assert.equal(r.ok, false);
      assert.equal(r.status, 'BLOCKED');
    }
    const sensPdf = path.join(repoDir, 'cert.pem');
    assert.throws(() => readDocumentFile(sensPdf), /sensitive_file_access_blocked/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// M4: Paginated Search (maple_code_search + search-sessions.cjs)
// =============================================================================

test('M4: maple_code_search supports content/files, regex, ignoreCase, fileGlob, contextLines, pagination, sensitive exclusion, scrubSecrets, and containment', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-m4-search-');
  const outsideFile = path.join(dir, 'outside-secret.txt');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    fs.mkdirSync(path.join(repoDir, 'src', 'nested'), { recursive: true });
    fs.writeFileSync(outsideFile, 'needle outside boundary\n', 'utf8');

    // Sensitive files that must never appear in results
    fs.writeFileSync(path.join(repoDir, '.env'), 'needle_sensitive=1\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'id_rsa'), 'needle_sensitive_key\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'hub-clients.json'), '{"needle":"secret"}\n', 'utf8');

    fs.writeFileSync(
      path.join(repoDir, 'src', 'alpha.js'),
      [
        'before-line',
        `const alphaNeedle = "${FAKE_SK_SECRET}";`,
        'after-line',
        'const AlphaCase = 2;'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(repoDir, 'src', 'nested', 'beta.js'),
      [
        'needle-one',
        'needle-two',
        'needle-three',
        'needle-four',
        'needle-five'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(repoDir, 'src', 'readme.md'), 'Needle in markdown\n', 'utf8');

    // 1. Content mode with contextLines, ignoreCase default true, scrubSecrets, and sensitive exclusion
    const c1 = await hub.executeTool({
      name: 'maple_code_search',
      args: { query: 'Needle', fileGlob: '*.js', contextLines: 1, limit: 2 },
      requester: 'test-m4'
    });
    assert.equal(c1.ok, true);
    assert.equal(c1.data.searchType, 'content');
    assert.ok(['rg', 'node'].includes(c1.data.engine));
    assert.ok(c1.data.totalMatches >= 6);
    assert.equal(c1.data.matchCount, 2);
    assert.equal(c1.data.hasMore, true);
    assert.equal(c1.data.nextOffset, 2);
    assert.ok(c1.data.sessionId);

    const alphaHit = c1.data.matches.find(m => m.path.endsWith('alpha.js'));
    assert.ok(alphaHit);
    assert.equal(alphaHit.text.includes(FAKE_SK_SECRET), false, 'search match must redact secrets');
    assert.match(alphaHit.text, /<redacted>/);
    assert.deepEqual(alphaHit.contextBefore, ['before-line']);
    assert.deepEqual(alphaHit.contextAfter, ['after-line']);

    // Paginate next page via sessionId
    const c2 = await hub.executeTool({
      name: 'maple_code_search',
      args: { sessionId: c1.data.sessionId, offset: c1.data.nextOffset, limit: 10 },
      requester: 'test-m4'
    });
    assert.equal(c2.ok, true);
    assert.equal(c2.data.offset, 2);
    assert.equal(c2.data.hasMore, false);
    assert.equal(c2.data.nextOffset, null);
    assert.equal(c2.data.matchCount, c1.data.totalMatches - 2);
    const allCombined = [...c1.data.matches, ...c2.data.matches];
    assert.equal(allCombined.some(m => /(\.env|id_rsa|hub-clients\.json)/.test(m.path)), false);
    assert.equal(allCombined.some(m => m.path.endsWith('.md')), false, 'fileGlob *.js must exclude .md');

    // 2. Case-sensitive regex search
    const regexRes = await hub.executeTool({
      name: 'maple_code_search',
      args: { query: 'AlphaCase\\s*=\\s*\\d+', regex: true, ignoreCase: false },
      requester: 'test-m4'
    });
    assert.equal(regexRes.ok, true);
    assert.equal(regexRes.data.totalMatches, 1);
    assert.equal(regexRes.data.matches[0].line, 4);

    // 3. Files mode
    const filesRes = await hub.executeTool({
      name: 'maple_code_search',
      args: { query: 'beta', searchType: 'files', fileGlob: 'src/**/*.js' },
      requester: 'test-m4'
    });
    assert.equal(filesRes.ok, true);
    assert.equal(filesRes.data.searchType, 'files');
    assert.deepEqual(filesRes.data.matches, [{ path: 'src/nested/beta.js' }]);

    // 4. Reject invalid fileGlob (leading ! or -) and workspace escape
    for (const badGlob of ['!*.js', '-e']) {
      const badGlobRes = await hub.executeTool({
        name: 'maple_code_search',
        args: { query: 'needle', fileGlob: badGlob },
        requester: 'test-m4'
      });
      assert.equal(badGlobRes.ok, false);
      assert.match(badGlobRes.error, /invalid_file_glob/);
    }

    const escapeRes = await hub.executeTool({
      name: 'maple_code_search',
      args: { query: 'needle', path: '../outside-secret.txt' },
      requester: 'test-m4'
    });
    assert.equal(escapeRes.ok, false);
    assert.equal(escapeRes.status, 'BLOCKED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('M4: search-sessions enforces TTL expiry, max-20 LRU eviction, workspace mismatch rejection, and rg/node fallback parity', () => {
  const { dir, repoDir } = makeTempEnv('maple-m4-mgr-');
  const otherWorkspace = path.join(dir, 'other-workspace');
  fs.mkdirSync(otherWorkspace, { recursive: true });
  try {
    fs.mkdirSync(path.join(repoDir, 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'pkg', 'a.js'), 'const matchA = 1;\nconst matchB = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'pkg', 'b.txt'), 'MATCHC\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, '.env'), 'matchA=secret\n', 'utf8');

    // 1. Parity between rg (if installed) and pure-Node recursive fallback
    const rgMgr = createSearchSessionManager({ forceNodeFallback: false });
    const nodeMgr = createSearchSessionManager({ forceNodeFallback: true });

    const rgContent = rgMgr.search({ rootDir: repoDir, query: 'match', contextLines: 1 });
    const nodeContent = nodeMgr.search({ rootDir: repoDir, query: 'match', contextLines: 1 });
    assert.equal(nodeContent.engine, 'node');
    assert.deepEqual(
      nodeContent.matches.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
      rgContent.matches.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
    );

    const rgFiles = rgMgr.search({ rootDir: repoDir, query: 'pkg/', searchType: 'files', fileGlob: '*.js' });
    const nodeFiles = nodeMgr.search({ rootDir: repoDir, query: 'pkg/', searchType: 'files', fileGlob: '*.js' });
    assert.deepEqual(nodeFiles.matches, rgFiles.matches);
    assert.deepEqual(nodeFiles.matches, [{ path: 'pkg/a.js' }]);

    // 2. Cross-workspace sessionId rejection
    assert.throws(
      () => nodeMgr.search({ rootDir: otherWorkspace, sessionId: nodeContent.sessionId }),
      /search_session_workspace_mismatch/
    );

    // 3. TTL expiry (5 min = 300000ms) and max-20 LRU eviction via injectable clock
    let clock = 1_000_000;
    const ttlMgr = createSearchSessionManager({
      ttlMs: 5 * 60 * 1000,
      maxSessions: 20,
      now: () => clock,
      forceNodeFallback: true
    });

    const createdIds = [];
    for (let i = 0; i < 20; i += 1) {
      clock += 10;
      const r = ttlMgr.search({ rootDir: repoDir, query: 'match' });
      createdIds.push(r.sessionId);
    }
    assert.equal(ttlMgr.getSessionCount(), 20);

    // Touch session[0] so session[1] becomes the least recently accessed
    clock += 10;
    ttlMgr.search({ rootDir: repoDir, sessionId: createdIds[0], offset: 0, limit: 1 });

    // Adding 21st session must evict createdIds[1] while keeping createdIds[0]
    clock += 10;
    const s21 = ttlMgr.search({ rootDir: repoDir, query: 'match' });
    assert.equal(ttlMgr.getSessionCount(), 20);
    assert.equal(ttlMgr.hasSession(createdIds[1]), false, 'least recently accessed session should be evicted');
    assert.equal(ttlMgr.hasSession(createdIds[0]), true, 'recently accessed session should remain');
    assert.equal(ttlMgr.hasSession(s21.sessionId), true);

    // Advance clock past 5-min TTL -> all sessions expire
    clock += 5 * 60 * 1000;
    assert.equal(ttlMgr.getSessionCount(), 0);
    assert.throws(
      () => ttlMgr.search({ rootDir: repoDir, sessionId: s21.sessionId }),
      /search_session_not_found_or_expired/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// =============================================================================
// Gate 2 Empirical Challenger Regressions
// =============================================================================

test('Regression (M3): XLSX giant/out-of-bounds column refs (ZZZZZZZZZZ1, XFE1) are skipped without OOM/hang', () => {
  const giantColXlsx = buildZipBuffer([
    {
      name: 'xl/workbook.xml',
      data: '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: '<worksheet><sheetData><row r="1"><c r="ZZZZZZZZZZ1"><v>1</v></c><c r="XFE1"><v>99</v></c><c r="A1"><v>42</v></c></row></sheetData></worksheet>'
    }
  ]);

  const t0 = Date.now();
  const res = readXlsxBuffer(giantColXlsx);
  assert.ok(Date.now() - t0 < 500, 'giant column ref must be skipped immediately without OOM or hang');
  assert.equal(res.ok, true);
  assert.equal(res.format, 'xlsx');
  assert.match(res.text, /^--- Sheet: Sheet1 ---\n42$/);
});

test('Regression (M3): unencrypted PDF with /Encrypt inside literal string or comment extracts text normally while real /Encrypt still blocks', () => {
  const rawPdf = Buffer.from([
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '5 0 obj << /Title (How /Encrypt works in PDF) >> endobj',
    '% /Encrypt comment',
    '3 0 obj << /Length 44 >>',
    'stream',
    'BT /F1 12 Tf 72 720 Td (Hello PDF World) Tj ET',
    'endstream',
    'endobj',
    'trailer << /Size 6 >>',
    '%%EOF'
  ].join('\n'), 'latin1');

  const okRes = readPdfBuffer(rawPdf);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.format, 'pdf');
  assert.ok(okRes.text.includes('Hello PDF World'));

  const realEncrypted = buildPdfBuffer({
    streams: [{ data: 'BT (Hidden) Tj ET', flate: false }],
    encrypted: true
  });
  const blockedRes = readPdfBuffer(realEncrypted);
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.errorCode, 'pdf_extractor_unavailable');
  assert.equal(blockedRes.reason, 'pdf_encrypted');
});

test('Regression (M4): pure-Node and default search reject nested & chained-quantifier ReDoS regex fast while allowing safe regex', () => {
  const { dir, repoDir } = makeTempEnv('maple-m4-redos-');
  try {
    fs.writeFileSync(
      path.join(repoDir, 'sample.txt'),
      ['foo123', 'bar456', 'prefix foo mid bar', 'key_a:val_b:tag_c', '10.20.30.40'].join('\n') + '\n',
      'utf8'
    );

    const evilPatterns = [
      '(a+)+$',
      '.*.*.*.*.*.*.*.*.*.*x',
      'a*a*a*a*a*a*a*a*a*a*a*a*b',
      'a*b*a*b*a*c'
    ];
    const safePatterns = [
      { query: '(foo|bar)+', expected: 3 },
      { query: '.*foo.*bar', expected: 1 },
      { query: '\\w+:\\w+:\\w+', expected: 1 },
      { query: '(\\d+\\.){3}\\d+', expected: 1 }
    ];

    for (const forceNodeFallback of [true, false]) {
      const mgr = createSearchSessionManager({ forceNodeFallback });
      for (const evil of evilPatterns) {
        const t0 = Date.now();
        assert.throws(
          () => mgr.search({ rootDir: repoDir, query: evil, regex: true }),
          /unsafe_search_regex|invalid_search_regex/
        );
        assert.ok(Date.now() - t0 < 500, `ReDoS regex rejection must be fast for ${evil}`);
      }

      for (const sp of safePatterns) {
        const safeRes = mgr.search({ rootDir: repoDir, query: sp.query, regex: true });
        assert.equal(safeRes.totalMatches, sp.expected, `safe regex ${sp.query} should match`);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression (M4): compileFileGlob and search resist wildcard backtracking ReDoS', () => {
  const { dir, repoDir } = makeTempEnv('maple-m4-glob-redos-');
  try {
    const evilGlob = '*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b';
    const matcher = compileFileGlob(evilGlob);
    const t0 = Date.now();
    const matched = matcher.matches(`${'a'.repeat(30)}c`);
    assert.equal(matched, false);
    assert.ok(Date.now() - t0 < 100, 'compileFileGlob wildcard matching must complete in < 100ms');

    fs.writeFileSync(path.join(repoDir, `${'a'.repeat(30)}c`), 'alpha\n', 'utf8');
    const mgr = createSearchSessionManager({ forceNodeFallback: true });
    const t1 = Date.now();
    const searchRes = mgr.search({
      rootDir: repoDir,
      query: 'a',
      fileGlob: evilGlob,
      searchType: 'files'
    });
    assert.equal(searchRes.totalMatches, 0);
    assert.ok(Date.now() - t1 < 500, 'search with pathological fileGlob must not hang');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Regression (M1 & Hub integer args): rejects non-integer boolean/string coercion across tool handlers without mutating files', async () => {
  const { dir, repoDir, coordDir } = makeTempEnv('maple-int-coerce-');
  try {
    const { hub } = makeHub(repoDir, coordDir);
    const targetFile = path.join(repoDir, 'edit.txt');
    const original = 'hello world\nsecond line\n';
    fs.writeFileSync(targetFile, original, 'utf8');

    for (const badExpected of [true, '1']) {
      const res = await hub.executeTool({
        name: 'maple_code_edit_file',
        args: {
          path: 'edit.txt',
          oldText: 'hello world',
          newText: 'hello maple',
          expectedReplacements: badExpected
        },
        requester: 'test-regression'
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'FAILED');
      assert.equal(res.data.errorCode, 'invalid_expected_replacements');
      assert.equal(fs.readFileSync(targetFile, 'utf8'), original, 'file must stay untouched on non-integer expectedReplacements');
    }

    const intCases = [
      { name: 'maple_code_read_file', args: { path: 'edit.txt', startLine: true }, err: /invalid_start_line/ },
      { name: 'maple_code_read_file', args: { path: 'edit.txt', endLine: true }, err: /invalid_end_line/ },
      { name: 'maple_code_search', args: { query: 'hello', offset: true }, err: /invalid_search_offset/ },
      { name: 'maple_code_search', args: { query: 'hello', limit: true }, err: /invalid_search_limit/ },
      { name: 'maple_code_search', args: { query: 'hello', contextLines: true }, err: /invalid_search_context_lines/ },
      { name: 'maple_terminal_bg_input', args: { processId: 'proc_missing', input: 'x', waitMs: true }, err: /invalid_wait_ms/ },
      { name: 'maple_terminal_bg_output', args: { processId: 'proc_missing', offset: true }, err: /invalid_log_offset/ },
      { name: 'maple_terminal_bg_output', args: { processId: 'proc_missing', length: true }, err: /invalid_log_length/ }
    ];

    for (const tc of intCases) {
      const res = await hub.executeTool({ name: tc.name, args: tc.args, requester: 'test-regression' });
      assert.equal(res.ok, false, `${tc.name} should reject boolean arg`);
      assert.equal(res.status, 'FAILED', `${tc.name} should fail on invalid integer arg`);
      assert.match(res.error, tc.err);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
