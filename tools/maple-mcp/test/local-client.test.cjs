'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const os=require('node:os');
const {
  client,validateList,sanitizeReceipt,EXPECTED_TOOLS
}=require('../client.cjs');

const script=path.resolve(__dirname,'../client.cjs');
function run(args,{cwd}={}){
  const p=spawnSync(process.execPath,[script,...args],{
    cwd,encoding:'utf8',shell:false,windowsHide:true,timeout:15000,maxBuffer:8192
  });
  assert.equal(p.signal,null);
  const lines=p.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length,1,'one bounded JSON receipt');
  return {exit:p.status,data:JSON.parse(lines[0])};
}
function tools(){
  return {tools:EXPECTED_TOOLS.map(name=>({
    name,description:'bounded local tool',
    inputSchema:{type:'object',additionalProperties:false},
    annotations:{readOnlyHint:name!=='maple_browser_fixture',destructiveHint:false}
  }))};
}
test('client inventory must match exact approved native tool surface',()=>{
  assert.equal(validateList(tools()),true);
  const added=tools();added.tools.push({name:'start_process'});
  assert.equal(validateList(added),false);
  const removed=tools();removed.tools.pop();
  assert.equal(validateList(removed),false);
  const reordered=tools();reordered.tools.reverse();
  assert.equal(validateList(reordered),false);
  const broad=tools();broad.tools[0].annotations.readOnlyHint=false;
  assert.equal(validateList(broad),false);
  const arbitrary=tools();arbitrary.tools[0].inputSchema.additionalProperties=true;
  assert.equal(validateList(arbitrary),false);
});
test('client has no arbitrary operation or caller-provided parameters',()=>{
  for(const args of [
    [],['start_process'],['write_file'],['act'],['status','--command','whoami'],
    ['repo','--root','C:/'],['media','--play'],['tools/call'],
    ['status','approved=true'],['media','--url','https://example.com'],
    ['inspect-firefox','--pid','123'],['inspect-powershell']
  ]){
    const r=run(args);
    assert.equal(r.exit,2,args.join(' '));
    assert.equal(r.data.status,'BLOCKED');
    assert.equal(r.data.reason,'exact_command_required');
    assert.equal(r.data.realWindowsActionAuthorized,false);
  }
});
test('status receipt demands explicit no-host-enforcement and no-owner-grant fields',()=>{
  const receipt={
    schema:'maple.mcp/0.1',status:'AVAILABLE',generalActEnabled:false,
    ownerGrantAvailable:false,hostEnforcement:'NOT_ATTESTED',
    capabilities:[...EXPECTED_TOOLS],secret:'PRIVATE'
  };
  const response={isError:false,content:[{type:'text',text:JSON.stringify(receipt)}]};
  const r=sanitizeReceipt('status',response);
  assert.equal(r.status,'AVAILABLE');
  assert.equal(r.nativeToolCount,9);
  assert.ok(!JSON.stringify(r).includes('PRIVATE'));
  assert.equal(sanitizeReceipt('status',{...response,content:[{type:'text',
    text:JSON.stringify({...receipt,ownerGrantAvailable:true})}]}).status,'UNKNOWN');
  assert.equal(sanitizeReceipt('status',{...response,content:[{type:'text',
    text:JSON.stringify({...receipt,hostEnforcement:'ENFORCED'})}]}).status,'UNKNOWN');
});
test('repo and media receipts are sanitized and cannot claim playback/action',()=>{
  const wrap=x=>({isError:false,content:[{type:'text',text:JSON.stringify(x)}]});
  const repo=sanitizeReceipt('repo',wrap({
    schema:'maple.mcp/0.1',status:'READONLY_OK',execution:'READONLY_REPO_METADATA',
    branch:'safe',head:'a'.repeat(40),clean:true,changedEntries:0,
    contents:'TOP-SECRET'
  }));
  assert.equal(repo.status,'READONLY_OK');
  assert.ok(!JSON.stringify(repo).includes('TOP-SECRET'));
  const media=sanitizeReceipt('media',wrap({
    schema:'maple.media-observation/0.1',status:'NO_FIREFOX_SESSION',
    execution:'READONLY_MEDIA_STATUS',firefoxSessionCount:0,
    playbackStatus:'UNKNOWN',metadataRead:false,appActionExecuted:false,
    autoplayVerified:false,generalActEnabled:false,
    hostEnforcement:'NOT_ATTESTED',song:'PRIVATE'
  }));
  assert.equal(media.status,'NO_FIREFOX_SESSION');
  assert.equal(media.mediaIdentityVerified,false);
  assert.ok(!JSON.stringify(media).includes('PRIVATE'));
});
test('foreground receipt exposes only allowlisted identity, never raw window content',()=>{
 const wrap=(data,isError=false)=>({isError,content:[{type:'text',text:JSON.stringify(data)}]});
 const receipt={schema:'maple.windows-foreground/0.1',status:'READONLY_OK',
  execution:'READONLY_FOREGROUND_APP_IDENTITY',app:'Firefox',
  observedAtUtc:new Date().toISOString(),scope:'foreground_root_only',
  coverage:'identity_only',fieldValuesRead:false,controlLabelsRead:false,
  windowContentRead:false,screenshotsCaptured:false,appActionExecuted:false,
  generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',secret:'PRIVATE_WINDOW'};
 const safe=sanitizeReceipt('foreground',wrap(receipt));
 assert.equal(safe.status,'READONLY_OK');
 assert.equal(safe.app,'Firefox');
 assert.ok(!JSON.stringify(safe).includes('PRIVATE_WINDOW'));
 assert.equal(sanitizeReceipt('foreground',wrap({...receipt,windowContentRead:true})).status,'UNKNOWN');
 assert.equal(sanitizeReceipt('foreground',wrap({...receipt,app:'Password Manager'})).status,'UNKNOWN');
 const denied=sanitizeReceipt('foreground',wrap({schema:receipt.schema,status:'BLOCKED',
  reason:'unsupported_foreground_app',appActionExecuted:false,windowContentRead:false,
  generalActEnabled:false,hostEnforcement:'NOT_ATTESTED'},true));
 assert.equal(denied.status,'BLOCKED');
 assert.equal(denied.app,undefined);
});

test('bounded window inspection client validates and strips untrusted provider fields',()=>{
 const wrap=(value,isError=false)=>({isError,content:[{type:'text',text:JSON.stringify(value)}]});
 const receipt={
  schema:'maple.windows-inspect/0.1',status:'READONLY_OK',
  execution:'READONLY_SCOPED_UIA_STRUCTURE',app:'Firefox',
  generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',
  appActionExecuted:false,windowContentRead:false,fieldValuesRead:false,
  screenshotsCaptured:false,identityRevalidated:true,
  scope:'explicit_app_foreground_exact_window',coverage:'bounded_control_view',
  observedAtUtc:new Date().toISOString(),sampleNodes:3,
  sampleTruncated:false,depthLimited:true,returnedControls:1,
  controls:[{role:'Button',label:'file',enabled:true,focused:false,
    offscreen:false,ambiguous:false,patterns:['Invoke']}],
  hiddenPasswordNodes:0,omittedLabels:2,
  secret:'PRIVATE_WINDOW_TITLE'
 };
 const out=sanitizeReceipt('inspect-firefox',wrap(receipt));
 assert.equal(out.status,'READONLY_OK');
 assert.equal(out.app,'Firefox');
 assert.equal(out.controls[0].label,'file');
 assert.equal(out.identityRevalidated,true);
 assert.equal(out.appActionExecuted,false);
 assert.ok(!JSON.stringify(out).includes('PRIVATE_WINDOW_TITLE'));
 for(const mutation of [
  x=>x.app='Notepad',
  x=>x.windowContentRead=true,
  x=>x.controls[0].label='PRIVATE_PASSWORD',
  x=>x.controls[0].role='Process',
  x=>x.controls[0].patterns=['Execute'],
  x=>x.identityRevalidated=false,
  x=>x.controls.push({role:'PRIVATE'})
 ]){
  const bad=JSON.parse(JSON.stringify(receipt));mutation(bad);
  const result=sanitizeReceipt('inspect-firefox',wrap(bad));
  assert.equal(result.status,'UNKNOWN');
  assert.ok(!JSON.stringify(result).includes('PRIVATE_PASSWORD'));
 }
 const denied=sanitizeReceipt('inspect-notepad',wrap({
  schema:receipt.schema,status:'BLOCKED',reason:'target_window_changed',
  generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',
  appActionExecuted:false,windowContentRead:false,
  fieldValuesRead:false,screenshotsCaptured:false,
  secret:'PRIVATE'
 },true));
 assert.equal(denied.status,'BLOCKED');
 assert.equal(denied.app,undefined);
 assert.ok(!JSON.stringify(denied).includes('PRIVATE'));
});

test('native local client connects without remote Desktop Commander',()=>{
  const s=run(['status']);
  assert.equal(s.exit,0);
  assert.equal(s.data.status,'AVAILABLE');
  assert.equal(s.data.path,'LOCAL_NATIVE_MCP_STDIO');
  assert.equal(s.data.desktopCommanderRequiredByClient,false);
  assert.equal(s.data.chatgptConnectionAttested,false);
  assert.equal(s.data.hostEnforcement,'NOT_ATTESTED');
  assert.equal(s.data.realWindowsActionAuthorized,false);
});
test('repo status works directly from an unrelated working directory',()=>{
  const r=run(['repo'],{cwd:os.tmpdir()});
  assert.equal(r.exit,0);
  assert.equal(r.data.status,'READONLY_OK');
  assert.equal(r.data.capability,'maple_repo_status');
  assert.equal(r.data.path,'LOCAL_NATIVE_MCP_STDIO');
  assert.match(r.data.head,/^[0-9a-f]{40}$/);
  assert.equal(Number.isInteger(r.data.changedEntries),true);
  assert.equal(r.data.realWindowsActionAuthorized,false);
});

test('inaccessible server fails closed without leaking file paths',async()=>{
  const result=await client('status',{server:path.join(__dirname,'nonexistent-server.cjs'),
    timeout:2000});
  assert.equal(result.status,'UNKNOWN');
  assert.equal(result.hostEnforcement,'NOT_ATTESTED');
  assert.ok(!JSON.stringify(result).includes('nonexistent-server'));
});
