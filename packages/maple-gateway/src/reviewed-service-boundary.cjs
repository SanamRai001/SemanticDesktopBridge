'use strict';
// Host-configured recipe group; reuses the real rank broker and managed worker.
// No program/argv/cwd/approval flag from the remote caller, no new process store.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createRankWideBroker}=require('./rank-wide-broker.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');
const NAME=/^[a-z0-9][a-z0-9_-]{0,79}$/,HEX=/^[a-f0-9]{64}$/;
const KEY=/^[a-f0-9]{32,64}$/;
const sha=x=>createHash('sha256').update(x).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
 Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const blocked=reason=>({status:'BLOCKED',reason});
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function verifySource(root,p){
 if(!exact(p,['path','sha256'])||!HEX.test(p.sha256)||typeof p.path!=='string'||p.path.length>240||
    !/^[a-z0-9._/-]+$/i.test(p.path)||p.path.split('/').some(x=>!x||x==='.'||x==='..'||
     x.startsWith('.')||/(secret|credential|password|token|api[-_]?key|private[-_]?key)/i.test(x)))throw Error('invalid_reviewed_source');
 const file=path.resolve(root,...p.path.split('/'));
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size>1024*1024||
    !samePath(fs.realpathSync.native(file),file))throw Error('unsafe_reviewed_source');
 const bytes=fs.readFileSync(file);
 const after=fs.lstatSync(file);
 if(bytes.length!==before.size||before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||after.isSymbolicLink()||!samePath(fs.realpathSync.native(file),file)||
    sha(bytes)!==p.sha256)throw Error('reviewed_source_changed');
}
function createReviewedServiceBoundary({recipes,manager,resolveRequester,approve=requestRankApproval,pinExecutable,validateStart,normalizeReadiness}={}){
 if(!Array.isArray(recipes)||recipes.length<1||recipes.length>4||
    typeof manager?.startReviewed!=='function'||typeof manager?.handle!=='function'||
    typeof resolveRequester!=='function'||typeof pinExecutable!=='function'||
    typeof validateStart!=='function'||typeof normalizeReadiness!=='function')
  throw TypeError('trusted_reviewed_service_configuration_required');
 const config=new Map();
 for(const r of structuredClone(recipes)){
  if(!exact(r,['name','program','args','cwd','timeoutMs','readiness','pins'])||!NAME.test(r.name)||
    config.has(r.name)||!path.isAbsolute(r.program)||!path.isAbsolute(r.cwd)||
    !Array.isArray(r.args)||!r.args.every(x=>typeof x==='string')||
    !Number.isSafeInteger(r.timeoutMs)||r.timeoutMs<1000||!Array.isArray(r.pins)||r.pins.length<1||r.pins.length>8)
   throw Error('invalid_reviewed_service_recipe');
  const core={action:'start',program:r.program,args:r.args,cwd:r.cwd,timeoutMs:r.timeoutMs};
  if(validateStart(core)!==true)throw Error('invalid_reviewed_service_command');
  const check=normalizeReadiness(r.readiness);
  for(const p of r.pins)verifySource(r.cwd,p);
  config.set(r.name,{name:r.name,core,readiness:check,pins:r.pins});
 }
 const preview=[...config.values()].map(r=>JSON.stringify({name:r.name,...r.core,readiness:r.readiness,pins:r.pins})).join('\n');
 if(preview.length>2300)throw Error('reviewed_group_preview_too_large');
 const storage=new AsyncLocalStorage(),handles=new Map();
 let epoch=0,closed=false;
 const requester=async()=>{try{const who=await resolveRequester();return typeof who==='string'&&HEX.test(who)?who:null}catch{return null}};
 async function snapshot(){
  const rows=[];
  for(const r of config.values()){
   for(const p of r.pins)verifySource(r.core.cwd,p);
   const identity=await pinExecutable(r.core.program,r.core.cwd);
   if(typeof identity!=='string'||!identity)throw Error('service_identity_unverified');
   for(const p of r.pins)verifySource(r.core.cwd,p);
   rows.push([r,identity]);
  }
  return sha(JSON.stringify(rows));
 }
 const broker=createRankWideBroker({resolveRequester:requester,
  eligibleActions:['process.start_owned'],
  authorizeTarget:r=>{const c=storage.getStore();return !!c&&!closed&&c.epoch===epoch&&
   r.resource.kind==='owned_process'&&r.resource.id===c.group&&r.action==='process.start_owned'&&r.path===null},
  approve:details=>{const c=storage.getStore();return approve({...details,
   workspaceLabel:'Reviewed services / requested '+c.name,
   rankScopeNote:'All clients of this owner-enabled gateway may reuse the approved recipe group. Individual requester identity is NOT verified. Allow once starts only '+c.name+'. Allow this rank covers ONLY this listed group of reviewed recipes for the duration. No arbitrary shell, elevated execution or production changes. Source pins are limited to listed files; dependencies and other code may change. Owned handles can be used to observe and stop your own launched services. Group SHA-256: '+c.group+'\n'+preview})}
 });
 const live=async c=>!closed&&c.epoch===epoch&&await requester()===c.who&&c.epoch===epoch;
 async function dispatch(a){
  if(closed)return blocked('service_boundary_shutdown');
  const who=await requester();
  if(!who)return blocked('owner_transport_scope_required');
  if(exact(a,['action'])&&a.action==='list')return {status:'OK',recipes:[...config.keys()]};
  if(!a||!config.has(a.name))return blocked('reviewed_service_unknown');
  if(a.action==='start'&&exact(a,['action','name','requestKey'])&&typeof a.requestKey==='string'&&KEY.test(a.requestKey)){
   const r=config.get(a.name),generation=epoch;
   let group;try{group=await snapshot()}catch{return blocked('reviewed_service_identity_changed')}
   const c={who,epoch:generation,group,name:r.name};
   if(!await live(c))return blocked('service_authorization_revoked');
   const resource={kind:'owned_process',id:group},req={action:'process.start_owned',resource,path:null};
   const requestKey=sha(JSON.stringify([who,group,r.name,a.requestKey]));
   const launch={...r.core,args:[...r.core.args],name:r.name,readiness:structuredClone(r.readiness),requestKey};
   const matches=v=>JSON.stringify([v.name,v.core,v.readiness])===JSON.stringify([r.name,r.core,r.readiness]);
   let authorization=null,verified=false;
   return storage.run(c,async()=>{
    let result;
    try{result=await manager.startReviewed(launch,{
     authorize:async v=>{
      if(!matches(v)||!await live(c))return blocked('reviewed_service_scope_changed');
      try{if(await snapshot()!==group)return blocked('reviewed_service_identity_changed')}catch{return blocked('reviewed_service_identity_changed')}
      authorization=await broker.authorize(req);
      if(!await live(c))return blocked('service_authorization_revoked');
      return {status:authorization.status==='ALLOW'?'APPROVED':authorization.status==='DENIED'?'DENIED':'BLOCKED'};
     },
     recheck:async v=>{
      if(authorization?.status!=='ALLOW'||!matches(v)||!await live(c))return false;
      try{if(await snapshot()!==group)return false}catch{return false}
      if(authorization.approvalMode==='RANK'&&(await broker.check(req)).status!=='ALLOW')return false;
      verified=await live(c);return verified;
     }
    })}catch{return {status:'UNKNOWN',reason:'service_dispatch_unverified'}}
    if(!await live(c))return {status:'UNKNOWN',reason:'service_scope_ended_during_dispatch'};
    if(typeof result?.jobId==='string'&&HEX.test(result.jobId)){
     const handle=handles.get(result.jobId);
     // Existing manager may return a replay without calling the consent hook.
     // Only an already issued handle or a freshly checked grant can expose it.
     if(!verified&&!(handle?.who===who&&handle.name===r.name&&handle.requestKey===requestKey)){
      if((await broker.check(req)).status!=='ALLOW'||!await live(c))return blocked('service_replay_requires_recovery');
     }
     if(handle&&(handle.who!==who||handle.name!==r.name||handle.requestKey!==requestKey))
      return {status:'UNKNOWN',reason:'service_handle_conflict'};
     if(!handle&&handles.size>=256)return {status:'UNKNOWN',reason:'service_handle_capacity'};
     handles.set(result.jobId,{who,name:r.name,requestKey});
    }
    return result;
   });
  }
  const fields=a.action==='output'?['action','name','jobId','stream','offset','length']:['action','name','jobId'];
  if(!['status','output','stop'].includes(a.action)||!exact(a,fields)||(typeof a.jobId!=='string'||!HEX.test(a.jobId)))return blocked('invalid_reviewed_service_action');
  const h=handles.get(a.jobId);
  if(h?.who!==who||h.name!==a.name)return blocked('service_handle_not_owned');
  const generation=epoch;
  if(!await live({who,epoch:generation}))return blocked('service_authorization_revoked');
  const result=await manager.handle(a);
  return await live({who,epoch:generation})?result:{status:'UNKNOWN',reason:'service_scope_ended_during_operation'};
 }
 function revokeAll(){epoch++;handles.clear();return broker.revokeAll()}
 function shutdown(){closed=true;revokeAll();broker.shutdown()}
 return Object.freeze({dispatch,status:()=>broker.status(),revokeAll,shutdown});
}
module.exports={createReviewedServiceBoundary};
