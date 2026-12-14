'use strict';
// Bounded foreground-app identity from the existing read-only UIA observer.
// No title, document text, controls, window handle, PID, screenshot or input
// leaves this adapter. This is not owner consent or an action grant.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const PKG_ROOT=path.resolve(__dirname,'../../..');
const REPO_ROOT=path.resolve(__dirname,'../../../../..');
function resolveObserverLocation(){
  const pkgCandidate=path.join(PKG_ROOT,'scripts','observe-ui.ps1');
  if(fs.existsSync(pkgCandidate))return {root:PKG_ROOT,observer:pkgCandidate};
  const repoCandidate=path.join(REPO_ROOT,'scripts','observe-ui.ps1');
  if(fs.existsSync(repoCandidate))return {root:REPO_ROOT,observer:repoCandidate};
  return {root:PKG_ROOT,observer:pkgCandidate};
}
const {root:ROOT,observer:OBSERVER}=resolveObserverLocation();
const SUPPORTED=Object.freeze({
  firefox:'Firefox', notepad:'Notepad', code:'Visual Studio Code',
  explorer:'File Explorer', chrome:'Chrome', msedge:'Microsoft Edge'
});
function blocked(reason,status='BLOCKED'){
  return {schema:'maple.windows-foreground/0.1',status,reason,
    execution:'NONE',generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',
    appActionExecuted:false,windowContentRead:false};
}
function validArgs(args){
  return args!==null && typeof args==='object' && !Array.isArray(args) &&
    Object.getPrototypeOf(args)===Object.prototype && Object.keys(args).length===0;
}
function sanitize(reply,{now=Date.now()}={}){
  if(reply?.contractVersion!=='0.2.0-m1b' || reply.ok!==true ||
     reply.status!=='ok' || reply.error!==null ||
     reply.observation?.schemaVersion!=='0.2.0' ||
     reply.observation?.source!=='windows-uia-control-view')
    return blocked('observation_unavailable','UNKNOWN');
  const o=reply.observation, p=o.privacy, w=o.window, s=o.stats;
  if(!p || p.fieldValuesRead!==false || p.screenshotsCaptured!==false ||
     p.automationIdsRead!==false || p.passwordFieldsRedacted!==true)
    return blocked('invalid_privacy_contract','UNKNOWN');
  if(!w || w.scopeApplied!==false || !Number.isSafeInteger(w.processId) ||
     w.processId<=0 || typeof w.processName!=='string' ||
     w.processName.length>64)
    return blocked('invalid_window_identity','UNKNOWN');
  if(!s || s.nodeCount!==1 || !Array.isArray(o.elements) ||
     o.elements.length!==1 || o.limits?.maxDepth!==0 ||
     o.limits?.maxNodes!==1 ||
     typeof o.snapshotId!=='string' || !/^[a-f0-9]{32}$/.test(o.snapshotId))
    return blocked('invalid_observation_bounds','UNKNOWN');
  const at=Date.parse(o.observedAtUtc);
  if(!Number.isFinite(at) || now-at>15000 || at-now>2500)
    return blocked('invalid_observation_freshness','UNKNOWN');
  const first=o.elements[0];
  if(first?.label!==null || first?.parentId!==null ||
     first?.depth!==0 || first?.password!==false ||
     !Array.isArray(first?.patterns) || first.patterns.length!==0 ||
     typeof first.role!=='string' || first.role.length>40)
    return blocked('unsafe_observation','UNKNOWN');
  const processName=w.processName.toLowerCase();
  if(!Object.hasOwn(SUPPORTED,processName))
    return blocked('unsupported_foreground_app');
  const app=SUPPORTED[processName];
  return {schema:'maple.windows-foreground/0.1',
    status:'READONLY_OK',execution:'READONLY_FOREGROUND_APP_IDENTITY',
    app,observedAtUtc:o.observedAtUtc,
    scope:'foreground_root_only',coverage:'identity_only',
    fieldValuesRead:false,controlLabelsRead:false,windowContentRead:false,
    screenshotsCaptured:false,appActionExecuted:false,
    generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',
    verified:'fresh_uia_root_identity_not_app_task_state'};
}
function observeForeground(args,{runner=spawnSync,now}={}){
  if(!validArgs(args))return blocked('invalid_arguments');
  let result;
  try{
    result=runner('powershell.exe',[
      '-NoProfile','-NonInteractive','-File',OBSERVER,
      '-MaxDepth','0','-MaxNodes','1','-TimeoutMs','4500'
    ],{cwd:ROOT,encoding:'utf8',shell:false,windowsHide:true,
      timeout:7000,maxBuffer:8192,stdio:['ignore','pipe','pipe']});
  }catch{return blocked('observer_unavailable','UNKNOWN');}
  if(result?.error || result?.signal || result?.status!==0 ||
     typeof result?.stdout!=='string' ||
     Buffer.byteLength(result.stdout,'utf8')>8192)
    return blocked('observer_unavailable','UNKNOWN');
  let reply;
  try{reply=JSON.parse(result.stdout.trim());}catch{
    return blocked('invalid_observer_receipt','UNKNOWN');
  }
  if(reply?.status==='blocked' &&
     ['window_scope_mismatch','window_changed'].includes(reply.error?.code))
    return blocked('foreground_changed');
  if(reply?.status==='error')return blocked('observer_unavailable','UNKNOWN');
  // Compare against clock at receipt ingestion, not before the slow UIA worker.
  return sanitize(reply,{now:now ?? Date.now()});
}
module.exports={observeForeground,sanitize,validArgs};
