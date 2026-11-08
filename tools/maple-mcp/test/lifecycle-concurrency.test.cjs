'use strict';
// Native stdio lifecycle test only: no tunnel start/stop, no real Windows action.
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {client}=require('../client.cjs');
const SERVER=path.resolve(__dirname,'../server.cjs');
const request=(id,method,params)=>({jsonrpc:'2.0',id,method,...(params?{params}:{})});
const notify=method=>({jsonrpc:'2.0',method});
const status=id=>request(id,'tools/call',{name:'maple_status',arguments:{}});
const unknown=id=>request(id,'tools/call',{name:'start_process',arguments:{command:'whoami',approved:true}});
const init=id=>request(id,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'maple-lifecycle-test',version:'1'}});
const readResult=r=>JSON.parse(r?.result?.content?.[0]?.text??'null');
function batch(messages){
  const p=spawnSync(process.execPath,[SERVER],{
    encoding:'utf8',input:messages.map(JSON.stringify).join('\n')+'\n',
    timeout:10000,maxBuffer:1024*1024,windowsHide:true,shell:false
  });
  assert.equal(p.error,undefined);
  assert.equal(p.signal,null);
  assert.equal(p.status,0,p.stderr);
  assert.equal(p.stderr,'','unexpected diagnostics');
  const replies=p.stdout.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const ids=messages.filter(m=>Object.hasOwn(m,'id')).map(m=>m.id);
  assert.equal(replies.length,ids.length,'no missing or unsolicited replies');
  assert.equal(new Set(replies.map(r=>r.id)).size,ids.length,'no duplicate IDs');
  assert.deepEqual(new Set(replies.map(r=>r.id)),new Set(ids),'exact response correlation');
  return new Map(replies.map(r=>[r.id,r]));
}
test('16 full legacy handshakes succeed in separate new native clients',async()=>{
  const results=await Promise.all(Array.from({length:16},()=>client('status',{timeout:9000})));
  for(const r of results){
    assert.equal(r.status,'AVAILABLE');
    assert.equal(r.capability,'maple_status');
    assert.equal(r.hostEnforcement,'NOT_ATTESTED');
    assert.equal(r.realWindowsActionAuthorized,false);
  }
});
test('stateless calls before legacy handshake and after notification survive 100 mixed requests',()=>{
  const input=[],expected=new Map();
  for(let i=1;i<=40;i++){input.push(status('pre-'+i));expected.set('pre-'+i,'AVAILABLE');}
  input.push(init('init-1'));
  input.push(notify('notifications/initialized'));
  input.push(request('list-1','tools/list'));
  for(let i=1;i<=40;i++){input.push(status('post-'+i));expected.set('post-'+i,'AVAILABLE');}
  for(let i=1;i<=18;i++){input.push(unknown('deny-'+i));expected.set('deny-'+i,'DENIED');}
  const replies=batch(input);
  assert.equal(replies.get('init-1').result.protocolVersion,'2025-06-18');
  assert.equal(replies.get('list-1').result.tools.length,9);
  for(const [id,kind] of expected){
    const r=replies.get(id);
    if(kind==='DENIED')assert.equal(r?.error?.code,-32602,id);
    else assert.equal(readResult(r).status,'AVAILABLE',id);
  }
  assert.equal(replies.size,100);
});
test('32 overlapping simulated clients share one native child without lost or misrouted replies',()=>{
  const input=[];
  for(let i=0;i<32;i++){
    input.push(request('client-'+i+'-list','tools/list'));
    input.push(status('client-'+i+'-status'));
    input.push(unknown('client-'+i+'-blocked'));
  }
  const replies=batch(input);
  for(let i=0;i<32;i++){
    assert.equal(replies.get('client-'+i+'-list')?.result?.tools?.length,9);
    assert.equal(readResult(replies.get('client-'+i+'-status')).status,'AVAILABLE');
    assert.equal(replies.get('client-'+i+'-blocked')?.error?.code,-32602);
  }
  assert.equal(replies.size,96);
});
test('notification has no reply and supported protocol initializes independently',()=>{
  const input=[
    notify('notifications/initialized'),
    request(1,'initialize',{protocolVersion:'2026-07-28',capabilities:{},clientInfo:{name:'local-test',version:'1'}}),
    notify('notifications/initialized'),
    status(2)
  ];
  const replies=batch(input);
  assert.equal(replies.size,2);
  assert.equal(replies.get(1)?.result?.protocolVersion,'2026-07-28');
  assert.equal(readResult(replies.get(2)).status,'AVAILABLE');
});
