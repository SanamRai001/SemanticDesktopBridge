'use strict';
// One connector request, two bounded typed developer jobs. This is not a
// new grant, resource override, transaction, generic shell or retry policy.
// Start in order so project identity resolution and first rank approval
// cannot race. Each start returns a durable receipt, not completion.
const {parseScheduling}=require('./cooperative-dev-scheduling.cjs');
const KEY=/^[a-f0-9]{32,64}$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const blocked=reason=>({schema:'maple.dev-job-batch/1',status:'BLOCKED',reason});
const safeRel=p=>typeof p==='string'&&p.length>0&&p.length<=240&&!/[:\\\0*?"<>|]/.test(p)&&!p.startsWith('/')&&p.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!x.endsWith('.')&&!/(secret|credential|password|token|api[-_]?key|private[-_]?key)/i.test(x)&&!['.git','.ssh','node_modules','dist','build','coverage','.aws','secrets','credentials'].includes(x.toLowerCase()));
const scripts=new Set(['test','lint','typecheck','build','test:unit','test:ci']),cwds=new Set(['.','apps/web','apps/api']);
function validItem(x,maxJobMs){
 if(!(exact(x,['check','timeoutMs','requestKey'])||exact(x,['check','timeoutMs','requestKey','scheduling']))||!KEY.test(x.requestKey??'')||typeof x.requestKey!=='string'||!Number.isInteger(x.timeoutMs)||x.timeoutMs<1000||x.timeoutMs>maxJobMs||!plain(x.check))return false;
 if(Object.hasOwn(x,'scheduling'))try{parseScheduling(x.scheduling)}catch{return false}
 const c=x.check,keys=Object.hasOwn(c,'repo')?['repo']:[],repo=Object.hasOwn(c,'repo')?c.repo:'maple';
 if(typeof repo!=='string'||!repo.length||repo.length>500||/[\0-\x1f]/.test(repo))return false;
 if(c.operation==='node_test')return exact(c,[...keys,'operation','path'])&&safeRel(c.path)&&/\.(cjs|mjs|js)$/i.test(c.path);
 if(c.operation==='npm_script')return exact(c,[...keys,'operation','cwd','script'])&&cwds.has(c.cwd)&&typeof c.script==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(c.script);
 return false;
}
function createDevJobBatch({route,start,maxJobMs=86400000}={}){
 if(typeof route!=='function'||typeof start!=='function'||!Number.isSafeInteger(maxJobMs)||maxJobMs<1000||maxJobMs>86400000)throw Error('trusted_batch_dependencies_required');
 let closed=false,pending=false;
 async function handle(input){
  if(closed)return blocked('job_host_shutdown');
  if(!exact(input,['action','jobs'])||input.action!=='start_dev_batch'||!Array.isArray(input.jobs)||input.jobs.length!==2||!input.jobs.every(x=>validItem(x,maxJobMs)))return blocked('invalid_dev_job_batch');
  if(new Set(input.jobs.map(x=>x.requestKey)).size!==input.jobs.length)return blocked('duplicate_batch_request_key');
  if(pending)return blocked('job_batch_busy');
  pending=true;
  try{
   // Resolve the entire batch before starting any job. Existing start route
   // still repeats all authoritative preflight/rank/resource checks.
   const prepared=[];
   for(const item of input.jobs){
    let r;try{r=await route('maple_host_job',{action:'start_dev',check:{...item.check},timeoutMs:item.timeoutMs,requestKey:item.requestKey,...(Object.hasOwn(item,'scheduling')?{scheduling:item.scheduling}:{})})}catch{return blocked('batch_project_resolution_failed')}
    if(r?.status!=='OK'||!plain(r.args))return blocked(r?.reason||'batch_project_resolution_failed');
    prepared.push(r.args);
   }
   const jobs=[];
   let halted=false;
   for(const item of prepared){
    if(closed||halted){jobs.push({requestKey:item.requestKey,status:'NOT_STARTED',reason:closed?'job_host_shutdown':'previous_batch_item_not_admitted'});continue}
    let receipt;
    try{receipt=await start(item)}catch{receipt={status:'UNKNOWN',reason:'batch_item_dispatch_unverified'}}
    if(!plain(receipt)||typeof receipt.status!=='string')receipt={status:'UNKNOWN',reason:'batch_item_dispatch_unverified'};
    jobs.push({requestKey:item.requestKey,...receipt});
    // Do not silently retry or launch the rest after an uncertain or
    // rejected action. A successfully admitted earlier job keeps running.
    if(['BLOCKED','DENIED','UNKNOWN'].includes(receipt.status)||!(receipt.status==='QUEUED'&&/^[a-f0-9]{64}$/.test(receipt.queueId??'')||/^[a-f0-9]{64}$/.test(receipt.jobId??'')))halted=true;
   }
   const accepted=jobs.filter(x=>(x.status==='QUEUED'&&/^[a-f0-9]{64}$/.test(x.queueId??'')||typeof x.jobId==='string'&&/^[a-f0-9]{64}$/.test(x.jobId))&&!['UNKNOWN','BLOCKED','DENIED'].includes(x.status)).length;
   return {schema:'maple.dev-job-batch/1',status:accepted===jobs.length?'ACCEPTED':accepted?'PARTIAL':'NOT_ADMITTED',accepted,atomic:false,retryPolicy:'REUSE_ITEM_REQUEST_KEYS_INSPECT_RECEIPTS',jobs};
  }finally{pending=false}
 }
 return Object.freeze({handle,shutdown:()=>{closed=true}});
}
// Additive integration against the manifest-pinned gateway. No new tool
// name; no changes to existing start_dev or generic job authorization.
function patchGateway(source){
 const replace=(a,b)=>{if(source.split(a).length!==2)throw Error('batch_gateway_anchor_drift:'+a.slice(0,60));source=source.replace(a,()=>b)};
 const long="const longJob=devJob?require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob,devJob):baseLongJob;";
 replace(long,long+"\nconst devJobBatch=devJob?require('./dev-job-batch.cjs').createDevJobBatch({route:projectRouter.route,start:longJob.handle,maxJobMs:require('./durable-job-limits.cjs').readLocalLimits().maxJobMs}):null;");
 replace("...(devJob?['start_dev']:[])","...(devJob?['start_dev','start_dev_batch']:[])");
 const schema="   ...(jobDiscovery?{jobRef:{type:'string',pattern:'^[a-f0-9]{64}$'},limit:{type:'integer',minimum:1,maximum:50}}:{}),";
 const batchSchema="   ...(devJobBatch?{jobs:{type:'array',minItems:2,maxItems:2,description:'Exactly two typed developer checks. Each retains its own requestKey and timeout. Admission is not atomic; resource conflicts still apply. Use existing job status/output for returned handles.',items:{type:'object',additionalProperties:false,required:['check','requestKey','timeoutMs'],properties:{check:{type:'object',additionalProperties:false,required:['operation'],properties:{repo:{type:'string',minLength:1,maxLength:500},operation:{type:'string',enum:['node_test','npm_script']},path:{type:'string',minLength:1,maxLength:240},cwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',enum:['test','lint','typecheck','build','test:unit','test:ci']}}},requestKey:{type:'string',pattern:'^[a-f0-9]{32,64}$'},timeoutMs:{type:'integer',minimum:1000,maximum:86400000}}}}}:{}),";
 replace(schema,schema+"\n"+batchSchema);
 replace("  if(longJob && canonical==='maple_host_job'){","  if(devJobBatch && canonical==='maple_host_job' && msg.params.arguments?.action==='start_dev_batch'){\n   void devJobBatch.handle(msg.params.arguments).then(r=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify(r)}],isError:r.status==='BLOCKED'||r.status==='NOT_ADMITTED'}}),()=>output({jsonrpc:'2.0',id:msg.id,result:{content:[{type:'text',text:JSON.stringify({status:'UNKNOWN',reason:'batch_dispatch_unverified'})}],isError:true}}));\n   return;\n  }\n  if(longJob && canonical==='maple_host_job'){");
 replace("managedProcesses?.shutdown();longJob?.shutdown();","managedProcesses?.shutdown();devJobBatch?.shutdown();longJob?.shutdown();");
 replace("start_dev uses Rank 2 for validated local project tests/builds;","start_dev uses Rank 2 for validated local project tests/builds; start_dev_batch admits two typed jobs in one call, without bypassing resource conflicts or individual job preflight;");
 return source;
}
module.exports={createDevJobBatch,validItem,patchGateway};
