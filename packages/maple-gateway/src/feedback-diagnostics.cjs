'use strict';
// Correlate selected tool receipts with bounded, constant diagnostic messages.
// No caller arguments, raw output, request IDs or paths are persisted.
// Host/tunnel failures that never reach this gateway cannot be observed here.
const {randomBytes}=require('node:crypto');
const RULES=Object.freeze({
 maple_visual_fixture:{
  owned_visual_unavailable:['bug','high','Owned visual fixture unavailable','Verify pinned browser dependencies and capture preflight'],
  visual_result_invalid:['bug','high','Visual receipt invalid','Verify capture contract and image transport'],
  visual_image_invalid:['bug','high','Visual image invalid','Verify image encoding and integrity checks']
 },
 maple_browser:{
  browser_transport_unverified:['bug','high','Browser transport unverified','Inspect worker lifecycle and transport'],
  worker_exit_unverified:['bug','high','Browser worker exit unverified','Verify owned worker shutdown'],
  browser_cleanup_unverified:['bug','high','Browser cleanup unverified','Inspect owned browser cleanup'],
  browser_shutdown_unverified:['bug','high','Browser shutdown unverified','Inspect owned browser shutdown'],
  screenshot_retrieval_unverified:['bug','high','Browser screenshot retrieval unverified','Verify screenshot evidence transport'],
  browser_dispatch_unverified:['bug','high','Browser dispatch unverified','Inspect gateway dispatch']
 },
 maple_host_job:{
  generic_cooperative_scope_unverified:['limitation','medium','Cooperative job scope unverified','Inspect structured scope failure stage and intended resources'],
  job_resource_busy:['usability','low','Job resource conflict','Review admission diagnostics and independent workload claims'],
  job_parallel_capacity:['performance','low','Parallel capacity reached','Review concurrent workload demand'],
  job_host_memory_pressure:['performance','medium','Host memory admission limit reached','Review workload memory pressure'],
  job_discovery_dispatch_failed:['bug','high','Job discovery dispatch failed','Inspect scheduler discovery'],
  worker_start_unverified:['bug','high','Job worker start unverified','Inspect worker launch and reservation lifecycle']
 }
});
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const idKey=id=>typeof id==='string'&&id.length<=128?'s:'+id:Number.isSafeInteger(id)?'n:'+id:null;
function createFeedbackObserver({enabled=false,record,now=Date.now,maxPending=256,maxQueued=32,ttlMs=900000}={}){
 if(typeof record!=='function')throw Error('feedback_observer_configuration');
 const pending=new Map();
 let queued=0,recorded=0,dropped=0;
 const status=()=>({enabled,recorded,dropped,queued,tracked:pending.size,scope:'ALLOWLISTED_LOCAL_TOOL_RECEIPTS',externalFailuresObservable:false,bestEffort:true});
 function track(msg){
  if(!enabled||msg?.method!=='tools/call'||!own(RULES,msg.params?.name))return;
  const tool=msg.params.name,action=msg.params?.arguments?.action;
  // Polling a terminal job or browser repeatedly is not a new failure.
  if(tool==='maple_host_job'&&!['start','start_dev','start_dev_batch','list'].includes(action))return;
  if(tool==='maple_browser'&&!['open','step','close','existing_begin','existing_step','existing_revoke'].includes(action))return;
  const key=idKey(msg.id);if(key===null)return;
  const t=now();
  for(const [k,v] of pending)if(t-v.time>=ttlMs)pending.delete(k);
  if(pending.has(key)){pending.set(key,{tool:null,time:t});return}
  if(pending.size>=maxPending){dropped++;return}
  pending.set(key,{tool,time:t});
 }
 function observe(message){
  if(!enabled)return;
  const key=idKey(message?.id);if(key===null)return;
  const found=pending.get(key);pending.delete(key);
  if(!found?.tool||now()-found.time>=ttlMs)return;
  const item=message.result?.content?.[0];
  if(item?.type!=='text'||typeof item.text!=='string'||item.text.length>16384)return;
  let r;try{r=JSON.parse(item.text)}catch{return}
  if(!r||!['BLOCKED','UNKNOWN','FAILED','TIMED_OUT'].includes(r.status)||typeof r.reason!=='string')return;
  const rules=RULES[found.tool];if(!own(rules,r.reason))return;
  const [kind,severity,title,suggestion]=rules[r.reason];
  if(queued>=maxQueued){dropped++;return}
  // Only constants from the allowlist and a new local id enter the inbox.
  const stage=['SCHEDULING','WORKING_DIRECTORY','GIT_IDENTITY','RESOURCE_LIMIT','SCOPE_IDENTITY'].includes(r.scopeFailure?.stage)?r.scopeFailure.stage:null;
  const observed='Maple returned '+r.status+(stage?'; scope stage '+stage:'')+(r.dispatchAttempted===false?'; dispatch not attempted':'');
  const report={requestKey:randomBytes(16).toString('hex'),kind,severity,tool:found.tool,code:r.reason,title,expected:'A usable verified operation receipt',observed,suggestion};
  queued++;
  setImmediate(()=>{try{if(record(report)?.status==='RECORDED')recorded++;else dropped++}catch{dropped++}finally{queued--}});
 }
 return Object.freeze({track,observe,status});
}
module.exports={createFeedbackObserver};
