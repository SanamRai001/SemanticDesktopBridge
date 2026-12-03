'use strict';
// Finite-job scheduling for a single supervised gateway. Reuse the existing
// durable manager and worker per lane. Resources are INTERNAL, host-verified
// claims; never accept them directly from an MCP request. Not an OS sandbox.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const ID=/^[a-f0-9]{64}$/,KEY=/^[a-f0-9]{32,64}$/;
const hash=x=>createHash('sha256').update(x).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const jobRef=id=>hash('maple.job.discovery.v1\0'+id);
const blocked=reason=>({schema:'maple.host-job/0.1',status:'BLOCKED',reason});
const unknown=reason=>({schema:'maple.host-job/0.1',status:'UNKNOWN',reason});
// Canonical opaque resource identifiers supplied by the trusted planner, e.g.
// workspace:<digest>, database:<digest>, tcp-port:<digest>. Exact intersections
// are conflicts; the planner must resolve aliases and overlapping roots first.
function normalizeResources(value){
 if(!Array.isArray(value)||value.length<1||value.length>16||value.some(x=>typeof x!=='string'||!/^[a-z][a-z0-9-]{0,31}:[a-f0-9]{64}$/.test(x)))throw Error('invalid_trusted_resource_claims');
 const result=[...new Set(value)].sort();
 if(result.length!==value.length)throw Error('duplicate_trusted_resource_claims');
 return result;
}
const {overlaps}=require('./cooperative-dev-scheduling.cjs');
// Owner-local admission settings. Memory is an advisory start budget, not
// a reservation or a process sandbox. Never stop an admitted worker for
// pressure; only defer new launches. Existing receipts/recovery still work.
const MiB=1024*1024;
function readLocalJobCapacity(env=process.env,{freeMemory=os.freemem,totalMemory=os.totalmem,parallelism=()=>os.availableParallelism?.()??os.cpus().length}={}){
 function setting(name,fallback,min,max){
  const raw=env[name];if(raw===undefined)return fallback;
  if(typeof raw!=='string'||!/^[1-9][0-9]*$/.test(raw))throw Error('invalid_local_job_capacity:'+name);
  const n=Number(raw);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error('invalid_local_job_capacity:'+name);return n;
 }
 const cores=parallelism();
 if(!Number.isSafeInteger(cores)||cores<1)throw Error('invalid_host_parallelism');
 const maxActive=setting('MAPLE_JOB_MAX_ACTIVE',Math.min(4,cores),1,16);
 const reserveMiB=setting('MAPLE_JOB_MIN_FREE_MIB',Math.max(1024,Math.ceil(totalMemory()/MiB*0.1)),256,65536);
 const admissionMiB=setting('MAPLE_JOB_ADMISSION_MIB',512,128,16384);
 let lastSample=null;
 function capacityProbe({active,pending}){
  lastSample=null;
  const free=freeMemory();
  if(!Number.isFinite(free)||free<0)throw Error('host_memory_unverified');
  // Pending authorizations may not have started allocating yet. Budget them
  // conservatively, even when a pending lane has just acquired its worker.
  const additional=Math.max(0,Math.floor((free/MiB-reserveMiB)/admissionMiB)-pending);
  const effective=Math.min(maxActive,active+additional);
  lastSample={freeMiB:Math.floor(free/MiB),reserveMiB,admissionMiB,additionalMemorySlots:additional,effectiveMaxActive:effective,pendingBudgetSlots:pending};
  return effective;
 }
 return Object.freeze({maxActive,capacityProbe,capacityEvidence:()=>lastSample,reserveMiB,admissionMiB});
}
function createParallelJobScheduler({root,common,createManager,createDiscovery,approve,approveRepeat,validStart,limits,maxActive=2,maxLanes=128,capacityProbe=null,capacityEvidence=null,genericAdmission=null}={}){
 if(!path.isAbsolute(root)||typeof common?.safeDirectory!=='function'||typeof common?.readRecord!=='function'||
    typeof createManager!=='function'||typeof createDiscovery!=='function'||typeof approve!=='function'||typeof validStart!=='function'||
    !Number.isInteger(maxActive)||maxActive<1||maxActive>16||(capacityProbe!==null&&typeof capacityProbe!=='function')||(genericAdmission!==null&&typeof genericAdmission!=='function')||!Number.isInteger(maxLanes)||maxLanes<1||maxLanes>256)
  throw Error('trusted_scheduler_dependencies_required');
 common.safeDirectory(root,true);
 const lanesRoot=path.join(root,'parallel-lanes-v1');common.safeDirectory(lanesRoot,true);
 const managers=new Map(),discoveries=new Map(),reservations=new Map();
 let closed=false;
 const global={id:'global',root,resources:null};
 const terminalLock=path.join(root,'terminal-lease-v1.json');
 const terminalLane={id:'terminal',root,resources:null,externalTerminal:true};
 let terminalOwned=null;
 const manager=lane=>{
  if(!managers.has(lane.id))managers.set(lane.id,createManager({root:lane.root,approve,approveRepeat,...(limits?{limits}:{})}));
  return managers.get(lane.id);
 };
 const discovery=lane=>{
  if(!discoveries.has(lane.id))discoveries.set(lane.id,createDiscovery({root:lane.root,common,approve}));
  return discoveries.get(lane.id);
 };
 function laneKey(resources){return hash(JSON.stringify(resources))}
 function readLane(dir,id){
  common.safeDirectory(dir);
  const file=path.join(dir,'lane.json'),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>4096)throw Error('lane_metadata_unverified');
  const info=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!plain(info)||Object.keys(info).sort().join(',')!=='resources,schema'||info.schema!=='maple.parallel-lane/1')throw Error('lane_metadata_unverified');
  const resources=normalizeResources(info.resources);
  if(laneKey(resources)!==id||JSON.stringify(resources)!==JSON.stringify(info.resources))throw Error('lane_identity_mismatch');
  return {id,root:dir,resources};
 }
 function lanes(){
  common.safeDirectory(root);common.safeDirectory(lanesRoot);
  const entries=fs.readdirSync(lanesRoot,{withFileTypes:true});
  if(entries.length>maxLanes)throw Error('lane_capacity_unverified');
  return [global,...entries.map(e=>{
   if(!ID.test(e.name)||!e.isDirectory()||e.isSymbolicLink())throw Error('lane_inventory_unverified');
   return readLane(path.join(lanesRoot,e.name),e.name);
  })];
 }
 function ensureLane(resources,inventory){
  if(resources===null)return global;
  const id=laneKey(resources),existing=inventory.find(x=>x.id===id);
  if(existing)return existing;
  if(inventory.length-1>=maxLanes)throw Error('lane_capacity_reached');
  const dir=path.join(lanesRoot,id);
  fs.mkdirSync(dir,{mode:0o700});
  fs.writeFileSync(path.join(dir,'lane.json'),JSON.stringify({schema:'maple.parallel-lane/1',resources}),{flag:'wx',mode:0o600});
  return readLane(dir,id);
 }
 function occupied(lane){
  const file=common.lockFile(lane.root);
  try{
   const s=fs.lstatSync(file);
   if(!s.isFile()||s.isSymbolicLink()||s.size!==64)return true;
   // Retain even a terminal or unreadable lock. Only the owned worker
   // or separately verified recovery can release it.
   return true;
  }catch(e){if(e.code==='ENOENT')return false;return true}
 }
 function admissionSnapshot(inventory){
  const active=inventory.filter(occupied),pending=[...reservations.values()];
  if(terminalOccupied())active.push(terminalLane);
  const activeIds=new Set([...active.map(x=>x.id),...pending.map(x=>x.lane.id)]);
  const effective=effectiveCapacity(activeIds.size,pending.length);
  let memory=null;
  if(typeof capacityEvidence==='function'){try{memory=capacityEvidence()}catch{}}
  return {active,pending,activeIds,effective,memory};
 }
 function admissionView(snapshot,resources=null){
  const locked=snapshot.active.filter(x=>overlaps(x.resources,resources)),reserved=snapshot.pending.filter(x=>overlaps(x.resources,resources));
  const conflicts=[...new Set([...locked.map(x=>x.id),...reserved.map(x=>x.lane.id)])].map(id=>({laneId:id,kind:locked.some(x=>x.id===id)?'OWNED_LEASE':'PENDING_ADMISSION',global:id==='global'}));
  const used=snapshot.activeIds.size,available=Math.max(0,snapshot.effective-used);
  const reason=conflicts.length?'job_resource_busy':used>=maxActive?'job_parallel_capacity':available===0?'job_host_memory_pressure':null;
  return {observedAt:Date.now(),requestedScope:resources===null?'GLOBAL_EXCLUSIVE':'COOPERATIVE',occupiedLanes:snapshot.active.length,pendingAdmissions:snapshot.pending.length,effectiveMaxActive:snapshot.effective,configuredMaxActive:maxActive,availableSlots:available,capacityEvidence:snapshot.memory,limitingFactor:snapshot.effective<maxActive?(snapshot.memory?'HOST_MEMORY':'CAPACITY_PROBE_UNVERIFIED'):'CONFIGURED_MAXIMUM',admissionReason:reason,conflicts,admissionPossible:reason===null,observationOnly:true};
 }
 function records(inventory){
  const rows=[];
  for(const lane of inventory){
   const entries=fs.readdirSync(lane.root,{withFileTypes:true});
   for(const e of entries){
    if(!ID.test(e.name))continue;
    if(!e.isDirectory()||e.isSymbolicLink())throw Error('job_identity_unverified');
    const row=common.readRecord(path.join(lane.root,e.name));
    if(!row)throw Error('job_record_unverified');
    rows.push({lane,row});
   }
  }
  return rows;
 }
 function effectiveCapacity(active,pending){
  if(!capacityProbe)return maxActive;
  try{const n=capacityProbe({active,pending});return Number.isInteger(n)&&n>=0?Math.min(maxActive,n):0}catch{return 0}
 }
 async function admit(input,authorize,resources,kind='typed'){
  if(closed)return blocked('job_host_shutdown');
  if(!plain(input))return blocked('invalid_job_request');
  if(input.requestKey!==undefined&&!KEY.test(input.requestKey))return blocked('invalid_request_key');
  const {requestKey,approvalMode,...core}=input;
  const contextual=require('./job-context.cjs').hasContext(core);
  if(contextual&&(authorize||kind!=='generic'||resources!==null||approvalMode==='repeat_exact'||!KEY.test(requestKey??'')))return blocked('job_context_requires_exact_exclusive_start');
  if((authorize&&approvalMode!==undefined)||(!authorize&&approvalMode!==undefined&&!['once','repeat_exact'].includes(approvalMode))||!validStart(core,limits?.maxJobMs,contextual))return blocked('invalid_start_request');
  const specHash=hash(JSON.stringify(core));
  let normalized;
  try{normalized=resources===null?null:normalizeResources(resources)}catch{return blocked('invalid_trusted_resource_claims')}
  let inventory,lane,previous;
  try{
   inventory=lanes();
   if(input.requestKey){
    const matches=records(inventory).filter(({row})=>row.requestHash===hash(input.requestKey));
    if(matches.length>1)return unknown('duplicate_request_identity');
    previous=matches[0];
   }
   // Replay is status-only, never a second start: even if a record becomes
   // unreadable after lookup it cannot trigger a new execution.
   if(previous){
    if(previous.row.specHash!==specHash)return blocked('request_key_conflict');
    return await manager(previous.lane).handle({action:'status',jobId:previous.row.jobId});
   }
   if(input.requestKey&&[...reservations.values()].some(x=>x.requestKey===input.requestKey))return blocked('job_request_pending');
   if(kind==='generic'&&genericAdmission){const reason=genericAdmission();if(reason!==null)return blocked(reason==='job_waiting_priority'?reason:'queue_state_unverified')}
   const snapshot=admissionSnapshot(inventory),view=admissionView(snapshot,normalized);
   const refused=reason=>({...blocked(reason),admission:view,dispatchAttempted:false,retryGuidance:reason==='job_host_memory_pressure'?'Host memory budget is exhausted or unverified. Inspect capacityEvidence; allow existing workloads to finish or free memory through normal owner actions. Retry the same requestKey only when capacity is available.':reason==='job_parallel_capacity'?'Configured parallel capacity is occupied. Allow existing jobs to finish and retry the same requestKey.':'Inspect current leases and pending admissions. Retry the same requestKey after the conflict clears; do not kill unrelated processes or change resource claims to bypass a conflict.'});
   if(view.conflicts.length)return refused('job_resource_busy');
   if(snapshot.activeIds.size>=maxActive)return refused('job_parallel_capacity');
   if(snapshot.activeIds.size>=snapshot.effective)return refused('job_host_memory_pressure');
   lane=ensureLane(normalized,inventory);
  }catch(e){return blocked(e.message==='lane_capacity_reached'?'lane_capacity_reached':'job_scheduler_state_unverified')}
  // Synchronous reservation before any await. Single gateway only: a second
  // scheduler process is not supported; the supervisor must enforce ownership.
  const token=Symbol('reservation');
  reservations.set(token,{lane,resources:normalized,requestKey:input.requestKey});
  try{
   const m=manager(lane);
   return await (authorize?m.startScopedCheck(input,authorize):m.handle(input));
  }finally{reservations.delete(token)}
 }
 async function handle(input){
  if(!plain(input))return blocked('invalid_job_request');
  // Generic commands stay global-exclusive. No remote resource override.
  if(input.action==='start')return admit(input,null,null,'generic');
  if(!['status','output','cancel'].includes(input.action)||!ID.test(input.jobId??''))return blocked('invalid_job_request');
  try{
   const matches=lanes().filter(l=>fs.existsSync(path.join(l.root,input.jobId)));
   if(matches.length!==1)return matches.length?unknown('duplicate_job_identity'):blocked('unknown_job');
   return await manager(matches[0]).handle(input);
  }catch{return unknown('job_scheduler_state_unverified')}
 }
 async function discover(input){
  if(!plain(input))return blocked('invalid_discovery_request');
  if(input.action==='recover'&&Object.keys(input).sort().join(',')==='action,jobRef'&&ID.test(input.jobRef??'')){
   try{
    const matches=records(lanes()).filter(({row})=>jobRef(row.jobId)===input.jobRef);
    if(matches.length!==1)return blocked('unknown_or_ambiguous_job_reference');
    return await discovery(matches[0].lane).handle(input);
   }catch{return unknown('job_scheduler_state_unverified')}
  }
  if(input.action!=='list'||Object.keys(input).some(k=>!['action','offset','limit'].includes(k)))return blocked('invalid_discovery_request');
  const offset=input.offset??0,limit=input.limit??20;
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50)return blocked('invalid_discovery_page');
  try{
   const inventory=lanes(),jobs=[];
   for(const lane of inventory){
    let next=0;
    do{
     const r=await discovery(lane).handle({action:'list',offset:next,limit:50});
     if(r.status!=='OK')return unknown('job_scheduler_state_unverified');
     // Historical records are not the authoritative admission snapshot.
     jobs.push(...r.jobs.map(job=>({...job,laneId:lane.id})));
     if(r.complete)break;
     if(r.nextOffset<=next)throw Error('discovery_page_stalled');
     next=r.nextOffset;
    }while(true);
   }
   jobs.sort((a,b)=>b.created-a.created||a.jobRef.localeCompare(b.jobRef));
    // Re-read the exact admission state synchronously AFTER paginated history.
    const current=lanes(),snapshot=admissionSnapshot(current);
    const active=snapshot.active.map(l=>{const v=l.externalTerminal?{state:terminalOwned?'OCCUPIED':'UNVERIFIED',assessment:terminalOwned?'INTERACTIVE_TERMINAL_LEASE':'TERMINAL_RECOVERY_REQUIRED'}:discovery(l).observeLock?.();return {laneId:l.id,...(v&&v.state!=='IDLE'?v:{state:'UNVERIFIED',assessment:'LEASE_STATE_CHANGED_OR_UNVERIFIED'})}});
    const admission=admissionView(snapshot);
    const legacyLock=active.find(x=>x.laneId==='global');
    const lock=legacyLock||(active.length===1?active[0]:active.length?{state:'OCCUPIED',assessment:'PARALLEL_RESOURCE_LEASES'}:snapshot.pending.length?{state:'RESERVED',assessment:'PENDING_ADMISSION'}:{state:'IDLE'});
   return {schema:'maple.job-discovery/1',status:'OK',reason:null,hostEnforcement:'NOT_ATTESTED',lock,locks:active,
    admission,parallel:{maxActive,effectiveMaxActive:snapshot.effective,active:active.length,pending:snapshot.pending.length,lanes:current.length-1},
    jobs:jobs.slice(offset,offset+limit),total:jobs.length,nextOffset:Math.min(offset+limit,jobs.length),complete:offset+limit>=jobs.length,lockModified:false};
  }catch{return unknown('job_scheduler_state_unverified')}
 }
 function terminalOccupied(){
  if(terminalOwned)return true;
  try{fs.lstatSync(terminalLock)}catch(e){return e.code!=='ENOENT'}
  return !['IDLE','RECOVERED'].includes(recoverTerminal());
 }
 function recoverTerminal(){
  if(closed||terminalOwned)return 'OCCUPIED';
  try{common.safeDirectory(root);return require('./scripts/maple-terminal-recovery.cjs').reconcile(terminalLock)}catch{return 'UNKNOWN'}
 }
 function reserveTerminal(input){
  if(closed)return blocked('job_host_shutdown');
  if(!plain(input)||Object.keys(input).sort().join(',')!=='sessionId,specHash'||!ID.test(input.sessionId??'')||!ID.test(input.specHash??''))return blocked('invalid_terminal_reservation');
  try{
   if(genericAdmission){const reason=genericAdmission();if(reason!==null)return blocked(reason==='job_waiting_priority'?reason:'queue_state_unverified')}
   const snapshot=admissionSnapshot(lanes()),view=admissionView(snapshot,null);
   if(!view.admissionPossible)return {...blocked(view.admissionReason),admission:view};
   const recovery=require('./scripts/maple-terminal-recovery.cjs');
   const {marker,launchPermit}=recovery.publishReservation(terminalLock,input.sessionId,input.specHash);
   terminalOwned=marker;
   let released=false;
   const release=()=>{
    if(released)return true;
    try{
     common.safeDirectory(root);
     const s=fs.lstatSync(terminalLock);
     if(!s.isFile()||s.isSymbolicLink()||s.size!==Buffer.byteLength(marker)||fs.readFileSync(terminalLock,'utf8')!==marker||terminalOwned!==marker)return false;
     recovery.fencePermit(terminalLock,launchPermit.identity);fs.unlinkSync(terminalLock);terminalOwned=null;released=true;return true;
    }catch{return false}
   };
   const bindActiveJob=identity=>{
    if(released||terminalOwned!==marker)return false;
    try{common.safeDirectory(root);return recovery.bindActiveJob(terminalLock,marker,identity)===marker}catch{return false}
   };
   return {status:'RESERVED',launchPermit,bindActiveJob,release};
  }catch(e){return blocked(e.code==='EEXIST'?'job_resource_busy':'terminal_reservation_unverified')}
 }
 function startScopedCheck(input,authorize,resources=null,kind='typed'){
  if(typeof authorize!=='function')return blocked('scoped_check_authorization_unavailable');
  if(!['typed','generic'].includes(kind))return blocked('invalid_admission_kind');
  return admit(input,authorize,resources,kind);
 }
 function classifyJobRecord(row){
  if(!row||typeof row!=='object')return {state:'CORRUPTED',rawStatus:null,cleanup:null,stopped:false};
  const status=typeof row.status==='string'?row.status:null;
  const cleanup=typeof row.cleanup==='string'?row.cleanup:null;
  if(status==='CANCELLED'||cleanup==='TREE_STOP_VERIFIED'){
   return {state:'STOPPED_VERIFIED',rawStatus:status,cleanup,stopped:true};
  }
  if(status==='STARTING'||status==='RUNNING'||status==='STOPPING'){
   return {state:'RUNNING',rawStatus:status,cleanup,stopped:false};
  }
  if(status==='SUCCEEDED'||status==='FAILED'||status==='TIMED_OUT'){
   return {state:'COMPLETED_TERMINAL',rawStatus:status,cleanup,stopped:false};
  }
  if(status==='UNKNOWN'){
   return {state:'CORRUPTED',rawStatus:status,cleanup,stopped:false};
  }
  return {state:'UNAVAILABLE',rawStatus:status,cleanup,stopped:false};
 }
 function inspectJob(jobId){
  if(!ID.test(jobId??''))return Object.freeze({state:'UNAVAILABLE',rawStatus:null,cleanup:null,stopped:false,reason:'invalid_job_id'});
  try{
   const inventory=lanes();
   const matches=[];
   for(const lane of inventory){
    const dir=path.join(lane.root,jobId);
    if(!fs.existsSync(dir))continue;
    const row=common.readRecord(dir);
    if(!row)return Object.freeze({state:'CORRUPTED',rawStatus:null,cleanup:null,stopped:false,reason:'job_record_corrupted'});
    matches.push({lane,row});
   }
   if(matches.length===0)return Object.freeze({state:'UNAVAILABLE',rawStatus:null,cleanup:null,stopped:false,reason:'job_not_found'});
   if(matches.length>1)return Object.freeze({state:'CORRUPTED',rawStatus:null,cleanup:null,stopped:false,reason:'duplicate_job_identity'});
   const classified=classifyJobRecord(matches[0].row);
   return Object.freeze({...classified,laneId:matches[0].lane.id,exitCode:matches[0].row.exitCode??null});
  }catch{
   return Object.freeze({state:'UNAVAILABLE',rawStatus:null,cleanup:null,stopped:false,reason:'job_scheduler_state_unverified'});
  }
 }
 function findJobByRequestHash(requestHash){
  if(!ID.test(requestHash??''))return Object.freeze({found:false,state:'UNAVAILABLE',jobId:null,reason:'invalid_request_hash'});
  try{
   const matches=records(lanes()).filter(({row})=>row.requestHash===requestHash);
   if(matches.length===0)return Object.freeze({found:false,state:'NOT_FOUND',jobId:null,reason:null});
   if(matches.length>1)return Object.freeze({found:false,state:'CORRUPTED',jobId:null,reason:'duplicate_request_identity'});
   const classified=classifyJobRecord(matches[0].row);
   return Object.freeze({found:true,jobId:matches[0].row.jobId,laneId:matches[0].lane.id,...classified});
  }catch{
   return Object.freeze({found:false,state:'UNAVAILABLE',jobId:null,reason:'job_scheduler_state_unverified'});
  }
 }
 async function shutdown(){
  closed=true;for(const d of discoveries.values())d.shutdown();
  await Promise.all([...managers.values()].map(m=>m.shutdown()));
  return {status:'DETACHED_WORKERS_UNTOUCHED'};
 }
 return Object.freeze({handle,discover,startScopedCheck,reserveTerminal,recoverTerminal,terminalOccupied,inspectJob,findJobByRequestHash,shutdown});
}
// Apply only to the reviewed gateway construction point. No change to
// generic/global exclusivity or scoped authorization.
function patchGatewayCapacity(source){
 const anchor="maxActive:2}):require('./long-task-command.cjs').createLongTaskCommand";
 if(typeof source!=='string'||source.split(anchor).length!==2)throw Error('job_capacity_gateway_anchor_drift');
 return source.replace(anchor,()=>"...require('./parallel-job-scheduler.cjs').readLocalJobCapacity()}):require('./long-task-command.cjs').createLongTaskCommand");
}
module.exports={createParallelJobScheduler,normalizeResources,overlaps,readLocalJobCapacity,patchGatewayCapacity};
