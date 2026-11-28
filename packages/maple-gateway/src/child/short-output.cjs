'use strict';
// W1-A common CLI execution: streaming, bounded in-memory output, no shell.
// This is NOT a sandbox or a process-tree supervisor.
const {spawn}=require('node:child_process');
const {randomBytes,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const MAX_STREAM_BYTES=65536,MAX_RUNS=2,TTL_MS=300000,MAX_PAGE_CHARS=4096;
const ID=/^[0-9a-f]{64}$/;
const sha=b=>createHash('sha256').update(b).digest('hex');
function executeCli({file,args,cwd,timeoutMs,env}){
 return new Promise(resolve=>{
  let finished=false,child,timer,killFallback,timedOut=false;
  const data={stdout:[],stderr:[],stdoutBytes:0,stderrBytes:0,
    stdoutStored:0,stderrStored:0};
  const done=value=>{
   if(finished)return;
   finished=true;clearTimeout(timer);clearTimeout(killFallback);
   resolve(value);
  };
  function capture(stream,chunk){
   if(finished)return;
   const part=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
   data[stream+'Bytes']+=part.length;
   const left=MAX_STREAM_BYTES-data[stream+'Stored'];
   if(left>0){
    const kept=part.subarray(0,left);
    data[stream].push(Buffer.from(kept));
    data[stream+'Stored']+=kept.length;
   }
  }
  try{
   child=spawn(file,args,{
    cwd,env,shell:false,windowsHide:true,windowsVerbatimArguments:false,
    detached:false,stdio:['ignore','pipe','pipe']
   });
   child.stdout.on('data',x=>capture('stdout',x));
   child.stderr.on('data',x=>capture('stderr',x));
   child.on('error',err=>done({status:err.code==='ENOENT'?'UNAVAILABLE':'UNKNOWN',
     reason:'process_launch_failed'}));
   child.on('close',(code,signal)=>{
    if(timedOut)return done({status:'TIMED_OUT',reason:'deadline_exceeded',
      cleanup:'PROCESS_TREE_NOT_ATTESTED'});
    if(!Number.isInteger(code))return done({status:'UNKNOWN',
      reason:'process_signaled_or_unverified',signal:String(signal||'unknown')});
    const stdoutRaw=Buffer.concat(data.stdout),stderrRaw=Buffer.concat(data.stderr);
    const output={
     stdout:stdoutRaw.toString('utf8'),stderr:stderrRaw.toString('utf8'),stdoutRaw,stderrRaw,
     stdoutBytes:data.stdoutBytes,stderrBytes:data.stderrBytes,
     stdoutTruncated:data.stdoutBytes>data.stdoutStored,
     stderrTruncated:data.stderrBytes>data.stderrStored
    };
    done({status:code===0?'EXITED':'EXITED_NONZERO',exitCode:code,...output});
   });
   timer=setTimeout(()=>{
    timedOut=true;
    try{child.kill('SIGKILL');}catch{}
    killFallback=setTimeout(()=>done({status:'TIMED_OUT',
      reason:'deadline_exceeded',cleanup:'PROCESS_TREE_NOT_ATTESTED'}),150);
   },timeoutMs);
  }catch{done({status:'UNKNOWN',reason:'process_launch_failed'});}
 });
}
function createOutputStore({now=()=>performance.now(),random=randomBytes}={}){
 const entries=new Map();
 function purge(){
  for(const [id,record]of entries)
   if(now()>=record.expiresAt)entries.delete(id);
 }
 function save(payload){
  purge();
  if(!payload||typeof payload.stdout!=='string'||
     typeof payload.stderr!=='string')return null;
  const raw={};for(const stream of ['stdout','stderr']){const b=payload[stream+'Raw'];if(Buffer.isBuffer(b)&&b.length<=MAX_STREAM_BYTES)raw[stream]=Buffer.from(b);}
  if(Buffer.byteLength(payload.stdout,'utf8')>MAX_STREAM_BYTES*3||Buffer.byteLength(payload.stderr,'utf8')>MAX_STREAM_BYTES*3)return null;
  // The only output path is a bounded store. Never persist on disk.
  const id=random(32).toString('hex');
  if(!ID.test(id)||entries.has(id))return null;
  while(entries.size>=MAX_RUNS)entries.delete(entries.keys().next().value);
  entries.set(id,{
   stdout:payload.stdout,stderr:payload.stderr,raw,
   stdoutTruncated:payload.stdoutTruncated===true,
   stderrTruncated:payload.stderrTruncated===true,
   stdoutBytes:payload.stdoutBytes,stderrBytes:payload.stderrBytes,
   expiresAt:now()+TTL_MS
  });
  return id;
 }
 function handle(args){
  if(!args||Array.isArray(args)||typeof args!=='object'||
     Object.getPrototypeOf(args)!==Object.prototype)
   return {status:'BLOCKED',reason:'invalid_output_request'};
  const action=args.action;
  if(action==='discard'){
   if(Object.keys(args).sort().join(',')!=='action,runId'||
      typeof args.runId!=='string'||!ID.test(args.runId))
    return {status:'BLOCKED',reason:'invalid_output_request'};
   purge();
   if(!entries.delete(args.runId))
    return {status:'BLOCKED',reason:'unknown_or_expired_run'};
   return {status:'DISCARDED',retained:false};
  }
  if(!['read','read_bytes'].includes(action)||Object.keys(args).sort().join(',')!=='action,length,offset,runId,stream'||
     typeof args.runId!=='string'||!ID.test(args.runId)||
     !['stdout','stderr'].includes(args.stream)||
     !Number.isInteger(args.offset)||args.offset<0||args.offset>MAX_STREAM_BYTES||
     !Number.isInteger(args.length)||args.length<1||args.length>MAX_PAGE_CHARS)
   return {status:'BLOCKED',reason:'invalid_output_request'};
  purge();
  const entry=entries.get(args.runId);
  if(!entry)return {status:'BLOCKED',reason:'unknown_or_expired_run'};
  if(action==='read_bytes'){
   const b=entry.raw[args.stream];
   if(!b)return {status:'BLOCKED',reason:'raw_output_unavailable'};
   if(args.offset>b.length)return {status:'BLOCKED',reason:'offset_out_of_bounds'};
   const end=Math.min(b.length,args.offset+args.length),data=b.subarray(args.offset,end);
   return {status:'PAGE',stream:args.stream,cursorUnit:'byte',bytesBase64:data.toString('base64'),byteLength:data.length,
    offset:args.offset,nextOffset:end,complete:end===b.length,storedBytes:b.length,observedBytes:entry[args.stream+'Bytes'],
    truncated:entry[args.stream+'Truncated'],expiresInMs:Math.max(0,Math.floor(entry.expiresAt-now())),sourceIsUntrusted:true,requesterIdentity:'NOT_ATTESTED'};
  }
  const s=entry[args.stream];
  if(args.offset>0&&args.offset<s.length&&s.charCodeAt(args.offset)>=0xdc00&&s.charCodeAt(args.offset)<=0xdfff&&s.charCodeAt(args.offset-1)>=0xd800&&s.charCodeAt(args.offset-1)<=0xdbff)return {status:'BLOCKED',reason:'offset_splits_surrogate_pair'};
  if(args.offset>s.length)return {status:'BLOCKED',reason:'offset_out_of_bounds'};
  const requestedEnd=Math.min(s.length,args.offset+args.length);
  let end=requestedEnd;
  // Do not split UTF-16 surrogate pairs during paging.
  if(end<s.length&&end>args.offset&&
     s.charCodeAt(end-1)>=0xd800&&s.charCodeAt(end-1)<=0xdbff)
   end=end===args.offset+1?end+1:end-1;
  const text=s.slice(args.offset,end);
  return {status:'PAGE',stream:args.stream,text,offset:args.offset,cursorUnit:'utf16_code_unit',rawAvailable:Buffer.isBuffer(entry.raw[args.stream]),
   nextOffset:end,complete:end===s.length,
   storedChars:s.length,observedBytes:entry[args.stream+'Bytes'],
   truncated:entry[args.stream+'Truncated'],expiresInMs:Math.max(0,
     Math.floor(entry.expiresAt-now())),sourceIsUntrusted:true,
   requesterIdentity:'NOT_ATTESTED'};
 }
 function clear(){entries.clear();}
 return Object.freeze({save,handle,clear});
}
module.exports={executeCli,createOutputStore,MAX_STREAM_BYTES,TTL_MS,MAX_PAGE_CHARS};
