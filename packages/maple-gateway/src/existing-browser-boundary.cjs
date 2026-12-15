'use strict';
const {createRankWideBroker}=require('./rank-wide-broker.cjs');
const {requestRankApproval}=require('./local-rank-approval.cjs');
const {createGatewayChannel,sanitizeBrowserStepForReceipt}=require('./existing-browser-channel.cjs');
const {showLocalPairing}=require('./existing-browser-pairing-ui.cjs');
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===k.slice().sort().join(',');
const blocked=reason=>({status:'BLOCKED',reason});
const origin=v=>{try{const u=new URL(v);return typeof v==='string'&&v.length<=160&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hostname.endsWith('.')&&u.origin===v}catch{return false}};
const action='browser.existing_session';
const ALLOWED_CHANNEL_OPS=new Set(['pair','tabs','tab_open','tab_select','tab_close','dom_observe','dom_verify','dom_fill','dom_click','dom_submit']);
function createExistingBrowserBoundary({resolveTransport=null,approve=requestRankApproval,showPairing=showLocalPairing}={}){
 let closed=false,opening=false,epoch=0,scope=null,resource=null,paired=false;
 const broker=createRankWideBroker({resolveRequester:resolveTransport,eligibleActions:[action],
  authorizeTarget:r=>!closed&&scope!==null&&resource!==null&&r.action===action&&r.resource.kind==='browser_session'&&r.resource.id===resource.id&&r.path===null,
  approve:details=>{
   if(!scope||closed)return {status:'BLOCKED'};
   return approve({...details,workspaceLabel:'Selected browser tab session',rankScopeNote:'Every client of this gateway can operate on approved origins within the locally paired selected window (tab management and guarded DOM observe/verify/fill/click/submit with key-only secret redaction). Individual requester identity is NOT verified. Eligible origins: '+JSON.stringify(scope.origins)+'\nNavigation and DOM writes may have external effects. A separate browser popup confirms the actual selected tab and sites. Allow all of this rank permits this exact session only.'});
  }});
 const requester=async()=>{try{return !closed&&resolveTransport?await resolveTransport():null}catch{return null}};
 const channel=createGatewayChannel({resolveRequester:requester,showPairing,
  pairingMs:120000,onEnd:()=>{epoch++;scope=null;resource=null;paired=false;broker.revokeAll()},
  validateScope:s=>{paired=!closed&&!!scope&&s.approvedOrigins.every(o=>scope.origins.includes(o))&&scope.origins.includes(s.tab.origin)&&s.tab.active===true;return paired},
  checkRank:async({requester:who,rank,resource:target,operation})=>{
   if(closed||!scope||rank!==3||who!==await requester()||!target||target.kind!=='browser_session')return false;
   const e=epoch;
   if(operation.op==='pair'){
    if(!opening||resource!==null)return false;
    resource=Object.freeze({kind:'browser_session',id:target.id});
    const r=await broker.authorize({action,resource,path:null},{ttlMs:1800000});
    if(r.status!=='ALLOW'||r.approvalMode!=='RANK'||closed||epoch!==e)return false;
   }
   if(resource?.id!==target.id||!ALLOWED_CHANNEL_OPS.has(operation.op))return false;
   const r=await broker.check({action,resource,path:null});
   return !closed&&epoch===e&&r.status==='ALLOW'&&who===await requester()&&epoch===e;
  }});
 function clear(){epoch++;scope=null;resource=null;paired=false;broker.revokeAll();return channel.revoke()}
 async function route(a){
  if(closed||!resolveTransport)return blocked('owner_transport_scope_disabled');
  if(a?.action==='existing_begin'){
   if(!exact(a,['action','existingOrigins'])||!Array.isArray(a.existingOrigins)||!a.existingOrigins.length||a.existingOrigins.length>9||!a.existingOrigins.every(origin)||new Set(a.existingOrigins).size!==a.existingOrigins.length)return blocked('invalid_existing_browser_origins');
   if(opening)return blocked('browser_pairing_pending');
   if(scope)return blocked('existing_browser_session_active');
   opening=true;scope={origins:Object.freeze([...a.existingOrigins])};const e=epoch;
   try{const r=await channel.begin();if(epoch!==e||closed)return blocked('browser_scope_revoked');if(r.status!=='AWAITING_BROWSER_PAIRING')clear();return r}
   catch{if(epoch===e)clear();return blocked('browser_pairing_unavailable')}finally{opening=false}
  }
  if(exact(a,['action'])&&a.action==='existing_revoke')return clear();
  if(exact(a,['action'])&&a.action==='existing_status'){
   if(!scope)return {status:'INACTIVE'};
   const r=await channel.status();if(r.status==='INACTIVE')clear();return r;
  }
  if(exact(a,['action','existingStep'])&&a.action==='existing_step'){
   if(!scope)return blocked('existing_browser_session_inactive');
   const s=a.existingStep;
   if(s?.op==='tab_open'){
    try{const u=new URL(s.url);if(u.search||u.hash||!scope.origins.includes(u.origin))return blocked('url_outside_reviewed_scope')}catch{return blocked('invalid_tab_url')}
   }
   const r=await channel.dispatch(s);
   if(['UNKNOWN','DISPATCHED_UNVERIFIED'].includes(r.status)&&!['dom_fill','dom_click','dom_submit'].includes(s?.op))clear();
   if(s?.op&&s.op.startsWith('dom_')){
    return {...r,redactedStep:sanitizeBrowserStepForReceipt(s)};
   }
   return r;
  }
  return blocked('invalid_existing_browser_action');
 }
 function shutdown(){closed=true;clear();broker.shutdown()}
 return Object.freeze({route,revokeAll:clear,shutdown,status:()=>({...broker.status(),scope:'EXPLICIT_ORIGINS_AND_LOCALLY_SELECTED_WINDOW',grantBinding:resolveTransport?'GATEWAY_TRANSPORT_NOT_USER_ATTESTED':'DISABLED',requesterIdentityAttested:false,opening,pairedScopeVerified:paired&&broker.status().active})});
}
module.exports={createExistingBrowserBoundary};
