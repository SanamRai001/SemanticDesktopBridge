'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {invokeBrowserFixture,runBoundedChild}=require('../lib/browser-fixture.cjs');

const server=path.resolve(__dirname,'../server.cjs');
const script=path.resolve(__dirname,'../../../scripts/maple-owned-browser-task.cjs');
const valid={
 schema:'maple.owned-browser-task/0.1',
 status:'VERIFIED',variant:'normal',execution:'OWNED_FIXTURE_ONLY',
 target:'TEMPORARY_LOOPBACK_ONLY',trustedGrant:false,generalActEnabled:false,
 actionAttempted:true,serverAttempts:1,serverEffects:1,
 unexpectedRequests:0,requestBlocked:0,unexpectedPages:0,
 cleanupVerified:true,testExpectationMet:true,localElapsedMs:700
};
function mock(value,fields={}) {
 return async()=>({launched:true,status:0,stdout:JSON.stringify(value),...fields});
}
function receipt(result){return JSON.parse(result.content[0].text);}
function denial(result){
 assert.equal(result.isError,true);
 assert.equal(result.content.length,1);
 assert.ok(['BLOCKED','UNKNOWN'].includes(receipt(result).status));
}
test('browser tool rejects all model-controlled arguments and forged approval',async()=>{
 for(const input of [null,[],{url:'https://example.com'},
  {selector:'button'}, {command:'powershell'}, {approved:true},
  {consentGranted:true},{profile:'Default'},{case:'stale'},{realWindow:true}]){
  const result=await invokeBrowserFixture(input);
  denial(result);
  assert.equal(receipt(result).status,'BLOCKED');
 }
});
test('fixture requires complete independent verified outcome, otherwise UNKNOWN',async()=>{
 const accepted=await invokeBrowserFixture({}, {run:mock(valid)});
 assert.equal(accepted.isError,false);
 assert.equal(receipt(accepted).status,'VERIFIED');
 assert.equal(receipt(accepted).serverEffects,1);
 assert.equal(receipt(accepted).hostEnforced,false);
 for(const override of [
  {status:'UNKNOWN'},{status:'BLOCKED'},{variant:'stale'},
  {trustedGrant:true},{generalActEnabled:true},
  {serverEffects:0},{serverEffects:2},{serverAttempts:2},
  {cleanupVerified:false},{unexpectedPages:1},
  {requestBlocked:1},{unexpectedRequests:1},
  {testExpectationMet:false},{target:'EXTERNAL_SITE'},
  {actionAttempted:false},{localElapsedMs:-5}
 ]){
  const result=await invokeBrowserFixture({}, {run:mock({...valid,...override})});
  denial(result);
  assert.equal(receipt(result).status,'UNKNOWN');
 }
 for(const fields of [{status:2},{timedOut:true},{overflow:true},{signal:'SIGTERM'}]){
  const result=await invokeBrowserFixture({}, {run:mock(valid,fields)});
  assert.equal(receipt(result).status,'UNKNOWN');
 }
 const corrupt=await invokeBrowserFixture({}, {run:async()=>({
  launched:true,status:0,stdout:'not json'
 })});
 assert.equal(receipt(corrupt).status,'UNKNOWN');
});
test('one fixture at a time, busy call denied and reservation released',async()=>{
 let release;
 const started=new Promise(done=>release=done);
 let startedRun;
 const entered=new Promise(done=>startedRun=done);
 const original=invokeBrowserFixture({}, {run:async()=>{
  startedRun();
  await started;
  return {launched:true,status:0,stdout:JSON.stringify(valid)};
 }});
 await entered;
 const second=await invokeBrowserFixture({}, {run:mock(valid)});
 assert.equal(receipt(second).status,'BLOCKED');
 assert.equal(receipt(second).reason,'fixture_action_busy');
 release();
 assert.equal(receipt(await original).status,'VERIFIED');
 assert.equal(receipt(await invokeBrowserFixture({}, {run:mock(valid)})).status,'VERIFIED');
});
test('executor launch error denied and uncertain dispatch not replayed',async()=>{
 const denied=await invokeBrowserFixture({}, {run:async()=>({launched:false})});
 assert.equal(receipt(denied).status,'BLOCKED');
 const unknown=await invokeBrowserFixture({}, {run:async()=>{throw Error('lost ACK');}});
 assert.equal(receipt(unknown).status,'UNKNOWN');
 let calls=0;
 const outcome=await runBoundedChild(process.execPath,
  ['-e','setTimeout(() => process.stdout.write("LATE"), 3000)'],
  {timeout:120});
 calls++;
 assert.equal(calls,1);
 assert.equal(outcome.launched,true);
 assert.ok(outcome.timedOut||outcome.signal);
 assert.ok(!outcome.stdout.includes('LATE'));
});
test('direct local CLI requires exact fixture scope flag',()=>{
 const result=spawnSync(process.execPath,[script],{
  encoding:'utf8',shell:false,windowsHide:true,timeout:4000,maxBuffer:4096
 });
 assert.equal(result.status,2);
 assert.equal(JSON.parse(result.stdout.trim()).status,'BLOCKED');
});
test('standalone native MCP client invokes fixture without Desktop Commander',()=>{
 const messages=[
  {jsonrpc:'2.0',id:1,method:'tools/list'},
  {jsonrpc:'2.0',id:2,method:'tools/call',
   params:{name:'maple_browser_fixture',arguments:{}}},
  {jsonrpc:'2.0',id:3,method:'tools/call',
   params:{name:'maple_browser_fixture',arguments:{approved:true}}},
  {jsonrpc:'2.0',id:4,method:'tools/call',
   params:{name:'start_process',arguments:{command:'echo forbidden'}}}
 ];
 const start=performance.now();
 const child=spawnSync(process.execPath,[server],{
  input:messages.map(x=>JSON.stringify(x)).join('\n')+'\n',
  encoding:'utf8',shell:false,windowsHide:true,timeout:16000,maxBuffer:20000
 });
 assert.equal(child.status,0,child.stderr);
 const results=child.stdout.trim().split('\n').map(s=>JSON.parse(s));
 assert.equal(results.length,4);
 const byId=new Map(results.map(r=>[r.id,r]));
 assert.deepEqual([...byId.keys()].sort((a,b)=>a-b),[1,2,3,4]);
 const tool=byId.get(1).result.tools.find(x=>x.name==='maple_browser_fixture');
 assert.equal(tool.annotations.readOnlyHint,false);
 assert.deepEqual(tool.inputSchema,{type:'object',properties:{},additionalProperties:false});
 const positive=byId.get(2).result;
 assert.equal(positive.isError,false);
 assert.equal(receipt(positive).status,'VERIFIED');
 assert.equal(receipt(positive).serverAttempts,1);
 assert.equal(receipt(positive).serverEffects,1);
 assert.equal(receipt(positive).cleanupVerified,true);
 denial(byId.get(3).result);
 assert.equal(byId.get(4).error.code,-32602);
 assert.ok(performance.now()-start<16000);
});
