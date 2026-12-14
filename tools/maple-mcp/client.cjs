#!/usr/bin/env node
'use strict';
// Independent local *read-only* MCP client, not a ChatGPT host, service,
// owner-grant issuer, Windows sandbox, or general-purpose command runner.
// Fixed native server + exact named commands: no user-selected paths or args.
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const SERVER = path.join(__dirname, 'server.cjs');
const EXPECTED_TOOLS = Object.freeze([
  'maple_status', 'maple_repo_status', 'maple_browser_fixture',
  'maple_media_status', 'maple_playwright_preflight',
  'maple_visual_fixture', 'maple_read_project_file',
  'maple_foreground_app_status', 'maple_window_inspect'
]);
const INSPECT_COMMANDS = Object.freeze({
  'inspect-notepad':'notepad','inspect-firefox':'firefox',
  'inspect-code':'code','inspect-explorer':'explorer',
  'inspect-chrome':'chrome','inspect-msedge':'msedge'
});
const COMMANDS = Object.freeze({
  ...Object.fromEntries(Object.keys(INSPECT_COMMANDS).map(key=>[key,'maple_window_inspect'])),
  status: 'maple_status',
  repo: 'maple_repo_status',
  media: 'maple_media_status',
  foreground: 'maple_foreground_app_status'
});
const MAX_BYTES = 131072;
const TIMEOUT_MS = 18000;

