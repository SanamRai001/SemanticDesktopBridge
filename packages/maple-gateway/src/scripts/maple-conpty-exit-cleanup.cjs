'use strict';
// node-pty 1.1.0 experimental adapter. Requires verified package/source pins
// and an isolated host. Never call on a live session or use it as tree cleanup.
const pending=new WeakMap();
function disposeExitedTerminal(term,exitCode,{timeoutMs=3500}={}){
 if(!term||typeof term!=='object')return Promise.resolve({status:'UNKNOWN',reason:'invalid_terminal'});
 if(pending.has(term))return pending.get(term);
 const task=Promise.resolve().then(async()=>{
  const a=term._agent,conn=a?._conoutSocketWorker,worker=conn?._worker,input=a?.inSocket,output=a?.outSocket;
  if(a?._useConpty!==true||a?._useConptyDll!==true||!Number.isInteger(exitCode)||exitCode<0||a.exitCode!==exitCode||
     output?.destroyed!==true||!input||typeof input.destroy!=='function'||!conn||typeof conn.dispose!=='function'||
     !worker||typeof worker.once!=='function'||typeof worker.removeListener!=='function'||!Number.isInteger(worker.threadId))return {status:'UNKNOWN',reason:'exit_cleanup_contract_unverified'};
  let workerExited=worker.threadId===-1,inputClosed=input.destroyed===true&&input.closed===true;
  let timer,onWorker,onInput,onError;
  try{
   const complete=new Promise(resolve=>{
    const check=()=>{if(workerExited&&inputClosed)resolve(true)};
    onWorker=()=>{workerExited=true;check()};
    onInput=()=>{inputClosed=true;check()};
    onError=()=>resolve(false);
    if(!workerExited){worker.once('exit',onWorker);worker.once('error',onError)}
    if(!inputClosed){input.once('close',onInput);input.once('error',onError)}
    timer=setTimeout(()=>resolve(false),timeoutMs);
    // Exit event has already drained and closed output. Dispose just the
    // JavaScript worker and input pipe, never re-enter native kill/close.
    if(!inputClosed)input.destroy();
    if(!workerExited)conn.dispose();
    check();
   });
   const settled=await complete;
   return {status:settled&&worker.threadId===-1&&input.destroyed&&input.closed?'JS_RESOURCES_CLOSED':'UNKNOWN',workerExited,inputClosed,nativeContainmentVerified:false};
  }catch{return {status:'UNKNOWN',reason:'exit_cleanup_failed',nativeContainmentVerified:false}}
  finally{clearTimeout(timer);if(onWorker)worker.removeListener('exit',onWorker);if(onInput)input.removeListener('close',onInput);if(onError){worker.removeListener('error',onError);input.removeListener('error',onError)}}
 });
 pending.set(term,task);return task;
}
module.exports={disposeExitedTerminal};
