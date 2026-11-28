'use strict';
// One bounded read-only selected-tab observation. Only a random pipe
// address/token/scope is on disk; observed page text stays in memory.
// Same-user Windows IPC is NOT an independently secure host boundary.
const net=require('node:net');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,randomBytes}=require('node:crypto');
const ROOT=path.resolve(__dirname,'../artifacts/maple-firefox-observation');
const REQUEST=path.join(ROOT,'request.json');
const SCHEMA='maple.firefox-feasibility/0.1';
const REQUEST_SCHEMA='maple.firefox-observation-request/0.1';
const MAX_WIRE=4096, MAX_MS=90000;
const SITES=Object.freeze({
 'https://example.com':'example.com',
 'https://www.wikipedia.org':'www.wikipedia.org',
 'https://www.youtube.com':'www.youtube.com'
});
const KINDS=new Set(['heading','link','listitem','button','text']);
const own=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
 Object.keys(v).length===keys.length&&Object.keys(v).every(k=>keys.includes(k));
const uuid=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
const selected=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const allowedSite=site=>typeof site==='string'&&
 Object.hasOwn(SITES,site) ? SITES[site] : null;
function validObservations(items){
 return Array.isArray(items)&&items.length>=1&&items.length<=12&&
 items.every(v=>own(v,['kind','text'])&&KINDS.has(v.kind)&&
  typeof v.text==='string'&&v.text.length>0&&v.text.length<=100&&
  !/[\u0000-\u001f\u007f]/.test(v.text)&&v.text.trim()===v.text);
}
function validCapture(v){
 return own(v,['schema','kind','site','selectionId','observations',
  'readOnly','pageContentIncluded','inputValuesIncluded'])&&
  v.schema===SCHEMA&&v.kind==='selected_tab_observation'&&
  Object.values(SITES).includes(v.site)&&selected(v.selectionId)&&
  validObservations(v.observations)&&v.readOnly===true&&
  v.pageContentIncluded===true&&v.inputValuesIncluded===false;
}
function readRequest(){
 let s;
 try{s=fs.lstatSync(REQUEST);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!s.isFile()||s.isSymbolicLink()||s.size<2||s.size>650)
  throw Error('invalid_request_file');
 const v=JSON.parse(fs.readFileSync(REQUEST,'utf8'));
 if(!own(v,['schema','sessionId','pageId','site','pipe','token','expiresAt'])||
  v.schema!==REQUEST_SCHEMA||!uuid(v.sessionId)||!uuid(v.pageId)||
  !Object.values(SITES).includes(v.site)||
  typeof v.pipe!=='string'||!/^\\\\\.\\pipe\\maple-obs-[a-f0-9-]{36}$/.test(v.pipe)||
  typeof v.token!=='string'||!/^[a-f0-9]{64}$/.test(v.token)||
  !Number.isSafeInteger(v.expiresAt))throw Error('invalid_request_data');
 return v;
}
async function publish(input){
 if(!validCapture(input))return {status:'BLOCKED',reason:'invalid_observation'};
 let req;
 try{req=readRequest();}catch{return {status:'BLOCKED',reason:'relay_request_invalid'};}
 if(!req||Date.now()>=req.expiresAt||input.site!==req.site)
  return {status:'BLOCKED',reason:'no_matching_observation_request'};
 return new Promise(resolve=>{
  let done=false,buf='';
  const finish=x=>{if(done)return;done=true;socket.destroy();resolve(x);};
  const socket=net.createConnection(req.pipe);
  socket.setTimeout(1800,()=>finish({status:'UNKNOWN',reason:'relay_timeout'}));
  socket.once('error',()=>finish({status:'BLOCKED',reason:'relay_unavailable'}));
  socket.once('connect',()=>socket.write(JSON.stringify({
   token:req.token,site:input.site,selectionId:input.selectionId,
   observations:input.observations
  })+'\n'));
  socket.on('data',part=>{
   buf+=part.toString('utf8');
   if(buf.length>200)return finish({status:'UNKNOWN',reason:'relay_ack_invalid'});
   if(!buf.includes('\n'))return;
   try{
    const ack=JSON.parse(buf.slice(0,buf.indexOf('\n')));
    finish(ack?.status==='QUEUED'?{status:'QUEUED',reason:null}:
      {status:'BLOCKED',reason:'relay_rejected'});
   }catch{finish({status:'UNKNOWN',reason:'relay_ack_invalid'});}
  });
  socket.once('end',()=>finish({status:'UNKNOWN',reason:'relay_closed_without_ack'}));
 });
}
function createRelay(){
 let active=null;
 function status({sessionId,pageId}={}){
  if(!active||active.sessionId!==sessionId||active.pageId!==pageId)
   return {status:'BLOCKED',reason:'session_identity_lost'};
  if(Date.now()>=active.expiresAt)
   return {status:'BLOCKED',reason:'observation_request_expired'};
  if(active.consumed)return {status:'SNAPSHOT_CONSUMED',reason:'new_grant_required'};
  return active.capture?{status:'SNAPSHOT_AVAILABLE',reason:null}:
   {status:'AWAITING_USER',reason:'explicit_firefox_click_required'};
 }
 async function start({sessionId,pageId,site,durationMs=MAX_MS}={}){
  if(active||!uuid(sessionId)||!uuid(pageId)||
   !Object.values(SITES).includes(site)||
   !Number.isInteger(durationMs)||durationMs<50||durationMs>MAX_MS)
   return {status:'BLOCKED',reason:'invalid_observation_request'};
  if(fs.existsSync(REQUEST))
   return {status:'BLOCKED',reason:'observation_relay_occupied'};
  const pipe='\\\\.\\pipe\\maple-obs-'+randomUUID();
  const token=randomBytes(32).toString('hex');
  const expiresAt=Date.now()+durationMs;
  const sockets=new Set();
  const current={sessionId,pageId,site,token,expiresAt,pipe,sockets,
   capture:null,consumed:false,server:null};
  const server=net.createServer(socket=>{
   sockets.add(socket);
   socket.on('close',()=>sockets.delete(socket));
   socket.setTimeout(1200,()=>socket.destroy());
   let body='';
   socket.on('data',part=>{
    body+=part.toString('utf8');
    if(Buffer.byteLength(body,'utf8')>MAX_WIRE){socket.destroy();return;}
    if(!body.includes('\n'))return;
    let v;
    try{v=JSON.parse(body.slice(0,body.indexOf('\n')));}catch{v=null;}
    const ok=active===current&&Date.now()<expiresAt&&
     !current.capture&&!current.consumed&&
     own(v,['token','site','selectionId','observations'])&&
     v.token===token&&v.site===site&&selected(v.selectionId)&&
     validObservations(v.observations);
    if(ok)current.capture={observations:v.observations,capturedAt:Date.now()};
    socket.end(JSON.stringify({status:ok?'QUEUED':'BLOCKED'})+'\n');
   });
  });
  current.server=server;
  try{
   fs.mkdirSync(ROOT,{recursive:true});
   await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(pipe,()=>{server.off('error',reject);resolve();});
   });
   fs.writeFileSync(REQUEST,JSON.stringify({schema:REQUEST_SCHEMA,
    sessionId,pageId,site,pipe,token,expiresAt}),{flag:'wx',mode:0o600});
   active=current;
   return {status:'AWAITING_USER',reason:'explicit_firefox_click_required'};
  }catch{
   for(const s of sockets)s.destroy();
   await new Promise(resolve=>server.close(()=>resolve())).catch(()=>{});
   return {status:'BLOCKED',reason:'observation_relay_unavailable'};
  }
 }
 function inspect({sessionId,pageId}={}){
  const result=status({sessionId,pageId});
  if(result.status!=='SNAPSHOT_AVAILABLE')return result;
  const capture=active.capture;
  active.capture=null;active.consumed=true;
  return {status:'READONLY_OK',reason:null,operation:'observeSelectedTab',
   observations:capture.observations,site:active.site,
   source:'selected_firefox_tab',capturedAt:capture.capturedAt,
   liveTabIdentityProven:false,readOnly:true,actionExecuted:false,
   nativeReceiptSource:'local_same_user_unattested'};
 }
 async function close({sessionId,pageId}={}){
  if(!active)return {cleanupVerified:!fs.existsSync(REQUEST)};
  if(active.sessionId!==sessionId||active.pageId!==pageId)
   return {cleanupVerified:false};
  const owned=active;active=null;owned.capture=null;
  for(const s of owned.sockets)s.destroy();
  let stopped=false;
  await Promise.race([
   new Promise(resolve=>owned.server.close(()=>{stopped=true;resolve();})),
   new Promise(resolve=>setTimeout(resolve,700))
  ]);
  let removed=false;
  try{
   const req=readRequest();
   if(req&&req.sessionId===sessionId&&req.pageId===pageId&&
    req.token===owned.token){fs.unlinkSync(REQUEST);removed=true;}
  }catch{}
  return {cleanupVerified:stopped&&removed&&!fs.existsSync(REQUEST)};
 }
 return {start,status,inspect,close};
}
module.exports={createRelay,publish,readRequest,validCapture,validObservations,
 allowedSite,SITES,REQUEST,MAX_MS};
