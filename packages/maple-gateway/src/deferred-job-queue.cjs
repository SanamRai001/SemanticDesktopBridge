'use strict';
// Durable waiting tickets for typed jobs; execution stays in the existing
// scheduler. Only hashes and receipts persist, never commands or grants.
// A gateway restart requires the original request to be resubmitted; an
// interrupted dispatch is UNKNOWN, never automatically attempted again.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {overlaps}=require('./cooperative-dev-scheduling.cjs');
const HEX=/^[a-f0-9]{64}$/,KEY=/^[a-f0-9]{32,64}$/;
const sha=s=>createHash('sha256').update(s).digest('hex');
const WAIT=new Set(['job_resource_busy','job_parallel_capacity','job_host_memory_pressure']);
const STATUS=new Set(['QUEUED','NEEDS_RESUBMISSION','DISPATCHING','ADMITTED','CANCELLED','EXPIRED','BLOCKED','UNKNOWN']);
const pending=s=>['QUEUED','NEEDS_RESUBMISSION','DISPATCHING'].includes(s);
const blocked=reason=>({schema:'maple.job-queue/1',status:'BLOCKED',reason});
function createDeferredJobQueue({root,common,canDispatch,clock=Date.now,maxWaiting=64,ttlMs=15*60*1000,agingMs=30000}={}){
 if(!path.isAbsolute(root)||typeof common?.safeDirectory!=='function'||typeof common?.writeAtomic!=='function'||typeof canDispatch!=='function'||!Number.isSafeInteger(maxWaiting)||maxWaiting<1||maxWaiting>256||!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>3600000||!Number.isSafeInteger(agingMs)||agingMs<1||agingMs>3600000)throw Error('trusted_queue_dependencies_required');
 const dir=path.join(root,'waiting-intents-v1');
 common.safeDirectory(dir,true);
 const callbacks=new Map();let draining=false,closed=false,revision=0;
 const file=id=>path.join(dir,id+'.json');
 function read(id){
  if(!HEX.test(id))throw Error('invalid_queue_id');
  common.safeDirectory(dir);
  let st;try{st=fs.lstatSync(file(id))}catch(e){if(e.code==='ENOENT')return null;throw e}
  if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw Error('queue_record_unverified');
  const r=JSON.parse(fs.readFileSync(file(id),'utf8'));
  if(r.schema!=='maple.waiting-intent/1'||r.queueId!==id||!HEX.test(r.requestHash)||!HEX.test(r.specHash)||!STATUS.has(r.status)||!Number.isSafeInteger(r.created)||!Number.isSafeInteger(r.expires)||r.expires<r.created||
    (r.jobId!==null&&!HEX.test(r.jobId))||(r.reason!==null&&(typeof r.reason!=='string'||!/^[a-z0-9_]{1,100}$/.test(r.reason)))||
    (r.status==='ADMITTED')!==(r.jobId!==null))throw Error('queue_record_unverified');
  return r;
 }
 function save(r){common.safeDirectory(dir);common.writeAtomic(file(r.queueId),r)}
 function rows(){
  common.safeDirectory(dir);
  const entries=fs.readdirSync(dir,{withFileTypes:true});
  return entries.filter(e=>e.name.endsWith('.json')).map(e=>{
   if(!e.isFile()||e.isSymbolicLink()||!/^[a-f0-9]{64}\.json$/.test(e.name))throw Error('queue_inventory_unverified');
   const r=read(e.name.slice(0,-5));if(!r)throw Error('queue_record_missing');return r;
  }).sort((a,b)=>a.created-b.created||a.queueId.localeCompare(b.queueId));
 }
 function view(r){return {schema:'maple.job-queue/1',status:r.status,reason:r.reason,queueId:r.queueId,jobId:r.jobId,created:r.created,expires:r.expires,automaticRetry:r.status==='QUEUED',recoveryGuidance:r.status==='QUEUED'?'Poll this queueId using status; do not resubmit with a new requestKey. Wait for admission while the existing grant remains valid.':r.status==='NEEDS_RESUBMISSION'?'Resubmit the exact original requestKey and specification after obtaining a valid scoped grant.':r.status==='ADMITTED'?'Use the returned jobId for status and output. Do not start again.':r.status==='UNKNOWN'?'Dispatch outcome uncertain. Inspect job history and recover the existing handle; never blindly relaunch.':null}}
 function finish(r,status,reason=null,jobId=null){const next={...r,status,reason,jobId};save(next);if(status!=='QUEUED')callbacks.delete(r.queueId);return next}
 function expire(r){
  if(['QUEUED','NEEDS_RESUBMISSION'].includes(r.status)&&clock()>=r.expires)return finish(r,'EXPIRED','queue_deadline_elapsed');
  return r;
 }
 // Reconcile before admitting any new work. No callbacks survive restart.
 for(const r of rows()){
  if(r.status==='DISPATCHING')finish(r,'UNKNOWN','dispatch_interrupted');
  else if(r.status==='QUEUED')expire(finish(r,'NEEDS_RESUBMISSION','gateway_restarted'));
  else expire(r);
 }
 function enqueue({requestKey,specHash,attempt,resources=null,waitReason=null}={}){
  if(closed)return blocked('queue_shutdown');
  if(waitReason!==null&&!WAIT.has(waitReason))return blocked('invalid_waiting_reason');
  if(typeof requestKey!=='string'||!KEY.test(requestKey)||!HEX.test(specHash??'')||typeof attempt!=='function')return blocked('invalid_waiting_intent');
  if(resources!==null&&(!Array.isArray(resources)||!resources.length||resources.length>16||resources.some(x=>typeof x!=='string'||!/^[a-z][a-z0-9-]{0,31}:[a-f0-9]{64}$/.test(x))||new Set(resources).size!==resources.length))return blocked('invalid_waiting_resources');
  const callback=Object.freeze({attempt,resources:resources===null?null:Object.freeze([...resources])});
  const requestHash=sha(requestKey),id=sha('maple.waiting-intent/1\0'+requestHash);
  try{
   let r=read(id);
   if(r){
    if(r.specHash!==specHash)return blocked('request_key_conflict');
    r=expire(r);
    // Retain the original live callback and authorization boundary.
    if(r.status==='NEEDS_RESUBMISSION'){
     r=finish(r,'QUEUED');callbacks.set(id,callback);
    }
    return view(r);
   }
   if(rows().map(expire).filter(r=>pending(r.status)).length>=maxWaiting)return blocked('queue_capacity');
   const created=clock();r={schema:'maple.waiting-intent/1',queueId:id,requestHash,specHash,status:'QUEUED',reason:waitReason,jobId:null,created,expires:created+ttlMs};
   save(r);callbacks.set(id,callback);return view(r);
  }catch{return blocked('queue_state_unverified')}
 }
 function lookup(requestKey,specHash){
  if(typeof requestKey!=='string'||!KEY.test(requestKey)||!HEX.test(specHash??''))return blocked('invalid_waiting_intent');
  try{const r=read(sha('maple.waiting-intent/1\0'+sha(requestKey)));return r?r.specHash===specHash?view(expire(r)):blocked('request_key_conflict'):null}catch{return blocked('queue_state_unverified')}
 }
 function status(id){try{const r=read(id);return r?view(expire(r)):blocked('unknown_queue_id')}catch{return blocked('queue_state_unverified')}}
 function cancel(id){
  try{
   const r=read(id);if(!r)return blocked('unknown_queue_id');
   if(!['QUEUED','NEEDS_RESUBMISSION'].includes(r.status))return blocked('queue_not_cancellable');
   return view(finish(expire(r),clock()>=r.expires?'EXPIRED':'CANCELLED',clock()>=r.expires?'queue_deadline_elapsed':'cancelled_before_dispatch'));
  }catch{return blocked('queue_state_unverified')}
 }
 // Bounded backfill: skip only resource-blocked tickets whose claims are
 // disjoint from younger work. After agingMs, reserve admission for the
 // older ticket until it starts, expires, is cancelled or is suspended.
 // Capacity/pressure and uncertain results stop the entire pass.
 async function drain(){
  if(closed||draining)return {status:'IDLE',attempted:0};
  draining=true;let attempted=0;const deferred=[];
  try{
   for(const snapshot of rows()){
    if(closed)break;
    let r=read(snapshot.queueId);if(!r)throw Error('queue_record_missing');
    r=expire(r);
    if(r.status!=='QUEUED')continue;
    const callback=callbacks.get(r.queueId);
    if(!callback){finish(r,'NEEDS_RESUBMISSION','callback_unavailable');continue}
    if(deferred.some(x=>overlaps(x,callback.resources)))continue;
    const {attempt,resources}=callback;
    // canDispatch must be a trusted current authorization check, not a
    // user-supplied approval. Existing launch callback still revalidates.
    if(canDispatch()!==true){
     // Expired/revoked rank must not silently resurrect queued authority
     // when another chat later obtains a new grant.
     suspend();break;
    }
    const startRevision=revision;r=finish(r,'DISPATCHING');attempted++;
    let result;
    const stillValid=()=>!closed&&revision===startRevision&&clock()<r.expires&&canDispatch()===true&&read(r.queueId)?.status==='DISPATCHING';
    try{result=await attempt(stillValid)}catch{finish(r,'UNKNOWN','dispatch_outcome_unverified');break}
    if(result?.status==='BLOCKED'&&WAIT.has(result.reason)){
     if(closed||revision!==startRevision||canDispatch()!==true){finish(r,'NEEDS_RESUBMISSION','authorization_unavailable');break}
     const next=finish(r,'QUEUED',result.reason);callbacks.set(next.queueId,callback);
     if(result.reason!=='job_resource_busy'||resources===null||clock()-r.created>=agingMs)break;
     deferred.push(resources);continue;
    }
    if(result?.status==='BLOCKED'&&['queue_rank_changed','queue_launch_authorization_expired','rank_grant_changed_during_check','rank_rank_approval_required','rank_requester_identity_unverified_or_changed','rank_different_authorized_workspace','rank_insufficient_rank','authorization_adapter_shutdown'].includes(result.reason)){
     finish(r,'NEEDS_RESUBMISSION','authorization_unavailable');break;
    }
    if(result?.status==='UNKNOWN'){finish(r,'UNKNOWN','dispatch_outcome_unverified');break}
    if(HEX.test(result?.jobId??'')&&['STARTING','RUNNING','SUCCEEDED','FAILED','TIMED_OUT','CANCELLED','STOPPING'].includes(result.status)){
     finish(r,'ADMITTED',null,result.jobId);continue;
    }
    if(['BLOCKED','DENIED'].includes(result?.status)){finish(r,'BLOCKED','launch_not_authorized_or_invalid');continue}
    finish(r,'UNKNOWN','dispatch_outcome_unverified');break;
   }
   return {status:'OK',attempted};
  }catch{return {status:'UNKNOWN',reason:'queue_state_unverified',attempted}}
  finally{draining=false}
 }
 function list(){try{const tickets=rows().map(expire).filter(r=>pending(r.status));return {status:'OK',tickets:tickets.map(view),fairness:{policy:'BOUNDED_RESOURCE_BACKFILL',agingMs,agedWaiting:tickets.filter(r=>r.status==='QUEUED'&&clock()-r.created>=agingMs).length}}}catch{return {status:'UNKNOWN',reason:'queue_state_unverified'}}}
 // Admission barrier for new generic starts only. Not authority, not a
 // worker cancellation mechanism; the scheduler must check after replay.
 function genericAdmission(){const r=list();if(r.status!=='OK')return 'queue_state_unverified';return r.fairness.agedWaiting?'job_waiting_priority':null}
 // Trusted revocation hook. A dispatch already in flight remains subject
 // to the existing launch boundary; never claim it was cancelled.
 function suspend(){
  revision++;
  for(const r of rows())if(r.status==='QUEUED')finish(expire(r),clock()>=r.expires?'EXPIRED':'NEEDS_RESUBMISSION',clock()>=r.expires?'queue_deadline_elapsed':'authorization_unavailable');
 }
 function shutdown(){closed=true;callbacks.clear()}
 return Object.freeze({enqueue,lookup,status,cancel,drain,list,genericAdmission,suspend,shutdown});
}
module.exports={createDeferredJobQueue};
