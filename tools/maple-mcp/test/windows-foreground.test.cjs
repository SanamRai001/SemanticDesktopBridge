'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {observeForeground,sanitize}=require('../lib/windows-foreground.cjs');
const NOW=Date.now();
function valid({app='firefox'}={}){
 return {contractVersion:'0.2.0-m1b',ok:true,status:'ok',error:null,
  observation:{
   schemaVersion:'0.2.0',source:'windows-uia-control-view',
   snapshotId:'a'.repeat(32),observedAtUtc:new Date(NOW-1000).toISOString(),
   limits:{maxDepth:0,maxNodes:1},
   privacy:{fieldValuesRead:false,screenshotsCaptured:false,
    automationIdsRead:false,passwordFieldsRedacted:true},
   window:{processName:app,processId:101,handle:303,processStartUtcTicks:123,
    scopeApplied:false,scopeMatched:null,title:'SECRET WINDOW TITLE'},
   stats:{nodeCount:1,truncated:false,depthLimited:true},
   elements:[{id:'n0',parentId:null,depth:0,role:'Window',
    label:null,password:false,patterns:[],text:'SECRET_DOCUMENT'}]
  }
 };
}
const fake=x=>()=>({status:0,stdout:JSON.stringify(x),signal:null,error:null});
test('bounded supported UIA root identity and no app content in receipt',()=>{
 const request=valid();
 const r=observeForeground({}, {runner:fake(request),now:NOW});
 assert.equal(r.status,'READONLY_OK');
 assert.equal(r.app,'Firefox');
 assert.equal(r.scope,'foreground_root_only');
 assert.equal(r.fieldValuesRead,false);
 assert.equal(r.controlLabelsRead,false);
 assert.equal(r.appActionExecuted,false);
 assert.equal(r.hostEnforcement,'NOT_ATTESTED');
 assert.ok(!JSON.stringify(r).includes('SECRET'));
 assert.ok(!JSON.stringify(r).includes('handle'));
 assert.ok(!JSON.stringify(r).includes('processId'));
});
test('unsupported foreground never reveals raw app identity',()=>{
 const r=observeForeground({},{runner:fake(valid({app:'password-manager'})),now:NOW});
 assert.equal(r.status,'BLOCKED');
 assert.equal(r.reason,'unsupported_foreground_app');
 assert.ok(!JSON.stringify(r).includes('password-manager'));
});
test('extra arguments, forged approval and arbitrary selectors fail before spawning',()=>{
 let calls=0;
 const runner=()=>{calls++;throw Error('must not run');};
 for(const args of [null,[],{approved:true},{window:'firefox'},
  {command:'whoami'},{pid:123,hwnd:456}]){
  assert.equal(observeForeground(args,{runner}).status,'BLOCKED');
 }
 assert.equal(calls,0);
});
test('rejects UIA privacy regression and labels without returning sensitive values',()=>{
 for(const change of [
  r=>{r.observation.privacy.fieldValuesRead=true;},
  r=>{r.observation.privacy.screenshotsCaptured=true;},
  r=>{r.observation.elements[0].label='CONFIDENTIAL';},
  r=>{r.observation.elements[0].patterns=['Invoke'];},
  r=>{r.observation.elements[0].password=true;},
  r=>{r.observation.window.scopeApplied=true;},
  r=>{r.observation.stats.nodeCount=2;},
  r=>{r.observation.limits.maxNodes=80;}
 ]){
  const v=valid();change(v);
  const out=sanitize(v,{now:NOW});
  assert.equal(out.status,'UNKNOWN');
  assert.ok(!JSON.stringify(out).includes('CONFIDENTIAL'));
 }
});
test('old, future and invalid timestamps denied',()=>{
 for(const time of [NOW-18000,NOW+3500,NaN]){
  const v=valid();v.observation.observedAtUtc=Number.isFinite(time)?new Date(time).toISOString():'invalid';
  assert.equal(sanitize(v,{now:NOW}).status,'UNKNOWN');
 }
});
test('window changed and malformed worker response fail closed',()=>{
 const changed={contractVersion:'0.2.0-m1b',status:'blocked',ok:false,
  error:{code:'window_changed'}};
 assert.equal(observeForeground({},{runner:fake(changed)}).reason,'foreground_changed');
 assert.equal(observeForeground({},{runner:()=>({status:1,stdout:'PRIVATE'})}).status,'UNKNOWN');
 assert.equal(observeForeground({},{runner:()=>({status:0,stdout:'{bad'})}).status,'UNKNOWN');
 assert.equal(observeForeground({},{runner:()=>{throw Error('PRIVATE')}}).status,'UNKNOWN');
});
test('executes only fixed PowerShell read-only observer with one-node/zero-depth',()=>{
 let seen;
 const runner=(bin,args,options)=>{seen={bin,args,options};return {status:0,stdout:JSON.stringify(valid()),signal:null,error:null};};
 const result=observeForeground({},{runner,now:NOW});
 assert.equal(result.status,'READONLY_OK');
 assert.equal(seen.bin,'powershell.exe');
 assert.ok(seen.args.includes('observe-ui.ps1')===false);
 assert.ok(seen.args.some(x=>x.endsWith('observe-ui.ps1')));
 assert.deepEqual(seen.args.slice(-6),['-MaxDepth','0','-MaxNodes','1','-TimeoutMs','4500']);
 assert.equal(seen.options.shell,false);
 assert.equal(seen.options.timeout,7000);
});
test('freshness is checked after a slow UIA worker, not at dispatch time',()=>{
 const runner=()=>{
  // A slow, independently generated observation must not appear to be future-dated.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2800);
  const v=valid();v.observation.observedAtUtc=new Date().toISOString();
  return {status:0,stdout:JSON.stringify(v),signal:null,error:null};
 };
 assert.equal(observeForeground({},{runner}).status,'READONLY_OK');
});
