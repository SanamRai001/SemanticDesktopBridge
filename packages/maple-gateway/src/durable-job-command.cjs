'use strict';
// Durable MCP adapter: process ownership and deadline live in detached worker.
// The owner's random 256-bit job ID is required for all reads/cancel requests.
const {spawn}=require('node:child_process');
const {classifyLaunchError,observeMissingPid}=require('./durable-launch-outcome.cjs');
const {readLocalLimits,recordLogLimit,MAX_LOG_BYTES}=require('./durable-job-limits.cjs');
const {validStart}=require('./long-task-command.cjs');
const {hasContext,contextPreview}=require('./job-context.cjs');
const {fs,path,randomBytes,sha,plain,receipt,sleep,safeDirectory,writeAtomic,readRecord,lockFile,cleanEnv,SCHEMA,MAX_OUTPUT,JOB_ID,TERMINAL}=require('./durable-job-common.cjs');
const KEY=/^[a-f0-9]{32,64}$/;
const exact=(o,keys)=>plain(o)&&Object.keys(o).sort().join(',')===[...keys].sort().join(',');

// Keep byte pagination unchanged. A character spanning pages is emitted on
// the page that completes it, using at most three bytes of preceding context.
// The raw page is always independently recoverable, even for non-UTF-8 data.
function pendingUtf8(bytes){
 const n=bytes.length;
 for(let i=n-1;i>=Math.max(0,n-3);i--){
  const a=bytes[i];
  if(a>=0x80&&a<=0xbf)continue;
  const width=a>=0xc2&&a<=0xdf?2:a>=0xe0&&a<=0xef?3:a>=0xf0&&a<=0xf4?4:0;
  const count=n-i;
  if(!width||count>=width)return 0;
  for(let j=i+1;j<n;j++){
   const b=bytes[j];
   if(b<0x80||b>0xbf||
      (j===i+1&&((a===0xe0&&b<0xa0)||(a===0xed&&b>0x9f)||(a===0xf0&&b<0x90)||(a===0xf4&&b>0x8f))))return 0;
  }
  return count;
 }
 return 0;
}
function decodeOutputPage(data,context,complete){
 const prefixBytes=pendingUtf8(context);
 const combined=prefixBytes?Buffer.concat([context.subarray(context.length-prefixBytes),data]):data;
 const pendingBytes=complete?0:pendingUtf8(combined);
 const decoded=combined.subarray(0,combined.length-pendingBytes);
 let textValidUtf8=true;
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 let text;
 try{text=decoder.decode(decoded)}catch{textValidUtf8=false;text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(decoded)}
 return {text,bytesBase64:data.toString('base64'),byteLength:data.length,textEncoding:'utf-8',
  textValidUtf8,utf8PrefixBytes:prefixBytes,utf8PendingBytes:pendingBytes};
}
function createDurableJobCommand({approve,approveRepeat,root=path.join(process.env.LOCALAPPDATA||process.env.TMPDIR||'', 'Maple','owned-jobs-v1'),now=Date.now,limits=readLocalLimits(),spawnWorker=spawn}={}){
 if(typeof approve!=='function'||typeof spawnWorker!=='function'||!path.isAbsolute(root))throw TypeError('trusted_job_dependencies_required');
 safeDirectory(root,true);
 let closed=false,pending=false;
 const jobDir=id=>path.join(root,id);
 const get=id=>JOB_ID.test(id||'')?readRecord(jobDir(id)):null;
 // Recover only a positively rejected detached-worker launch. Do not
 // release a lock belonging to a possibly running process.
 function settleRejectedWorker(id,outcome){
  try{
   const f=lockFile(root),st=fs.lstatSync(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size!==64||fs.readFileSync(f,'utf8')!==id)return false;
   const r=get(id);
   if(!r||r.status!=='STARTING'||r.endedAt!==0||Object.hasOwn(r,'workerPid')||Object.hasOwn(r,'childPid')||r.stdoutBytes!==0||r.stderrBytes!==0)return false;
   const known=outcome?.status==='FAILED';
   if(known){
    // Validate the unused private launch record before consuming it.
    const launch=path.join(jobDir(id),'launch.json'),ls=fs.lstatSync(launch);
    if(!ls.isFile()||ls.isSymbolicLink()||ls.size>262144)return false;
    const raw=JSON.parse(fs.readFileSync(launch,'utf8')), {jobId,...core}=raw;
    if(jobId!==id||sha(JSON.stringify(core))!==r.specHash)return false;
    fs.unlinkSync(launch);
   }
   r.status=known?'FAILED':'UNKNOWN';
   r.reason=known?'worker_'+outcome.reason:'worker_launch_unverified';
   r.endedAt=now();
   writeAtomic(path.join(jobDir(id),'state.json'),r);
   if(known){
    // No worker exists for this rejection. The scheduler reservation
    // serializes admission, and persistence precedes release.
    const current=fs.lstatSync(f);
    if(!current.isFile()||current.isSymbolicLink()||current.size!==64||fs.readFileSync(f,'utf8')!==id)return false;
    fs.unlinkSync(f);
   }
   return true;
  }catch{return false}
 }
 function view(x){return receipt(x.status,x.reason||null,{jobId:x.jobId,timeoutMs:x.timeoutMs,
  elapsedMs:Math.max(0,(x.endedAt||now())-x.created),exitCode:x.exitCode??null,
  stdoutBytes:x.stdoutBytes,stderrBytes:x.stderrBytes,
  stdoutTruncated:x.stdoutBytes>x.stdoutStored,stderrTruncated:x.stderrBytes>x.stderrStored,
  cleanup:x.cleanup});}
 function replay(requestKey,specHash){
  if(!requestKey)return null;
  for(const name of fs.readdirSync(root)){
   if(!JOB_ID.test(name))continue;
   const x=get(name);
   if(x?.requestHash===sha(requestKey))return x.specHash===specHash?view(x):receipt('BLOCKED','request_key_conflict');
  }
  return null;
 }
 async function start(x,authorizeScopedCheck=null,approvalMode="once"){
  if(closed)return receipt('BLOCKED','job_host_shutdown');
  if(pending)return receipt('BLOCKED','job_busy');
  const {requestKey,...rest}=x;
  const contextual=hasContext(rest);
  if(contextual&&(authorizeScopedCheck||approvalMode!=='once'||!KEY.test(requestKey??'')))return receipt('BLOCKED','job_context_requires_exact_exclusive_start');
  if(!validStart(rest,limits.maxJobMs,contextual)||(requestKey!==undefined&&!KEY.test(requestKey)))return receipt('BLOCKED','invalid_start_request');
  const core={...rest,args:[...rest.args],...(contextual?{context:structuredClone(rest.context)}:{})};
  const specHash=sha(JSON.stringify(core));
  const previous=replay(requestKey,specHash);
  if(previous)return previous;
  if(fs.existsSync(lockFile(root)))return receipt('BLOCKED','job_busy');
  pending=true;
  try{
   let used=false, accepting=true, outcome=null;
   const launchOnce=()=>{
    if(!accepting||used)return receipt('BLOCKED','launch_continuation_unavailable');
    used=true;
    outcome=(()=>{
       if(closed||!validStart(core,limits.maxJobMs,contextual)||sha(JSON.stringify(core))!==specHash)return receipt('BLOCKED','target_changed_after_approval');
       if(replay(requestKey,specHash))return replay(requestKey,specHash);
       const id=randomBytes(32).toString('hex');
       try{fs.writeFileSync(lockFile(root),id,{flag:'wx',mode:0o600})}
       catch(e){return receipt('BLOCKED',e.code==='EEXIST'?'job_busy':'job_storage_unavailable')}
       const dir=jobDir(id);
       try{
        fs.mkdirSync(dir,{mode:0o700});safeDirectory(dir);
        const record={schema:SCHEMA,jobId:id,created:now(),timeoutMs:core.timeoutMs,
         status:'STARTING',reason:null,exitCode:null,endedAt:0,stdoutBytes:0,stderrBytes:0,
         stdoutStored:0,stderrStored:0,cleanup:'NOT_ATTESTED',logLimit:limits.logBytes,
         specHash,requestHash:requestKey?sha(requestKey):null};
        writeAtomic(path.join(dir,'state.json'),record);
        const worker=path.join(__dirname,'durable-job-worker.cjs');
        writeAtomic(path.join(dir,'launch.json'),{...core,jobId:id});
        let child;
        try{
         child=spawnWorker(process.execPath,[worker,dir],{cwd:__dirname,env:cleanEnv(),detached:true,windowsHide:true,shell:false,stdio:'ignore'});
        }catch(error){
         settleRejectedWorker(id,classifyLaunchError(error));
         return {launchId:id};
        }
        if(!Number.isSafeInteger(child.pid)||child.pid<=0){
         // Attach error observation before returning. Native errors may
         // arrive asynchronously; do not crash the gateway or retry.
         void observeMissingPid(child).then(outcome=>{
          child.on('error',()=>{});
          settleRejectedWorker(id,outcome);
         },()=>{child.on('error',()=>{});settleRejectedWorker(id,null)});
         return {launchId:id};
        }
        child.on('error',()=>{});child.unref();
       }catch{
        const x=get(id);if(x){x.status='UNKNOWN';x.reason='worker_launch_failed';x.endedAt=now();writeAtomic(path.join(dir,'state.json'),x)}
        // Keep the lock if the child launch outcome is unverified.
        return receipt('UNKNOWN','worker_launch_unverified',{jobId:id});
       }
     return {launchId:id};
    })();
    return outcome;
   };
   if(authorizeScopedCheck){
    let authorization;
    try{authorization=await authorizeScopedCheck(launchOnce)}catch{}
    finally{accepting=false}
    if(!used){
     return authorization?.status==='BLOCKED'||authorization?.status==='DENIED'?
       authorization:receipt('BLOCKED','scoped_check_authorization_unavailable');
    }
   }else{
    const prompt='Maple durable Windows job (may modify files).\nProgram: '+core.program+'\nArguments: '+JSON.stringify(core.args)+'\nWorking directory: '+core.cwd+'\nMaximum duration: '+core.timeoutMs+'ms'+contextPreview(core)+'\nRequest SHA-256: '+specHash;
    let gate;try{gate=await (approvalMode==='repeat_exact'?approveRepeat(prompt,core):approve(prompt,'exact_launch'))}catch{gate=null}
    if(gate?.status==='DENIED')return receipt('DENIED','owner_declined');
    if(gate?.status!=='APPROVED')return receipt('BLOCKED','fresh_local_approval_required');
    try{launchOnce()}finally{accepting=false}
   }
   if(!outcome)return receipt('UNKNOWN','job_launch_outcome_unverified');
   if(!outcome.launchId)return outcome;
   const id=outcome.launchId;
   for(let n=0;n<12;n++){
    const record=get(id);
    if(record?.status!=='STARTING')return record?view(record):receipt('UNKNOWN','job_state_unreadable',{jobId:id});
    await sleep(50);
   }
   return view(get(id)||{jobId:id,status:'STARTING',created:now(),timeoutMs:core.timeoutMs,
    stdoutBytes:0,stderrBytes:0,stdoutStored:0,stderrStored:0});
  }finally{pending=false}
 }
 async function handle(x){
  if(!plain(x))return receipt('BLOCKED','invalid_job_request');
  if(x.action==='start'){
   const {approvalMode='once',...request}=x;
   if(!['once','repeat_exact'].includes(approvalMode)||(approvalMode==='repeat_exact'&&typeof approveRepeat!=='function'))return receipt('BLOCKED','invalid_job_approval_mode');
   return start(request,null,approvalMode);
  }
  if(x.action==='status'&&exact(x,['action','jobId'])){
   const r=get(x.jobId);return r?view(r):receipt('BLOCKED','unknown_job');
  }
  if(x.action==='cancel'&&exact(x,['action','jobId'])){
   const r=get(x.jobId);if(!r)return receipt('BLOCKED','unknown_job');
   if(TERMINAL.has(r.status))return view(r);
   try{fs.writeFileSync(path.join(jobDir(x.jobId),'cancel.request'),'',{flag:'wx',mode:0o600})}
   catch(e){if(e.code!=='EEXIST')return receipt('UNKNOWN','cancel_request_failed')}
   return receipt('STOPPING',null,{...view(r),status:'STOPPING'});
  }
  if(x.action==='output'&&exact(x,['action','jobId','stream','offset','length'])&&
     ['stdout','stderr'].includes(x.stream)&&Number.isInteger(x.offset)&&x.offset>=0&&x.offset<=MAX_LOG_BYTES&&
     Number.isInteger(x.length)&&x.length>=1&&x.length<=4096){
   const r=get(x.jobId);if(!r)return receipt('BLOCKED','unknown_job');
   let data=Buffer.alloc(0),context=Buffer.alloc(0),storedBytes=0,fd;
   try{
    const file=path.join(jobDir(x.jobId),x.stream+'.bin');
    if(fs.existsSync(file)){
     const before=fs.lstatSync(file);
     if(!before.isFile()||before.isSymbolicLink())return receipt('UNKNOWN','invalid_output_file');
     fd=fs.openSync(file,'r');const st=fs.fstatSync(fd);
     if(!st.isFile()||st.size>recordLogLimit(r)||st.dev!==before.dev||st.ino!==before.ino)return receipt('UNKNOWN','invalid_output_file');
     storedBytes=st.size;
     if(x.offset>storedBytes)return receipt('BLOCKED','offset_out_of_bounds');
     const back=Math.min(x.offset,3);
     const page=Buffer.alloc(back+Math.min(x.length,storedBytes-x.offset));
     const n=fs.readSync(fd,page,0,page.length,x.offset-back);
     if(n!==page.length)return receipt('UNKNOWN','output_snapshot_changed');
     context=page.subarray(0,back);data=page.subarray(back,n);
    }
   }catch{return receipt('UNKNOWN','output_unavailable')}
   finally{if(fd!==undefined)fs.closeSync(fd)}
   if(x.offset>storedBytes)return receipt('BLOCKED','offset_out_of_bounds');
   const complete=TERMINAL.has(r.status)&&x.offset+data.length===storedBytes;
   return receipt('OK',null,{jobId:x.jobId,stream:x.stream,offset:x.offset,
    ...decodeOutputPage(data,context,complete),storedBytes,nextOffset:x.offset+data.length,
    complete,
    totalBytes:Math.max(r[x.stream+'Bytes'],storedBytes),truncated:r[x.stream+'Bytes']>storedBytes});
  }
  return receipt('BLOCKED','invalid_job_request');
 }
 // Disconnecting a gateway does NOT cancel a separate job worker.
 async function shutdown(){closed=true;return {status:'DETACHED_WORKERS_UNTOUCHED'}}
 // Trusted local adapter only; handle() cannot select this authorization path.
 function startScopedCheck(x,authorize){
  if(typeof authorize!=='function')return receipt('BLOCKED','scoped_check_authorization_unavailable');
  return start(x,authorize);
 }
 return Object.freeze({handle,shutdown,startScopedCheck});
}
module.exports={createDurableJobCommand};
