'use strict';
// Only errors from the actual native spawn syscall establish a known
// rejection. Never downgrade an arbitrary exception, a post-spawn error,
// missing PID alone, a timeout, or an uncertain close into a safe retry.
const REJECTIONS=new Set(['ENOENT','ENOTDIR','EACCES','EPERM','EINVAL','E2BIG','ENAMETOOLONG','ENOEXEC','ENOMEM','EAGAIN','EMFILE','ENFILE']);
function classifyLaunchError(error,{pid=null,spawnObserved=false}={}){
 const code=error?.code;
 if(spawnObserved||pid!==null&&pid!==undefined||typeof code!=='string'||
    !REJECTIONS.has(code)||!Number.isInteger(error?.errno)||error.errno>=0||
    typeof error?.syscall!=='string'||!(error.syscall==='spawn'||error.syscall.startsWith('spawn ')))return null;
 return Object.freeze({status:'FAILED',reason:'launch_rejected_'+code.toLowerCase()});
}
// A child with no PID may emit an asynchronous native launch error (e.g.
// ENOENT). Wait briefly for positive evidence. If not observed, quarantine.
function observeMissingPid(child,{deadlineMs=1000}={}){
 return new Promise(resolve=>{
  let done=false;
  const finish=result=>{if(done)return;done=true;clearTimeout(timer);child.removeListener('error',onError);child.removeListener('spawn',onSpawn);resolve(result)};
  const onError=error=>finish(classifyLaunchError(error,{pid:child.pid??null})||{status:'UNKNOWN',reason:'launch_error_unverified'});
  const onSpawn=()=>finish({status:'UNKNOWN',reason:'invalid_child_identity'});
  const timer=setTimeout(()=>finish({status:'UNKNOWN',reason:'launch_identity_deadline_unverified'}),deadlineMs);
  child.once('error',onError);child.once('spawn',onSpawn);
 });
}
function patchWorker(source){
 const replace=(a,b)=>{if(source.split(a).length!==2)throw Error('worker_anchor_not_unique');source=source.replace(a,()=>b)};
 replace("const {spawn}=require('node:child_process');","const {spawn}=require('node:child_process');\nconst {classifyLaunchError,observeMissingPid}=require('./durable-launch-outcome.cjs');");
 replace(" }catch{terminal('UNKNOWN','launch_failed');return}\n if(!Number.isSafeInteger(child.pid)||child.pid<=0){child.on('error',()=>{});terminal('UNKNOWN','invalid_child_identity');return}", " }catch(error){\n  const outcome=classifyLaunchError(error);\n  terminal(outcome?.status||'UNKNOWN',outcome?.reason||'launch_failed');return;\n }\n if(!Number.isSafeInteger(child.pid)||child.pid<=0){\n  const outcome=await observeMissingPid(child);\n  child.on('error',()=>{}); // late error cannot change a terminal record\n  terminal(outcome.status,outcome.reason);return;\n }");
 return source;
}
module.exports={classifyLaunchError,observeMissingPid,patchWorker};
