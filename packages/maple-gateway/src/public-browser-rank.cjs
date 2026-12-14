'use strict';
// The process identity represents the owner-enabled gateway transport, never a
// user. Only validated isolated public browsing is eligible. No private profile,
// local QA writes, credential entry, or general command authority.
const {createHash}=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createRankWideBroker}=require('./rank-wide-broker.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');
function createPublicBrowserRank({resolveTransport,approveRank=requestRankApproval,approveExact}={}){
 if(typeof approveExact!=='function'||(resolveTransport!=null&&typeof resolveTransport!=='function'))throw Error('trusted_browser_approval_required');
 const storage=new AsyncLocalStorage();
 let epoch=0,closed=false;
 const broker=createRankWideBroker({resolveRequester:resolveTransport??null,
  eligibleActions:['browser.public_open'],
  authorizeTarget:r=>{const c=storage.getStore();return !!c&&!closed&&c.epoch===epoch&&r.action==='browser.public_open'&&r.resource.kind==='browser_session'&&r.resource.id===c.id&&r.path===null},
  approve:details=>{
   const c=storage.getStore();
   if(!c||closed||c.epoch!==epoch)return {status:'BLOCKED'};
   return approveRank({...details,workspaceLabel:'Exact isolated public browsing plan',
    rankScopeNote:'All clients of this owner-enabled gateway can reuse this exact plan for 15 minutes. Individual requester identity is NOT verified. No personal profile, real login or local test writes. GET may have effects. The same plan may be reopened; any change to initial path, origins or budget needs separate approval.\n'+c.prompt});
  }});
 async function approve(prompt,context){
  if(closed)return {status:'BLOCKED'};
  const generation=epoch;
  // Called only by createBrowserTool after validatePlan. Do not trust a mode
  // string from a remote tool argument. Local QA retains individual consent.
  if(!context?.plan?.publicWeb||!resolveTransport){
   const result=await approveExact(prompt,context?.plan?.publicWeb?'public_browser':'qa_session');
   return !closed&&generation===epoch?result:{status:'BLOCKED'};
  }
  const {plan,budget}=context;
  if(plan.writePaths?.length!==0||Object.hasOwn(plan,'api')||Object.hasOwn(plan,'testAuth')||
    typeof prompt!=='string'||prompt.length>2200)return {status:'BLOCKED'};
  const id=createHash('sha256').update(JSON.stringify({plan,budget})).digest('hex');
  const c={id,epoch:generation,prompt};
  return storage.run(c,async()=>{
   const req={action:'browser.public_open',resource:{kind:'browser_session',id},path:null};
   const r=await broker.authorize(req,{ttlMs:900000});
   if(closed||epoch!==generation)return {status:'BLOCKED'};
   if(r.status!=='ALLOW')return {status:r.status==='DENIED'?'DENIED':'BLOCKED'};
   if(r.approvalMode==='RANK'&&(await broker.check(req)).status!=='ALLOW')return {status:'BLOCKED'};
   return !closed&&epoch===generation?{status:'APPROVED'}:{status:'BLOCKED'};
  });
 }
 function revokeAll(){epoch++;return broker.revokeAll()}
 function status(){return {...broker.status(),scope:'EXACT_ISOLATED_PUBLIC_PLAN',grantBinding:resolveTransport?'GATEWAY_TRANSPORT_NOT_USER_ATTESTED':'DISABLED',requesterIdentityAttested:false}}
 function shutdown(){closed=true;epoch++;broker.shutdown()}
 return Object.freeze({approve,status,revokeAll,shutdown});
}
module.exports={createPublicBrowserRank};
