'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');

const { createStdioHttpProxy } = require('../src/stdio-http-proxy.cjs');

test('stdio-http-proxy auto-reinitializes once on 404 session_not_found and resets session on new initialize', async () => {
  let validSession = null;
  let sessionCounter = 0;
  let initCalls = 0;
  let expiredOnce = false;

  const srv = http.createServer((req, res) => {
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (msg.method === 'initialize') {
        assert.equal(req.headers['mcp-session-id'], undefined, 'initialize must not send stale session id');
        initCalls += 1;
        sessionCounter += 1;
        validSession = `sess_${sessionCounter}`;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': validSession,
          'MCP-Protocol-Version': '2025-03-26'
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26' } }));
        return;
      }
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (req.headers['mcp-session-id'] !== validSession) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'session_not_found' }));
        return;
      }
      if (!expiredOnce && msg.method === 'tools/list') {
        // Simulate server-side 30m TTL eviction on first tools/list
        expiredOnce = true;
        validSession = null;
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'session_not_found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'maple_status' }] } }));
    });
  });

  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  const input = new PassThrough();
  const output = new PassThrough();
  const replies = [];
  let buf = '';
  output.on('data', chunk => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      replies.push(JSON.parse(buf.slice(0, nl)));
      buf = buf.slice(nl + 1);
    }
  });

  const proxy = createStdioHttpProxy({
    url: `http://127.0.0.1:${port}/mcp`,
    token: 'test-token-123',
    input,
    output
  });
  const { done } = proxy.start();

  try {
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    // Second explicit initialize must NOT carry stale session id
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: {} }) + '\n');
    input.end();
    await done;

    assert.equal(replies.length, 3);
    assert.equal(replies[0].id, 1);
    assert.equal(replies[1].id, 2);
    assert.equal(replies[1].result.tools[0].name, 'maple_status');
    assert.equal(replies[2].id, 3);
    assert.equal(initCalls, 3); // initial + auto-recovery after 404 + explicit re-init
  } finally {
    await new Promise(r => srv.close(() => r()));
  }
});
