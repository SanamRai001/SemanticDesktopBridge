'use strict';
// Owned local QA session over the existing Node/Playwright engine. Transport
// is stdio only, no listening port, personal browser, or extra authorization.
// The approved caller owns the worker process. All commands are serialized.
const readline=require('node:readline'),{randomUUID}=require('node:crypto');
const {createLocalQaSession,validatePlan}=require('./maple-local-browser-qa.cjs');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const validRid=x=>Number.isSafeInteger(x)&&x>=1&&x<=10000;
function createSessionWorker({createSession=createLocalQaSession,sessionMs=180000,onExpired=()=>{}}={}){
 let active=null,busy=false,closed=false,quarantined=false;
 const reject=reason=>({status:'BLOCKED',reason});
 const close=async()=>{
  if(!active)return {status:quarantined?'UNKNOWN':'CLOSED',cleanupVerified:!quarantined};
  const current=active;clearTimeout(current.timer);clearTimeout(current.exitTimer);
  let result;
  try{result=await current.core.finish()}catch{result={status:'UNKNOWN',reason:'cleanup_unverified',cleanupVerified:false}}
  if(!result.cleanupVerified)quarantined=true;
  active=null;
  return {status:quarantined?'UNKNOWN':'CLOSED',cleanupVerified:!quarantined,result};
 };
 async function handle(m){
  if(!plain(m)||!validRid(m.rid)||typeof m.op!=='string')return reject('invalid_session_command');
  if(busy)return reject('browser_session_busy');
  if(closed)return reject('worker_closed');
  busy=true;
  try{
   if(m.op==='start'){
    if(!exact(m,['rid','op','origin','writePaths','path',...(Object.hasOwn(m,'api')?['api']:[]),...(Object.hasOwn(m,'testAuth')?['testAuth']:[]),...(Object.hasOwn(m,'budget')?['budget']:[]),...(Object.hasOwn(m,'publicWeb')?['publicWeb']:[])]))return reject('invalid_start');
    if(active||quarantined)return reject('session_already_active_or_unverified');
    const budget=Object.hasOwn(m,'budget')?m.budget:{durationMs:sessionMs,maxSteps:24};
    if(!exact(budget,['durationMs','maxSteps'])||!Number.isInteger(budget.durationMs)||budget.durationMs<1000||budget.durationMs>900000||!Number.isInteger(budget.maxSteps)||budget.maxSteps<1||budget.maxSteps>96)return reject('invalid_session_budget');
    const plan={origin:m.origin,writePaths:m.writePaths,steps:[{op:'navigate',path:m.path}],...(Object.hasOwn(m,'api')?{api:m.api}:{}),...(Object.hasOwn(m,'testAuth')?{testAuth:m.testAuth}:{}),...(Object.hasOwn(m,'publicWeb')?{publicWeb:m.publicWeb}:{})};
    try{validatePlan(plan)}catch{return reject('invalid_start_plan')}
    const id=randomUUID(),pageId=randomUUID();
    let core;try{core=await createSession(plan,{sessionMs:budget.durationMs,maxSteps:budget.maxSteps})}catch{return reject('browser_start_unverified')}
    active={id,pageId,core,lastRid:m.rid,timer:null,exitTimer:null};
    const first=await core.step(plan.steps[0]);
    if(first.status!=='PASS'){const clean=await close();return {status:'UNKNOWN',reason:'navigation_unverified',cleanupVerified:clean.cleanupVerified}}
    const owned=active;
    // Core owns deadline-triggered browser closure. Permit the gateway's
    // normal shutdown handshake first; if it is absent, close our own input
    // and drain the serialized command chain before verified cleanup/exit.
    owned.timer=setTimeout(()=>{
     if(active!==owned)return;
     owned.expired=true;
     owned.exitTimer=setTimeout(()=>{if(active===owned)onExpired()},3000);
     owned.exitTimer.unref();
    },Math.max(1,core.status().remainingMs));
    owned.timer.unref();
    return {status:'READY',sessionId:id,pageId,step:first,remainingMs:core.status().remainingMs};
   }
   if(m.op==='shutdown'&&exact(m,['rid','op'])){
    const result=await close();closed=true;return {...result,shutdown:true};
   }
   if(!active||m.sessionId!==active.id||m.pageId!==active.pageId)return reject('session_or_page_identity_mismatch');
   if(m.rid<=active.lastRid)return reject('replayed_or_out_of_order_request');
   if(!exact(m,m.op==='step'?['rid','op','sessionId','pageId','step']:['rid','op','sessionId','pageId']))return reject('invalid_session_command');
   if(!['step','status','stop'].includes(m.op))return reject('invalid_session_command');
   active.lastRid=m.rid;
   if(m.op==='stop')return close();
   if(m.op==='status')return {...active.core.status(),sessionId:active.id,pageId:active.pageId};
   if(active.expired)return reject('session_expired');
   const result=await active.core.step(m.step);
   return {status:result.status,sessionId:active.id,pageId:active.pageId,step:result,remainingMs:active.core.status().remainingMs};
  }finally{busy=false}
 }
 return {handle,cleanup:close};
}
if(require.main===module){
 const sessionMs=process.argv.length===3?Number(process.argv[2]):180000;
 if(!Number.isInteger(sessionMs)||sessionMs<1000||sessionMs>180000||process.argv.length>3)throw Error('invalid_session_budget');
 const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
 let chain=Promise.resolve(),queued=0,ended=false;
 const worker=createSessionWorker({sessionMs,onExpired:()=>{if(!ended){ended=true;input.close()}}});
 input.on('line',line=>{
  if(ended)return;
  if(Buffer.byteLength(line)>16384||queued>=8){ended=true;input.close();return}
  queued++;
  chain=chain.then(async()=>{
   let req,reply;
   try{req=JSON.parse(line);reply=await worker.handle(req)}catch{reply={status:'UNKNOWN',reason:'session_command_unverified'}}
   process.stdout.write(JSON.stringify({rid:validRid(req?.rid)?req.rid:null,...reply})+'\n');
   if(reply.shutdown){ended=true;input.close()}
  }).finally(()=>queued--);
 });
 input.on('close',()=>{ended=true;chain.then(()=>worker.cleanup()).then(r=>{process.exitCode=r.cleanupVerified?0:2},()=>{process.exitCode=2})});
}
module.exports={createSessionWorker};
