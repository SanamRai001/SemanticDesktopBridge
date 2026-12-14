'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { observeMediaStatus, parseProbe } = require('../lib/media-status.cjs');
const server = path.join(__dirname, '..', 'server.cjs');

const safe = {
  schema: 'maple.safe-entry/0.1',
  status: 'FIREFOX_SESSION_FOUND',
  execution: 'READONLY_MEDIA_STATUS',
  source: 'windows-gsmtc',
  trustedGrant: false,
  generalActEnabled: false,
  autoplayVerified: false,
  firefoxSessionCount: 1,
  playbackStatus: 'Playing'
};
const completed = (receipt, extra = {}) => ({
  started: true, code: 0, signal: null,
  stdout: JSON.stringify(receipt), ...extra
});
const read = result => observeMediaStatus({}, {run: async () => result});
test('read-only media tool refuses all caller-controlled targets and approvals', async () => {
  for (const input of [
    null, [], {application: 'Chrome'}, {window: 'private'},
    {url: 'https://youtube.com'}, {approved: true},
    {play: true}, {command: 'powershell'}, {title: 'secret'}
  ]) {
    const result = await observeMediaStatus(input);
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.execution, 'NONE');
  }
});
test('sanitizes successful observation with no titles or mutating claims', async () => {
  const r = await read(completed({
    ...safe, title: 'PRIVATE MEDIA TITLE', url: 'http://example.com',
    artist: 'private artist', rawMetadata: 'private'
  }));
  assert.equal(r.status, 'FIREFOX_SESSION_FOUND');
  assert.equal(r.execution, 'READONLY_MEDIA_STATUS');
  assert.equal(r.playbackStatus, 'Playing');
  assert.equal(r.firefoxSessionCount, 1);
  assert.equal(r.metadataRead, false);
  assert.equal(r.appActionExecuted, false);
  assert.equal(r.mediaIdentityVerified, false);
  assert.equal(r.physicalAudioVerified, false);
  assert.equal(r.hostEnforcement, 'NOT_ATTESTED');
  assert.equal(JSON.stringify(r).includes('PRIVATE MEDIA TITLE'), false);
  assert.equal(JSON.stringify(r).includes('private artist'), false);
});
test('valid absence, ambiguity and unsupported sources are not falsely verified as playback', async () => {
  for (const x of [
    {status:'NO_FIREFOX_SESSION',firefoxSessionCount:0,playbackStatus:'UNKNOWN'},
    {status:'AMBIGUOUS',firefoxSessionCount:3,playbackStatus:'UNKNOWN'},
    {status:'UNSUPPORTED',firefoxSessionCount:0,playbackStatus:'UNKNOWN'}
  ]) {
    const r = await read(completed({...safe,...x}));
    assert.equal(r.status, x.status);
    assert.equal(r.autoplayVerified, false);
    assert.equal(r.mediaIdentityVerified, false);
  }
});
test('rejects malformed and contradictory receipts as UNKNOWN', async () => {
  const invalid = [
    {...safe, autoplayVerified:true},
    {...safe, trustedGrant:true},
    {...safe, source:'other'},
    {...safe, playbackStatus:'BROKEN'},
    {...safe, firefoxSessionCount:2},
    {...safe, status:'AMBIGUOUS',playbackStatus:'Playing'},
    {...safe, status:'NO_FIREFOX_SESSION',firefoxSessionCount:1},
    {...safe, status:'UNKNOWN',playbackStatus:'Playing'},
    {...safe, status:'FILE_CONTENT'}
  ];
  for (const x of invalid) {
    const r = await read(completed(x));
    assert.equal(r.status, 'UNKNOWN');
    assert.ok(r.reason);
  }
  for (const value of [
    {started:false}, {started:true, timedOut:true},
    {started:true,signal:'SIGTERM',code:0,stdout:JSON.stringify(safe)},
    {started:true,code:2,stdout:JSON.stringify(safe)},
    {started:true,code:0,stdout:'not-json'},
    {started:true,code:0,stdout:'x'.repeat(3100)}
  ]) assert.equal((await read(value)).status,'UNKNOWN');
  assert.equal(parseProbe(completed(safe)).status,'FIREFOX_SESSION_FOUND');
});
test('standard local MCP client can discover and invoke media status with no Desktop Commander', () => {
  const messages = [
    {jsonrpc:'2.0',id:1,method:'tools/list'},
    {jsonrpc:'2.0',id:2,method:'tools/call',
      params:{name:'maple_media_status',arguments:{}}},
    {jsonrpc:'2.0',id:3,method:'tools/call',
      params:{name:'maple_media_status',arguments:{approved:true}}}
  ];
  const proc = spawnSync(process.execPath,[server],{
    shell:false,encoding:'utf8',windowsHide:true,timeout:16000,
    input:messages.map(v=>JSON.stringify(v)).join('\n')+'\n',
    maxBuffer:20000
  });
  assert.equal(proc.status,0,proc.stderr);
  const replies=proc.stdout.trim().split('\n').map(x=>JSON.parse(x));
  const byId=new Map(replies.map(r=>[r.id,r]));
  assert.equal(replies.length,3);
  const media=byId.get(1).result.tools.find(t=>t.name==='maple_media_status');
  assert.equal(media.annotations.readOnlyHint,true);
  assert.equal(media.inputSchema.additionalProperties,false);
  const output=JSON.parse(byId.get(2).result.content[0].text);
  assert.equal(output.schema,'maple.media-observation/0.1');
  assert.ok(['NO_FIREFOX_SESSION','FIREFOX_SESSION_FOUND','AMBIGUOUS','UNKNOWN','UNSUPPORTED'].includes(output.status));
  assert.equal(output.generalActEnabled,false);
  assert.ok(!JSON.stringify(output).includes('title'));
  assert.equal(JSON.parse(byId.get(3).result.content[0].text).status,'BLOCKED');
  assert.equal(byId.get(3).result.isError,true);
});
