'use strict';
// Selected-window checkbox groups only. No inference of safe application effects
// from control names; the owner reviews the exact group and both transitions.
const {createHash}=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createRankWideBroker}=require('./rank-wide-broker.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');
function createDesktopRankApproval({resolveTransport,approveRank=requestRankApproval,approveExact}={}){
 if(typeof approveExact!=='function'||(resolveTransport!=null&&typeof resolveTransport!=='function'))throw Error('trusted_desktop_approval_required');
 const storage=new AsyncLocalStorage();let epoch=0,closed=false;
 const broker=createRankWideBroker({resolveRequester:resolveTransport??null,eligibleActions:['desktop.toggle_checkbox'],
  authorizeTarget:r=>{const c=storage.getStore();return !!c&&!closed&&c.epoch===epoch&&r.action==='desktop.toggle_checkbox'&&r.resource.kind==='desktop_window'&&r.resource.id===c.id&&r.path===null},
  approve:details=>{const c=storage.getStore();if(!c||closed||c.epoch!==epoch)return {status:'BLOCKED'};
   return approveRank({...details,workspaceLabel:'Selected window / reviewed checkbox group',
    rankScopeNote:'All clients of this owner-enabled gateway can use the listed checkbox controls in this exact selection, until the selection expires or is released. Individual requester identity is NOT verified. Both on/off transitions are permitted only after fresh state checks. Application effects may extend beyond checkbox state; approve only known reversible controls.\n'+c.prompt+'\nEligible controls: '+JSON.stringify(c.controls)})}});
 const modes={select:'desktop_select',toggle:'desktop_toggle',text:'desktop_text',invoke:'desktop_critical',click:'desktop_critical'};
 async function approve(prompt,context){
  const generation=epoch,mode=modes[context?.kind];
  if(closed||!mode)return {status:'BLOCKED'};
  if(context.kind!=='toggle'||!resolveTransport||!Array.isArray(context.controls)||context.controls.length<1||context.controls.length>8||
   !context.controls.some(x=>x.selector===context.target)||JSON.stringify(context.controls).length>1100||typeof prompt!=='string'||prompt.length>1100){
   const r=await approveExact(prompt,mode);return !closed&&generation===epoch?r:{status:'BLOCKED'};
  }
  const {window,selectionId,controls}=context;
  if(typeof selectionId!=='string'||!/^[a-f0-9]{32}$/.test(selectionId))return {status:'BLOCKED'};
  const id=createHash('sha256').update(JSON.stringify([window,selectionId,controls])).digest('hex');
  return storage.run({id,epoch:generation,prompt,controls},async()=>{
   const req={action:'desktop.toggle_checkbox',resource:{kind:'desktop_window',id},path:null};
   const r=await broker.authorize(req,{ttlMs:180000});
   if(closed||generation!==epoch)return {status:'BLOCKED'};
   if(r.status!=='ALLOW')return {status:r.status==='DENIED'?'DENIED':'BLOCKED'};
   if(r.approvalMode==='RANK'&&(await broker.check(req)).status!=='ALLOW')return {status:'BLOCKED'};
   return !closed&&generation===epoch?{status:'APPROVED'}:{status:'BLOCKED'};
  });
 }
 function revokeAll(){epoch++;return broker.revokeAll()}
 function shutdown(){closed=true;epoch++;broker.shutdown()}
 function status(){return {...broker.status(),scope:'SELECTED_REVIEWED_CHECKBOX_GROUP',grantBinding:resolveTransport?'GATEWAY_TRANSPORT_NOT_USER_ATTESTED':'DISABLED',requesterIdentityAttested:false}}
 return Object.freeze({approve,revokeAll,shutdown,status});
}
module.exports={createDesktopRankApproval};
