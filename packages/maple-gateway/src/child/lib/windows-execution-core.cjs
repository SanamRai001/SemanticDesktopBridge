'use strict';
// Maple Windows Execution Core — fixed executable/arguments chosen by local code.
// NEVER feed model-supplied command text to this module or enable shell:true.
const {execFile}=require('node:child_process');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'../../..');
const MAX_BYTES=4096;
const MAX_MS=8000;

function executeFixed({file,args=[],cwd=ROOT,timeoutMs=6000,env=null}={},{
  runner=execFile
}={}){
  if(typeof file!=='string'||!file||!Array.isArray(args)||
    args.length>12||args.some(a=>typeof a!=='string'||a.length>160)||
    typeof cwd!=='string'||!path.isAbsolute(cwd)||
    !Number.isInteger(timeoutMs)||timeoutMs<50||timeoutMs>MAX_MS||
    (env!==null&&(typeof env!=='object'||Array.isArray(env)||
      Object.getPrototypeOf(env)!==Object.prototype||
      Object.entries(env).some(([k,v])=>!/^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(k)||
        typeof v!=='string'||v.length>4096||v.includes('\0')))))
    return Promise.resolve({status:'BLOCKED',reason:'invalid_local_recipe'});
  return new Promise(resolve=>{
    let finished=false;
    const finish=v=>{if(finished)return;finished=true;resolve(v);};
    try{
      runner(file,args,{cwd,timeout:timeoutMs,maxBuffer:MAX_BYTES,
        encoding:'utf8',windowsHide:true,shell:false,
        // Do not pipe stdin from ChatGPT or the operator's console.
        windowsVerbatimArguments:false,
        ...(env!==null?{env}:{})},(err,stdout,stderr)=>{
        if(err?.code==='ENOENT')return finish({status:'UNAVAILABLE',reason:'executable_not_found'});
        if(err&&(err.killed||err.code==='ETIMEDOUT'))return finish({
          status:'TIMED_OUT',reason:'command_deadline_exceeded',
          cleanup:'PROCESS_TREE_NOT_ATTESTED',retryDisposition:'RECONCILE_FIRST'});
        if(typeof stdout!=='string'||typeof stderr!=='string'||
           Buffer.byteLength(stdout,'utf8')>MAX_BYTES||
           Buffer.byteLength(stderr,'utf8')>MAX_BYTES)
          return finish({status:'UNKNOWN',reason:'invalid_command_output'});
        if(err&&Number.isInteger(err.code)&&err.code>=1&&err.code<=255)
          return finish({status:'EXITED_NONZERO',exitCode:err.code,stdout,stderr});
        if(err)return finish({status:'UNKNOWN',reason:'command_failed'});
        return finish({status:'EXITED',exitCode:0,stdout,stderr});
      });
    }catch{finish({status:'UNKNOWN',reason:'process_launch_failed'});}
  });
}
module.exports={executeFixed,ROOT,MAX_BYTES,MAX_MS};
