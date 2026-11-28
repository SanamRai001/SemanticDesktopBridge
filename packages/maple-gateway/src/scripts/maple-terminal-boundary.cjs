'use strict';
// Candidate boundary only. Never register until native adapter, scheduler and
// owner-local configuration are integrated and tested. No Rank 2 shell grant.
const {createTerminalSupervisor}=require('./maple-terminal-supervisor.cjs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const ID=/^[a-f0-9]{64}$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const blocked=reason=>({status:'BLOCKED',reason,dispatchAttempted:false});
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function validString(x,max){return typeof x==='string'&&x.length>0&&x.length<=max&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(x)&&Buffer.from(x,'utf8').toString('utf8')===x}
function localAbsolute(x){return validString(x,400)&&/^[A-Za-z]:\\/.test(x)&&path.win32.normalize(x)===x&&!x.slice(2).includes(':')}
function createTerminalBoundary({enabled=false,profile,resolveTransport,verifyProfile,approveExact,reserve,start,otherScopesClear,limits}={}){
 // All dependencies come from trusted gateway code, never MCP arguments.
 if(!enabled)return Object.freeze({handle:async()=>blocked('terminal_disabled'),status:()=>({enabled:false}),revoke:async()=>({status:'DISABLED'}),shutdown:async()=>({status:'DISABLED'})});
 if(!exact(profile,['program','args','cwd','identity'])||!localAbsolute(profile.program)||!localAbsolute(profile.cwd)||!Array.isArray(profile.args)||profile.args.length>32||profile.args.some(x=>!validString(x,2048))||!ID.test(profile.identity??'')||[resolveTransport,verifyProfile,approveExact,reserve,start,otherScopesClear].some(f=>typeof f!=='function'))throw Error('trusted_terminal_configuration_required');
 const pinned=Object.freeze({...profile,args:Object.freeze([...profile.args])});
 const profileHash=digest(pinned);
 let binding=null,disabled=false;
 const sessionBindings=new Map();
 function transport(){try{const t=resolveTransport();return typeof t==='string'&&ID.test(t)?t:null}catch{return null}}
 function valid(spec){
  try{return !disabled&&transport()!==null&&transport()===binding&&otherScopesClear()===true&&verifyProfile(pinned)===true&&spec.program===pinned.program&&spec.cwd===pinned.cwd&&JSON.stringify(spec.args)===JSON.stringify(pinned.args)}catch{return false}
 }
 const sup=createTerminalSupervisor({limits,validate:valid,reserve,
  start:async(spec,callbacks)=>{
   if(!valid(spec))return {status:'NOT_STARTED',verified:true};
   const result=await start(spec,callbacks);
   if(result?.status!=='READY'||!result.adapter)return result;
   const a=result.adapter;
   if(['write','resize','close'].some(k=>typeof a[k]!=='function'))return result;
   return {...result,adapter:{
    write:text=>valid(spec)?a.write(text):{accepted:false},
    resize:(cols,rows)=>valid(spec)?a.resize(cols,rows):{accepted:false},
    close:()=>a.close()
   }};
  },
  approve:async({sessionId,spec,specHash,lifetimeMs,idleMs})=>{
   if(!valid(spec))return {approved:false};
   const prompt=['Interactive application session (not a sandbox).','You are authorizing continuous input to this exact application for this bounded session, including any commands or actions the application itself permits.','The application may be able to execute code, launch other programs or modify files. Maple does not reliably classify every interactive input or sandbox its effects. Do not use this session for credentials, elevation or destructive actions without separate authorization.','This is not a Rank 2 development grant. The gateway connection is shared; individual requester identity is not attested.','Program: '+JSON.stringify(pinned.program),'Arguments: '+JSON.stringify(pinned.args),'Working directory: '+JSON.stringify(pinned.cwd),'Profile identity: '+pinned.identity,'Session: '+sessionId,'Spec hash: '+specHash,'Maximum lifetime (ms): '+lifetimeMs,'Idle timeout (ms): '+idleMs,'Closing/revocation requests owned session cleanup.'].join('\n');
   const receipt=await approveExact(prompt,'exact_launch');
   if(receipt?.status!=='APPROVED'||!valid(spec))return {approved:false};
   return {approved:true};
  }
 });
 async function handle(x){
  // Revocation removes execution authority, not the original transport's
  // ability to inspect retained output and unresolved cleanup. Session binding
  // and the supervisor's exact request validation still apply below.
  if(disabled&&(!plain(x)||!['status','read','close'].includes(x.action)))return blocked('terminal_authority_revoked');
  const t=transport();
  if(!t){disabled=true;void sup.revoke();return blocked('terminal_transport_unverified')}
  if(binding!==null&&binding!==t){disabled=true;void sup.revoke();return blocked('terminal_transport_changed')}
  if(!plain(x))return blocked('invalid_terminal_request');
  if(x.action==='open'){
   if(!exact(x,['action','requestKey','cols','rows']))return blocked('invalid_terminal_open');
   if(binding===null)binding=t;
   const r=await sup.handle({...x,program:pinned.program,args:[...pinned.args],cwd:pinned.cwd});
   if(r.sessionId)sessionBindings.set(r.sessionId,t);
   return r;
  }
  if(!ID.test(x.sessionId??'')||sessionBindings.get(x.sessionId)!==t)return blocked('terminal_session_unverified');
  if(['write','resize','interrupt'].includes(x.action)){
   if(!valid(pinned)){disabled=true;void sup.revoke();return blocked('terminal_authority_changed')}
  }
  return sup.handle(x);
 }
 async function revoke(){disabled=true;return sup.revoke()}
 return Object.freeze({handle,status:()=>({enabled:true,revoked:disabled,profileHash,requesterIdentityAttested:false}),revoke,shutdown:async()=>{disabled=true;return sup.shutdown()}});
}
module.exports={createTerminalBoundary};
