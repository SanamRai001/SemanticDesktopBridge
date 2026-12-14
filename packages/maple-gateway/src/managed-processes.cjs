'use strict';
// Reuse detached durable workers; each named service has its own store/lock.
// No PID-based remote kill, arbitrary URL fetch, shell inference, or new grant.
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const http=require('node:http');
const {createHash}=require('node:crypto');
const NAME=/^[a-z0-9][a-z0-9_-]{0,79}$/;
const KEY=/^[a-f0-9]{32,64}$/;
const ID=/^[a-f0-9]{64}$/;
const TERMINAL=new Set(['SUCCEEDED','FAILED','CANCELLED','TIMED_OUT','UNKNOWN']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===keys.slice().sort().join(',');
const sha=x=>createHash('sha256').update(x).digest('hex');
const reply=(status,reason=null,more={})=>({schema:'maple.managed-process/1',status,reason,hostEnforcement:'NOT_ATTESTED',...more});
function commandProblems(core,maxJobMs){
 const {validArgv,MAX_COMMAND_UNITS}=require('./command-input.cjs');
 const errors=[];
 function inspectPath(field,directory){
  const p=core[field];let code=null;
  if(typeof p!=='string'||p.length<3||p.length>400||!path.isAbsolute(p)||p.startsWith('\\\\')||/[\0-\x1f\x7f]/.test(p))code='absolute_local_path_required';
  else try{
   const st=fs.lstatSync(p);
   if(st.isSymbolicLink()||fs.realpathSync.native(p).toLowerCase()!==path.normalize(p).toLowerCase())code='canonical_path_required';
   else if(directory?!st.isDirectory():!st.isFile())code=directory?'directory_required':'file_required';
  }catch{code='path_not_accessible'}
  if(code){const discovery=!directory&&require('./executable-discovery.cjs').validName(p)?require('./executable-discovery.cjs').discoverExecutable(p):null;
   errors.push({field,code,...(discovery?{candidates:discovery.candidates,executableDiscovery:discovery}:{}),guidance:directory?'Use an existing absolute canonical local directory.':'Use the absolute canonical path to an existing executable; for npm scripts use node.exe with the absolute npm-cli.js path, not shell syntax.'});}
 }
 inspectPath('program',false);inspectPath('cwd',true);
 if(!Array.isArray(core.args)||core.args.some(x=>typeof x!=='string'))errors.push({field:'args',code:'string_array_required',guidance:'Pass arguments as separate strings, not one shell command.'});
 else if(typeof core.program==='string'&&!validArgv(core.program,core.args))errors.push({field:'args',code:'invalid_or_oversized_argv',guidance:'Remove forbidden control characters or shorten the quoted command line.',maxCommandUnits:MAX_COMMAND_UNITS});
 if(!Number.isInteger(core.timeoutMs)||core.timeoutMs<1000||core.timeoutMs>maxJobMs)errors.push({field:'timeoutMs',code:'timeout_out_of_range',minimum:1000,maximum:maxJobMs});
 if(!errors.length)errors.push({field:'command',code:'validation_unverified',guidance:'Check the exact program, arguments, working directory and timeout. Do not bypass validation.'});
 return errors;
}
function readiness(raw){
 if(exact(raw,['kind'])&&raw.kind==='process')return {kind:'process'};
 if(!plain(raw)||!['tcp','http'].includes(raw.kind)||!['127.0.0.1','::1'].includes(raw.host)||
    !Number.isInteger(raw.port)||raw.port<1||raw.port>65535)throw Error('invalid_readiness');
 if(raw.kind==='tcp'){
  if(!exact(raw,['kind','host','port']))throw Error('invalid_readiness');
  return {kind:'tcp',host:raw.host,port:raw.port};
 }
 if(Object.keys(raw).some(k=>!['kind','host','port','path','statusCode','contains'].includes(k))||
    typeof raw.path!=='string'||raw.path.length>2048||!raw.path.startsWith('/')||raw.path.startsWith('//')||
    /[\x00-\x20\x7f\\]/.test(raw.path)||raw.path.includes('#')||
    (raw.statusCode!==undefined&&(!Number.isInteger(raw.statusCode)||raw.statusCode<100||raw.statusCode>599))||
    (raw.contains!==undefined&&(typeof raw.contains!=='string'||raw.contains.length<1||raw.contains.length>512)))
  throw Error('invalid_readiness');
 return {kind:'http',host:raw.host,port:raw.port,path:raw.path,
  ...(raw.statusCode===undefined?{}:{statusCode:raw.statusCode}),
  ...(raw.contains===undefined?{}:{contains:raw.contains})};
}
function tcpProbe({host,port},ms=1100){
 return new Promise(resolve=>{
  let done=false,socket,timer;
  const finish=x=>{if(done)return;done=true;clearTimeout(timer);socket?.destroy();resolve(x)};
  try{
   socket=net.connect({host,port});
   timer=setTimeout(()=>finish('UNKNOWN'),ms);
   socket.once('connect',()=>finish('OPEN'));
   socket.once('error',e=>finish(e.code==='ECONNREFUSED'?'CLOSED':'UNKNOWN'));
  }catch{finish('UNKNOWN')}
 });
}
function httpProbe(spec,ms=1500){
 return new Promise(resolve=>{
  let done=false,req,timer;
  const finish=x=>{if(done)return;done=true;clearTimeout(timer);req?.destroy();resolve(x)};
  try{
   req=http.request({hostname:spec.host,port:spec.port,path:spec.path,method:'GET',agent:false,
    headers:{'Accept-Encoding':'identity','Connection':'close'}},res=>{
    const code=res.statusCode;
    const match=spec.statusCode===undefined?code>=200&&code<300:code===spec.statusCode;
    if(!match)return finish({state:'NOT_READY',httpStatus:code});
    if(!spec.contains)return finish({state:'ENDPOINT_RESPONDING',httpStatus:code});
    const chunks=[];let bytes=0;
    res.on('data',b=>{bytes+=b.length;if(bytes>65536)return finish({state:'UNKNOWN',reason:'readiness_body_limit',httpStatus:code});chunks.push(b)});
    res.on('end',()=>finish({state:Buffer.concat(chunks).toString('utf8').includes(spec.contains)?'ENDPOINT_RESPONDING':'NOT_READY',httpStatus:code}));
    res.on('error',()=>finish({state:'UNKNOWN'}));
   });
   timer=setTimeout(()=>finish({state:'NOT_READY',reason:'readiness_timeout'}),ms);
   req.once('error',()=>finish({state:'NOT_READY'}));
   req.end();
  }catch{finish({state:'UNKNOWN'})}
 });
}
function createManagedProcesses({root,approve,approveRepeat,createManager,validStart,limits,common,maxServices=8,probeTCP=tcpProbe,probeHTTP=httpProbe}={}){
 if(!common||typeof approve!=='function'||typeof createManager!=='function'||typeof validStart!=='function'||
    !limits||!Number.isSafeInteger(maxServices)||maxServices<1||!path.isAbsolute(root))throw TypeError('trusted_service_dependencies_required');
 const {safeDirectory,readRecord,lockFile,writeAtomic}=common;
 safeDirectory(root,true);
 const pending=new Set(),pendingEndpoints=new Set();
 let closed=false;
 const slot=name=>path.join(root,'svc-'+name);
 function safeSlot(name,create=false){
  if(typeof name!=='string'||!NAME.test(name))throw Error('invalid_service_name');
  const dir=slot(name);
  if(create)safeDirectory(dir,true);
  else if(!fs.existsSync(dir))return null;
  return safeDirectory(dir);
 }
 function intentFile(dir,hash){return path.join(dir,'intent-'+hash+'.json')}
 function readIntent(dir,hash){
  if(!ID.test(hash??''))return null;
  try{
   const file=intentFile(dir,hash),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size>8192)return null;
   const v=JSON.parse(fs.readFileSync(file,'utf8'));
   if(!plain(v)||v.schema!=='maple.service-intent/1'||v.requestHash!==hash||
      !ID.test(v.specHash??'')||!ID.test(v.planHash??'')||!Number.isFinite(v.created))return null;
   return {...v,readiness:readiness(v.readiness)};
  }catch{return null}
 }
 function get(dir,id){
  if(!ID.test(id??''))return null;
  const record=readRecord(path.join(dir,id));
  if(!record)return null;
  const intent=readIntent(dir,record.requestHash);
  if(!intent||record.specHash!==intent.specHash)return null;
  return {record,intent};
 }
 function current(dir){
  const f=lockFile(dir);
  if(!fs.existsSync(f))return null;
  try{
   const st=fs.lstatSync(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size!==64)return {uncertain:true};
   const id=fs.readFileSync(f,'utf8');
   return get(dir,id)||{uncertain:true};
  }catch{return {uncertain:true}}
 }
 function slots(){
  safeDirectory(root);
  return fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.name.startsWith('svc-')&&NAME.test(e.name.slice(4))).map(e=>e.name.slice(4)).sort();
 }
 function workerAlive(record){
  if(record.status==='STARTING'||TERMINAL.has(record.status))return null;
  if(!Number.isSafeInteger(record.workerPid)||record.workerPid<1)return null;
  try{process.kill(record.workerPid,0);return true}catch(e){return e.code==='ESRCH'?false:null}
 }
 function manager(dir,gate){return createManager({root:dir,approve:gate,limits})}
 function view(name,record){
  return {name,status:record.status,created:record.created,elapsedMs:Math.max(0,(record.endedAt||Date.now())-record.created),
   timeoutMs:record.timeoutMs,exitCode:record.exitCode??null,stdoutBytes:record.stdoutBytes,stderrBytes:record.stderrBytes,
   cleanup:record.cleanup,workerPidExists:workerAlive(record)};
 }
 async function observe(name,record,intent){
  const state=view(name,record);
  if(TERMINAL.has(record.status))return {...state,readiness:{state:'NOT_RUNNING'}};
  if(state.workerPidExists===false)return {...state,status:'UNKNOWN',readiness:{state:'UNKNOWN',reason:'worker_not_observed'}};
  if(record.status!=='RUNNING')return {...state,readiness:{state:'NOT_READY'}};
  const spec=intent.readiness;
  let result;
  if(spec.kind==='process')result={state:state.workerPidExists===true?'PROCESS_RECORDED_RUNNING':'UNKNOWN'};
  else if(spec.kind==='tcp'){
   const observed=await probeTCP(spec);
   result={state:observed==='OPEN'?'ENDPOINT_RESPONDING':observed==='CLOSED'?'NOT_READY':'UNKNOWN'};
  }
  else result=await probeHTTP(spec);
  const latest=get(slot(name),record.jobId);
  if(!latest)return {...state,status:'UNKNOWN',readiness:{state:'UNKNOWN',reason:'service_record_unverified'}};
  if(latest.record.status!=='RUNNING'||workerAlive(latest.record)===false)
   return {...view(name,latest.record),readiness:{state:'UNKNOWN',reason:'service_changed_during_probe'}};
  // Network success is an independent endpoint observation, not PID ownership
  // attestation. Never claim the observed listener belongs to this process tree.
  return {...state,readiness:{...result,kind:spec.kind,...(spec.kind==='process'?{}:{host:spec.host,port:spec.port}),
   ...(spec.kind==='http'?{path:spec.path}:{}),endpointOwnership:'NOT_ATTESTED'}};
 }
 function findRequest(dir,hash){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(!ID.test(e.name)||!e.isDirectory()||e.isSymbolicLink())continue;
   const match=get(dir,e.name);
   if(match?.record.requestHash===hash)return match;
  }
  return null;
 }
 async function start(x,reviewed=null){
  if(closed)return reply('BLOCKED','service_host_shutdown');
  const approvalMode=x.approvalMode??'once';
  if(!['once','repeat_exact'].includes(approvalMode)||(approvalMode==='repeat_exact'&&typeof approveRepeat!=='function'))return reply('BLOCKED','invalid_service_approval_mode');
  const fields=['action','name','program','args','cwd','timeoutMs','requestKey','readiness',...(Object.hasOwn(x,'approvalMode')?['approvalMode']:[])];
  if(!exact(x,fields)||
    typeof x.name!=='string'||!NAME.test(x.name)||typeof x.requestKey!=='string'||!KEY.test(x.requestKey))
   return reply('BLOCKED','invalid_service_request');
  let check,core,dir;
  try{
   check=readiness(x.readiness);
   core={action:'start',program:x.program,args:Array.isArray(x.args)?[...x.args]:x.args,cwd:x.cwd,timeoutMs:x.timeoutMs};
   if(!validStart(core,limits.maxJobMs))return reply('BLOCKED','invalid_service_command',{validationErrors:commandProblems(core,limits.maxJobMs),dispatchAttempted:false});
   dir=safeSlot(x.name,true);
  }catch(e){return reply('BLOCKED',/^[a-z_]+$/.test(e.message)?e.message:'service_preflight_failed')}
  const requestHash=sha(x.requestKey),specHash=sha(JSON.stringify(core)),planHash=sha(JSON.stringify({name:x.name,core,readiness:check}));
  if(pending.has(x.name))return reply('BLOCKED','service_start_pending');
  const endpoint=check.kind==='process'?null:check.host+':'+check.port;
  if(endpoint&&pendingEndpoints.has(endpoint))return reply('BLOCKED','readiness_endpoint_start_pending');
  pending.add(x.name);if(endpoint)pendingEndpoints.add(endpoint);
  try{
   const old=readIntent(dir,requestHash),prior=findRequest(dir,requestHash);
   if(old&&old.planHash!==planHash)return reply('BLOCKED','request_key_conflict');
   if(prior){
    return reply('OK',null,{jobId:prior.record.jobId,replayed:true,...await observe(x.name,prior.record,prior.intent)});
   }
   if(current(dir))return reply('BLOCKED','service_already_active_or_uncertain');
   if(old)return reply('UNKNOWN','approved_launch_outcome_unverified');
   let active=0;
   for(const name of slots()){
    if(name===x.name)continue;
    let d;try{d=safeSlot(name)}catch{return reply('BLOCKED','unsafe_service_store')}
    if(d&&current(d))active++;
   }
   if(active+pending.size>maxServices)return reply('BLOCKED','configured_service_capacity');
   if(check.kind!=='process'){
    const pre=await probeTCP(check);
    if(pre!=='CLOSED')return reply('BLOCKED',pre==='OPEN'?'readiness_port_already_in_use':'readiness_port_unverified');
   }
   const mgr=manager(dir,async prompt=>{
    const fullPrompt='Maple persistent managed process: '+x.name+
      '\nReadiness: '+JSON.stringify(check)+'\nIndependent service slot; may run alongside other jobs.\n'+prompt;
    const gate=reviewed?await reviewed.authorize({name:x.name,core,readiness:check}):approvalMode==='repeat_exact'?await approveRepeat(fullPrompt,core,{kind:'service',name:x.name,readiness:check}):await approve(fullPrompt,'exact_launch');
    if(gate?.status!=='APPROVED')return gate;
    if(closed||current(dir)||!validStart(core,limits.maxJobMs))return {status:'BLOCKED'};
    if(check.kind!=='process'&&await probeTCP(check)!=='CLOSED')return {status:'BLOCKED'};
    if(reviewed){
     if(await reviewed.recheck({name:x.name,core,readiness:check})!==true||closed||current(dir)||!validStart(core,limits.maxJobMs))return {status:'BLOCKED'};
    }
    // Write the approved intent before launch, so an ambiguous response can be
    // recovered by the same request key without launching a second process.
    try{
     const file=intentFile(dir,requestHash);
     if(fs.existsSync(file))return {status:'BLOCKED'};
     fs.writeFileSync(file,JSON.stringify({schema:'maple.service-intent/1',requestHash,specHash,planHash,readiness:check,created:Date.now()}),
       {flag:'wx',mode:0o600});
    }catch{return {status:'BLOCKED'}}
    return gate;
   });
   const r=await mgr.handle({...core,requestKey:x.requestKey});
   if(!r.jobId)return reply(r.status,r.reason);
   const pair=get(dir,r.jobId);
   if(!pair)return reply('UNKNOWN','service_launch_receipt_unverified',{jobId:r.jobId});
   // Do not wait on readiness in the start request; status probes independently.
   return reply('OK',null,{...view(x.name,pair.record),jobId:r.jobId,readiness:{state:'NOT_CHECKED'}});
  }finally{pending.delete(x.name);if(endpoint)pendingEndpoints.delete(endpoint)}
 }
 async function handle(x){
  if(!plain(x))return reply('BLOCKED','invalid_service_request');
  if(x.action==='start')return start(x);
  if(x.action==='list'&&exact(x,['action'])){
   // No capability IDs, paths, argv, logs or readiness markers in discovery.
   const services=[];
   try{
    for(const name of slots()){
     const d=safeSlot(name),active=current(d);
     if(active?.record)services.push(view(name,active.record));
     else if(active?.uncertain)services.push({name,status:'UNKNOWN',reason:'active_lock_unverified'});
     else services.push({name,status:'NO_ACTIVE_LOCK'});
    }
   }catch{return reply('UNKNOWN','service_store_unverified')}
   return reply('OK',null,{services,maxServices,activeCount:services.filter(s=>s.status!=='NO_ACTIVE_LOCK').length});
  }
  let dir;
  try{dir=safeSlot(x.name)}catch{return reply('BLOCKED','invalid_service_name')}
  if(!dir)return reply('BLOCKED','unknown_service');
  if(x.action==='recover'&&exact(x,['action','name'])){
   const before=current(dir);
   if(!before?.record)return reply('BLOCKED','no_verified_active_service');
   const gate=await approve('Maple: recover the control handle for active service '+x.name+'? This permits reading its logs and requesting its owned stop. No command will start.','owned_recover');
   if(gate?.status!=='APPROVED')return reply(gate?.status==='DENIED'?'DENIED':'BLOCKED','local_recovery_approval_required');
   const after=current(dir);
   if(after?.record?.jobId!==before.record.jobId)return reply('UNKNOWN','service_changed_during_recovery');
   return reply('OK',null,{jobId:after.record.jobId,...view(x.name,after.record)});
  }
  const pair=get(dir,x.jobId);
  if(!pair)return reply('BLOCKED','unknown_service_job');
  if(x.action==='status'&&exact(x,['action','name','jobId']))return reply('OK',null,{jobId:x.jobId,...await observe(x.name,pair.record,pair.intent)});
  const mgr=manager(dir,async()=>({status:'DENIED'}));
  if(x.action==='stop'&&exact(x,['action','name','jobId']))return mgr.handle({action:'cancel',jobId:x.jobId});
  if(x.action==='output'&&exact(x,['action','name','jobId','stream','offset','length']))
   return mgr.handle({action:'output',jobId:x.jobId,stream:x.stream,offset:x.offset,length:x.length});
  return reply('BLOCKED','invalid_service_request');
 }
 function startReviewed(x,callbacks){
  if(!callbacks||typeof callbacks.authorize!=='function'||typeof callbacks.recheck!=='function'||x?.action!=='start'||Object.hasOwn(x,'approvalMode'))return reply('BLOCKED','trusted_reviewed_service_required');
  return start(x,callbacks);
 }
 return Object.freeze({handle,startReviewed,shutdown:()=>{closed=true;return {status:'DETACHED_WORKERS_UNTOUCHED'}}});
}
module.exports={createManagedProcesses,readiness,tcpProbe,httpProbe};
