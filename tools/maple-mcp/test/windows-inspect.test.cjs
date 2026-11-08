'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inspectWindow,sanitize}=require('../lib/windows-inspect.cjs');
const NOW=Date.now();
function fixture(app='firefox'){
 return {contractVersion:'0.2.0-m1b',ok:true,status:'ok',error:null,
  observation:{
   schemaVersion:'0.2.0',source:'windows-uia-control-view',
   snapshotId:'a'.repeat(32),observedAtUtc:new Date(NOW-1000).toISOString(),
   limits:{maxDepth:2,maxNodes:40},stats:{nodeCount:4,truncated:false,
     depthLimited:true,skippedNodes:0},
   privacy:{fieldValuesRead:false,screenshotsCaptured:false,
     automationIdsRead:false,passwordFieldsRedacted:true,
     controlNames:'action-controls-only'},
   window:{processName:app,processId:123,handle:456,
     processStartUtcTicks:638000000000000000,scopeApplied:true,
     scopeMatched:true,title:'PRIVATE DOC TITLE'},
   elements:[
    {id:'n0',parentId:null,depth:0,role:'Window',label:null,
      enabled:true,focused:true,offscreen:false,password:false,
      patterns:[],ambiguous:false,sameParentRoleLabelCount:1},
    {id:'n1',parentId:'n0',depth:1,role:'Button',
      label:'SECRET_ACCOUNT_MESSAGE',enabled:true,focused:false,
      offscreen:false,password:false,patterns:['Invoke'],
      ambiguous:false,sameParentRoleLabelCount:1},
    {id:'n2',parentId:'n0',depth:1,role:'MenuItem',
      label:'File',enabled:true,focused:false,offscreen:false,
      password:false,patterns:['ExpandCollapse'],ambiguous:false,
      sameParentRoleLabelCount:1},
    {id:'n3',parentId:'n0',depth:1,role:'Edit',label:null,
      enabled:true,focused:false,offscreen:false,password:true,
      patterns:[],ambiguous:false,sameParentRoleLabelCount:1}
   ]
  }
 };
}
function mock(value){
 return ()=>({status:0,stdout:JSON.stringify(value),signal:null,error:null});
}
test('one selected scoped window returns only bounded generic roles and labels',()=>{
 const out=sanitize(fixture(),'firefox',NOW);
 assert.equal(out.status,'READONLY_OK');
 assert.equal(out.app,'Firefox');
 assert.equal(out.identityRevalidated,true);
 assert.equal(out.scope,'explicit_app_foreground_exact_window');
 assert.equal(out.sampleNodes,4);
 assert.equal(out.returnedControls,2);
 assert.equal(out.controls[0].label,null);
 assert.equal(out.controls[0].patterns[0],'Invoke');
 assert.equal(out.controls[1].label,'file');
 assert.equal(out.hiddenPasswordNodes,1);
 assert.equal(out.omittedLabels,1);
 assert.equal(out.appActionExecuted,false);
 assert.equal(out.windowContentRead,false);
 assert.ok(!JSON.stringify(out).includes('PRIVATE DOC TITLE'));
 assert.ok(!JSON.stringify(out).includes('SECRET_ACCOUNT_MESSAGE'));
 assert.ok(!JSON.stringify(out).includes('638000000'));
 assert.ok(!JSON.stringify(out).includes('handle'));
 assert.ok(!JSON.stringify(out).includes('processId'));
});
test('wrong selected app or missing exact foreground-window attestation denied',()=>{
 for(const mutate of [
  x=>x.observation.window.processName='notepad',
  x=>x.observation.window.scopeApplied=false,
  x=>x.observation.window.scopeMatched=false,
  x=>x.observation.window.handle=0,
  x=>x.observation.window.processId=0,
  x=>x.observation.window.processStartUtcTicks=0
 ]){
  const x=fixture();mutate(x);
  assert.equal(sanitize(x,'firefox',NOW).status,'UNKNOWN');
 }
});
test('invalid privacy, invalid parent, leaked password name, bad pattern denied',()=>{
 for(const mutate of [
  x=>x.observation.privacy.fieldValuesRead=true,
  x=>x.observation.privacy.screenshotsCaptured=true,
  x=>x.observation.privacy.automationIdsRead=true,
  x=>x.observation.elements[3].label='PASSWORD',
  x=>x.observation.elements[2].patterns=['Invoke','Delete'],
  x=>x.observation.elements[1].parentId='missing',
  x=>x.observation.elements[1].depth=0,
  x=>x.observation.stats.nodeCount=41,
  x=>x.observation.limits.maxNodes=200
 ]){
  const x=fixture();mutate(x);
  assert.equal(sanitize(x,'firefox',NOW).status,'UNKNOWN');
 }
});
test('stale and future observations denied without raw receipt leakage',()=>{
 for(const time of [NOW-17000,NOW+4000,NaN]){
  const x=fixture();x.observation.observedAtUtc=Number.isFinite(time)?
   new Date(time).toISOString():'bad date';
  assert.equal(sanitize(x,'firefox',NOW).status,'UNKNOWN');
 }
});
test('unsupported app, malformed or forged arguments never reach observer',()=>{
 let calls=0;const runner=()=>{calls++;throw Error('should-not-run')};
 for(const request of [{},null,[],{app:'powershell'},{app:'firefox',approved:true},
   {app:'firefox',pid:999},{app:'firefox',path:'C:/secrets'},
   {app:'Firefox'}, {app:'firefox',command:'whoami'}]){
  assert.equal(inspectWindow(request,{runner}).status,'BLOCKED');
 }
 assert.equal(calls,0);
});
test('worker called with only fixed script, fixed limits, and selected app name',()=>{
 let capture;
 const runner=(command,args,options)=>{
  capture={command,args,options};
  return {status:0,stdout:JSON.stringify(fixture()),signal:null,error:null};
 };
 const out=inspectWindow({app:'firefox'},{runner,clock:()=>NOW});
 assert.equal(out.status,'READONLY_OK');
 assert.equal(capture.command,'powershell.exe');
 assert.deepEqual(capture.args.slice(-8),[
  '-MaxDepth','2','-MaxNodes','40','-TimeoutMs','7000',
  '-ExpectedProcessName','firefox'
 ]);
 assert.ok(capture.args[3].endsWith('observe-ui.ps1'));
 assert.equal(capture.options.shell,false);
 assert.equal(capture.options.timeout,9500);
 assert.equal(capture.options.stdio[0],'ignore');
});
test('changed window, timeout, error or invalid observer response fails closed',()=>{
 const changed={status:'blocked',error:{code:'window_scope_mismatch'}};
 assert.equal(inspectWindow({app:'firefox'},{runner:mock(changed)}).status,'BLOCKED');
 for(const response of [
  {status:0,stdout:'not json'},
  {status:1,stdout:'PRIVATE'},
  {error:new Error('PRIVATE'),status:null},
  {signal:'SIGTERM',status:null,stdout:'PRIVATE'},
  {status:0,stdout:JSON.stringify({status:'error',error:{code:'worker_failed'}})}
 ]){
  const out=inspectWindow({app:'firefox'},{runner:()=>response});
  assert.equal(out.status,'UNKNOWN');
  assert.ok(!JSON.stringify(out).includes('PRIVATE'));
 }
});
test('clock for freshness checks is read after worker returns',()=>{
 const order=[];
 const runner=()=>{
  order.push('worker');
  return {status:0,stdout:JSON.stringify(fixture()),signal:null,error:null}
 };
 const clock=()=>{order.push('clock');return NOW};
 assert.equal(inspectWindow({app:'firefox'},{runner,clock}).status,'READONLY_OK');
 assert.deepEqual(order,['worker','clock']);
});