function output(status, reason=null, data={}) {
  return {
    schema:'maple.native-client/0.1', status, reason,
    path:'LOCAL_NATIVE_MCP_STDIO',
    desktopCommanderRequiredByClient:false,
    chatgptConnectionAttested:false,
    hostEnforcement:'NOT_ATTESTED',
    realWindowsActionAuthorized:false,
    ...data
  };
}
function validateList(result) {
  const tools=result?.tools;
  return Array.isArray(tools) && tools.length===EXPECTED_TOOLS.length &&
    tools.every((tool,i)=>tool?.name===EXPECTED_TOOLS[i] &&
      typeof tool?.description==='string' &&
      tool.inputSchema?.type==='object' &&
      tool.inputSchema?.additionalProperties===false &&
      tool.annotations?.destructiveHint===false &&
      tool.annotations?.readOnlyHint===(tool.name!=='maple_browser_fixture'));
}
function sanitizeReceipt(command, response) {
  if(!response || (response.isError!==false && !((command==='foreground' || Object.hasOwn(INSPECT_COMMANDS,command)) && response.isError===true)) || !Array.isArray(response.content) ||
    response.content.length!==1 || response.content[0]?.type!=='text' ||
    typeof response.content[0].text!=='string')return output('UNKNOWN','invalid_tool_receipt');
  let value;
  try {value=JSON.parse(response.content[0].text);}catch{return output('UNKNOWN','invalid_tool_receipt');}
  if(command==='status') {
    if(value?.schema!=='maple.mcp/0.1' || value.status!=='AVAILABLE' ||
      value.generalActEnabled!==false || value.ownerGrantAvailable!==false ||
      value.hostEnforcement!=='NOT_ATTESTED' ||
      !Array.isArray(value.capabilities) ||
      value.capabilities.length!==EXPECTED_TOOLS.length ||
      !EXPECTED_TOOLS.every(x=>value.capabilities.includes(x)))
      return output('UNKNOWN','invalid_status_contract');
    return output('AVAILABLE',null,{capability:COMMANDS[command],
      nativeToolCount:value.capabilities.length,generalActEnabled:false});
  }
  if(command==='repo') {
    if(value?.schema!=='maple.mcp/0.1' || value.status!=='READONLY_OK' ||
      value.execution!=='READONLY_REPO_METADATA' ||
      typeof value.branch!=='string' || value.branch.length>120 ||
      !/^[0-9a-f]{40}$/.test(value.head||'') ||
      typeof value.clean!=='boolean' ||
      !Number.isInteger(value.changedEntries) || value.changedEntries<0)
      return output('UNKNOWN','invalid_repo_receipt');
    return output('READONLY_OK',null,{capability:COMMANDS[command],
      branch:value.branch,head:value.head,clean:value.clean,
      changedEntries:value.changedEntries});
  }
  if(command==='foreground') {
    if(value?.schema!=='maple.windows-foreground/0.1' ||
       value.generalActEnabled!==false || value.appActionExecuted!==false ||
       value.windowContentRead!==false || value.hostEnforcement!=='NOT_ATTESTED')
      return output('UNKNOWN','invalid_foreground_receipt');
    if(value.status==='BLOCKED' || value.status==='UNKNOWN') {
      if(response.isError!==true || !['unsupported_foreground_app','foreground_changed','observer_unavailable','invalid_observer_receipt','invalid_privacy_contract','invalid_window_identity','invalid_observation_bounds','invalid_observation_freshness','unsafe_observation','invalid_arguments'].includes(value.reason))
        return output('UNKNOWN','invalid_foreground_receipt');
      return output(value.status,value.reason,{capability:COMMANDS[command]});
    }
    if(response.isError!==false || value.status!=='READONLY_OK' ||
       value.execution!=='READONLY_FOREGROUND_APP_IDENTITY' ||
       typeof value.app!=='string' ||
       !['Firefox','Notepad','Visual Studio Code','File Explorer','Chrome','Microsoft Edge'].includes(value.app) ||
       value.fieldValuesRead!==false || value.controlLabelsRead!==false ||
       value.screenshotsCaptured!==false ||
       value.scope!=='foreground_root_only' || value.coverage!=='identity_only' ||
       !Number.isFinite(Date.parse(value.observedAtUtc)) ||
       Date.now()-Date.parse(value.observedAtUtc)>15000 ||
       Date.parse(value.observedAtUtc)-Date.now()>2500)
      return output('UNKNOWN','invalid_foreground_receipt');
    return output('READONLY_OK',null,{capability:COMMANDS[command],
      app:value.app,observedAtUtc:value.observedAtUtc,
      scope:'foreground_root_only',coverage:'identity_only',
      controlLabelsRead:false,appActionExecuted:false});
  }
  if(Object.hasOwn(INSPECT_COMMANDS,command)){
    const knownFailures=new Set(['invalid_arguments','unsupported_app','observer_unavailable',
      'invalid_observer_receipt','target_window_changed','invalid_observation',
      'privacy_contract_failed','scope_not_verified','invalid_observation_bounds',
      'stale_observation','unsafe_control_snapshot']);
    if(value?.schema!=='maple.windows-inspect/0.1' ||
       value.generalActEnabled!==false || value.hostEnforcement!=='NOT_ATTESTED' ||
       value.appActionExecuted!==false || value.windowContentRead!==false ||
       value.fieldValuesRead!==false || value.screenshotsCaptured!==false)
      return output('UNKNOWN','invalid_window_inspection_receipt');
    if(value.status==='BLOCKED'||value.status==='UNKNOWN'){
      if(response.isError!==true || !knownFailures.has(value.reason))
        return output('UNKNOWN','invalid_window_inspection_receipt');
      return output(value.status,value.reason,{capability:COMMANDS[command]});
    }
    const expectedApp={
      notepad:'Notepad',firefox:'Firefox',code:'Visual Studio Code',
      explorer:'File Explorer',chrome:'Chrome',msedge:'Microsoft Edge'
    }[INSPECT_COMMANDS[command]];
    const roles=new Set(['Button','MenuItem','TabItem','CheckBox','RadioButton',
      'ComboBox','TreeItem','Edit','ToolBar','Menu','Group','Pane','Text']);
    const genericLabels=new Set(['file','edit','view','help','new','open','save','print',
      'search','back','forward','reload','refresh','home','close','cancel',
      'ok','yes','no','settings','menu','minimize','maximize','restore']);
    const patterns=new Set(['Invoke','Toggle','SelectionItem','ExpandCollapse','Value']);
    if(response.isError!==false || value.status!=='READONLY_OK' ||
       value.execution!=='READONLY_SCOPED_UIA_STRUCTURE' ||
       value.app!==expectedApp || value.identityRevalidated!==true ||
       value.scope!=='explicit_app_foreground_exact_window' ||
       value.coverage!=='bounded_control_view' ||
       !Number.isFinite(Date.parse(value.observedAtUtc)) ||
       Date.now()-Date.parse(value.observedAtUtc)>15000 ||
       Date.parse(value.observedAtUtc)-Date.now()>2500 ||
       !Number.isInteger(value.sampleNodes) || value.sampleNodes<1 ||
       value.sampleNodes>40 || typeof value.sampleTruncated!=='boolean' ||
       typeof value.depthLimited!=='boolean' ||
       !Array.isArray(value.controls) || value.controls.length>18 ||
       value.returnedControls!==value.controls.length ||
       value.controls.some(c=>!c || !roles.has(c.role) ||
         (c.label!==null && !genericLabels.has(c.label)) ||
         typeof c.enabled!=='boolean' || typeof c.focused!=='boolean' ||
         typeof c.offscreen!=='boolean' || typeof c.ambiguous!=='boolean' ||
         !Array.isArray(c.patterns) || c.patterns.length>2 ||
         c.patterns.some(x=>!patterns.has(x))) ||
       !Number.isInteger(value.hiddenPasswordNodes) ||
       value.hiddenPasswordNodes<0 || value.hiddenPasswordNodes>40 ||
       !Number.isInteger(value.omittedLabels) || value.omittedLabels<0 ||
       value.omittedLabels>40)
      return output('UNKNOWN','invalid_window_inspection_receipt');
    return output('READONLY_OK',null,{
      capability:COMMANDS[command],app:expectedApp,
      observedAtUtc:value.observedAtUtc,identityRevalidated:true,
      coverage:'bounded_control_view',sampleNodes:value.sampleNodes,
      sampleTruncated:value.sampleTruncated,depthLimited:value.depthLimited,
      controls:value.controls.map(c=>({
        role:c.role,label:c.label,enabled:c.enabled,focused:c.focused,
        offscreen:c.offscreen,ambiguous:c.ambiguous,patterns:[...c.patterns]
      })),hiddenPasswordNodes:value.hiddenPasswordNodes,
      omittedLabels:value.omittedLabels,appActionExecuted:false
    });
  }
  if(command==='media'){
    const statuses=new Set(['NO_FIREFOX_SESSION','FIREFOX_SESSION_FOUND','AMBIGUOUS','UNKNOWN','UNSUPPORTED']);
    const playback=new Set(['Playing','Paused','Stopped','Changing','Closed','Opened','UNKNOWN']);
    if(value?.schema!=='maple.media-observation/0.1' ||
      !statuses.has(value.status) ||
      value.execution!=='READONLY_MEDIA_STATUS' ||
      !Number.isInteger(value.firefoxSessionCount) || value.firefoxSessionCount<0 ||
      value.firefoxSessionCount>100 ||
      !playback.has(value.playbackStatus) ||
      value.metadataRead!==false || value.appActionExecuted!==false ||
      value.autoplayVerified!==false || value.generalActEnabled!==false ||
      value.hostEnforcement!=='NOT_ATTESTED')
      return output('UNKNOWN','invalid_media_receipt');
    return output(value.status,null,{capability:COMMANDS[command],
      firefoxSessionCount:value.firefoxSessionCount,
      playbackStatus:value.playbackStatus,mediaIdentityVerified:false});
  }
  return output('BLOCKED','unsupported_command');
}
function client(command, {node=process.execPath, server=SERVER, timeout=TIMEOUT_MS}={}) {
  if (!Object.hasOwn(COMMANDS,command))return Promise.resolve(output('BLOCKED','unsupported_command'));
  return new Promise(resolve=>{
    let child, finished=false, raw='', total=0, nextId=1;
    const pending=new Map();
    const end=value=>{
      if(finished)return;
      finished=true;clearTimeout(deadline);
      for(const fail of pending.values())fail(null);
      pending.clear();
      try{child?.stdin.end()}catch{}
      if(child && !child.killed) {
        const cleanup=setTimeout(()=>{if(!child.killed)child.kill()},400);
        cleanup.unref?.();
      }
      resolve(value);
    };
    const failure=()=>end(output('UNKNOWN','native_mcp_unavailable'));
    const send=(method,params=null,notification=false)=>{
      if(finished)return Promise.reject(Error('finished'));
      const request={jsonrpc:'2.0',...(notification?{}:{id:nextId++}),method,
        ...(params===null?{}:{params})};
      if(notification) {
        child.stdin.write(JSON.stringify(request)+'\n');return Promise.resolve(null);
      }
      return new Promise((resolveResult,reject)=>{
        pending.set(request.id,resolveResult);
        child.stdin.write(JSON.stringify(request)+'\n',err=>{
          if(err){pending.delete(request.id);reject(Error('write_failed'));}
        });
      });
    };
    try {
      child=spawn(node,[server],{
        cwd:ROOT,shell:false,windowsHide:true,stdio:['pipe','pipe','ignore']
      });
    }catch{return failure();}
    child.once('error',failure);
    child.once('close',()=>{if(!finished)failure();});
    child.stdout.on('data',chunk=>{
      total+=chunk.length;
      if(total>MAX_BYTES)return failure();
      raw+=chunk.toString('utf8');
      let idx;
      while((idx=raw.indexOf('\n'))>=0){
        const line=raw.slice(0,idx);raw=raw.slice(idx+1);
        let msg;
        try{msg=JSON.parse(line);}catch{return failure();}
        if(msg?.jsonrpc!=='2.0' || !Object.hasOwn(msg,'id') ||
          !pending.has(msg.id))return failure();
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    });
    const deadline=setTimeout(()=>end(output('UNKNOWN','native_mcp_timeout')),timeout);
    (async()=>{
      const init=await send('initialize',{
        protocolVersion:'2025-06-18',capabilities:{},
        clientInfo:{name:'maple-native-local-cli',version:'0.1'}
      });
      if(init?.result?.serverInfo?.name!=='maple-mcp' ||
        init.result.protocolVersion!=='2025-06-18')return end(output('UNKNOWN','mcp_handshake_rejected'));
      await send('notifications/initialized',null,true);
      const list=await send('tools/list');
      if(!validateList(list?.result))return end(output('BLOCKED','unexpected_native_tool_surface'));
      const args=Object.hasOwn(INSPECT_COMMANDS,command)?{app:INSPECT_COMMANDS[command]}:{};
      const response=await send('tools/call',{name:COMMANDS[command],arguments:args});
      if(!response?.result)return end(output('UNKNOWN','native_tool_failed'));
      end(sanitizeReceipt(command,response.result));
    })().catch(failure);
  });
}
if(require.main===module){
  const valid=process.argv.length===3 && Object.hasOwn(COMMANDS,process.argv[2]);
  const task=valid?client(process.argv[2]):Promise.resolve(output('BLOCKED','exact_command_required'));
  task.then(r=>{process.stdout.write(JSON.stringify(r)+'\n');
    if(r.status==='BLOCKED' || r.status==='UNKNOWN')process.exitCode=2;
  }).catch(()=>{process.stdout.write(JSON.stringify(output('UNKNOWN','client_failed'))+'\n');
    process.exitCode=2;
  });
}
module.exports={client,validateList,sanitizeReceipt,EXPECTED_TOOLS,output};
