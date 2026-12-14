'use strict';
// Additive transforms for the reviewed gateway, never mutate installed files.
// The waiting queue stores only hashes; typed job preflight and the original
// scheduler remain the only launch path. Delayed work cannot prompt.
function rewrite(s,edits){for(const [a,b] of edits){if(s.split(a).length!==2)throw Error('queue_integration_anchor_drift:'+a.slice(0,90));s=s.replace(a,()=>b)}return s}
const WAIT=new Set(['job_resource_busy','job_parallel_capacity','job_host_memory_pressure']);
async function submitTyped({queue,dispatcher,job,resources,start}){
 if(!queue)return start(null);
 const {createHash}=require('node:crypto');
 const specHash=createHash('sha256').update(JSON.stringify({job,resources})).digest('hex');
 const requestKey=job.requestKey;
 const existing=queue.lookup(requestKey,specHash);
 if(existing&&existing.status!=='NEEDS_RESUBMISSION')return existing;
 const grant=dispatcher.queueGrant();
 if(existing&&!grant)return existing;
 const enqueue=(waitReason=null)=>{
  if(!grant||dispatcher.queueGrant()!==grant)return {status:'BLOCKED',reason:'queue_rank_unavailable'};
  return queue.enqueue({requestKey,specHash,resources,waitReason,attempt:stillValid=>start(grant,stillValid)});
 };
 if(existing)return enqueue();
 const backlog=queue.list();
 if(backlog.status!=='OK')return {status:'BLOCKED',reason:'queue_state_unverified'};
 if(grant&&backlog.tickets.some(t=>['QUEUED','DISPATCHING'].includes(t.status)))return enqueue();
 const result=await start(null);
 if(result?.status==='BLOCKED'&&WAIT.has(result.reason)&&grant&&dispatcher.queueGrant()===grant)return enqueue(result.reason);
 return result;
}
function patchBroker(s){
 return rewrite(s,[
 ["   const id=await requester();\n   if(!id||id!==grant.requester){",
  "   const observedGrant=grant;\n   const id=await requester();\n   expire();\n   if(terminated||!grant||grant!==observedGrant)return result('BLOCKED','grant_changed_during_check');\n   if(!id||id!==grant.requester){"],
 ["return Object.freeze({authorize,check,status,revokeAll,shutdown});",
  "return Object.freeze({authorize,check,status,revokeAll,shutdown,queueGrant:()=>{expire();return terminated?null:grant}});"]
 ]);
}
function patchDispatcher(s){
 return rewrite(s,[
 ["async function dispatchInternal(name,args,executeCheck=null){","async function dispatchInternal(name,args,executeCheck=null,queuedGrant=null){"],
 ["   const permission=await broker.authorize(req);",
  "   if(queuedGrant&&broker.queueGrant()!==queuedGrant)return {status:'BLOCKED',reason:'queue_rank_changed'};\n   const permission=await (queuedGrant?broker.check(req):broker.authorize(req));"],
 ["   return runAuthorized(before.kind,()=>executeCheck?executeCheck(after):invoke(name,args));",
  "   if(queuedGrant&&broker.queueGrant()!==queuedGrant)return {status:'BLOCKED',reason:'queue_rank_changed'};\n   return runAuthorized(before.kind,()=>executeCheck?executeCheck(after):invoke(name,args));"],
 [" function dispatchCheckJob(args,executeCheck){"," function dispatchCheckJob(args,executeCheck,queuedGrant=null){"],
 ["return dispatchInternal('maple_dev_check',args,executeCheck);","return dispatchInternal('maple_dev_check',args,executeCheck,queuedGrant);"],
 ["{dispatch,dispatchCheckJob,status:","{dispatch,dispatchCheckJob,queueGrant:broker.queueGrant,status:"]
 ]);
}
function patchAdapter(s){
 return rewrite(s,[
 ["parallelPolicy=null,cooperativePlanner=null}={})","parallelPolicy=null,cooperativePlanner=null,waitingQueue=null}={})"],
 ["  return manager.startScopedCheck(job,launch=>dispatcher.dispatchCheckJob(parsed.check,after=>{",
  "  const start=(queuedGrant,stillValid)=>manager.startScopedCheck(job,launch=>dispatcher.dispatchCheckJob(parsed.check,after=>{"],
 ["   return launch();\n  }),resources);\n }\n return Object.freeze({start});",
  "   if(queuedGrant&&(!stillValid()||dispatcher.queueGrant()!==queuedGrant))return blocked('queue_launch_authorization_expired');\n   return launch();\n  },queuedGrant),resources);\n  return require('./queued-dev-integration.cjs').submitTyped({queue:waitingQueue,dispatcher,job,resources,start});\n }\n return Object.freeze({start});"]
 ]);
}
function wrapRoute(route,queue){
 if(!queue)return route;
 return Object.freeze({async handle(input){
  if(['status','cancel'].includes(input?.action)&&Object.keys(input).sort().join(',')==='action,jobId'&&/^[a-f0-9]{64}$/.test(input.jobId)){
   const ticket=queue.status(input.jobId);
   if(ticket.reason!=='unknown_queue_id'){
    return input.action==='status'?ticket:queue.cancel(input.jobId);
   }
  }
  return route.handle(input);
 },shutdown:()=>{queue.shutdown();return route.shutdown()}});
}
function patchGateway(s){
 return rewrite(s,[
 ["const devJob=baseLongJob&&process.env.MAPLE_DURABLE_JOBS==='1'?",
  "const waitingQueue=baseLongJob&&durableEnabled?require('./deferred-job-queue.cjs').createDeferredJobQueue({root:path.join(process.env.LOCALAPPDATA,'Maple','owned-jobs-v1'),common:require('./durable-job-common.cjs'),canDispatch:()=>!!rankDispatcher.queueGrant()}):null;\nconst queuePump=waitingQueue?setInterval(()=>{void waitingQueue.drain()},1500):null;queuePump?.unref();\nfunction suspendWaiting(){try{waitingQueue?.suspend()}catch{}}\nfunction stopWaiting(){if(queuePump)clearInterval(queuePump);waitingQueue?.shutdown()}\nconst devJob=baseLongJob&&process.env.MAPLE_DURABLE_JOBS==='1'?"],
 ["resolveTarget,parallelPolicy,cooperativePlanner\n","resolveTarget,parallelPolicy,cooperativePlanner,waitingQueue\n"],
 ["const longJob=devJob?require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob,devJob):baseLongJob;",
  "const longJob=devJob?require('./queued-dev-integration.cjs').wrapRoute(require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob,devJob),waitingQueue):baseLongJob;"],
 ["const r=await baseLongJob.discover(input);return input.action==='list'&&r.status==='OK'?{...r,parallel:",
  "const r=await baseLongJob.discover(input);return input.action==='list'&&r.status==='OK'?{...r,waiting:waitingQueue?.list()??null,parallel:"],
 ["rankDispatcher.revokeAll();publicBrowserRank.revokeAll();","rankDispatcher.revokeAll();suspendWaiting();publicBrowserRank.revokeAll();"],
 ["a.action==='status'?rankDispatcher.status():rankDispatcher.revokeAll()","a.action==='status'?rankDispatcher.status():(()=>{const r=rankDispatcher.revokeAll();suspendWaiting();return r})()"],
 ["child.on('exit',code=>{desktopSession.shutdown();","child.on('exit',code=>{stopWaiting();desktopSession.shutdown();"],
 ["input.on('close',()=>{void closeBrowser();","input.on('close',()=>{stopWaiting();void closeBrowser();"],
 ["start_dev uses Rank 2 for validated local project tests/builds;","start_dev uses Rank 2 for validated local project tests/builds; busy typed checks can return QUEUED with queueId (use status/cancel with jobId=queueId; admitted ticket returns actual worker jobId); no automatic prompts or raw CLI queue;"]
 ]);
}
function patchBatch(s){
 return rewrite(s,[
 ["||!KEY.test(receipt.jobId??'')||String(receipt.jobId).length!==64)halted=true;",
  "||!(receipt.status==='QUEUED'&&/^[a-f0-9]{64}$/.test(receipt.queueId??'')||/^[a-f0-9]{64}$/.test(receipt.jobId??'')))halted=true;"],
 ["typeof x.jobId==='string'&&/^[a-f0-9]{64}$/.test(x.jobId)&&!['UNKNOWN','BLOCKED','DENIED'].includes(x.status)",
  "(x.status==='QUEUED'&&/^[a-f0-9]{64}$/.test(x.queueId??'')||typeof x.jobId==='string'&&/^[a-f0-9]{64}$/.test(x.jobId))&&!['UNKNOWN','BLOCKED','DENIED'].includes(x.status)"]
 ]);
}
module.exports={submitTyped,wrapRoute,patchBroker,patchDispatcher,patchAdapter,patchGateway,patchBatch};
