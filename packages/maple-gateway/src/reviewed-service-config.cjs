'use strict';
// Owner provisions the configuration outside repositories and pins its bytes at
// launch. No remote enrollment, no automatic config refresh, no identity claim.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {createReviewedServiceBoundary}=require('./reviewed-service-boundary.cjs');
const {executablePin}=require('./exact-launch-approvals.cjs');
const {validStart}=require('./long-task-command.cjs');
const {readLocalLimits}=require('./durable-job-limits.cjs');
const {readiness}=require('./managed-processes.cjs');
const exact=(x,ks)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).sort().join(',')===ks.slice().sort().join(',');
const blocked=reason=>({status:'BLOCKED',reason});
function createConfiguredServiceBoundary({manager,resolveTransport}={}){
 const pin=process.env.MAPLE_REVIEWED_SERVICES_SHA256;
 delete process.env.MAPLE_REVIEWED_SERVICES_SHA256;
 let boundary=null,reason='reviewed_services_not_configured';
 if(manager&&typeof resolveTransport==='function'&&pin!==undefined){
  reason='reviewed_service_configuration_invalid';
  try{
   if(!/^[a-f0-9]{64}$/.test(pin)||!path.isAbsolute(process.env.LOCALAPPDATA||''))throw Error('invalid_local_pin');
   const file=path.join(process.env.LOCALAPPDATA,'Maple','reviewed-services.json'),before=fs.lstatSync(file);
   if(!before.isFile()||before.isSymbolicLink()||before.size>16384||fs.realpathSync.native(file).toLowerCase()!==path.resolve(file).toLowerCase())throw Error('unsafe_configuration');
   const raw=fs.readFileSync(file);
   const after=fs.lstatSync(file);
   if(raw.length!==before.size||before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||after.isSymbolicLink()||fs.realpathSync.native(file).toLowerCase()!==path.resolve(file).toLowerCase()||createHash('sha256').update(raw).digest('hex')!==pin)throw Error('configuration_pin_mismatch');
   const config=JSON.parse(raw.toString('utf8'));
   if(!exact(config,['schema','recipes'])||config.schema!=='maple.reviewed-services/1')throw Error('invalid_configuration');
   boundary=createReviewedServiceBoundary({recipes:config.recipes,manager,resolveRequester:resolveTransport,pinExecutable:executablePin,validateStart:core=>validStart(core,readLocalLimits().maxJobMs),normalizeReadiness:readiness});
   reason=null;
  }catch{boundary=null}
 }else if(pin!==undefined)reason='owner_transport_scope_disabled';
 async function route(a){
  if(a?.action==='list_reviewed'||a?.action==='start_reviewed'){
   if(!boundary)return blocked(reason||'reviewed_service_configuration_unavailable');
   if(a.action==='list_reviewed'&&exact(a,['action']))return boundary.dispatch({action:'list'});
   if(a.action==='start_reviewed'&&exact(a,['action','name','requestKey']))return boundary.dispatch({...a,action:'start'});
   return blocked('invalid_reviewed_service_request');
  }
  return manager?manager.handle(a):blocked('managed_processes_unavailable');
 }
 // Returned jobId is an owned-handle capability on the gateway, as in the
 // existing manager. Revocation clears cached launch authority, not processes.
 return Object.freeze({route,status:()=>({configured:!!boundary,reason,grantBinding:boundary?'GATEWAY_TRANSPORT_NOT_USER_ATTESTED':'DISABLED',requesterIdentityAttested:false,...(boundary?boundary.status():{active:false})}),revokeAll:()=>boundary?.revokeAll(),shutdown:()=>boundary?.shutdown()});
}
module.exports={createConfiguredServiceBoundary};
