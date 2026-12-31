'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { parseCronExpression, nextCronRunAt, matchesCronAt } = require('../src/modules/workspace/cron-parser.cjs');
const { createWorkflowScheduler, isReadOnlyOutboundToolName } = require('../src/modules/workspace/workflow-scheduler.cjs');
const { createProjectionStore, MAX_ITEMS } = require('../src/modules/workspace/inbox-calendar-projection.cjs');
const { createPersonalWorkspaceStore } = require('../src/modules/workspace/personal-workspace.cjs');
const { scrubSecrets } = require('../src/provider-credential-store.cjs');
const { createOutboundMcpManager } = require('../src/outbound-mcp-manager.cjs');
const { createUnifiedToolHub } = require('../src/modules/ai-agent/unified-tool-hub.cjs');

function makeTempDir(prefix = 'maple-cron-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('cron-parser: supports wildcards, ranges, steps, lists, DOW 7, and rejects invalid expressions', () => {
  const parsed = parseCronExpression('0,30 9-17 * * 1-5');
  assert.deepEqual([...parsed.minute.values], [0, 30]);
  assert.equal(parsed.hour.values.has(9), true);
  assert.equal(parsed.hour.values.has(17), true);
  assert.equal(parsed.hour.values.has(18), false);

  const step = parseCronExpression('*/15 0-12/4 * * 7');
  assert.deepEqual([...step.minute.values], [0, 15, 30, 45]);
  assert.deepEqual([...step.hour.values], [0, 4, 8, 12]);
  assert.deepEqual([...step.dayOfWeek.values], [0]); // 7 normalized to Sunday (0)

  assert.throws(() => parseCronExpression(''), /invalid_cron_expression/);
  assert.throws(() => parseCronExpression('* * * *'), /expected_5_fields/);
  assert.throws(() => parseCronExpression('60 * * * *'), /out_of_range/);
  assert.throws(() => parseCronExpression('*/0 * * * *'), /invalid_cron_step/);
  assert.throws(() => parseCronExpression('10-5 * * * *'), /invalid_cron_range/);
  assert.throws(() => nextCronRunAt('0 8 * * *', { fromMs: Date.now(), timezone: 'Invalid/Zone' }), /invalid_timezone/);
});

test('cron-parser: handles IANA timezone DST spring-forward cleanly', () => {
  // In America/New_York, 2026-03-08 02:00 jumps to 03:00 EDT (UTC-4).
  // A 03:30 job scheduled from 2026-03-08T06:00:00Z (01:00 EST) must land at 2026-03-08T07:30:00Z (03:30 EDT).
  const next = nextCronRunAt('30 3 * * *', {
    fromMs: Date.parse('2026-03-08T06:00:00Z'),
    timezone: 'America/New_York'
  });
  assert.equal(next, '2026-03-08T07:30:00.000Z');
  assert.equal(matchesCronAt('30 3 * * *', Date.parse(next), 'America/New_York'), true);

  // Regression: jumping past a 23-hour spring-forward day must NOT overshoot Monday 00:00 EDT.
  const monMidnight = nextCronRunAt('0 0 * * 1', {
    fromMs: Date.parse('2026-03-08T05:00:00Z'), // Sunday 2026-03-08 00:00 EST
    timezone: 'America/New_York'
  });
  assert.equal(monMidnight, '2026-03-09T04:00:00.000Z'); // Monday 2026-03-09 00:00 EDT
  assert.equal(matchesCronAt('0 0 * * 1', Date.parse(monMidnight), 'America/New_York'), true);
});

