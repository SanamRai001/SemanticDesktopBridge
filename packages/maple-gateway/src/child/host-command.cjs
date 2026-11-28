'use strict';
// General, short-lived Windows command execution. All remote commands require a
// *fresh Windows desktop Yes/No* decision; JSON fields are NOT authorization.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {MAX_MS}=require("./lib/windows-execution-core.cjs");
const {executeCli,createOutputStore,TTL_MS}=require("./short-output.cjs");
const {createCommandPolicy}=require("./lib/command-policy.cjs");
const {requestLocalApproval}=require("./extended-owner-approval.cjs");
const {validArgv,MAX_APPROVAL_PREVIEW}=require("../command-input.cjs");
const SCHEMA='maple.host-command/0.1';
const EXACT=['action','program','args','cwd','timeoutMs'];
const MSG_MAX=MAX_APPROVAL_PREVIEW-512;
function response(status,reason,extra={}){
  return {schema:SCHEMA,status,reason,hostEnforcement:'NOT_ATTESTED',
    approval:'LOCAL_WINDOWS_DIALOG',globalHostAccessEnabled:false,...extra};
}
function plain(o){
  return o!==null&&typeof o==='object'&&!Array.isArray(o)&&
    Object.getPrototypeOf(o)===Object.prototype;
}
function valid(a){
  return plain(a)&&Object.keys(a).length===EXACT.length&&
    EXACT.every(k=>Object.hasOwn(a,k))&&
    ['preview','run'].includes(a.action)&&
    typeof a.program==='string'&&a.program.length>=3&&a.program.length<=400&&
    path.isAbsolute(a.program)&&
    !/[\0-\x1f\x7f]/.test(a.program)&&
    !a.program.startsWith('\\\\')&&
    typeof a.cwd==='string'&&a.cwd.length>=3&&a.cwd.length<=400&&
    path.isAbsolute(a.cwd)&&!a.cwd.startsWith('\\\\')&&
    !/[\0-\x1f\x7f]/.test(a.cwd)&&
    validArgv(a.program,a.args)&&
    Number.isInteger(a.timeoutMs)&&a.timeoutMs>=50&&a.timeoutMs<=MAX_MS;
}
function realFile(file,directory=false){
  try{
    const st=fs.lstatSync(file);
    if(st.isSymbolicLink()||!(directory?st.isDirectory():st.isFile()))return false;
    const original=path.normalize(file).toLowerCase();
    const canonical=fs.realpathSync.native(file).toLowerCase();
    return original===canonical;
  }catch{return false;}
}
const {discoverExecutable,validName}=require('../executable-discovery.cjs');
function commandErrors(a,checkFiles=false){
  if(!plain(a))return [{field:'request',code:'object_required'}];
  const errors=[];
  const add=(field,code,guidance,more={})=>errors.push({field,code,guidance,...more});
  const missing=EXACT.filter(k=>!Object.hasOwn(a,k));
  if(missing.length||Object.keys(a).some(k=>!EXACT.includes(k)))add('request','invalid_fields','Provide only action, program, args, cwd and timeoutMs.',{missing});
  if(!['preview','run'].includes(a.action))add('action','invalid_action','Use preview or run.');
  for(const field of ['program','cwd']){
   const p=a[field],directory=field==='cwd';
   if(typeof p!=='string'||p.length<3||p.length>400||!path.isAbsolute(p)||p.startsWith('\\\\')||/[\0-\x1f\x7f]/.test(p)){
    const discovery=!directory&&validName(p)?discoverExecutable(p):null;
    const candidates=discovery?.candidates??[];
    add(field,'absolute_local_path_required',directory?'Use an existing absolute canonical local directory.':'Select an absolute executable path. Candidates are not authorization; for npm use node.exe with npm-cli.js, not implicit shell syntax.',...(discovery?[{candidates,executableDiscovery:discovery}]:[]));
   }else if(checkFiles&&!realFile(p,directory)){
    add(field,'canonical_target_unverified',directory?'Verify that the directory exists and is canonical.':'Verify the executable exists and use its canonical path; symlinks and unresolved targets remain rejected.');
   }
  }
  if(!Array.isArray(a.args)||a.args.some(x=>typeof x!=='string'))add('args','string_array_required','Provide separate argument strings.');
  else if(typeof a.program==='string'&&!validArgv(a.program,a.args))add('args','invalid_or_oversized_argv','Remove forbidden controls or shorten the quoted command line.');
  if(!Number.isInteger(a.timeoutMs)||a.timeoutMs<50||a.timeoutMs>MAX_MS)add('timeoutMs','timeout_out_of_range','Use a finite job for longer commands or a managed process for servers.',{minimum:50,maximum:MAX_MS});
  if(!errors.length)errors.push({field:'request',code:'validation_unverified'});
  return errors;
}
function sanitizedEnv(){
  const keys=['SystemRoot','WINDIR','TEMP','TMP','PATH','PATHEXT','LOCALAPPDATA','USERPROFILE'];
  const env={};
  for(const name of keys){
    const value=process.env[name];
    if(typeof value==='string'&&value.length<=4096&&!value.includes('\0'))
      env[name]=value;
  }
  return env;
}
function fingerprint(args){
  return createHash('sha256').update(JSON.stringify({
    program:args.program,cwd:args.cwd,args:args.args,timeoutMs:args.timeoutMs
  })).digest('hex');
}
function preview(args,id){
  const str=[
    'MAPLE wants to run a Windows command.',
    'This command can modify files, apps, data, settings, or shut down the PC.',
    'Approve ONLY if you recognize and intend the entire command.',
    'Program: '+args.program,
    'Arguments: '+JSON.stringify(args.args),
    'Working directory: '+args.cwd,
    'Deadline (milliseconds): '+args.timeoutMs,
    'The command exit status is returned. Command output may contain secrets. Up to 64 KiB per stream retained for 5 minutes; ChatGPT can read pages after approval.',
    'Command SHA-256: '+id,
    'Select No to refuse. Only exact source-pinned tests may reuse consent temporarily.'
  ].join('\n');
  return str.length<=MSG_MAX?str:null;
}
function createHostCommand({approve=requestLocalApproval,execute=executeCli,outputStore=createOutputStore(),policy=createCommandPolicy()}={}){
  let busy=false,epoch=0;
  async function handle(args){
    if(!valid(args))return response('BLOCKED','invalid_command_request',{validationErrors:commandErrors(args),dispatchAttempted:false});
    args={...args,args:[...args.args]};
    if(!realFile(args.program)||!realFile(args.cwd,true))
      return response('BLOCKED','executable_or_cwd_unverified',{validationErrors:commandErrors(args,true),dispatchAttempted:false});
    const commandId=fingerprint(args),description=preview(args,commandId);
    const decision=policy.decide(args);
    if(!description)return response('BLOCKED','command_preview_too_large');
    if(args.action==='preview')return response('PREPARED',null,{
      commandId,requiresLocalApproval:!['AUTO','REUSE'].includes(decision.mode),
      authorizationClass:decision.mode,willExecute:false,
      deadlineMs:args.timeoutMs
    });
    if(busy)return response('BLOCKED','host_command_busy',{commandId});
    busy=true;const generation=epoch;
    try{
      let approvalMode='FRESH_LOCAL';
      if(decision.mode==='AUTO'){
        approvalMode='AUTO_FIXED_DIAGNOSTIC';
      }else if(decision.mode==='REUSE'){
        if(!policy.consumeReuse(args,decision))
          return response('BLOCKED','trusted_command_stale',{commandId,executed:false});
        approvalMode='REUSED_EXACT_TEST';
      }else{
        const hint=decision.mode==='ASK_REUSABLE'?
          '\nAn approval for this exact, source-pinned test command may be reused for 20 minutes (up to 8 repeats). Changes revoke that trust.':' ';
        let gate;
        try{gate=await approve(description+hint,decision.mode==='ASK_REUSABLE'?'source_test':'exact_launch');}catch{
          gate={status:'BLOCKED',reason:'local_approval_failed'};
        }
        if(gate?.status==='DENIED')return response('DENIED','owner_declined',{commandId,executed:false});
        if(gate?.status!=='APPROVED')return response('BLOCKED',
          'local_approval_unavailable_or_expired',{commandId,executed:false});
      }
      if(decision.mode==='ASK_REUSABLE'&&
         policy.decide(args).signature!==decision.signature)
        return response('BLOCKED','approved_source_changed',{commandId,executed:false});
      if(generation!==epoch)return response('BLOCKED','command_approval_revoked',{commandId,executed:false});
      // Reconcile the executable/cwd immediately before dispatch; approval is
      // for this fingerprint, not a cached privilege or a different request.
      if(!realFile(args.program)||!realFile(args.cwd,true))
        return response('BLOCKED','target_changed_after_approval',{commandId,executed:false});
      const result=await execute({
        file:args.program,args:[...args.args],cwd:args.cwd,
        timeoutMs:args.timeoutMs,env:sanitizedEnv()
      });
      if(!['EXITED','EXITED_NONZERO'].includes(result?.status)){
        return response(result?.status==='TIMED_OUT'?'TIMED_OUT':'UNKNOWN',
          result?.reason||'command_execution_unverified',{
            commandId,executionStarted:true,effectCertainty:'POSSIBLE',
            retryDisposition:'RECONCILE_FIRST'
          });
      }
      const out=result.stdout||'',err=result.stderr||'';
      const digest=s=>createHash('sha256').update(s).digest('hex');
      const outRaw=Buffer.isBuffer(result.stdoutRaw)?result.stdoutRaw:null,errRaw=Buffer.isBuffer(result.stderrRaw)?result.stderrRaw:null;
      const stdoutBytes=Number.isSafeInteger(result.stdoutBytes)?result.stdoutBytes:Buffer.byteLength(out,'utf8');
      const stderrBytes=Number.isSafeInteger(result.stderrBytes)?result.stderrBytes:Buffer.byteLength(err,'utf8');
      const stdoutTruncated=result.stdoutTruncated===true,stderrTruncated=result.stderrTruncated===true;
      const runId=outputStore.save({stdout:out,stderr:err,stdoutRaw:outRaw,stderrRaw:errRaw,stdoutBytes,stderrBytes,stdoutTruncated,stderrTruncated});
      if(generation===epoch&&decision.mode==='ASK_REUSABLE')policy.approveCompleted(args,decision);
      return response(result.status==='EXITED'?'SUCCESS':'FAILED',null,{
        commandId,executionStarted:true,exitCode:result.exitCode,
        stdoutBytes,stderrBytes,stdoutSha256:digest(outRaw??out),stderrSha256:digest(errRaw??err),
        stdoutHashScope:outRaw?'CAPTURED_PREFIX':'DECODED_TEXT',stderrHashScope:errRaw?'CAPTURED_PREFIX':'DECODED_TEXT',
        stdoutTruncated,stderrTruncated,runId,outputAvailable:typeof runId==='string',
        outputRetentionMs:runId?TTL_MS:0,outputShared:false,postconditionVerified:false,
        approvalMode
      });
    }finally{busy=false;}
  }
  return Object.freeze({handle,readOutput:outputStore.handle,
    permissionStatus:policy.status,revokePermissions:()=>{epoch++;return policy.revokeAll()},
    clearOutput:()=>{outputStore.clear();policy.revokeAll();}});
}
module.exports={createHostCommand,valid,fingerprint,preview};
