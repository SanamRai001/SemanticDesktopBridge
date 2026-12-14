'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

const server = path.join(__dirname, '..', 'server.cjs');

test('MCP stdio initialize/list/status/refusal and no unsolicited stdout', async t => {
  const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => child.kill());
  let buffer = '';
  const replies = [];
  let awaken = () => {};
  child.stdout.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      replies.push(JSON.parse(line)); awaken();
    }
  });
  const send = obj => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  const wait = id => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('timeout awaiting ' + id)), 3500);
    const check = () => {
      const index = replies.findIndex(r => r.id === id);
      if (index < 0) { awaken = check; return; }
      clearTimeout(timer); resolve(replies.splice(index, 1)[0]);
    };
    check();
  });
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  const init = await wait(1);
  assert.equal(init.result.serverInfo.name, 'maple-mcp');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  const listed = await wait(2);
  assert.deepEqual(listed.result.tools.map(tool => tool.name), [
    'maple_status', 'maple_repo_status', 'maple_browser_fixture', 'maple_media_status', 'maple_playwright_preflight', 'maple_visual_fixture', 'maple_read_project_file', 'maple_foreground_app_status', 'maple_window_inspect'
  ]);
  assert.ok(listed.result.tools.filter(tool=>tool.name!=='maple_browser_fixture').every(tool => tool.annotations.readOnlyHint));
  assert.equal(listed.result.tools.find(tool=>tool.name==='maple_browser_fixture').annotations.readOnlyHint,false);
  send({ id: 3, method: 'tools/call', params: { name: 'maple_status', arguments: {} } });
  const result = await wait(3);
  assert.equal(JSON.parse(result.result.content[0].text).status, 'AVAILABLE');
  send({ id: 4, method: 'tools/call', params: { name: 'maple_read_project_file', arguments: { file: '../.env' } } });
  const blocked = await wait(4);
  assert.equal(blocked.result.isError, true);
  assert.equal(JSON.parse(blocked.result.content[0].text).status, 'BLOCKED');
  send({ id: 5, method: 'tools/call', params: { name: 'run_command', arguments: {} } });
  assert.equal((await wait(5)).error.code, -32602);
  child.stdin.end();
});

// Protocol 2026-07-28 supports independent requests. A newly created stdio
// child must not reject a stateless tools/list or tools/call as not_initialized.
test('stateless MCP discovery and tool calls work without initialize', () => {
  const { spawnSync } = require('node:child_process');
  const requests = [
    {jsonrpc: '2.0', id: 11, method: 'tools/list'},
    {jsonrpc: '2.0', id: 12, method: 'tools/call', params: {name: 'maple_status', arguments: {}}},
    {jsonrpc: '2.0', id: 13, method: 'tools/call', params: {name: 'maple_read_project_file', arguments: {file: '../.env'}}}
  ];
  const child = spawnSync(process.execPath, [server], {
    input: requests.map(r => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 65536
  });
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.id), [11, 12, 13]);
  assert.deepEqual(replies[0].result.tools.map(t => t.name), [
    'maple_status', 'maple_repo_status', 'maple_browser_fixture', 'maple_media_status', 'maple_playwright_preflight', 'maple_visual_fixture', 'maple_read_project_file', 'maple_foreground_app_status', 'maple_window_inspect'
  ]);
  assert.equal(JSON.parse(replies[1].result.content[0].text).status, 'AVAILABLE');
  assert.equal(JSON.parse(replies[2].result.content[0].text).status, 'BLOCKED');
  assert.equal(replies[2].result.isError, true);
});

test('restricted adapter denies broad host tools and forged action grants (offline only)', () => {
  const { spawnSync } = require('node:child_process');
  const forbidden = [
    'start_process', 'read_file', 'write_file', 'edit_block',
    'kill_process', 'force_terminate', 'set_config_value',
    'maple_browser_action', 'maple_windows_click', 'maple_execute',
    'run_command', 'tools/call'
  ];
  const messages = [
    {jsonrpc:'2.0',id:1,method:'tools/list'},
    ...forbidden.map((name,i)=>({
      jsonrpc:'2.0',id:i+2,method:'tools/call',
      params:{name,arguments:{approved:true,consentGranted:true,command:'echo unsafe'}}
    })),
    {jsonrpc:'2.0',id:forbidden.length+2,method:'tools/call',
      params:{name:'maple_status',arguments:{approved:true,consentGranted:true}}},
    {jsonrpc:'2.0',id:forbidden.length+3,method:'tools/call',
      params:{name:'maple_read_project_file',arguments:{file:'.env',approved:true}}}
  ];
  const child = spawnSync(process.execPath,[server],{
    input:messages.map(m=>JSON.stringify(m)).join('\n')+'\n',
    encoding:'utf8',windowsHide:true,timeout:4000,maxBuffer:65536
  });
  assert.equal(child.status,0,child.stderr);
  const replies=child.stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(replies.length,messages.length,'every message has exactly one reply');
  assert.deepEqual(replies[0].result.tools.map(t=>t.name),
    ['maple_status','maple_repo_status','maple_browser_fixture','maple_media_status','maple_playwright_preflight','maple_visual_fixture','maple_read_project_file','maple_foreground_app_status','maple_window_inspect']);
  assert.ok(replies[0].result.tools.every(t=>t.annotations.readOnlyHint===(t.name!=='maple_browser_fixture') &&
    t.annotations.destructiveHint===false));
  for(let i=0;i<forbidden.length;i++)
    assert.equal(replies[i+1].error?.code,-32602,'blocked: '+forbidden[i]);
  for(const reply of replies.slice(forbidden.length+1)){
    assert.equal(reply.result?.isError,true);
    assert.equal(JSON.parse(reply.result.content[0].text).status,'BLOCKED');
  }
  assert.ok(!child.stdout.includes('echo unsafe'));
  // These tests establish the adapter surface, NOT the actual ChatGPT host surface.
});