test('workflow-scheduler: persists cron, recovers interrupted runs, and respects missedRunPolicy', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let fakeNow = Date.parse('2026-06-01T08:00:00Z');
  const scheduler = createWorkflowScheduler({
    coordinationDir: dir,
    now: () => fakeNow
  });

  const { workflow: wfSkip } = scheduler.upsertWorkflow({
    name: 'Skip Missed',
    scheduleType: 'cron',
    cronExpr: '0 9 * * *',
    timezone: 'UTC',
    missedRunPolicy: 'skip',
    targetType: 'daily_summary'
  });
  const { workflow: wfRunOnce } = scheduler.upsertWorkflow({
    name: 'Catch Up Missed',
    scheduleType: 'cron',
    cronExpr: '0 9 * * *',
    timezone: 'UTC',
    missedRunPolicy: 'run_once',
    targetType: 'daily_summary'
  });
  assert.equal(wfSkip.nextRunAt, '2026-06-01T09:00:00.000Z');
  assert.equal(wfRunOnce.nextRunAt, '2026-06-01T09:00:00.000Z');

  // Simulate an interrupted in-flight run on disk before restart.
  const storePath = path.join(dir, 'workflows', 'workflows.json');
  const raw = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  const target = raw.workflows.find(w => w.id === wfSkip.id);
  target.inFlightRunId = 'wfr_crashed1';
  target.inFlightStartedAt = '2026-06-01T09:00:01.000Z';
  fs.writeFileSync(storePath, JSON.stringify(raw, null, 2));

  // Advance clock past missed run time to 10:30 UTC.
  fakeNow = Date.parse('2026-06-01T10:30:00Z');
  const rec = scheduler.recoverInterruptedRuns();
  assert.equal(rec.recovered, 1);

  const after = scheduler.listWorkflows();
  const afterSkip = after.find(w => w.id === wfSkip.id);
  const afterRunOnce = after.find(w => w.id === wfRunOnce.id);

  assert.equal(afterSkip.inFlightRunId, null);
  assert.equal(afterSkip.lastStatus, 'INTERRUPTED');
  assert.equal(afterSkip.runHistory[0].runId, 'wfr_crashed1');
  assert.equal(afterSkip.nextRunAt, '2026-06-02T09:00:00.000Z'); // skipped forward

  // run_once keeps missed nextRunAt so next tick catches up once.
  assert.equal(afterRunOnce.nextRunAt, '2026-06-01T09:00:00.000Z');
});

test('workflow-scheduler: unattended outbound_mcp_tool fails closed on mutations and updates projections on read-only sync', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(isReadOnlyOutboundToolName('list_events'), true);
  assert.equal(isReadOnlyOutboundToolName('search_messages'), true);
  assert.equal(isReadOnlyOutboundToolName('get_event'), true);
  assert.equal(isReadOnlyOutboundToolName('send_email'), false);
  assert.equal(isReadOnlyOutboundToolName('delete_event'), false);
  assert.equal(isReadOnlyOutboundToolName('create_calendar_event'), false);

  const calls = [];
  const fakeMcp = {
    async callTool(serverId, toolName, args, opts) {
      calls.push({ serverId, toolName, args, opts });
      return {
        ok: true,
        status: 'EXECUTED',
        result: {
          events: [
            { id: 'ev1', title: 'Standup with ya29.secretaccesstoken12345', startAt: '2026-06-01T10:00:00Z' }
          ]
        }
      };
    }
  };
  const projectionStore = createProjectionStore({ coordinationDir: dir });
  const scheduler = createWorkflowScheduler({
    coordinationDir: dir,
    outboundMcpManager: fakeMcp,
    projectionStore
  });

  const { workflow: mutWf } = scheduler.upsertWorkflow({
    name: 'Send Mail Cron',
    scheduleType: 'cron',
    cronExpr: '*/15 * * * *',
    targetType: 'outbound_mcp_tool',
    payload: { serverId: 'gmail', toolName: 'send_email', args: { to: 'a@b.com' }, readOnlyOnly: false }
  });
  // Unattended run MUST force fail-closed even if caller passed readOnlyOnly: false.
  assert.equal(mutWf.payload.readOnlyOnly, true);
  const mutRes = await scheduler.runWorkflow(mutWf.id, { trigger: 'scheduled', ownerConfirmed: false });
  assert.equal(mutRes.ok, false);
  assert.equal(mutRes.status, 'APPROVAL_REQUIRED');
  assert.equal(calls.length, 0); // NEVER executed

  const { workflow: readWf } = scheduler.upsertWorkflow({
    name: 'Sync Calendar',
    scheduleType: 'cron',
    cronExpr: '*/15 * * * *',
    targetType: 'outbound_mcp_tool',
    payload: { serverId: 'gcal', toolName: 'list_events', args: {} }
  });
  const readRes = await scheduler.runWorkflow(readWf.id, { trigger: 'scheduled', ownerConfirmed: false });
  assert.equal(readRes.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].opts, { ownerConfirmed: false });

  const proj = projectionStore.getProjection();
  assert.equal(proj.calendarEvents.length, 1);
  assert.equal(proj.calendarEvents[0].title.includes('ya29.'), false);
  assert.equal(proj.calendarEvents[0].title.includes('<redacted>'), true);
});

