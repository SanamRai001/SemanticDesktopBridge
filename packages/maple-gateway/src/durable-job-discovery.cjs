'use strict';
// Metadata-only inspection of the existing finite-job store. Job IDs remain
// control capabilities: discovery never exposes them or raw command/log data.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const ID=/^[a-f0-9]{64}$/;
const TERMINAL=new Set(['SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','UNKNOWN']);
const DEFAULT_SCAN_CONCURRENCY=16;
const MAX_TERMINAL_CACHE=2000;
const ref=id=>createHash('sha256').update('maple.job.discovery.v1\0'+id).digest('hex');
const reply=(status,reason=null,extra={})=>({schema:'maple.job-discovery/1',status,reason,hostEnforcement:'NOT_ATTESTED',...extra});
function createJobDiscovery({root,common,approve,now=Date.now,scanConcurrency=DEFAULT_SCAN_CONCURRENCY,pidExists=pid=>{
 if(!Number.isSafeInteger(pid)||pid<=0)return null;
 try{process.kill(pid,0);return true}catch(e){return e.code==='ESRCH'?false:null}
}}={}){
 if(!path.isAbsolute(root)||typeof common?.readRecord!=='function'||typeof common.safeDirectory!=='function'||typeof approve!=='function')
  throw TypeError('trusted_job_discovery_dependencies_required');
 const concurrency=Math.max(1,Math.min(64,Number.isInteger(scanConcurrency)?scanConcurrency:DEFAULT_SCAN_CONCURRENCY));
 let closed=false,pending=false;
 // Bounded cache for immutable terminal records, revalidated via async lstat (mtimeMs + size) on each scan.
 const terminalCache=new Map();
 function get(id){return ID.test(id??'')?common.readRecord(path.join(root,id)):null}
 async function getFreshAsync(id){
  if(!ID.test(id??''))return null;
  const dir=path.join(root,id);
  if(typeof common.readRecordAsync==='function')return common.readRecordAsync(dir);
  return common.readRecord(dir);
 }
 async function getForScanAsync(id){
  if(!ID.test(id??''))return null;
  const dir=path.join(root,id);
  const cached=terminalCache.get(id);
  if(cached){
   try{
    const st=await fs.promises.lstat(path.join(dir,'state.json'));
    if(st.isFile()&&!st.isSymbolicLink()&&st.size<=8192&&st.mtimeMs===cached.mtimeMs&&st.size===cached.size){
     return cached.record;
    }
   }catch{}
   terminalCache.delete(id);
  }
  if(typeof common.readRecordWithStatAsync==='function'){
   const res=await common.readRecordWithStatAsync(dir);
   if(!res)return null;
   if(TERMINAL.has(res.record.status)){
    if(terminalCache.size>=MAX_TERMINAL_CACHE){
     const oldest=terminalCache.keys().next().value;
     if(oldest!==undefined)terminalCache.delete(oldest);
    }
    terminalCache.set(id,{mtimeMs:res.mtimeMs,size:res.size,record:res.record});
   }
   return res.record;
  }
  return getFreshAsync(id);
 }
 function lock(){
  const f=common.lockFile(root);
  try{
   const st=fs.lstatSync(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size!==64)return {state:'UNVERIFIED'};
   const id=fs.readFileSync(f,'utf8');
   const record=get(id);
   if(!record)return {state:'UNVERIFIED'};
   return {state:'OCCUPIED',id,record};
  }catch(e){
   // ENOENT from a missing record is not evidence that the lock vanished.
   // Recheck the exact lock path; malformed/uncertain leases stay occupied.
   if(e.code==='ENOENT'){try{fs.lstatSync(f)}catch(second){if(second.code==='ENOENT')return {state:'IDLE'}}}
   return {state:'UNVERIFIED'};
  }
 }
 async function lockAsync(){
  const f=common.lockFile(root);
  try{
   const st=await fs.promises.lstat(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size!==64)return {state:'UNVERIFIED'};
   const id=await fs.promises.readFile(f,'utf8');
   const record=await getFreshAsync(id);
   if(!record)return {state:'UNVERIFIED'};
   return {state:'OCCUPIED',id,record};
  }catch(e){
   if(e.code==='ENOENT'){try{await fs.promises.lstat(f)}catch(second){if(second.code==='ENOENT')return {state:'IDLE'}}}
   return {state:'UNVERIFIED'};
  }
 }
 function metadata(record){
  const observed=TERMINAL.has(record.status)?null:pidExists(record.workerPid);
  return {jobRef:ref(record.jobId),status:record.status,created:record.created,endedAt:record.endedAt||null,
   elapsedMs:Math.max(0,(record.endedAt||now())-record.created),timeoutMs:record.timeoutMs,exitCode:record.exitCode??null,
   stdoutBytes:record.stdoutBytes,stderrBytes:record.stderrBytes,workerPidExists:observed,
   observation:observed===false?'WORKER_NOT_OBSERVED':TERMINAL.has(record.status)?'TERMINAL_RECORD':'PID_EXISTENCE_ONLY',
   cleanup:['NOT_ATTESTED','TREE_STOP_REQUESTED','UNVERIFIED'].includes(record.cleanup)?record.cleanup:'UNKNOWN'};
 }
 function lockView(current){
  if(current.state!=='OCCUPIED')return {state:current.state};
  const job=metadata(current.record);
  return {state:'OCCUPIED',job,assessment:job.status==='UNKNOWN'?'UNVERIFIED_CLEANUP':
    TERMINAL.has(job.status)?'TERMINAL_RECORD_LOCK_REMAINS':
    job.workerPidExists===false?'WORKER_NOT_OBSERVED':'ACTIVE_OR_STARTING'};
 }
 async function scanAsync(){
  if(typeof common.safeDirectoryAsync==='function')await common.safeDirectoryAsync(root);
  else common.safeDirectory(root);
  const entries=await fs.promises.readdir(root,{withFileTypes:true});
  const candidateIds=[];
  const presentSet=new Set();
  for(const e of entries){
   if(!ID.test(e.name)||!e.isDirectory()||e.isSymbolicLink())continue;
   candidateIds.push(e.name);
   presentSet.add(e.name);
  }
  for(const cachedId of terminalCache.keys()){
   if(!presentSet.has(cachedId))terminalCache.delete(cachedId);
  }
  const jobs=[];
  let cursor=0;
  async function worker(){
   while(cursor<candidateIds.length){
    const idx=cursor++;
    const job=await getForScanAsync(candidateIds[idx]);
    if(job)jobs.push(job);
   }
  }
  const workerCount=Math.min(concurrency,candidateIds.length);
  if(workerCount>0){
   const workers=[];
   for(let i=0;i<workerCount;i++)workers.push(worker());
   await Promise.all(workers);
  }
  return jobs.sort((a,b)=>b.created-a.created||a.jobId.localeCompare(b.jobId));
 }
 async function handle(x){
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.getPrototypeOf(x)!==Object.prototype)return reply('BLOCKED','invalid_discovery_request');
  if(closed)return reply('BLOCKED','discovery_closed');
  try{
   if(typeof common.safeDirectoryAsync==='function')await common.safeDirectoryAsync(root);
   else common.safeDirectory(root);
   if(x.action==='list'&&Object.keys(x).every(k=>['action','offset','limit'].includes(k))){
    const offset=x.offset??0,limit=x.limit??20;
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50)return reply('BLOCKED','invalid_discovery_page');
    const [jobs,current]=await Promise.all([scanAsync(),lockAsync()]);
    return reply('OK',null,{lock:lockView(current),jobs:jobs.slice(offset,offset+limit).map(metadata),
     total:jobs.length,nextOffset:Math.min(offset+limit,jobs.length),complete:offset+limit>=jobs.length,
     lockModified:false});
   }
   if(x.action==='recover'&&Object.keys(x).sort().join(',')==='action,jobRef'&&ID.test(x.jobRef??'')){
    if(pending)return reply('BLOCKED','job_recovery_pending');
    const before=(await scanAsync()).find(j=>ref(j.jobId)===x.jobRef);
    if(!before)return reply('BLOCKED','unknown_job_reference');
    pending=true;
    try{
     const gate=await approve('Maple: recover the control handle for the selected durable job?\nReference: '+x.jobRef+
      '\nRecorded start: '+new Date(before.created).toISOString()+'\nRecorded state: '+before.status+
      '\nThis permits reading its output and requesting cancellation of that exact owned job. No process will start or be stopped by recovery.','owned_recover');
     if(gate?.status!=='APPROVED')return reply(gate?.status==='DENIED'?'DENIED':'BLOCKED','local_job_recovery_approval_required');
     if(closed)return reply('BLOCKED','discovery_closed');
     const after=await getFreshAsync(before.jobId);
     if(!after||after.created!==before.created||after.specHash!==before.specHash)return reply('BLOCKED','job_changed_during_recovery');
     return reply('OK',null,{jobId:after.jobId,job:metadata(after),lockModified:false});
    }finally{pending=false}
   }
   return reply('BLOCKED','invalid_discovery_request');
  }catch{return reply('UNKNOWN','job_store_unverified')}
 }
 return Object.freeze({handle,observeLock:()=>closed?{state:'UNVERIFIED'}:lockView(lock()),shutdown:()=>{closed=true;terminalCache.clear();}});
}
module.exports={createJobDiscovery};
