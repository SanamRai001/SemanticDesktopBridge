'use strict';
// Gateway-facing local browser adapter. Owner approval is supplied by the
// existing trusted gateway; no caller-provided approval or worker path.
const {spawn}=require('node:child_process'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {validatePlan}=require('./maple-local-browser-qa.cjs');
const {readEvidence}=require('./maple-browser-qa-evidence.cjs');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const descriptor={name:'maple_browser',description:'Interactive isolated browser. Open an owner-approved disposable local app or scoped public HTTPS sites in read-only network mode. Use returned session/page IDs and increasing requestId. Screenshots return images. No personal profile, real credentials or arbitrary JavaScript. Public GET requests may have effects; no POST or other writes in public mode. Public tabs use step.tabId from the latest receipt; after opening another tab, ordinary operations require the active tabId. tab_open takes current tabId and path, tab_select and tab_close take target tabId (select another before closing), tabs lists owned tabs. A click is dispatched, not proof of effect.',
 inputSchema:{type:'object',required:['action'],additionalProperties:false,properties:{
 action:{type:'string',enum:['open','step','status','close']},
 publicWeb:{type:'object',additionalProperties:false,required:['additionalOrigins','assetOrigins'],properties:{additionalOrigins:{type:'array',maxItems:5,items:{type:'string',maxLength:160}},assetOrigins:{type:'array',maxItems:12,items:{type:'string',maxLength:160}}}},
 origin:{type:'string',maxLength:160},path:{type:'string',maxLength:500},writePaths:{type:'array',maxItems:8,items:{type:'string',maxLength:500}},
 api:{type:'object',additionalProperties:false,required:['origin','readPaths','writePaths'],properties:{origin:{type:'string',maxLength:40},readPaths:{type:'array',maxItems:12,items:{type:'string',maxLength:500}},writePaths:{type:'array',maxItems:8,items:{type:'string',maxLength:500}},rules:{type:'array',maxItems:16,items:{type:'object',additionalProperties:false,required:['method','path'],properties:{method:{type:'string',enum:['GET','HEAD','POST','PUT','PATCH','DELETE']},path:{type:'string',maxLength:240}}}}}},
 budget:{type:'object',additionalProperties:false,required:['durationMs','maxSteps'],properties:{durationMs:{type:'integer',minimum:1000,maximum:900000},maxSteps:{type:'integer',minimum:1,maximum:96}}},
 testAuth:{type:'object',additionalProperties:false,required:['pagePath','fieldName','loginPath','source'],properties:{pagePath:{type:'string',maxLength:500},fieldName:{type:'string',maxLength:100},loginPath:{type:'string',maxLength:500},source:{type:'string',enum:['frontend','api']}}},
 sessionId:{type:'string',maxLength:36},pageId:{type:'string',maxLength:36},requestId:{type:'integer',minimum:1,maximum:9999},
 step:{type:'object',additionalProperties:false,required:['op'],properties:{op:{type:'string',enum:['navigate','inspect','observe','layout','viewport','screenshot','fill','click','expect_visible','expect_text','expect_json','discover','click_ref','fill_ref','press_ref','scroll_ref','scroll','fill_test_password','tabs','tab_open','tab_select','tab_close']},tabId:{type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'},source:{type:'string',enum:['api']},ref:{type:'string',pattern:'^[a-f0-9]{32}$'},deltaY:{type:'integer',minimum:-2400,maximum:2400},path:{type:'string',maxLength:500},role:{type:'string',maxLength:30},name:{type:'string',maxLength:100},value:{type:['string','number','boolean']},text:{type:'string',maxLength:160},key:{type:'string',maxLength:64},width:{type:'integer',minimum:320,maximum:1920},height:{type:'integer',minimum:480,maximum:1200}}}
 }}};
const fail=(reason,status='BLOCKED')=>({status,reason});
const response=(receipt,bytes)=>({content:[{type:'text',text:JSON.stringify(receipt)},...(bytes?[{type:'image',mimeType:'image/jpeg',data:bytes.toString('base64')}]:[])],isError:['BLOCKED','DENIED','UNKNOWN','FAILED'].includes(receipt.status)});
function createBrowserTool({approve,sessionMs=180000}={}){
 if(typeof approve!=='function'||!Number.isInteger(sessionMs)||sessionMs<1000||sessionMs>180000)throw Error('trusted_browser_approval_required');
 let child=null,pending=null,buffer='',busy=false,closed=false,quarantine=false,session=null,expiry=null,epoch=0,exitReceipt=null;
 const clearExpiry=()=>{clearTimeout(expiry);expiry=null};
 const detach=reason=>{
  clearExpiry();quarantine=true;session=null;
  if(pending){const p=pending;pending=null;clearTimeout(p.timer);p.reject(Error(reason))}
  child?.stdin.end();
 };
 function launch(){
  if(child||quarantine)throw Error('worker_unavailable');
  const env={...process.env};for(const k of Object.keys(env))if(/SECRET|PASSWORD|TOKEN|API_KEY|PRIVATE_KEY|^NODE_OPTIONS$|^NODE_PATH$|^PLAYWRIGHT_/i.test(k))delete env[k];
  const proc=spawn(process.execPath,[path.join(__dirname,'maple-local-browser-session.cjs'),String(sessionMs)],{cwd:path.dirname(__dirname),env,stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false});
  child=proc;buffer='';exitReceipt=new Promise(resolve=>proc.once('close',code=>resolve(code)));
  proc.stderr.resume();
  proc.stdin.on('error',()=>detach('worker_input_lost'));
  proc.on('error',()=>detach('worker_spawn_unverified'));
  proc.on('close',code=>{
   if(child!==proc)return;
   if(pending||code!==0)detach('worker_exit_unverified');
   else if(session&&busy===false){
    // A clean autonomous deadline exit is not a transport failure.
    if(Date.now()>=session.expires){clearExpiry();session=null}
    else detach('worker_exit_unverified');
   }
   child=null;buffer='';
  });
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data',part=>{
   if(child!==proc||quarantine)return;
   buffer+=part;if(Buffer.byteLength(buffer)>262144){detach('worker_reply_limit');return}
   const i=buffer.indexOf('\n');if(i<0)return;
   const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
   let r;try{r=JSON.parse(line)}catch{detach('worker_reply_invalid');return}
   if(!pending||r.rid!==pending.rid||!plain(r)||typeof r.status!=='string'||buffer.length){detach('worker_reply_unexpected');return}
   const p=pending;pending=null;clearTimeout(p.timer);p.resolve(r);
  });
 }
 function send(message,ms){
  return new Promise((resolve,reject)=>{
   if(!child||pending||quarantine)return reject(Error('worker_unavailable'));
   const timer=setTimeout(()=>detach('worker_reply_timeout'),ms);
   pending={rid:message.rid,resolve,reject,timer};
   child.stdin.write(JSON.stringify(message)+'\n',e=>{if(e)detach('worker_input_lost')});
  });
 }
 async function handle(a){
  if(closed||quarantine)return response(fail('browser_worker_unavailable'));
  if(busy)return response(fail('browser_busy'));
  if(!plain(a)||Buffer.byteLength(JSON.stringify(a))>15000)return response(fail('invalid_browser_request'));
  busy=true;const generation=epoch;
  try{
   if(a.action==='open'){
    if(!exact(a,['action','origin','path','writePaths',...(Object.hasOwn(a,'api')?['api']:[]),...(Object.hasOwn(a,'testAuth')?['testAuth']:[]),...(Object.hasOwn(a,'budget')?['budget']:[]),...(Object.hasOwn(a,'publicWeb')?['publicWeb']:[])])||session)return response(fail('invalid_open_or_session_active'));
    const budget=Object.hasOwn(a,'budget')?a.budget:{durationMs:sessionMs,maxSteps:24};
    if(!exact(budget,['durationMs','maxSteps'])||!Number.isInteger(budget.durationMs)||budget.durationMs<1000||budget.durationMs>900000||!Number.isInteger(budget.maxSteps)||budget.maxSteps<1||budget.maxSteps>96)return response(fail('invalid_session_budget'));
    let plan;try{plan={origin:a.origin,writePaths:a.writePaths,steps:[{op:'navigate',path:a.path}],...(Object.hasOwn(a,'api')?{api:a.api}:{}),...(Object.hasOwn(a,'testAuth')?{testAuth:a.testAuth}:{}),...(Object.hasOwn(a,'publicWeb')?{publicWeb:a.publicWeb}:{})};validatePlan(plan,{maxSteps:budget.maxSteps})}catch{return response(fail('invalid_local_test_plan'))}
    const allowed=await approve(plan.publicWeb?['Maple — open isolated public website browsing?','Primary origin: '+plan.origin,'Initial path: '+JSON.stringify(a.path),'Additional navigation origins: '+JSON.stringify(plan.publicWeb.additionalOrigins),'Asset origins: '+JSON.stringify(plan.publicWeb.assetOrigins),'Session budget: '+Math.ceil(budget.durationMs/1000)+' seconds, '+budget.maxSteps+' steps. GET/HEAD only; no credentials or personal profile. Public search text and screenshots may be sent to the requesting connector. GET can have side effects. Explicit navigation can follow up to five redirects within approved navigation origins. Up to four explicitly owned tabs; downloads, unsolicited popups and WebSockets are blocked.'].join('\n'):['Maple — open an isolated browser QA session?','Origin: '+plan.origin,'Initial path: '+JSON.stringify(a.path),'Allowed POST paths: '+JSON.stringify(a.writePaths),...(plan.api?['Separate local API origin and exact read/write paths: '+JSON.stringify(plan.api)]:[]),...(plan.testAuth?['Disposable test-account login: '+JSON.stringify(plan.testAuth),'Permit one synthetic MapleQA-format password fill on the exact approved page and labeled password input. Never use a real or reused password. Login uses the application itself; cookies remain in the temporary browser.']:[]),'Session budget: '+Math.ceil(budget.durationMs/1000)+' seconds, '+budget.maxSteps+' steps. Permit semantic interactions, screenshots and assertions only on this disposable test application. GET and declared writes may have effects, including deletion in test data. Use synthetic or public data only. No personal profile, real credentials or production data. Screenshot content may be returned to the requesting connector.'].join('\n'),{plan,budget});
    if(allowed?.status!=='APPROVED')return response(fail('browser_session_not_approved','DENIED'));
    if(closed||epoch!==generation)return response(fail('browser_scope_revoked'));
    if(!child)launch();
    const r=await send({rid:1,op:'start',origin:a.origin,path:a.path,writePaths:a.writePaths,...(plan.api?{api:plan.api}:{}),...(plan.testAuth?{testAuth:plan.testAuth}:{}),...(plan.publicWeb?{publicWeb:plan.publicWeb}:{}),budget},30000);
    if(r.status!=='READY'||!uuid(r.sessionId)||!uuid(r.pageId)){
     if(r.cleanupVerified!==true)detach('browser_start_unverified');
     return response(fail('browser_start_unverified','UNKNOWN'));
    }
    session={id:r.sessionId,pageId:r.pageId,last:1,expires:Date.now()+Math.max(0,Math.min(budget.durationMs,r.remainingMs||0)),evidence:new Set()};
    expiry=setTimeout(()=>{void revoke()},Math.max(1,session.expires-Date.now()));expiry.unref();
    return response({...r,nextRequestId:2,requesterIdentityAttested:false});
   }
   const keys=a.action==='step'?['action','sessionId','pageId','requestId','step']:['action','sessionId','pageId','requestId'];
   if(!['step','status','close'].includes(a.action)||!exact(a,keys)||!session||a.sessionId!==session.id||a.pageId!==session.pageId||!Number.isSafeInteger(a.requestId)||a.requestId<=session.last||a.requestId>9999)return response(fail('invalid_session_or_request_identity'));
   if(session.closeOnly&&a.action!=='close')return response(fail('browser_outcome_unknown_close_required'));
   if(Date.now()>=session.expires&&a.action!=='close'){return response(fail('browser_session_expired'))}
   session.last=a.requestId;
   const op=a.action==='close'?'shutdown':a.action;
   const r=await send(op==='shutdown'?{rid:a.requestId,op}:{rid:a.requestId,op,sessionId:session.id,pageId:session.pageId,...(op==='step'?{step:a.step}:{})},15000);
   if(op==='shutdown'){
    clearExpiry();session=null;
    const exited=await waitExit();
    if(!exited){detach('worker_exit_unverified');return response(fail('worker_exit_unverified','UNKNOWN'))}
    if(r.status!=='CLOSED'||r.cleanupVerified!==true){detach('browser_cleanup_unverified');return response(fail('browser_cleanup_unverified','UNKNOWN'))}
    if(Array.isArray(r.result?.steps))for(const step of r.result.steps){if(step.evidence)delete step.evidence.localPath;}
    return response(r);
   }
   // A matching structured worker receipt can describe an uncertain effect
   // without a lost transport. Freeze further actions but retain exact close.
   if(r.status==='UNKNOWN'){
    if(r.sessionId===session?.id&&r.pageId===session?.pageId&&['step','status'].includes(op)&&child&&!quarantine&&epoch===generation){session.closeOnly=true;return response({...r,nextRequestId:a.requestId+1});}
    detach('browser_action_unverified');return response(r);
   }
   if(!child||epoch!==generation||quarantine)return response(fail('browser_scope_lost','UNKNOWN'));
   if(r.sessionId&&r.sessionId!==session.id||r.pageId&&r.pageId!==session.pageId){detach('browser_reply_identity_mismatch');return response(fail('browser_reply_identity_mismatch','UNKNOWN'))}
   let bytes;
   if(op==='step'&&a.step?.op==='screenshot'&&r.status==='PASS'){
    const e=r.step?.evidence;
    try{if(!e||session.evidence.has(e.id))throw Error('invalid_evidence');bytes=readEvidence(e.id,e.sha256);session.evidence.add(e.id)}
    catch{return response(fail('screenshot_retrieval_unverified','UNKNOWN'))}
    // Local path is not needed by a remote caller.
    delete e.localPath;
   }
   return response({...r,nextRequestId:a.requestId+1},bytes);
  }catch{detach('browser_transport_unverified');return response(fail('browser_transport_unverified','UNKNOWN'))}
  finally{busy=false}
 }
 async function waitExit(){
  if(!exitReceipt)return true;
  let timer;try{return await Promise.race([exitReceipt,new Promise(r=>{timer=setTimeout(()=>r(null),5000)})])===0}finally{clearTimeout(timer)}
 }
 async function revoke(){
  epoch++;clearExpiry();
  if(busy){if(child)detach('revoked_during_browser_call');return {cleanupVerified:!child&&!quarantine}}
  if(!child){session=null;return {cleanupVerified:!quarantine}}
  if(quarantine){child.stdin.end();return {cleanupVerified:false}}
  busy=true;
  try{
   const r=await send({rid:10000,op:'shutdown'},15000);session=null;child?.stdin.end();
   const exited=await waitExit();if(r.cleanupVerified!==true||!exited){detach('browser_shutdown_unverified');return {cleanupVerified:false}}
   return {cleanupVerified:true}
  }catch{detach('browser_shutdown_unverified');return {cleanupVerified:false}}
  finally{busy=false}
 }
 async function shutdown(){closed=true;return revoke()}

 return {handle,shutdown,revoke,permissionStatus:()=>({active:Boolean(session&&Date.now()<session.expires),pending:busy,cleanupUnverified:quarantine,scope:'ISOLATED_BROWSER_SESSION',requesterIdentityAttested:false})};
}
module.exports={descriptor,createBrowserTool};