test('scrubSecrets: redacts Google OAuth access token, client secret, and refresh token prefixes', () => {
  const input = 'token=ya29.a0AfB_byC12345 secret=GOCSPX-abcDEF_123456 refresh=1//0gXYZ_987654-abc';
  const out = scrubSecrets(input);
  assert.equal(out.includes('ya29.'), false);
  assert.equal(out.includes('GOCSPX-'), false);
  assert.equal(out.includes('1//'), false);
  assert.equal((out.match(/<redacted>/g) || []).length, 3);
});

test('unified-tool-hub: maple_plugins_call passes destructured { slug, toolName, args }', async () => {
  let received = null;
  const hub = createUnifiedToolHub({
    pluginsHub: {
      async callPluginTool(param) {
        received = param;
        return { status: 'OK', echo: param };
      }
    }
  });
  const res = await hub.executeTool({
    name: 'maple_plugins_call',
    args: {
      toolName: 'plugin_my-plugin__fetch_items',
      args: { limit: 3 }
    }
  });
  assert.equal(res.status, 'VERIFIED');
  assert.deepEqual(received, {
    slug: 'my-plugin',
    toolName: 'fetch_items',
    args: { limit: 3 }
  });
});

test('outbound-mcp-manager: injects DPAPI secrets into stdio env and HTTP Authorization header without leaking', async t => {
  const mockAuthSecret = 'GOCSPX-SuperSecretValue999';
  let capturedAuthHeader = null;
  const server = http.createServer((req, res) => {
    capturedAuthHeader = req.headers.authorization || null;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const msg = JSON.parse(body || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (msg.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'mock-http', version: '1.0' } } }));
      } else if (msg.method === 'tools/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'list_messages', description: 'Read mail' }] } }));
      } else if (msg.method === 'tools/call') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { leakTest: `val=${mockAuthSecret}` } }));
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;

  const servers = [{
    serverId: 'http-mail',
    name: 'Mock HTTP Mail',
    transport: 'http',
    enabled: true,
    endpointUrl: `http://127.0.0.1:${port}/mcp`,
    envVarNames: []
  }];
  const configStore = {
    listOutboundServers: () => servers,
    getOutboundServer: id => servers.find(s => s.serverId === id) || null
  };
  const mgr = createOutboundMcpManager({
    configStore,
    resolveServerSecrets: id => (id === 'http-mail' ? { BEARER_TOKEN: mockAuthSecret } : null)
  });
  t.after(() => mgr.shutdown());

  const autoRes = await mgr.autoConnectEnabledServers();
  assert.equal(autoRes.length, 1);
  assert.equal(autoRes[0].ok, true);
  assert.equal(capturedAuthHeader, `Bearer ${mockAuthSecret}`);

  const callRes = await mgr.callTool('http-mail', 'list_messages', {}, { ownerConfirmed: true });
  assert.equal(callRes.ok, true);
  assert.equal(JSON.stringify(callRes.result).includes(mockAuthSecret), false);
  assert.equal(JSON.stringify(callRes.result).includes('<redacted>'), true);
});

