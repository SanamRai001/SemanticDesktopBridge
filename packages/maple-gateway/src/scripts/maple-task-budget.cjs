'use strict';
// Task-scoped deadline contract. Not a host-enforced process kill.
// Bounded operations must use the supplied AbortSignal/timeoutMs; an in-flight
// external write is UNKNOWN after a lost receipt, never safe to blindly retry.
const {performance}=require('node:perf_hooks');

const DEFAULT_MS=Object.freeze({
 information:60000,
 browser:90000,
 windows:120000
});
const CLEANUP_RESERVE_MS=2000;
const MAX_FALLBACKS=1;

class TaskDeadlineError extends Error {
 constructor({status,reason,lastVerifiedStep,effectCertainty,retryDisposition}){
  super(reason);this.name='TaskDeadlineError';
  Object.assign(this,{status,reason,lastVerifiedStep,effectCertainty,retryDisposition});
 }
}
function createTaskBudget(kind,{durationMs=DEFAULT_MS[kind],
 cleanupReserveMs=CLEANUP_RESERVE_MS,now=()=>performance.now()}={}){
 if(!Object.hasOwn(DEFAULT_MS,kind) || !Number.isInteger(durationMs) ||
  durationMs<30||durationMs>120000|| !Number.isInteger(cleanupReserveMs) ||
  cleanupReserveMs<0||cleanupReserveMs>=durationMs ||
  typeof now!=='function')
  throw TypeError('invalid_task_budget');
 const started=now();
 if(!Number.isFinite(started))throw TypeError('invalid_clock');
 const deadline=started+durationMs;
 const workDeadline=deadline-cleanupReserveMs;
 const controller=new AbortController();
 let lastVerifiedStep=null, stopped=false, fallbackCount=0;
 function remainingMs({includeCleanup=false}={}){
  const value=(includeCleanup?deadline:workDeadline)-now();
  return Number.isFinite(value)?Math.max(0,Math.floor(value)):0;
 }
 function report({effect='NONE',startedWork=false}={}){
  const possible=startedWork && effect==='POSSIBLE';
  return new TaskDeadlineError({
   status:possible?'UNKNOWN':'TIMED_OUT',
   reason:possible?'effect_uncertain_after_deadline':'task_deadline_exceeded',
   lastVerifiedStep,effectCertainty:possible?'POSSIBLE':'NONE',
   retryDisposition:possible?'RECONCILE_FIRST':'SAFE_TO_RETRY'
  });
 }
 function check(){
  if(stopped)throw new TaskDeadlineError({status:'BLOCKED',
    reason:'task_stopped',lastVerifiedStep,effectCertainty:'NONE',
    retryDisposition:'NEVER'});
  if(remainingMs()===0){stopped=true;controller.abort();throw report();}
 }
 function verify(step){
  if(typeof step!=='string'||! /^[a-z][a-z0-9_]{0,63}$/.test(step))
   throw TypeError('invalid_verified_step');
  check();
  lastVerifiedStep=step;
 }
 function requestFallback(){
  if(stopped||remainingMs()===0||fallbackCount>=MAX_FALLBACKS)return false;
  fallbackCount++;
  return true;
 }
 async function step(name,action,{effect='NONE'}={}){
  if(typeof name!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(name)||
    typeof action!=='function'||!['NONE','POSSIBLE'].includes(effect))
   throw TypeError('invalid_task_step');
  check();
  const remaining=remainingMs();
  let timer=null,dispatched=false;
  const timed=new Promise((_,reject)=>{
   timer=setTimeout(()=>{
    stopped=true;
    controller.abort();
    reject(report({effect,startedWork:dispatched}));
   },remaining);
  });
  // Do not begin another callback if the deadline expired between dispatch
  // validation and the queued callback's turn.
  const operation=Promise.resolve().then(()=>{
   check();
   dispatched=true;
   return action({signal:controller.signal,
    timeoutMs:Math.max(1,remainingMs()),remainingMs});
  });
  try{
   const result=await Promise.race([operation,timed]);
   // A result delivered after the deadline is not verified. An in-flight
   // consequential operation makes the outcome UNKNOWN, not retry-safe.
   if(stopped||remainingMs()===0)throw report({effect,startedWork:dispatched});
   return result;
  }catch(error){
   if(error instanceof TaskDeadlineError && error.status==='TIMED_OUT' &&
      effect==='POSSIBLE' && dispatched)throw report({effect,startedWork:true});
   if(remainingMs()===0)throw report({effect,startedWork:dispatched});
   throw error;
  }finally{clearTimeout(timer);}
 }
 function stop(){stopped=true;controller.abort();}
 function snapshot(){
  return Object.freeze({
   kind,budgetMs:durationMs,cleanupReserveMs,
   remainingMs:remainingMs(),cleanupRemainingMs:remainingMs({includeCleanup:true}),
   lastVerifiedStep,stopped:stopped||remainingMs()===0,
   fallbacksUsed:fallbackCount,maxFallbacks:MAX_FALLBACKS
  });
 }
 return Object.freeze({step,check,verify,requestFallback,remainingMs,
  stop,snapshot,signal:controller.signal});
}
module.exports={DEFAULT_MS,CLEANUP_RESERVE_MS,MAX_FALLBACKS,
 TaskDeadlineError,createTaskBudget};
