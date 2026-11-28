'use strict';
// Opt-in, one-at-a-time Windows job: reviewed command, one local approval,
// non-blocking lifecycle. NOT a host isolation/identity attestation boundary.
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {validArgv}=require('./command-input.cjs');
const {hasContext,validContext}=require('./job-context.cjs');
const {randomBytes,createHash}=require('node:crypto');
const {stopOwnedWindowsTree}=require('./owned-windows-tree-stop.cjs');
const MAX_JOB_MS=1800000,MAX_OUTPUT=65536,RETAIN_MS=3600000;
const ID=/^[0-9a-f]{64}$/;
const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.getPrototypeOf(o)===Object.prototype;
const exact=(o,keys)=>plain(o)&&Object.keys(o).sort().join(',')===keys.sort().join(',');
const receipt=(status,reason=null,more={})=>Object.freeze({schema:'maple.host-job/0.1',status,reason,hostEnforcement:'NOT_ATTESTED',...more});
function realPath(p,dir=false){
 try{
  if(typeof p!=='string'||p.length<3||p.length>400||!path.isAbsolute(p)||p.startsWith('\\\\')||/[\0-\x1f\x7f]/.test(p))return false;
  const st=fs.lstatSync(p),real=fs.realpathSync.native(p);
  return !st.isSymbolicLink()&&(dir?st.isDirectory():st.isFile())&&real.toLowerCase()===path.normalize(p).toLowerCase();
 }catch{return false;}
}
function validStart(x,maxJobMs=MAX_JOB_MS,allowContext=false){
 const contextual=hasContext(x);
 if(contextual&&(!allowContext||!validContext(x.context)))return false;
 return exact(x,['action','program','args','cwd','timeoutMs',...(contextual?['context']:[])])&&x.action==='start'&&
  realPath(x.program)&&realPath(x.cwd,true)&&validArgv(x.program,x.args)&&
  Number.isInteger(x.timeoutMs)&&x.timeoutMs>=1000&&x.timeoutMs<=maxJobMs&&(!contextual||Buffer.byteLength(JSON.stringify(x),'utf8')<=262000);
}
function cleanEnv(){
 const out={};
 for(const k of ['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','LOCALAPPDATA','APPDATA','USERPROFILE','COMSPEC','PSModulePath']){
  const v=process.env[k];if(typeof v==='string'&&v.length<4096&&!v.includes('\0'))out[k]=v;
 }
 return out;
}
function createLongTaskCommand({approve,launch=spawn,stop=stopOwnedWindowsTree,now=Date.now,random=randomBytes}={}){
 if(typeof approve!=='function'||typeof launch!=='function'||typeof stop!=='function'||typeof now!=='function')throw TypeError('trusted_job_dependencies_required');
 const jobs=new Map();let pending=false,closed=false,active=null;
 const terminal=new Set(['SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','UNKNOWN']);
 const get=id=>ID.test(id??'')?jobs.get(id):null;
 function purge(){for(const [id,j] of jobs){if(terminal.has(j.status)&&now()-j.endedAt>RETAIN_MS&&active!==j)jobs.delete(id);}while(jobs.size>5){const id=[...jobs].find(([,j])=>terminal.has(j.status)&&active!==j)?.[0];if(!id)break;jobs.delete(id);}}
 const view=j=>receipt(j.status,j.reason,{jobId:j.id,timeoutMs:j.timeoutMs,elapsedMs:Math.max(0,now()-j.created),exitCode:j.exitCode,
  stdoutBytes:j.stdoutBytes,stderrBytes:j.stderrBytes,stdoutTruncated:j.stdoutBytes>j.out.stdout.length,stderrTruncated:j.stderrBytes>j.out.stderr.length,
  cleanup:j.cleanup});
 function finish(j,status,reason=null){
  if(terminal.has(j.status))return;
  j.status=status;j.reason=reason;j.endedAt=now();clearTimeout(j.timer);
  if(active===j && !(status==='UNKNOWN'&&!j.exited))active=null;
 }
 function reconcileStop(j){
  if(!j.exited||j.stopResult===null)return;
  if(j.stopResult!=='STOP_REQUESTED')return finish(j,'UNKNOWN','process_tree_stop_unverified');
  finish(j,j.stopKind==='timeout'?'TIMED_OUT':'CANCELLED',j.stopKind==='timeout'?'deadline_exceeded':null);
 }
 function requestStop(j,kind){
  if(terminal.has(j.status)||j.stopResult!==undefined)return;
  j.stopKind=kind;j.stopResult=null;j.status='STOPPING';j.cleanup='NOT_ATTESTED';
  Promise.resolve().then(()=>stop(j.child)).then(r=>{
   j.stopResult=r?.status??'UNKNOWN';j.cleanup=r?.status==='STOP_REQUESTED'?'TREE_STOP_REQUESTED':'UNVERIFIED';
   if(j.stopResult!=='STOP_REQUESTED')finish(j,'UNKNOWN','process_tree_stop_unverified');
   else reconcileStop(j);
  },()=>{j.stopResult='UNKNOWN';j.cleanup='UNVERIFIED';finish(j,'UNKNOWN','process_tree_stop_failed');});
 }
 async function start(x){
  if(!validStart(x))return receipt('BLOCKED','invalid_start_request');
  if(closed||pending||active)return receipt('BLOCKED',closed?'job_host_shutdown':'job_busy');
  purge();pending=true;
  const pin=createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const prompt='Maple managed Windows job (can modify files).\nProgram: '+x.program+'\nArguments: '+JSON.stringify(x.args)+'\nWorking directory: '+x.cwd+'\nMaximum duration: '+x.timeoutMs+' ms\nRequest SHA-256: '+pin+'\nOne exact job, no shell, no reusable permission.';
  try{
   let gate;try{gate=await approve(prompt)}catch{gate=null;}
   if(gate?.status==='DENIED')return receipt('DENIED','owner_declined');
   if(gate?.status!=='APPROVED')return receipt('BLOCKED','fresh_local_approval_required');
   if(closed||!validStart(x)||createHash('sha256').update(JSON.stringify(x)).digest('hex')!==pin)return receipt('BLOCKED','target_changed_after_approval');
   const id=random(32).toString('hex');
   if(!ID.test(id)||jobs.has(id))return receipt('UNKNOWN','invalid_job_identity');
   let child;
   try{child=launch(x.program,[...x.args],{cwd:x.cwd,env:cleanEnv(),shell:false,windowsHide:true,detached:false,stdio:['ignore','pipe','pipe']});}
   catch{return receipt('UNKNOWN','launch_failed');}
   if(!child||typeof child.on!=='function')return receipt('UNKNOWN','process_unverified');
   if(!Number.isSafeInteger(child.pid)||child.pid<=0){child.on('error',()=>{});return receipt('UNKNOWN','process_unverified');}
   const j={id,child,created:now(),timeoutMs:x.timeoutMs,status:'RUNNING',reason:null,exited:false,exitCode:null,endedAt:0,
    stdoutBytes:0,stderrBytes:0,out:{stdout:Buffer.alloc(0),stderr:Buffer.alloc(0)},stopResult:undefined,stopKind:null,cleanup:'NOT_ATTESTED',timer:null};
   jobs.set(id,j);active=j;
   for(const stream of ['stdout','stderr'])child[stream]?.on('data',chunk=>{
    const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    j[stream+'Bytes']+=b.length;
    if(j.out[stream].length<MAX_OUTPUT)j.out[stream]=Buffer.concat([j.out[stream],b.subarray(0,MAX_OUTPUT-j.out[stream].length)]);
   });
   child.on('error',()=>{j.exited=true;finish(j,'UNKNOWN','child_process_error');});
   child.on('exit',(code)=>{
    j.exited=true;j.exitCode=Number.isInteger(code)?code:null;
    if(j.stopResult!==undefined){reconcileStop(j);return;}
    if(code===0)finish(j,'SUCCEEDED');
    else if(Number.isInteger(code))finish(j,'FAILED','nonzero_exit');
    else finish(j,'UNKNOWN','process_exit_unverified');
   });
   j.timer=setTimeout(()=>requestStop(j,'timeout'),x.timeoutMs);j.timer.unref?.();
   return view(j);
  }finally{pending=false;}
 }
 function handle(x){
  if(!plain(x))return Promise.resolve(receipt('BLOCKED','invalid_job_request'));
  if(x.action==='start')return start(x);
  if(x.action==='status'&&exact(x,['action','jobId'])){
   const j=get(x.jobId);return Promise.resolve(j?view(j):receipt('BLOCKED','unknown_job'));
  }
  if(x.action==='cancel'&&exact(x,['action','jobId'])){
   const j=get(x.jobId);if(!j)return Promise.resolve(receipt('BLOCKED','unknown_job'));
   requestStop(j,'cancel');return Promise.resolve(view(j));
  }
  if(x.action==='output'&&exact(x,['action','jobId','stream','offset','length'])&&
    ['stdout','stderr'].includes(x.stream)&&Number.isInteger(x.offset)&&x.offset>=0&&x.offset<=MAX_OUTPUT&&
    Number.isInteger(x.length)&&x.length>=1&&x.length<=4096){
   const j=get(x.jobId);if(!j)return Promise.resolve(receipt('BLOCKED','unknown_job'));
   return Promise.resolve(receipt('OK',null,{jobId:j.id,stream:x.stream,offset:x.offset,
    text:j.out[x.stream].subarray(x.offset,x.offset+x.length).toString('utf8'),storedBytes:j.out[x.stream].length,
    totalBytes:j[x.stream+'Bytes'],truncated:j[x.stream+'Bytes']>j.out[x.stream].length}));
  }
  return Promise.resolve(receipt('BLOCKED','invalid_job_request'));
 }
 function shutdown(){
  closed=true;
  if(!active)return Promise.resolve({status:'IDLE'});
  const j=active;
  requestStop(j,'cancel');
  return new Promise(resolve=>{
    const deadline=Date.now()+6000;
    function check(){
      if(j.status==='CANCELLED'&&j.exited)return resolve({status:'STOPPED'});
      if(terminal.has(j.status))return resolve({status:'UNKNOWN',reason:j.reason||'cleanup_unverified'});
      if(Date.now()>=deadline)return resolve({status:'UNKNOWN',reason:'shutdown_deadline'});
      setTimeout(check,25);
    }
    check();
  });
}
 return Object.freeze({handle,shutdown,MAX_JOB_MS});
}
module.exports={createLongTaskCommand,validStart,MAX_JOB_MS};
