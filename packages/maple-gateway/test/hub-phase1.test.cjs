'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  createGatewayRuntime,
  checkHttpPhase1Policy,
  CHILD_MAX_LINE_BYTES
} = require('../src/gateway-runtime.cjs');
const { createHubHttpServer } = require('../src/hub-http.cjs');
const {
  createHubTokenStore,
  verifyOwnerOnlyAcl,
  writeProtectedTokenFile
} = require('../src/hub-tokens.cjs');
const {
  loadAutonomyConfig,
  saveAutonomyMode
} = require('../src/autonomy-config.cjs');
const { validateLoopbackUrl } = require('../src/stdio-http-proxy.cjs');

function rawHttpRequest({ port, method = 'POST', urlPath = '/mcp', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('hub-tokens enforces hashed storage, Windows NTFS owner-only ACLs, constant-time auth, and revocation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-hub-tok-'));
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenFile = path.join(dir, 'claude.token');

  try {
    const store = createHubTokenStore({ storePath });
    const c1 = store.provisionClient({ clientId: 'claude-desktop', name: 'Claude Desktop' });
    const c2 = store.provisionClient({ clientId: 'gemini-cli', name: 'Gemini CLI' });
    assert.ok(c1.token.startsWith('maple_hub_'));
    assert.notEqual(c1.token, c2.token);

    // Plaintext tokens must NEVER be stored on disk in hub-clients.json
    const rawDisk = fs.readFileSync(storePath, 'utf8');
    assert.equal(rawDisk.includes(c1.token), false, 'plaintext token must not appear in hub-clients.json');
    assert.equal(rawDisk.includes(c2.token), false, 'plaintext token must not appear in hub-clients.json');

    // Verify Windows NTFS owner-only ACL on store file and protected token file
    writeProtectedTokenFile(tokenFile, c1.token);
    const aclStore = verifyOwnerOnlyAcl(storePath);
    assert.equal(aclStore.ok, true, `store ACL check failed: ${JSON.stringify(aclStore)}`);
    const aclTokenFile = verifyOwnerOnlyAcl(tokenFile);
    assert.equal(aclTokenFile.ok, true, `tokenFile ACL check failed: ${JSON.stringify(aclTokenFile)}`);

    // Authentication checks
    assert.deepEqual(store.authenticateHeader(`Bearer ${c1.token}`), { ok: true, clientId: 'claude-desktop', name: 'Claude Desktop' });
    assert.deepEqual(store.authenticateHeader(`Bearer ${c2.token}`), { ok: true, clientId: 'gemini-cli', name: 'Gemini CLI' });
    assert.equal(store.authenticateHeader(undefined).ok, false);
    assert.equal(store.authenticateHeader('Basic abc123').ok, false);
    assert.equal(store.authenticateHeader('Bearer maple_hub_00000000000000000000000000000000').ok, false);

    // Revocation immediately invalidates token
    const rev = store.revokeClient('gemini-cli');
    assert.equal(rev.status, 'REVOKED');
    assert.equal(store.authenticateHeader(`Bearer ${c2.token}`).ok, false);
    assert.equal(store.isClientActive('gemini-cli'), false);
    assert.equal(store.authenticateHeader(`Bearer ${c1.token}`).ok, true);
    assert.equal(store.isClientActive('claude-desktop'), true);

    // Token rotation (replace: true) immediately invalidates old token and activates new token
    const rotated = store.provisionClient({ clientId: 'claude-desktop', name: 'Claude Desktop', replace: true });
    assert.notEqual(rotated.token, c1.token);
    assert.equal(store.authenticateHeader(`Bearer ${c1.token}`).ok, false, 'old token must be rejected immediately after rotation');
    assert.equal(store.authenticateHeader(`Bearer ${rotated.token}`).ok, true, 'rotated token must succeed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hub enforces loopback-only binding and proxy rejects non-loopback URLs', () => {
  const dummyRuntime = { handleMessage: async () => null, gatewayVersion: '0.3.1' };
  const dummyStore = { authenticateHeader: () => ({ ok: false, reason: 'nope' }) };

  assert.throws(
    () => createHubHttpServer({ runtime: dummyRuntime, tokenStore: dummyStore, host: '0.0.0.0', port: 0 }),
    /loopback_only_binding_required/
  );
  assert.throws(
    () => validateLoopbackUrl('http://192.168.1.50:47821/mcp'),
    /non_loopback_hub_url_rejected/
  );
  assert.throws(
    () => validateLoopbackUrl('https://127.0.0.1:47821/mcp'),
    /non_loopback_hub_url_rejected/
  );
  assert.equal(validateLoopbackUrl('http://127.0.0.1:47821/mcp').hostname, '127.0.0.1');
});

test('isolated Single Maple Hub serves two concurrent clients, enforces Phase 1 security boundary, SSE, proxy, and clean shutdown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-hub-e2e-'));
  const prevEnv = {
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    MAPLE_LONG_TASKS: process.env.MAPLE_LONG_TASKS,
    MAPLE_DURABLE_JOBS: process.env.MAPLE_DURABLE_JOBS,
    MAPLE_OWNER_TRANSPORT_GRANT: process.env.MAPLE_OWNER_TRANSPORT_GRANT,
    MAPLE_FEEDBACK_ENABLED: process.env.MAPLE_FEEDBACK_ENABLED,
    MAPLE_FEEDBACK_READ_ENABLED: process.env.MAPLE_FEEDBACK_READ_ENABLED,
    MAPLE_AUDIT_DIR: process.env.MAPLE_AUDIT_DIR
  };
  const auditDir = path.join(dir, 'audit');
  process.env.LOCALAPPDATA = dir;
  process.env.MAPLE_LONG_TASKS = '1';
  process.env.MAPLE_DURABLE_JOBS = '1';
  process.env.MAPLE_OWNER_TRANSPORT_GRANT = '0';
  process.env.MAPLE_FEEDBACK_ENABLED = '1';
  process.env.MAPLE_FEEDBACK_READ_ENABLED = '1';
  process.env.MAPLE_AUDIT_DIR = auditDir;

  const storePath = path.join(dir, 'Maple', 'hub-clients.json');
  const tokenStore = createHubTokenStore({ storePath });
  const clientA = tokenStore.provisionClient({ clientId: 'claude-desktop', name: 'Claude Desktop' });
  const clientB = tokenStore.provisionClient({ clientId: 'gemini-cli', name: 'Gemini CLI' });
  const tokenFileA = path.join(dir, 'claude-desktop.token');
  writeProtectedTokenFile(tokenFileA, clientA.token);

  const runtime = createGatewayRuntime({ onStderr: () => {} });
  const hub = createHubHttpServer({ runtime, tokenStore, host: '127.0.0.1', port: 0, maxBodyBytes: 8192 });
  const addr = await hub.listen();

  try {
    // 1. Health endpoint
    const health = await rawHttpRequest({ port: addr.port, method: 'GET', urlPath: '/health', headers: { Host: `127.0.0.1:${addr.port}` } });
    assert.equal(health.statusCode, 200);
    assert.equal(JSON.parse(health.body).transport, 'streamable-http');

    // 2. Host & Origin DNS-rebinding rejection
    const badHost = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: 'evil.example:80', Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(badHost.statusCode, 403);

    const badOrigin = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Origin: 'https://evil.example', Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(badOrigin.statusCode, 403);

    // L1: Cross-port loopback Origin must also be rejected unless explicitly allowlisted
    const crossPortOrigin = await rawHttpRequest({
      port: addr.port, method: 'GET', urlPath: '/health',
      headers: { Host: `127.0.0.1:${addr.port}`, Origin: `http://localhost:${addr.port === 3000 ? 3001 : 3000}` }
    });
    assert.equal(crossPortOrigin.statusCode, 403);

    // Matching-port loopback Origin is accepted
    const samePortOrigin = await rawHttpRequest({
      port: addr.port, method: 'GET', urlPath: '/health',
      headers: { Host: `127.0.0.1:${addr.port}`, Origin: `http://127.0.0.1:${addr.port}` }
    });
    assert.equal(samePortOrigin.statusCode, 200);

    // 3. Missing & invalid Bearer token rejection
    const noAuth = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(noAuth.statusCode, 401);
    assert.match(String(noAuth.headers['www-authenticate'] || ''), /^Bearer /);

    const badAuth = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: 'Bearer maple_hub_invalidtoken0000000000000000000000', 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(badAuth.statusCode, 401);

    // 4. Content-Type, malformed JSON, unsupported protocol version, and payload-size limit
    const badCt = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'text/plain' },
      body: '{}'
    });
    assert.equal(badCt.statusCode, 415);

    const badJson = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json' },
      body: '{not-json'
    });
    assert.equal(badJson.statusCode, 400);
    assert.equal(JSON.parse(badJson.body).error.code, -32700);

    const badProto = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json', 'MCP-Protocol-Version': '1999-01-01' },
      body: '{}'
    });
    assert.equal(badProto.statusCode, 400);

    const tooBig = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(10000) } })
    });
    assert.equal(tooBig.statusCode, 413);

    // 5. Initialize TWO independent clients on the ONE hub
    const mcpPost = (token, msg, sessionId = null, proto = '2025-11-25') => rawHttpRequest({
      port: addr.port,
      method: 'POST',
      urlPath: '/mcp',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        ...(proto ? { 'MCP-Protocol-Version': proto } : {})
      },
      body: JSON.stringify(msg)
    });

    const initA = await mcpPost(clientA.token, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-desktop', version: '1.0' } }
    }, null, null);
    assert.equal(initA.statusCode, 200);
    const sessionA = initA.headers['mcp-session-id'];
    assert.ok(sessionA, 'Client A must receive Mcp-Session-Id');
    assert.equal(initA.headers['mcp-protocol-version'], '2025-11-25');

    const initB = await mcpPost(clientB.token, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'gemini-cli', version: '1.0' } }
    }, null, null);
    assert.equal(initB.statusCode, 200);
    const sessionB = initB.headers['mcp-session-id'];
    assert.ok(sessionB && sessionB !== sessionA, 'Client B must receive distinct Mcp-Session-Id');
    assert.equal(initB.headers['mcp-protocol-version'], '2025-03-26');

    // Notifications return 202 Accepted
    const notifA = await mcpPost(clientA.token, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionA, '2025-11-25');
    assert.equal(notifA.statusCode, 202);
    const notifB = await mcpPost(clientB.token, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionB, '2025-03-26');
    assert.equal(notifB.statusCode, 202);

    // Optional GET /mcp SSE stream
    const sseOk = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/mcp',
        method: 'GET',
        headers: {
          Host: `127.0.0.1:${addr.port}`,
          Authorization: `Bearer ${clientA.token}`,
          Accept: 'text/event-stream',
          'Mcp-Session-Id': sessionA
        }
      }, res => {
        res.once('data', chunk => {
          const text = chunk.toString('utf8');
          req.destroy();
          resolve({ statusCode: res.statusCode, contentType: res.headers['content-type'], text });
        });
      });
      req.on('error', err => { if (err.code !== 'ECONNRESET') reject(err); });
      req.end();
    });
    assert.equal(sseOk.statusCode, 200);
    assert.match(String(sseOk.contentType || ''), /text\/event-stream/);
    assert.match(sseOk.text, /maple-hub-connected/);

    // 6. Cross-client session hijack rejection across POST, GET, and DELETE
    const hijackPost = await mcpPost(clientB.token, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sessionA, '2025-03-26');
    assert.equal(hijackPost.statusCode, 403);
    const hijackGet = await rawHttpRequest({
      port: addr.port, method: 'GET', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientB.token}`, Accept: 'text/event-stream', 'Mcp-Session-Id': sessionA }
    });
    assert.equal(hijackGet.statusCode, 403);
    const hijackDel = await rawHttpRequest({
      port: addr.port, method: 'DELETE', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientB.token}`, 'Mcp-Session-Id': sessionA }
    });
    assert.equal(hijackDel.statusCode, 403);

    // 7. Concurrent tools/list & maple_status from BOTH clients using identical JSON-RPC IDs!
    const [listA, listB, statusA, statusB] = await Promise.all([
      mcpPost(clientA.token, { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }, sessionA, '2025-11-25'),
      mcpPost(clientB.token, { jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }, sessionB, '2025-03-26'),
      mcpPost(clientA.token, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sessionA, '2025-11-25'),
      mcpPost(clientB.token, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, sessionB, '2025-03-26')
    ]);
    const toolsA = JSON.parse(listA.body).result.tools;
    const toolsB = JSON.parse(listB.body).result.tools;
    const namesA = new Set(toolsA.map(tool => tool.name));
    const namesB = new Set(toolsB.map(tool => tool.name));
    assert.deepEqual([...namesA].sort(), [...namesB].sort(), 'HTTP discovery must be consistent across authenticated clients');
    for (const required of ['maple_status', 'maple_dev_repos', 'maple_dev_git', 'maple_dev_search', 'maple_dev_read_file', 'maple_dev_check', 'maple_rank_session', 'maple_repo_status', 'maple_windows_diagnostic', 'maple_media_status', 'maple_playwright_preflight']) {
      assert.ok(namesA.has(required), `HTTP catalog missing supported tool: ${required}`);
    }
    for (const deferred of ['maple_dev_git_commit', 'maple_dev_git_push_review', 'maple_terminal', 'maple_foreground_app_status']) {
      assert.ok(!namesA.has(deferred), `HTTP catalog must omit deferred tool: ${deferred}`);
    }
    assert.deepEqual(toolsA.find(tool => tool.name === 'maple_dev_check').inputSchema.properties.operation.enum, ['git_diff_check', 'node_syntax']);

    const statusPayloadA = JSON.parse(JSON.parse(statusA.body).result.content[0].text);
    const statusPayloadB = JSON.parse(JSON.parse(statusB.body).result.content[0].text);
    assert.equal(statusPayloadA.authenticatedClient.clientId, 'claude-desktop');
    assert.equal(statusPayloadB.authenticatedClient.clientId, 'gemini-cli');

    // 8. Phase 1 Security Boundary: block privileged mutations & spoofed clientId & global revoke_all
    const spoofedEdit = await mcpPost(clientA.token, {
      jsonrpc: '2.0', id: 20, method: 'tools/call',
      params: { name: 'maple_dev_replace_text', arguments: { clientId: 'local-stdio', repo: 'maple', path: 'a.js', expectedSha256: 'a'.repeat(64), oldText: 'a', newText: 'b' } }
    }, sessionA, '2025-11-25');
    const editBody = JSON.parse(JSON.parse(spoofedEdit.body).result.content[0].text);
    assert.equal(editBody.status, 'BLOCKED');
    assert.equal(editBody.reason, 'http_privileged_action_requires_phase2_client_scoping');
    assert.equal(editBody.clientId, 'claude-desktop', 'must attribute authenticated transport identity, never spoofed arg');

    const httpRevokeRank = await mcpPost(clientA.token, {
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: { name: 'maple_rank_session', arguments: { action: 'revoke_all' } }
    }, sessionA, '2025-11-25');
    const revRankBody = JSON.parse(JSON.parse(httpRevokeRank.body).result.content[0].text);
    assert.equal(revRankBody.status, 'REVOKED');
    assert.equal(revRankBody.scope, 'CLIENT_ONLY');
    assert.equal(revRankBody.clientId, 'claude-desktop');
    assert.equal(revRankBody.authTokenRevoked, false);

    const httpRevokeCmd = await mcpPost(clientB.token, {
      jsonrpc: '2.0', id: 22, method: 'tools/call',
      params: { name: 'maple_command_permissions', arguments: { action: 'revoke_all' } }
    }, sessionB, '2025-03-26');
    const revCmdBody = JSON.parse(JSON.parse(httpRevokeCmd.body).result.content[0].text);
    assert.equal(revCmdBody.status, 'REVOKED');
    assert.equal(revCmdBody.scope, 'CLIENT_ONLY');
    assert.equal(revCmdBody.clientId, 'gemini-cli');
    assert.equal(revCmdBody.authTokenRevoked, false);

    assert.equal(runtime.revokeAllGlobal({ ownerAuthorized: false }).status, 'BLOCKED');
    assert.equal(runtime.revokeAllGlobal({ ownerAuthorized: true }).status, 'REVOKED');

    // 9. Stdio-to-HTTP proxy interoperability against this live isolated hub (async spawn so hub event loop stays responsive)
    const proxyPath = path.resolve(__dirname, '..', 'src', 'stdio-http-proxy.cjs');
    const proxyRequests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'proxy-test', version: '1.0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }
    ];
    const proxyRes = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [proxyPath, '--url', addr.url, '--token-file', tokenFileA], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('proxy_timeout'));
      }, 15000);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.on('close', code => { clearTimeout(timer); resolve({ status: code, stdout, stderr }); });
      child.stdin.end(proxyRequests.map(r => JSON.stringify(r)).join('\n') + '\n');
    });
    assert.equal(proxyRes.status, 0, `proxy failed: stderr=${proxyRes.stderr}`);
    const proxyMsgs = proxyRes.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    const proxyById = new Map(proxyMsgs.map(m => [m.id, m]));
    const proxyTools = proxyById.get(2)?.result?.tools || [];
    const proxyNames = new Set(proxyTools.map(tool => tool.name));
    assert.deepEqual([...proxyNames].sort(), [...namesA].sort(), 'stdio HTTP proxy must expose the same transport-filtered catalog as direct HTTP');
    assert.equal(JSON.parse(proxyById.get(3).result.content[0].text).authenticatedClient.clientId, 'claude-desktop');
    // Proxy must have cleanly terminated its own session on stdin close (leaving only sessionA and sessionB)
    assert.equal(hub.getSessionCount(), 2, 'proxy must DELETE its session on stdin close');

    // 10. DELETE /mcp terminates session cleanly
    const delA = await rawHttpRequest({
      port: addr.port, method: 'DELETE', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${clientA.token}`, 'Mcp-Session-Id': sessionA }
    });
    assert.equal(delA.statusCode, 204);
    const afterDelA = await mcpPost(clientA.token, { jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }, sessionA, '2025-11-25');
    assert.equal(afterDelA.statusCode, 404);

    // 11. Audit log records authenticated clientIds and NEVER logs raw tokens
    const auditFile = path.join(auditDir, 'events.jsonl');
    assert.ok(fs.existsSync(auditFile), 'audit log file must exist');
    const auditRaw = fs.readFileSync(auditFile, 'utf8');
    assert.equal(auditRaw.includes(clientA.token), false, 'Client A token must NEVER appear in audit logs');
    assert.equal(auditRaw.includes(clientB.token), false, 'Client B token must NEVER appear in audit logs');
    const events = auditRaw.trim().split(/\r?\n/).map(l => JSON.parse(l));
    assert.ok(events.some(e => e.clientId === 'claude-desktop' && e.transport === 'http'));
    assert.ok(events.some(e => e.clientId === 'gemini-cli' && e.transport === 'http'));

    // 12. Clean shutdown & recovery (close hub 1, start fresh hub 2 cleanly)
    await hub.close({ shutdownRuntime: true });
    assert.equal(hub.getSessionCount(), 0);
    const runtime2 = createGatewayRuntime({ onStderr: () => {} });
    const hub2 = createHubHttpServer({ runtime: runtime2, tokenStore, host: '127.0.0.1', port: 0 });
    try {
      const addr2 = await hub2.listen();
      const health2 = await rawHttpRequest({ port: addr2.port, method: 'GET', urlPath: '/health', headers: { Host: `127.0.0.1:${addr2.port}` } });
      assert.equal(health2.statusCode, 200);
      assert.equal(JSON.parse(health2.body).status, 'ok');
    } finally {
      await hub2.close({ shutdownRuntime: true });
    }
  } finally {
    await hub.close({ shutdownRuntime: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1.1 mixed-action HTTP policy matrix, M1 select block, and maple_project_* aliases', () => {
  // Allowed read-only actions
  const allowedCases = [
    ['maple_status', 'maple_status', {}],
    ['maple_dev_repos', 'maple_dev_repos', {}],
    ['maple_dev_repos', 'maple_dev_repos', { refresh: true }],
    ['maple_dev_repos', 'maple_dev_repos', { action: 'find', query: 'maple' }],
    ['maple_dev_repos', 'maple_dev_repos', { action: 'lookup', path: 'E:\\Repo' }],
    ['maple_dev_git', 'maple_project_git', { operation: 'status' }],
    ['maple_dev_search', 'maple_project_search', { operation: 'files', query: 'a' }],
    ['maple_dev_read_file', 'maple_project_read_file', { path: 'a.js' }],
    ['maple_rank_session', 'maple_rank_session', { action: 'status' }],
    ['maple_rank_session', 'maple_rank_session', { action: 'preflight' }],
    ['maple_command_permissions', 'maple_command_permissions', { action: 'status' }],
    ['maple_host_job', 'maple_host_job', { action: 'list' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'list' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'list_reviewed' }],
    ['maple_desktop', 'maple_desktop', { action: 'list' }],
    ['maple_browser', 'maple_browser', { action: 'status' }],
    ['maple_browser', 'maple_browser', { action: 'existing_status' }]
  ];
  for (const [canonical, raw, args] of allowedCases) {
    assert.equal(checkHttpPhase1Policy(canonical, raw, args).allowed, true, `expected allowed: ${raw} ${JSON.stringify(args)}`);
  }

  // Blocked privileged / mutating actions (M1 + full mixed-action + maple_project_* aliases)
  const blockedCases = [
    ['maple_dev_repos', 'maple_dev_repos', { action: 'select', path: 'E:\\Repo' }],
    ['maple_dev_replace_text', 'maple_project_replace_text', { path: 'a.js' }],
    ['maple_dev_create_file', 'maple_project_create_file', { path: 'a.js' }],
    ['maple_dev_check', 'maple_project_check', { operation: 'node_test' }],
    ['maple_dev_git_stage', 'maple_project_git_stage', { paths: ['a.js'] }],
    ['maple_dev_git_commit', 'maple_project_git_commit', { paths: ['a.js'] }],
    ['maple_dev_git_push_review', 'maple_project_git_push_review', {}],
    ['maple_dev_edit_test_once', 'maple_dev_edit_test_once', {}],
    ['maple_host_command', 'maple_host_command', { action: 'run' }],
    ['maple_host_read_file', 'maple_host_read_file', { file: 'C:\\a.txt' }],
    ['maple_task_read_grant', 'maple_task_read_grant', { action: 'start_directory' }],
    ['maple_terminal', 'maple_terminal', { action: 'open' }],
    ['maple_rank_session', 'maple_rank_session', { action: 'renew' }],
    ['maple_rank_session', 'maple_rank_session', { action: 'revoke_all' }],
    ['maple_command_permissions', 'maple_command_permissions', { action: 'revoke_all' }],
    ['maple_host_job', 'maple_host_job', { action: 'start' }],
    ['maple_host_job', 'maple_host_job', { action: 'start_dev' }],
    ['maple_host_job', 'maple_host_job', { action: 'start_dev_batch' }],
    ['maple_host_job', 'maple_host_job', { action: 'cancel' }],
    ['maple_host_job', 'maple_host_job', { action: 'recover' }],
    ['maple_host_job', 'maple_host_job', { action: 'status' }],
    ['maple_host_job', 'maple_host_job', { action: 'output' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'start' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'start_reviewed' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'start_project' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'stop' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'recover' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'status' }],
    ['maple_managed_process', 'maple_managed_process', { action: 'output' }],
    ['maple_browser', 'maple_browser', { action: 'open' }],
    ['maple_browser', 'maple_browser', { action: 'existing_begin' }],
    ['maple_browser', 'maple_browser', { action: 'existing_step' }],
    ['maple_browser', 'maple_browser', { action: 'existing_revoke' }],
    ['maple_desktop', 'maple_desktop', { action: 'select' }],
    ['maple_desktop', 'maple_desktop', { action: 'inspect' }],
    ['maple_desktop', 'maple_desktop', { action: 'act' }],
    ['maple_desktop', 'maple_desktop', { action: 'invoke' }],
    ['maple_desktop', 'maple_desktop', { action: 'set_text' }],
    ['maple_desktop', 'maple_desktop', { action: 'release' }],
    ['maple_feedback', 'maple_feedback', {
      action: 'report',
      report: { requestKey: 'a'.repeat(32), kind: 'bug', severity: 'low', tool: 'maple_status', title: 'status test', observed: 'status unavailable' }
    }],
    ['maple_feedback', 'maple_feedback', { action: 'list' }]
  ];
  for (const [canonical, raw, args] of blockedCases) {
    assert.equal(checkHttpPhase1Policy(canonical, raw, args).allowed, false, `expected blocked: ${raw} ${JSON.stringify(args)}`);
  }
});

test('Phase 1.1 H1: child line boundary (below, at, above 65536 bytes) and timeout cleanup without cross-talk', async () => {
  const runtime = createGatewayRuntime({ onStderr: () => {}, childTimeoutMs: 5000 });
  const ctx = { transport: 'stdio', clientId: 'local-stdio', sessionId: null, authenticated: true };
  try {
    // Below 65,536 bytes: succeeds
    const below = await runtime.handleMessage({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'a'.repeat(1000) } }, ctx);
    assert.deepEqual(below.result, {});
    assert.equal(runtime.getInflightChildCount(), 0);

    // Exact 65,536 bytes: compute exact pad so serialized outbound line (with wireId "maple_req_2") is 65536 bytes
    const probe = JSON.stringify({ jsonrpc: '2.0', id: 'maple_req_2', method: 'ping', params: { pad: '' } });
    const exactPadLen = CHILD_MAX_LINE_BYTES - Buffer.byteLength(probe, 'utf8');
    const atLimit = await runtime.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping', params: { pad: 'b'.repeat(exactPadLen) } }, ctx);
    assert.deepEqual(atLimit.result, {}, `exact 65536-byte child line must succeed: ${JSON.stringify(atLimit)}`);
    assert.equal(runtime.getInflightChildCount(), 0);

    // Above 65,536 bytes (65,537 bytes): rejected cleanly before writing to child, no hang, 0 inflight leak
    const overProbe = JSON.stringify({ jsonrpc: '2.0', id: 'maple_req_3', method: 'ping', params: { pad: '' } });
    const overPadLen = CHILD_MAX_LINE_BYTES - Buffer.byteLength(overProbe, 'utf8') + 1;
    const overLimit = await runtime.handleMessage({ jsonrpc: '2.0', id: 3, method: 'ping', params: { pad: 'c'.repeat(overPadLen) } }, ctx);
    assert.equal(overLimit.error?.code, -32600);
    assert.equal(overLimit.error?.message, 'child_request_too_large');
    assert.equal(runtime.getInflightChildCount(), 0);

    // Subsequent normal request still resolves with zero cross-talk
    const after = await runtime.handleMessage({ jsonrpc: '2.0', id: 4, method: 'ping', params: {} }, ctx);
    assert.deepEqual(after.result, {});
    assert.equal(runtime.getInflightChildCount(), 0);
  } finally {
    await runtime.shutdown({ killChild: true });
  }

  // Timeout cleanup & late-response isolation with ultra-short childTimeoutMs
  const fastTimeoutRuntime = createGatewayRuntime({ onStderr: () => {}, childTimeoutMs: 1 });
  try {
    const timedOut = await fastTimeoutRuntime.handleMessage({ jsonrpc: '2.0', id: 101, method: 'tools/list', params: {} }, ctx);
    if (timedOut.error) {
      assert.equal(timedOut.error.message, 'child_request_timeout');
    }
    // Wait briefly for any late child response to arrive and confirm zero inflight leaks or crashes
    await new Promise(r => setTimeout(r, 80));
    assert.equal(fastTimeoutRuntime.getInflightChildCount(), 0);
  } finally {
    await fastTimeoutRuntime.shutdown({ killChild: true });
  }
});

test('Phase 1.1 M2, M3, M4: chunked 413 termination, SSE revocation eviction, session expiry, and failed initialize cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-hub-p11-'));
  const storePath = path.join(dir, 'hub-clients.json');
  const tokenStore = createHubTokenStore({ storePath });
  const cA = tokenStore.provisionClient({ clientId: 'client-alpha', name: 'Alpha' });
  const cB = tokenStore.provisionClient({ clientId: 'client-beta', name: 'Beta' });

  let failNextInit = false;
  let throwNextInit = false;
  const mockRuntime = {
    gatewayVersion: '0.3.1',
    autonomyMode: 'balanced',
    handleMessage: async (msg) => {
      if (msg.method === 'initialize') {
        if (throwNextInit) { throwNextInit = false; throw new Error('boom'); }
        if (failNextInit) { failNextInit = false; return { jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'init_rejected' } }; }
        return { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'mock', version: '1' } } };
      }
      return { jsonrpc: '2.0', id: msg.id, result: { ok: true } };
    },
    shutdown: async () => ({ cleanupVerified: true })
  };

  const hub = createHubHttpServer({
    runtime: mockRuntime,
    tokenStore,
    host: '127.0.0.1',
    port: 0,
    maxBodyBytes: 256,
    maxSessions: 4,
    sessionTtlMs: 1500,
    revocationCheckMs: 50
  });
  const addr = await hub.listen();

  try {
    // M4: Failed initialize (RPC error & thrown exception) must NOT leak sessions
    failNextInit = true;
    const initErr = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    });
    assert.equal(initErr.headers['mcp-session-id'], undefined);
    assert.equal(hub.getSessionCount(), 0);

    throwNextInit = true;
    const initThrow = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    });
    assert.equal(initThrow.statusCode, 500);
    assert.equal(hub.getSessionCount(), 0);

    // M2: Oversized chunked request without Content-Length -> 413 + Connection: close
    const chunked413 = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${addr.port}`,
          Authorization: `Bearer ${cA.token}`,
          'Content-Type': 'application/json',
          'Transfer-Encoding': 'chunked'
        }
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', err => {
        // Socket destruction after 413 response is expected on write
        if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') reject(err);
      });
      req.write('{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"');
      req.write('x'.repeat(512));
      req.end('"}}');
    });
    assert.equal(chunked413.statusCode, 413);
    assert.equal(String(chunked413.headers.connection || '').toLowerCase(), 'close');

    // M3: Open SSE streams for both Client A and Client B, then revoke Client B
    const initA = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cA.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    });
    const initB = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cB.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    });
    const sidA = initA.headers['mcp-session-id'];
    const sidB = initB.headers['mcp-session-id'];
    assert.equal(hub.getSessionCount(), 2);

    const openSse = (token, sid) => new Promise((resolve, reject) => {
      let ended = false;
      const req = http.request({
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/mcp',
        method: 'GET',
        headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${token}`, Accept: 'text/event-stream', 'Mcp-Session-Id': sid }
      }, res => {
        res.once('data', () => {
          const closedPromise = new Promise(r => { res.on('end', () => { ended = true; r(); }); res.on('close', () => { ended = true; r(); }); });
          resolve({ req, res, isEnded: () => ended, closedPromise });
        });
      });
      req.on('error', err => { if (err.code !== 'ECONNRESET') reject(err); });
      req.end();
    });

    const sseA = await openSse(cA.token, sidA);
    const sseB = await openSse(cB.token, sidB);

    // Revoke Client B: its SSE stream must close promptly and its session removed, while Client A stays alive!
    tokenStore.revokeClient('client-beta');
    await Promise.race([
      sseB.closedPromise,
      new Promise((_, rej) => setTimeout(() => rej(new Error('sseB_not_closed_after_revocation')), 2000))
    ]);
    assert.equal(sseB.isEnded(), true, 'revoked client SSE stream must be terminated');
    assert.equal(sseA.isEnded(), false, 'other client SSE stream must remain open');
    assert.equal(hub.getSessionCount(), 1, 'only revoked client session should be evicted');

    // Revoked token against existing session returns 401
    const revCall = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cB.token}`, 'Content-Type': 'application/json', 'Mcp-Session-Id': sidB },
      body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'ping' })
    });
    assert.equal(revCall.statusCode, 401);

    // Clean up sseA and test session TTL expiry -> 404
    sseA.req.destroy();
    await new Promise(r => setTimeout(r, 1650));
    const expiredCall = await rawHttpRequest({
      port: addr.port, method: 'POST', urlPath: '/mcp',
      headers: { Host: `127.0.0.1:${addr.port}`, Authorization: `Bearer ${cA.token}`, 'Content-Type': 'application/json', 'Mcp-Session-Id': sidA },
      body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'ping' })
    });
    assert.equal(expiredCall.statusCode, 404);
  } finally {
    await hub.close({ shutdownRuntime: false });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1.1 autonomyMode persistent config validation, preservation, and non-grant separation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-autonomy-'));
  const settingsPath = path.join(dir, 'settings.json');
  try {
    // 1. Missing file -> balanced
    const missing = loadAutonomyConfig({ filePath: settingsPath });
    assert.equal(missing.autonomyMode, 'balanced');
    assert.equal(missing.status, 'DEFAULT');
    assert.equal(missing.warning, null);

    // 2. Preserve unrelated settings when saving balanced / maximum
    fs.writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', unrelatedFlag: 42 }));
    saveAutonomyMode('maximum', { filePath: settingsPath });
    const rawSaved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(rawSaved.theme, 'dark', 'unrelated settings must be preserved');
    assert.equal(rawSaved.unrelatedFlag, 42);
    assert.equal(rawSaved.autonomyMode, 'maximum');

    const loadedMax = loadAutonomyConfig({ filePath: settingsPath });
    assert.equal(loadedMax.autonomyMode, 'maximum');
    assert.equal(loadedMax.status, 'LOADED');

    saveAutonomyMode('balanced', { filePath: settingsPath });
    assert.equal(loadAutonomyConfig({ filePath: settingsPath }).autonomyMode, 'balanced');

    // 3. Invalid value -> warning + safe fallback to balanced
    fs.writeFileSync(settingsPath, JSON.stringify({ autonomyMode: 'unrestricted' }));
    const warnings = [];
    const invalid = loadAutonomyConfig({ filePath: settingsPath, onWarning: w => warnings.push(w) });
    assert.equal(invalid.autonomyMode, 'balanced');
    assert.equal(invalid.status, 'INVALID_FALLBACK');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Invalid autonomyMode/);

    // 4. Selecting "maximum" exposes read-only metadata in runtime/maple_status but grants ZERO extra HTTP permissions
    saveAutonomyMode('maximum', { filePath: settingsPath });
    const isolatedTokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
    isolatedTokenStore.provisionClient({ clientId: 'claude-desktop', name: 'Claude Desktop' });
    const runtime = createGatewayRuntime({ onStderr: () => {}, settingsPath, tokenStore: isolatedTokenStore });
    try {
      assert.equal(runtime.autonomyMode, 'maximum');
      const httpCtx = { transport: 'http', clientId: 'claude-desktop', sessionId: 's1', authenticated: true };
      const statusReply = await runtime.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'maple_status', arguments: {} } }, httpCtx);
      const statusPayload = JSON.parse(statusReply.result.content[0].text);
      assert.equal(statusPayload.gatewayHealth.autonomyMode, 'maximum');

      const blockedEdit = await runtime.handleMessage({
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 'maple_dev_replace_text', arguments: { repo: 'maple', path: 'a.js', expectedSha256: 'a'.repeat(64), oldText: 'a', newText: 'b' } }
      }, httpCtx);
      assert.equal(JSON.parse(blockedEdit.result.content[0].text).status, 'BLOCKED');

      const blockedCommit = await runtime.handleMessage({
        jsonrpc: '2.0', id: 3, method: 'tools/call',
        params: { name: 'maple_dev_git_commit', arguments: { repo: 'maple', paths: ['a.js'], message: 'm', expectedBranch: 'feat/x', expectedHead: 'a'.repeat(40) } }
      }, httpCtx);
      assert.equal(JSON.parse(blockedCommit.result.content[0].text).status, 'BLOCKED');
    } finally {
      await runtime.shutdown({ killChild: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP adapter keeps controlled write actions behind the default-off Tier B gate before authorization', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-http-audit-boundary-'));
  const previousAuditDir = process.env.MAPLE_AUDIT_DIR;
  const auditDir = path.join(dir, 'audit-path-blocker');
  let hub = null;

  try {
    // Make audit storage unavailable. The HTTP Tier B gate must reject this
    // controlled write before it reaches canonical authorization or execution.
    fs.writeFileSync(auditDir, 'not-a-directory', 'utf8');
    process.env.MAPLE_AUDIT_DIR = auditDir;

    const tokenStore = createHubTokenStore({
      storePath: path.join(dir, 'coord', 'hub-clients.json')
    });
    const client = tokenStore.provisionClient({
      clientId: 'http-audit-boundary',
      name: 'HTTP Audit Boundary'
    });
    const runtime = createGatewayRuntime({
      onStderr: () => {},
      tokenStore,
      httpDevWritesEnabled: false
    });
    hub = createHubHttpServer({
      runtime,
      tokenStore,
      host: '127.0.0.1',
      port: 0,
      maxBodyBytes: 8192
    });
    const addr = await hub.listen();

    const mcpPost = (message, sessionId = null, protocol = '2025-11-25') => rawHttpRequest({
      port: addr.port,
      method: 'POST',
      urlPath: '/mcp',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Authorization: `Bearer ${client.token}`,
        'Content-Type': 'application/json',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        ...(protocol ? { 'MCP-Protocol-Version': protocol } : {})
      },
      body: JSON.stringify(message)
    });

    const initialized = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'audit-boundary-test', version: '1' } }
    }, null, null);
    assert.equal(initialized.statusCode, 200);
    const sessionId = initialized.headers['mcp-session-id'];
    assert.ok(sessionId);

    const listed = await mcpPost({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
      params: {}
    }, sessionId);
    assert.equal(listed.statusCode, 200);
    const listedTools = JSON.parse(listed.body).result.tools;
    assert.equal(
      listedTools.some(tool => tool.name === 'maple_dev_replace_text'),
      false,
      'controlled source writes must not be advertised over default HTTP Tier A'
    );

    const attemptedWrite = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'maple_dev_replace_text',
        arguments: { repo: 'demo', path: 'src/example.cjs', oldText: 'before', newText: 'after' }
      }
    }, sessionId);
    assert.equal(attemptedWrite.statusCode, 200);
    const body = JSON.parse(JSON.parse(attemptedWrite.body).result.content[0].text);
    assert.equal(body.status, 'BLOCKED');
    assert.equal(body.reason, 'http_privileged_action_requires_phase2_client_scoping');
    assert.equal(body.httpPolicy, 'PHASE2_TIER_A_READ_ONLY_DEFAULT');
    assert.equal(fs.readFileSync(auditDir, 'utf8'), 'not-a-directory', 'the rejected action must not reach the authorization audit writer or execution handler');
  } finally {
    if (hub) await hub.close({ shutdownRuntime: true });
    if (previousAuditDir === undefined) delete process.env.MAPLE_AUDIT_DIR;
    else process.env.MAPLE_AUDIT_DIR = previousAuditDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 1.1 hub-server.cjs CLI provisioning/revocation/listing and clean shutdown without orphan child', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-hub-cli-'));
  const storePath = path.join(dir, 'hub-clients.json');
  const hubServerPath = path.resolve(__dirname, '..', 'src', 'hub-server.cjs');

  try {
    // CLI --provision, --list-clients, --revoke
    const prov = spawnSync(process.execPath, [hubServerPath, '--store', storePath, '--provision', 'cli-client', '--name', 'CLI Client'], {
      encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(prov.status, 0, prov.stderr);
    const provJson = JSON.parse(prov.stdout);
    assert.equal(provJson.status, 'PROVISIONED');
    assert.ok(provJson.token.startsWith('maple_hub_'));

    const listed = spawnSync(process.execPath, [hubServerPath, '--store', storePath, '--list-clients'], {
      encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(listed.status, 0);
    assert.equal(JSON.parse(listed.stdout).clients.length, 1);
    assert.equal(JSON.parse(listed.stdout).clients[0].active, true);

    const revoked = spawnSync(process.execPath, [hubServerPath, '--store', storePath, '--revoke', 'cli-client'], {
      encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000
    });
    assert.equal(revoked.status, 0);
    assert.equal(JSON.parse(revoked.stdout).status, 'REVOKED');

    // Start isolated hub-server.cjs on ephemeral port 0, verify health, then terminate cleanly and verify no orphan child
    const hubProc = spawn(process.execPath, [hubServerPath, '--store', storePath, '--port', '0'], {
      env: { ...process.env, LOCALAPPDATA: dir, MAPLE_AUDIT_DIR: path.join(dir, 'audit'), MAPLE_OWNER_TRANSPORT_GRANT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false
    });
    let stderr = '';
    const listenPort = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { hubProc.kill(); reject(new Error(`hub_start_timeout: ${stderr}`)); }, 10000);
      hubProc.stderr.setEncoding('utf8');
      hubProc.stderr.on('data', chunk => {
        stderr += chunk;
        const m = stderr.match(/http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
      hubProc.on('error', err => { clearTimeout(timer); reject(err); });
    });

    const health = await rawHttpRequest({ port: listenPort, method: 'GET', urlPath: '/health', headers: { Host: `127.0.0.1:${listenPort}` } });
    assert.equal(health.statusCode, 200);

    // Trigger shutdown via SIGTERM and wait for process exit
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('hub_shutdown_timeout')), 8000);
      hubProc.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    hubProc.kill('SIGTERM');
    await exited;

    // Confirm port is closed after shutdown (no orphaned listener)
    await assert.rejects(
      () => rawHttpRequest({ port: listenPort, method: 'GET', urlPath: '/health', headers: { Host: `127.0.0.1:${listenPort}` } }),
      /ECONNREFUSED|ECONNRESET/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('Hub capacity evicts only idle sessions and tracks live SSE response lifetime', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maple-hub-capacity-'));
  const tokenStore = createHubTokenStore({ storePath: path.join(dir, 'hub-clients.json') });
  const clients = ['capacity-a', 'capacity-b', 'capacity-c', 'capacity-d'].map(clientId =>
    tokenStore.provisionClient({ clientId, name: clientId })
  );

  let releaseHeldRequest;
  let markHeldRequestStarted;
  const heldRequestStarted = new Promise(resolve => { markHeldRequestStarted = resolve; });
  const heldRequestGate = new Promise(resolve => { releaseHeldRequest = resolve; });
  const mockRuntime = {
    gatewayVersion: '0.3.1',
    autonomyMode: 'balanced',
    handleMessage: async msg => {
      if (msg.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'capacity-test', version: '1' } }
        };
      }
      if (msg.method === 'hold') {
        markHeldRequestStarted();
        await heldRequestGate;
      }
      return { jsonrpc: '2.0', id: msg.id, result: { ok: true } };
    },
    shutdown: async () => ({ cleanupVerified: true })
  };

  const hub = createHubHttpServer({
    runtime: mockRuntime,
    tokenStore,
    host: '127.0.0.1',
    port: 0,
    maxSessions: 2,
    sessionTtlMs: 10000,
    revocationCheckMs: 100
  });
  const addr = await hub.listen();
  const request = (client, body, sessionId) => rawHttpRequest({
    port: addr.port,
    method: 'POST',
    urlPath: '/mcp',
    headers: {
      Host: `127.0.0.1:${addr.port}`,
      Authorization: `Bearer ${client.token}`,
      'Content-Type': 'application/json',
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {})
    },
    body: JSON.stringify(body)
  });
  const initialize = async client => {
    const response = await request(client, {
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' }
    });
    return response;
  };
  const openSse = (client, sessionId) => new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: addr.port,
      path: '/mcp',
      method: 'GET',
      headers: {
        Host: `127.0.0.1:${addr.port}`,
        Authorization: `Bearer ${client.token}`,
        Accept: 'text/event-stream',
        'Mcp-Session-Id': sessionId
      }
    }, res => {
      res.once('data', () => {
        const closedPromise = new Promise(done => res.once('close', done));
        resolve({ req, res, closedPromise });
      });
    });
    req.once('error', err => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
    req.end();
  });

  let sseA;
  let sseC;
  try {
    // A is busy while B is idle: capacity pressure must evict B, never A.
    const initA = await initialize(clients[0]);
    const initB = await initialize(clients[1]);
    assert.equal(initA.statusCode, 200);
    assert.equal(initB.statusCode, 200);
    const sidA = initA.headers['mcp-session-id'];
    const sidB = initB.headers['mcp-session-id'];

    const heldRequest = request(clients[0], { jsonrpc: '2.0', id: 2, method: 'hold' }, sidA);
    await heldRequestStarted;

    const initC = await initialize(clients[2]);
    assert.equal(initC.statusCode, 200, 'an idle session should be evicted to admit a new client');
    assert.equal(hub.getSessionCount(), 2);
    const evictedB = await request(clients[1], { jsonrpc: '2.0', id: 3, method: 'ping' }, sidB);
    assert.equal(evictedB.statusCode, 404, 'the idle session should have been evicted');
    const activeAStillExists = await request(clients[0], { jsonrpc: '2.0', id: 4, method: 'ping' }, sidA);
    assert.equal(activeAStillExists.statusCode, 200, 'the in-flight session must remain valid');
    releaseHeldRequest();
    assert.equal((await heldRequest).statusCode, 200);

    // Live SSE streams make both sessions ineligible; after one response closes,
    // that session becomes the only eligible capacity-eviction candidate.
    const sidC = initC.headers['mcp-session-id'];
    sseA = await openSse(clients[0], sidA);
    sseC = await openSse(clients[2], sidC);

    const blockedInit = await initialize(clients[3]);
    assert.equal(blockedInit.statusCode, 503, 'capacity remains full while every session has a live SSE stream');

    sseA.req.destroy();
    await Promise.race([
      sseA.closedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('sse_close_not_observed')), 2000))
    ]);

    const initD = await initialize(clients[3]);
    assert.equal(initD.statusCode, 200, 'closing an SSE response should make its session eligible for eviction');
    const evictedA = await request(clients[0], { jsonrpc: '2.0', id: 5, method: 'ping' }, sidA);
    assert.equal(evictedA.statusCode, 404);
    const liveCStillExists = await request(clients[2], { jsonrpc: '2.0', id: 6, method: 'ping' }, sidC);
    assert.equal(liveCStillExists.statusCode, 200, 'the session with a live SSE stream must remain valid');
  } finally {
    releaseHeldRequest();
    if (sseA && !sseA.req.destroyed) sseA.req.destroy();
    if (sseC && !sseC.req.destroyed) sseC.req.destroy();
    await hub.close({ shutdownRuntime: false });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
