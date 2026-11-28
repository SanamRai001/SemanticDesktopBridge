#!/usr/bin/env node
'use strict';
// Standalone, detached process owner. Gateway exits MUST NOT terminate a job.
// No request from MCP ever supplies a PID or path to kill.
const {spawn}=require('node:child_process');
const {classifyLaunchError,observeMissingPid}=require('./durable-launch-outcome.cjs');
const {validStart}=require('./long-task-command.cjs');
const {mergeEnvironment}=require('./job-context.cjs');
const {createHash}=require('node:crypto');
const {recordLogLimit}=require('./durable-job-limits.cjs');
const {stopOwnedWindowsTree}=require('./owned-windows-tree-stop.cjs');
const {fs,path,JOB_ID,MAX_OUTPUT,SCHEMA,readRecord,writeAtomic,releaseLock,cleanEnv}=require('./durable-job-common.cjs');
async function main(){
 const dir=process.argv[2],root=path.dirname(dir||'');
 if(!JOB_ID.test(path.basename(dir||''))||!fs.existsSync(dir))return;
 let state=readRecord(dir);
 if(!state||state.status!=='STARTING'||state.jobId!==path.basename(dir))return;
 const launchFile=path.join(dir,'launch.json');
 let spec;
 try{
  const st=fs.lstatSync(launchFile);
  if(!st.isFile()||st.isSymbolicLink()||st.size>262144)throw Error('invalid_launch_file');
  const raw=fs.readFileSync(launchFile);
  if(raw.length!==st.size)throw Error('launch_file_changed');
  spec=JSON.parse(raw.toString('utf8'));
  const {jobId,...core}=spec;
  if(jobId!==state.jobId||!validStart(core,state.timeoutMs,true)||core.timeoutMs!==state.timeoutMs||
     createHash('sha256').update(JSON.stringify(core)).digest('hex')!==state.specHash)
    throw Error('launch_spec_mismatch');
  fs.unlinkSync(launchFile);
 }catch{
  // No subprocess has been started. Keep ambiguous state locked for reconciliation.
  state.status='UNKNOWN';state.reason='launch_spec_unverified';state.endedAt=Date.now();
  try{writeAtomic(path.join(dir,'state.json'),state)}catch{}
  return;
 }
 const file=path.join(dir,'state.json');
 let child=null,done=false,childClosed=false,stopPromise=null,stopStatus=null,stopKind=null;
 const suppliedStdin=Object.hasOwn(spec.context??{},'stdinText');let stdinOutcome=suppliedStdin?'PENDING':'NOT_SUPPLIED';
 let timer=null,poll=null,stopWatchdog=null,pipeWatchdog=null;
 const STOP_GRACE_MS=6000,PIPE_DRAIN_MS=5000;
 // A dedicated worker can tolerate a short bounded retry of the same
 // atomic state write. Never retry execution or the stop operation.
 const waitCell=new Int32Array(new SharedArrayBuffer(4));
 const update=()=>{
  let failure;
  for(const pause of [0,15,35,75,150,300]){
   if(pause)Atomics.wait(waitCell,0,0,pause);
   try{writeAtomic(file,state);return}catch(e){failure=e}
  }
  throw failure;
 };
 const terminal=(status,reason=null)=>{
  if(done)return;done=true;clearTimeout(timer);clearInterval(poll);clearTimeout(stopWatchdog);clearTimeout(pipeWatchdog);
  state.status=status;state.reason=reason;state.endedAt=Date.now();
  // A reader or Windows file scanner can briefly block atomic replacement.
  // Persist the final receipt before releasing any lock; retry only the
  // same record, never the process or command.
  void (async()=>{
   let persisted=false;
   for(const pause of [0,25,50,100,200,400,800]){
    if(pause)await new Promise(r=>setTimeout(r,pause));
    try{update();persisted=true;break}catch{}
   }
   if(persisted&&status!=='UNKNOWN')releaseLock(root,state.jobId);
   // UNKNOWN or failed persistence retains the lock for owner recovery.
   process.exit(!persisted||status==='UNKNOWN'?2:0);
  })();
 };
 async function stop(kind){
  if(done||stopPromise)return;
  stopKind=kind;clearTimeout(pipeWatchdog);
  // The adapter OR inherited stdio can fail to settle. Bound both, without
  // claiming process-tree cleanup or freeing an ambiguous execution slot.
  stopWatchdog=setTimeout(()=>{state.cleanup='UNVERIFIED';terminal('UNKNOWN','process_tree_stop_deadline_unverified')},STOP_GRACE_MS);
  state.status='STOPPING';state.cleanup='NOT_ATTESTED';
  try{update()}catch{state.cleanup='UNVERIFIED';terminal('UNKNOWN','stop_state_write_failed');return}
  stopPromise=(async()=>{
   if(process.platform==='win32')return stopOwnedWindowsTree(child);
   try{return {status:child.kill('SIGTERM')?'STOP_REQUESTED':'UNKNOWN'}}
   catch{return {status:'UNKNOWN'}}
  })();
  let result;try{result=await stopPromise}catch{result={status:'UNKNOWN'}}
  if(done)return;
  stopStatus=(result?.status==='STOP_VERIFIED'||result?.status==='STOP_REQUESTED')?result.status:'UNKNOWN';
  state.cleanup=stopStatus==='STOP_VERIFIED'?'TREE_STOP_VERIFIED':stopStatus==='STOP_REQUESTED'?'TREE_STOP_REQUESTED':'UNVERIFIED';
  try{update()}catch{state.cleanup='UNVERIFIED';terminal('UNKNOWN','stop_state_write_failed');return}
  if(stopStatus==='UNKNOWN'){
   // Do not falsely assert cleanup or permit another job to start.
   if(childClosed)terminal('UNKNOWN','process_tree_stop_unverified');
  }else if(childClosed)terminal(kind==='timeout'?'TIMED_OUT':'CANCELLED',kind==='timeout'?'deadline_exceeded':null);
 }
 function append(stream,buf){
  if(done)return;
  const b=Buffer.isBuffer(buf)?buf:Buffer.from(buf);
  state[stream+'Bytes']+=b.length;
  const room=recordLogLimit(state)-state[stream+'Stored'];
  if(room>0){
   const n=Math.min(room,b.length);
   fs.appendFileSync(path.join(dir,stream+'.bin'),b.subarray(0,n));
   state[stream+'Stored']+=n;
  }
  update();
 }
 try{
  child=spawn(spec.program,spec.args,{cwd:spec.cwd,env:mergeEnvironment(cleanEnv(),spec.context),shell:false,windowsHide:true,detached:false,stdio:[suppliedStdin?'pipe':'ignore','pipe','pipe']});
 }catch(error){
  const outcome=classifyLaunchError(error);
  terminal(outcome?.status||'UNKNOWN',outcome?.reason||'launch_failed');return;
 }
 if(!Number.isSafeInteger(child.pid)||child.pid<=0){
  const outcome=await observeMissingPid(child);
  child.on('error',()=>{}); // late error cannot change a terminal record
  terminal(outcome.status,outcome.reason);return;
 }
 state.status='RUNNING';state.workerPid=process.pid;state.childPid=child.pid;update();
 if(suppliedStdin){
  child.stdin.on('error',()=>{stdinOutcome='FAILED'});
  try{child.stdin.end(spec.context.stdinText,'utf8',error=>{if(stdinOutcome!=='FAILED')stdinOutcome=error?'FAILED':'WRITTEN'});}catch{stdinOutcome='FAILED'}
 }
 for(const stream of ['stdout','stderr'])child[stream]?.on('data',b=>{try{append(stream,b)}catch{state.cleanup='UNVERIFIED';void stop('io_error')}});
 child.on('error',()=>{childClosed=true;terminal('UNKNOWN','child_error')});
 child.on('exit',(code)=>{
  if(done)return;
  state.exitCode=Number.isInteger(code)?code:null;
  // A parent can exit while a descendant still holds its stdout/stderr.
  // 'close' is not guaranteed to arrive within a useful time.
  if(!stopPromise)pipeWatchdog=setTimeout(()=>{
   state.cleanup='UNVERIFIED';terminal('UNKNOWN','output_pipe_close_deadline_unverified');
  },PIPE_DRAIN_MS);
 });
 child.on('close',(code)=>{
  if(done)return;
  childClosed=true;state.exitCode=Number.isInteger(code)?code:null;
  if(stopPromise){
   if(stopStatus==='STOP_VERIFIED'||stopStatus==='STOP_REQUESTED')return terminal(stopKind==='timeout'?'TIMED_OUT':'CANCELLED',stopKind==='timeout'?'deadline_exceeded':null);
   if(stopStatus==='UNKNOWN')return terminal('UNKNOWN','process_tree_stop_unverified');
   return;
  }
  if(code===0&&suppliedStdin&&stdinOutcome!=='WRITTEN')return terminal('FAILED','stdin_delivery_unverified');
  if(code===0)return terminal('SUCCEEDED');
  return terminal(Number.isInteger(code)?'FAILED':'UNKNOWN',Number.isInteger(code)?'nonzero_exit':'exit_unverified');
 });
 timer=setTimeout(()=>void stop('timeout'),spec.timeoutMs);
 poll=setInterval(()=>{
  if(done||stopPromise)return;
  try{if(fs.existsSync(path.join(dir,'cancel.request')))void stop('cancel')}
  catch{terminal('UNKNOWN','cancel_poll_failed')}
 },150);
}
if(require.main===module)main().catch(()=>{process.exitCode=2});
