'use strict';
// Phase 1B: read-only, foreground-window, app-scoped UIA structural snapshot.
// UIA provider labels/titles are untrusted and private. Only generic labels
// on a strict allowlist may leave this adapter. Never exports PID/HWND/values.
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
const APPS=Object.freeze({
  notepad:'Notepad', firefox:'Firefox', code:'Visual Studio Code',
  explorer:'File Explorer', chrome:'Chrome', msedge:'Microsoft Edge'
});
const LABELS=new Set([
  'file','edit','view','help','new','open','save','print','search',
  'back','forward','reload','refresh','home','close','cancel','ok',
  'yes','no','settings','menu','minimize','maximize','restore'
]);
const ROLES=new Set([
  'Button','MenuItem','TabItem','CheckBox','RadioButton',
  'ComboBox','TreeItem','Edit','ToolBar','Menu','Group','Pane','Text'
]);
const CONTROLS=new Set(['Button','MenuItem','TabItem','CheckBox',
  'RadioButton','ComboBox','TreeItem','Edit']);
const PATTERNS=new Set(['Invoke','Toggle','SelectionItem','ExpandCollapse','Value']);
const MAX_NODES=40, MAX_CONTROLS=18;

function denied(reason,status='BLOCKED'){
  return {schema:'maple.windows-inspect/0.1',status,reason,execution:'NONE',
    generalActEnabled:false,hostEnforcement:'NOT_ATTESTED',
    appActionExecuted:false,windowContentRead:false,fieldValuesRead:false,
    screenshotsCaptured:false};
}
function validRequest(args){
  return args && typeof args==='object' && !Array.isArray(args) &&
    Object.getPrototypeOf(args)===Object.prototype &&
    Object.keys(args).length===1 && Object.hasOwn(args,'app') &&
    typeof args.app==='string' && Object.hasOwn(APPS,args.app);
}
function sanitize(reply,app,now=Date.now()){
  if(!Object.hasOwn(APPS,app))return denied('unsupported_app');
  if(reply?.contractVersion!=='0.2.0-m1b' || reply.ok!==true ||
     reply.status!=='ok' || reply.error!==null ||
     reply.observation?.schemaVersion!=='0.2.0' ||
     reply.observation.source!=='windows-uia-control-view')
    return denied('invalid_observation','UNKNOWN');

  const o=reply.observation, w=o.window, p=o.privacy, s=o.stats;
  if(!p || p.fieldValuesRead!==false || p.screenshotsCaptured!==false ||
     p.automationIdsRead!==false || p.passwordFieldsRedacted!==true ||
     p.controlNames!=='action-controls-only')
    return denied('privacy_contract_failed','UNKNOWN');
  if(!w || typeof w.processName!=='string' ||
     w.processName.toLowerCase()!==app || w.scopeApplied!==true ||
     w.scopeMatched!==true || !Number.isInteger(w.processId) ||
     w.processId<=0 || !Number.isFinite(w.handle) || w.handle<=0 ||
     !Number.isFinite(w.processStartUtcTicks) || w.processStartUtcTicks<=0)
    return denied('scope_not_verified','UNKNOWN');
  if(!s || !Number.isInteger(s.nodeCount) || s.nodeCount<1 ||
     s.nodeCount>MAX_NODES || typeof s.truncated!=='boolean' ||
     typeof s.depthLimited!=='boolean' ||
     !Array.isArray(o.elements) || o.elements.length!==s.nodeCount ||
     o.limits?.maxDepth!==2 || o.limits?.maxNodes!==MAX_NODES ||
     typeof o.snapshotId!=='string' || !/^[0-9a-f]{32}$/.test(o.snapshotId))
    return denied('invalid_observation_bounds','UNKNOWN');
  const observedAt=Date.parse(o.observedAtUtc);
  if(!Number.isFinite(observedAt) || now-observedAt>15000 ||
     observedAt-now>2500)return denied('stale_observation','UNKNOWN');

  const controls=[],counts={},known=new Map();
  let omittedLabels=0,hiddenPasswordNodes=0;
  for(let i=0;i<o.elements.length;i++){
    const n=o.elements[i],id='n'+i;
    if(!n || n.id!==id || typeof n.role!=='string' ||
       n.role.length>48 || !Number.isInteger(n.depth) ||
       n.depth<0 || n.depth>2 || typeof n.enabled!=='boolean' ||
       typeof n.focused!=='boolean' || typeof n.offscreen!=='boolean' ||
       typeof n.password!=='boolean' || typeof n.ambiguous!=='boolean' ||
       !Number.isInteger(n.sameParentRoleLabelCount) ||
       n.sameParentRoleLabelCount<1 || n.sameParentRoleLabelCount>MAX_NODES ||
       !Array.isArray(n.patterns) || n.patterns.length>2 ||
       n.patterns.some(x=>!PATTERNS.has(x)) ||
       (n.label!==null && (typeof n.label!=='string' || n.label.length>80)) ||
       (i===0 ? (n.depth!==0 || n.parentId!==null) :
         (!known.has(n.parentId) || known.get(n.parentId)!==n.depth-1)) ||
       (n.password && (n.label!==null || n.patterns.length!==0)))
      return denied('unsafe_control_snapshot','UNKNOWN');
    known.set(id,n.depth);
    if(n.password){hiddenPasswordNodes++;continue}
    if(!ROLES.has(n.role))continue;
    counts[n.role]=(counts[n.role]||0)+1;
    if(!CONTROLS.has(n.role))continue;
    const safeLabel=typeof n.label==='string' &&
      LABELS.has(n.label.trim().toLowerCase()) ? n.label.trim().toLowerCase() : null;
    if(n.label!==null && safeLabel===null)omittedLabels++;
    if(controls.length<MAX_CONTROLS){
      controls.push({
        role:n.role,label:safeLabel,enabled:n.enabled,focused:n.focused,
        offscreen:n.offscreen,ambiguous:n.ambiguous,
        patterns:n.patterns.slice()
      });
    }
  }
  return {schema:'maple.windows-inspect/0.1',status:'READONLY_OK',
    execution:'READONLY_SCOPED_UIA_STRUCTURE',app:APPS[app],
    observedAtUtc:o.observedAtUtc,scope:'explicit_app_foreground_exact_window',
    identityRevalidated:true,coverage:'bounded_control_view',
    sampleNodes:s.nodeCount,sampleTruncated:s.truncated,
    depthLimited:s.depthLimited,returnedControls:controls.length,
    controls,roleCounts:counts,omittedLabels,hiddenPasswordNodes,
    fieldValuesRead:false,windowContentRead:false,screenshotsCaptured:false,
    appActionExecuted:false,generalActEnabled:false,
    hostEnforcement:'NOT_ATTESTED',
    note:'UIA patterns describe affordances; no action permission or app task outcome'};
}
function inspectWindow(args,{runner=spawnSync,clock=Date.now}={}){
  if(!validRequest(args))return denied('invalid_arguments');
  let r;
  try{
    r=runner('powershell.exe',[
      '-NoProfile','-NonInteractive','-File',OBSERVER,
      '-MaxDepth','2','-MaxNodes',String(MAX_NODES),
      '-TimeoutMs','7000','-ExpectedProcessName',args.app
    ],{cwd:ROOT,encoding:'utf8',shell:false,windowsHide:true,
      timeout:9500,maxBuffer:98304,stdio:['ignore','pipe','pipe']});
  }catch{return denied('observer_unavailable','UNKNOWN')}
  if(r?.error || r?.signal || r?.status!==0 ||
     typeof r?.stdout!=='string' ||
     Buffer.byteLength(r.stdout,'utf8')>98304)
    return denied('observer_unavailable','UNKNOWN');
  let receipt;
  try{receipt=JSON.parse(r.stdout.trim())}
  catch{return denied('invalid_observer_receipt','UNKNOWN')}
  if(receipt?.status==='blocked' &&
     ['window_changed','window_scope_mismatch'].includes(receipt.error?.code))
    return denied('target_window_changed');
  if(receipt?.status==='error')return denied('observer_unavailable','UNKNOWN');
  return sanitize(receipt,args.app,clock());
}
module.exports={inspectWindow,sanitize,validRequest,APPS};