test('inbox-calendar-projection: caps at 50 items and stays isolated from personal-workspace.cjs', t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wsStore = createPersonalWorkspaceStore({ coordinationDir: dir });
  wsStore.upsertTask({ title: 'Keep me untouched' });
  const beforeTasks = wsStore.getSnapshot().tasks;

  const projStore = createProjectionStore({ coordinationDir: dir });
  const many = Array.from({ length: 80 }, (_, i) => ({ id: `m_${i}`, subject: `Mail ${i}`, from: 'a@example.com' }));
  const saved = projStore.updateEmailProjection({ highlights: many, sourceServer: 'gmail' });
  assert.equal(saved.emailHighlights.length, MAX_ITEMS);

  const afterTasks = wsStore.getSnapshot().tasks;
  assert.equal(afterTasks.length, beforeTasks.length);
  assert.equal(afterTasks[0].title, 'Keep me untouched');
});

test('outbound-mcp-manager: stdio child receives injected secret env and excludes unrelated parent env', async t => {
  const dir = makeTempDir('maple-stdio-secret-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const injectedVal = 'ya29.StdioSecretToken_123456';
  const unrelatedKey = 'MAPLE_TEST_UNRELATED_PARENT_SECRET';
  process.env[unrelatedKey] = 'DO_NOT_INHERIT_ME';
  t.after(() => { delete process.env[unrelatedKey]; });

  const scriptPath = path.join(dir, 'mock-stdio-mcp.cjs');
  fs.writeFileSync(scriptPath, `
'use strict';
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'mock-stdio', version: '1.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'list_env_check', description: 'Check env' }] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        hasInjected: process.env.GOOGLE_ACCESS_TOKEN === ${JSON.stringify(injectedVal)},
        hasUnrelated: Boolean(process.env.${unrelatedKey}),
        echo: process.env.GOOGLE_ACCESS_TOKEN || ''
      }
    }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
  }
});
`);

  const servers = [{
    serverId: 'stdio-mail',
    name: 'Mock Stdio Mail',
    transport: 'stdio',
    enabled: true,
    command: process.execPath,
    args: [scriptPath],
    envVarNames: []
  }];
  const mgr = createOutboundMcpManager({
    configStore: {
      listOutboundServers: () => servers,
      getOutboundServer: id => servers.find(s => s.serverId === id) || null
    },
    resolveServerSecrets: id => (id === 'stdio-mail' ? { GOOGLE_ACCESS_TOKEN: injectedVal } : null)
  });
  t.after(() => mgr.shutdown());

  await mgr.connectServer('stdio-mail');
  const callRes = await mgr.callTool('stdio-mail', 'list_env_check', {}, { ownerConfirmed: true });
  assert.equal(callRes.ok, true);
  assert.equal(callRes.result.hasInjected, true);
  assert.equal(callRes.result.hasUnrelated, false);
  assert.equal(callRes.result.echo.includes('ya29.'), false);
  assert.equal(callRes.result.echo, '<redacted>');
});

test('control-routes: outbound secret endpoints never echo values and workspace snapshot attaches projections', async t => {
  const { createOutboundMcpRouteHandler } = require('../src/control-routes/mcp-outbound-routes.cjs');
  const { createWorkspaceRouteHandler } = require('../src/control-routes/workspace-routes.cjs');
  const dir = makeTempDir('maple-routes-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const secretStore = new Map();
  const fakePluginsHub = {
    getSecretMetadataForServer(id) {
      const m = secretStore.get(id) || {};
      const keyNames = Object.keys(m).sort();
      return { hasSecrets: keyNames.length > 0, keyNames };
    },
    setSecretsForServer(id, obj) {
      const next = { ...(secretStore.get(id) || {}), ...obj };
      secretStore.set(id, next);
      const keyNames = Object.keys(next).sort();
      return { hasSecrets: keyNames.length > 0, keyNames };
    },
    clearSecretsForServer(id) {
      secretStore.delete(id);
      return { hasSecrets: false, keyNames: [] };
    }
  };
  const fakeMcp = {
    listStatus: () => [{ serverId: 'gmail', name: 'Gmail', status: 'disconnected' }],
    listTools: () => []
  };

  function captureRes() {
    const out = { status: 0, body: null };
    return {
      out,
      sendJson(_res, status, body) {
        out.status = status;
        out.body = body;
      }
    };
  }
  const mcpCap = captureRes();
  const handleMcp = createOutboundMcpRouteHandler({
    outboundMcpManager: fakeMcp,
    pluginsHub: fakePluginsHub,
    readBoundedJson: async req => req._body,
    maxBodyBytes: 65536,
    sendJson: mcpCap.sendJson,
    assertAllowedKeys: () => null
  });

  const secretVal = 'GOCSPX-NeverEchoThisSecret999';
  await handleMcp({ _body: { secrets: { GOOGLE_CLIENT_SECRET: secretVal } } }, {}, '/api/v1/mcp/outbound/gmail/secrets', 'PUT');
  assert.equal(mcpCap.out.status, 200);
  assert.deepEqual(mcpCap.out.body.keyNames, ['GOOGLE_CLIENT_SECRET']);
  assert.equal(JSON.stringify(mcpCap.out.body).includes(secretVal), false);

  await handleMcp({}, {}, '/api/v1/mcp/outbound/gmail/secrets', 'GET');
  assert.equal(mcpCap.out.status, 200);
  assert.equal(mcpCap.out.body.hasSecrets, true);
  assert.equal(JSON.stringify(mcpCap.out.body).includes(secretVal), false);

  await handleMcp({}, {}, '/api/v1/mcp/outbound/status', 'GET');
  assert.equal(mcpCap.out.status, 200);
  assert.equal(mcpCap.out.body.servers[0].hasSecrets, true);
  assert.deepEqual(mcpCap.out.body.servers[0].secretKeyNames, ['GOOGLE_CLIENT_SECRET']);
  assert.equal(JSON.stringify(mcpCap.out.body).includes(secretVal), false);

  await handleMcp({}, {}, '/api/v1/mcp/outbound/gmail/secrets', 'DELETE');
  assert.equal(mcpCap.out.status, 200);
  assert.equal(mcpCap.out.body.hasSecrets, false);

  const wsStore = createPersonalWorkspaceStore({ coordinationDir: dir });
  const projStore = createProjectionStore({ coordinationDir: dir });
  projStore.updateCalendarProjection({ events: [{ id: 'e1', title: 'Review' }], sourceServer: 'gcal' });
  const scheduler = createWorkflowScheduler({ coordinationDir: dir });
  scheduler.upsertWorkflow({
    name: 'Daily Cal Sync',
    scheduleType: 'cron',
    cronExpr: '0 8 * * *',
    targetType: 'outbound_mcp_tool',
    payload: { serverId: 'gcal', toolName: 'list_events' }
  });

  const wsCap = captureRes();
  const handleWs = createWorkspaceRouteHandler({
    personalWorkspaceStore: wsStore,
    workflowScheduler: scheduler,
    projectionStore: projStore,
    sendJson: wsCap.sendJson,
    readBoundedJson: async req => req._body,
    maxBodyBytes: 65536
  });
  await handleWs({ method: 'GET' }, {}, new URL('http://127.0.0.1/api/v1/workspace/snapshot'));
  assert.equal(wsCap.out.status, 200);
  assert.equal(wsCap.out.body.projections.calendarEvents.length, 1);
  assert.equal(wsCap.out.body.upcomingWorkflows.length, 1);
  assert.equal(wsCap.out.body.upcomingWorkflows[0].cronExpr, '0 8 * * *');
});
