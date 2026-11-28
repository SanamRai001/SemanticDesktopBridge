'use strict';
// Host-only rank grants. A rank is never an OS sandbox or a resource grant.
// No caller-supplied requester IDs, scope keys, decisions, or approval flags.
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {CATALOG,createRankPolicy,RANK}=require('./permission-ranks.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');

const SCHEMA='maple.rank-wide-broker/0.2';
const MAX_TTL_MS=Object.freeze({1:8*60*60*1000,2:2*60*60*1000,3:30*60*1000});
const RANKS=Object.freeze({1:'Observe',2:'Develop',3:'Operate'});
const validRequester=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(x);
const sha=x=>createHash('sha256').update(x).digest('hex');
const pin=()=>sha(JSON.stringify(CATALOG));
const result=(status,reason=null,fields={})=>Object.freeze({
  schema:SCHEMA,status,reason,persistence:'PROCESS_ONLY',
  hostEnforcement:'NOT_ATTESTED',...fields
});
const defaultScope=request=>JSON.stringify(request.resource);
function createRankWideBroker({
 approve=requestRankApproval,resolveRequester=null,authorizeTarget,
 scopeForRequest=defaultScope,eligibleActions=['repository.read','source.read','source.edit','tests.run',
  'git.commit','git.push_review','process.start_owned','process.stop_owned',
  'desktop.inspect','desktop.toggle_checkbox','desktop.set_nonsecret_text'],
 now=()=>performance.now()
}={}){
 if(typeof approve!=='function'||typeof authorizeTarget!=='function'||
   typeof scopeForRequest!=='function'||typeof now!=='function'||
   (resolveRequester!==null&&typeof resolveRequester!=='function')||
   !Array.isArray(eligibleActions)||!eligibleActions.length||
   new Set(eligibleActions).size!==eligibleActions.length||
   eligibleActions.some(a=>!Object.hasOwn(CATALOG,a)||CATALOG[a].rank===RANK.CRITICAL))
    throw TypeError('trusted_host_callbacks_required');
 const policy=createRankPolicy({now});
 const catalogPin=pin();
 const allowed=new Set(eligibleActions);
 const actionPin=sha(JSON.stringify([...allowed].sort()));
 let grant=null,pending=false,epoch=0,terminated=false,lastGrantChange='GATEWAY_STARTED';
 const clear=reason=>{grant=null;lastGrantChange=reason;};
 function expire(){
   if(grant&&now()>=grant.expiresAt)clear('EXPIRED');
   else if(grant&&pin()!==catalogPin)clear('CATALOG_CHANGED');
 }
 async function requester(){
   if(!resolveRequester)return null;
   try{const id=await resolveRequester();return validRequester(id)?id:null;}
   catch{return null;}
 }
 async function targetAllowed(request){
   try{return await authorizeTarget(Object.freeze({...request}))===true;}
   catch{return false;}
 }
 function scope(request){
   try{
     const key=scopeForRequest(Object.freeze({...request}));
     return typeof key==='string'&&key.length>0&&key.length<=512?sha(key):null;
   }catch{return null;}
 }
 function classified(request){
   const verdict=policy.evaluate(request,null);
   if(verdict.status!=='ASK_RANK')return verdict;
   if(!allowed.has(request.action))return {status:'DENY',reason:'feature_not_integrated'};
   return verdict;
 }
 const actionsForRank=rank=>[...allowed].filter(a=>CATALOG[a].rank<=rank).sort();
 async function check(request){
   if(terminated)return result('BLOCKED','broker_shutdown');
   const classifiedResult=classified(request);
   if(classifiedResult.status!=='ASK_RANK')return result(classifiedResult.status,classifiedResult.reason);
   if(!await targetAllowed(request))return result('DENY','target_policy_refused');
   expire();
   if(!grant)return result('ASK_RANK','rank_approval_required',
     {requiredRank:classifiedResult.requiredRank});
   const observedGrant=grant;
   const id=await requester();
   expire();
   if(terminated||!grant||grant!==observedGrant)return result('BLOCKED','grant_changed_during_check');
   if(!id||id!==grant.requester){
     clear('REQUESTER_CHANGED');return result('ASK_RANK','requester_identity_unverified_or_changed',
       {requiredRank:classifiedResult.requiredRank});
   }
   const key=scope(request);
   if(!key||key!==grant.scope) return result('ASK_RANK','different_authorized_workspace',
     {requiredRank:classifiedResult.requiredRank});
   if(grant.rank<classifiedResult.requiredRank||!grant.actions.includes(request.action))
     return result('ASK_RANK','insufficient_rank',
       {requiredRank:classifiedResult.requiredRank});
   if(pin()!==catalogPin||sha(JSON.stringify([...allowed].sort()))!==actionPin){
     clear('CATALOG_CHANGED');return result('BLOCKED','catalog_changed');
   }
   return result('ALLOW','rank_wide_grant_active',
     {approvalMode:'RANK',rank:grant.rank,expiresInMs:Math.max(0,Math.floor(grant.expiresAt-now()))});
 }
 async function authorize(request,{ttlMs,rankOnly=false}={}){
   if(terminated)return result('BLOCKED','broker_shutdown');
   const classification=classified(request);
   if(classification.status!=='ASK_RANK')return result(classification.status,classification.reason);
   const cached=await check(request);
   if(cached.status!=='ASK_RANK')return cached;
   if(pending)return result('BLOCKED','approval_busy');
   // Reserve before any await: concurrent requests cannot both enter a dialog.
   pending=true;const startEpoch=epoch;
   try{
     const latest=await check(request);
     if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
     if(latest.status!=='ASK_RANK')return latest;
     if(!await targetAllowed(request))return result('DENY','target_policy_refused');
     const key=scope(request);
     if(!key)return result('DENY','workspace_scope_unavailable');
     const rank=classification.requiredRank;
     const ttl=ttlMs===undefined?MAX_TTL_MS[rank]:ttlMs;
     if(!Number.isInteger(ttl)||ttl<1000||ttl>MAX_TTL_MS[rank])return result('DENY','invalid_ttl');
     const id=await requester();
     if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
     if(rankOnly&&!id)return result('BLOCKED','trusted_requester_binding_required');
     const actions=actionsForRank(rank);
     const choice=await approve(Object.freeze({
       rank,rankName:RANKS[rank],durationMs:ttl,
       canRemember:!!id,rankOnly,actions:Object.freeze(actions),
       // No disclosure of raw resource paths or secrets in generic dialog.
       workspaceLabel:request.resource.kind==='repository'?
         'Repository '+request.resource.id+' / '+request.resource.branch:
         request.resource.kind+' / '+request.resource.id,
       note:'Resource restrictions still apply. Critical operations are always separate.'
     }));
     if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
     if(choice?.status==='DENIED')return result('DENIED','owner_declined');
     if(!await targetAllowed(request)||scope(request)!==key)
       return result('DENY','target_changed_after_approval');
     if(choice?.status==='ALLOW_ONCE'){
       if(rankOnly)return result('BLOCKED','rank_renewal_requires_rank_choice');
       if(id&&await requester()!==id)return result('BLOCKED','requester_changed_after_approval');
       if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
       return result('ALLOW','one_action_approved',
         {approvalMode:'ONCE',action:request.action});
     }
     if(choice?.status!=='ALLOW_RANK')return result('BLOCKED','local_approval_unavailable');
     if(!id||await requester()!==id)return result('BLOCKED','trusted_requester_binding_required');
     if(terminated||startEpoch!==epoch)return result('BLOCKED','revoked_during_approval');
     if(pin()!==catalogPin)return result('BLOCKED','action_catalog_changed');
     grant=Object.freeze({rank,requester:id,scope:key,
       actions:Object.freeze(actions),expiresAt:now()+ttl});
     lastGrantChange='GRANTED';
     return result('ALLOW','rank_wide_granted',
       {approvalMode:'RANK',rank,eligibleActions:actions.length,expiresInMs:ttl});
   }catch{return result('BLOCKED','local_approval_failed');}
   finally{pending=false;}
 }
 function revokeAll(){epoch++;const hadGrant=!!grant;clear(terminated?'GATEWAY_SHUTDOWN':'REVOKED');return result('REVOKED',null,{hadGrant});}
 function shutdown(){terminated=true;return revokeAll();}
 function status(){expire();return result('OBSERVED',null,
   {active:!!grant,rank:grant?.rank??null,pending,
    expiresInMs:grant?Math.max(0,Math.floor(grant.expiresAt-now())):0,
    eligibleActions:grant?.actions.length??0,shutdown:terminated,lastGrantChange});}
 return Object.freeze({authorize,check,status,revokeAll,shutdown,queueGrant:()=>{expire();return terminated?null:grant}});
}
module.exports={createRankWideBroker,MAX_TTL_MS,SCHEMA};
