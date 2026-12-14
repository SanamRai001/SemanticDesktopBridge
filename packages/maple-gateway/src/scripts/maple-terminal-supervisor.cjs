'use strict';
// Isolated session core: no MCP route, native spawn, or permission escalation.
// Trusted dependencies must enforce launch identity, admission and actual cleanup.
const {randomBytes,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const sha=s=>createHash('sha256').update(s).digest('hex');
const KEY=/^[a-f0-9]{32,64}$/, ID=/^[a-f0-9]{64}$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const positive=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const terminal=s=>['CLOSED','DENIED','UNKNOWN'].includes(s);
const textValid=(s,max)=>typeof s==='string'&&Buffer.byteLength(s,'utf8')<=max&&Buffer.from(s,'utf8').toString('utf8')===s&&!s.includes('\0');
const blocked=reason=>({status:'BLOCKED',reason,dispatchAttempted:false});
function bounded(p,ms){
 let t;return Promise.race([Promise.resolve(p).then(value=>({ok:true,value}),()=>({ok:false,reason:'adapter_rejected'})),new Promise(resolve=>{t=setTimeout(()=>resolve({ok:false,reason:'deadline_exceeded'}),ms)})]).finally(()=>clearTimeout(t));
}
function createTerminalSupervisor({validate,approve,reserve,start,now=()=>performance.now(),random=randomBytes,limits={}}={}){
 if([validate,approve,reserve,start,now,random].some(f=>typeof f!=='function'))throw TypeError('trusted_dependencies_required');
 const L={idleMs:600000,lifetimeMs:1800000,approvalMs:90000,startMs:15000,ioMs:5000,closeMs:10000,pollMs:1000,outputBytes:1048576,maxWriteBytes:4096,maxOperations:1024,maxOpens:64,...limits};
 for(const [k,v] of Object.entries(L))if(!positive(v,1,86400000))throw TypeError('invalid_limit:'+k);
 if(L.outputBytes>1048576||L.maxWriteBytes>4096||L.maxOperations>4096||L.maxOpens>128||L.idleMs>L.lifetimeMs)throw TypeError('limit_exceeds_contract');
 const sessions=new Map(),opens=new Map();let active=null,revoked=false,stopped=false,clock=setInterval(()=>tick(),L.pollMs);clock.unref?.();
 function view(s){return {status:s.state,sessionId:s.id,reason:s.reason??null,leaseHeld:!!s.lease,nextSequence:s.sequence,outputStart:s.base,outputEnd:s.end,cleanupVerified:s.cleanup===true,requesterIdentityAttested:false}}
 function release(s){
  if(!s.lease)return true;
  try{if(s.lease.release()!==true)return false;s.lease=null;if(active===s)active=null;return true}catch{return false}
 }
 function finish(s,state,reason,verified){
  s.cleanup=verified===true;s.reason=reason;s.state=state;
  if(verified&&!release(s)){s.state='UNKNOWN';s.reason='lease_release_unverified';s.cleanup=false}
  return view(s);
 }
 function append(s,b){
  if(!Buffer.isBuffer(b)||terminal(s.state))return;
  if(!Number.isSafeInteger(s.end+b.length)){void close(s,'output_cursor_overflow');return}
  s.end+=b.length;
  if(b.length>=L.outputBytes)s.output=Buffer.from(b.subarray(b.length-L.outputBytes));
  else {const retain=Math.min(s.output.length,L.outputBytes-b.length);s.output=Buffer.concat([s.output.subarray(s.output.length-retain),b],retain+b.length)}
  s.base=s.end-s.output.length;
 }
 function expired(s){return now()>=s.absolute||now()>=s.idle}
 function close(s,reason='owner_close'){
  if(s.closing)return s.closing;
  if(s.state==='CLOSED'||s.state==='DENIED')return Promise.resolve(view(s));
  s.reason=reason;s.revoked=true;
  if(!s.dispatched)return Promise.resolve(finish(s,'CLOSED',reason,true));
  if(!s.adapter){if(s.state!=='UNKNOWN')s.state='CLOSING';return Promise.resolve(view(s))}
  s.state='CLOSING';
  s.closing=(async()=>{
   const r=await bounded(Promise.resolve().then(()=>s.adapter.close()),L.closeMs);
   s.outputFinal=r.ok&&r.value?.cleanupVerified===true&&r.value?.outputFinalVerified===true;
   return r.ok&&r.value?.cleanupVerified===true?finish(s,'CLOSED',reason,true):finish(s,'UNKNOWN',r.reason??'cleanup_unverified',false);
  })();
  return s.closing;
 }
 function tick(){
  if(active&&!terminal(active.state)&&expired(active))void close(active,'session_expired');
 }
 function invalidate(){revoked=true;if(active)return close(active,'authority_revoked');return Promise.resolve({status:'CLOSED'})}
 async function open(x){
  if(!exact(x,['action','requestKey','program','args','cwd','cols','rows'])||!KEY.test(x.requestKey??'')||!textValid(x.program,1600)||!textValid(x.cwd,1600)||!Array.isArray(x.args)||x.args.length>128||x.args.some(a=>!textValid(a,8192))||Buffer.byteLength(JSON.stringify(x.args))>32768||!positive(x.cols,20,300)||!positive(x.rows,5,120))return blocked('invalid_open');
  const spec=Object.freeze({program:x.program,args:Object.freeze([...x.args]),cwd:x.cwd,cols:x.cols,rows:x.rows});
  const hash=sha(JSON.stringify(spec)),prior=opens.get(x.requestKey);
  if(prior)return prior.hash===hash?view(prior.s):blocked('request_key_conflict');
  if(revoked||stopped)return blocked('authority_revoked');
  if(active)return blocked('terminal_lease_busy');
  if(opens.size>=L.maxOpens)return blocked('open_history_capacity');
  let validated;try{validated=validate(spec)}catch{return blocked('launch_identity_unverified')}
  if(validated!==true)return blocked('launch_identity_unverified');
  const id=random(32).toString('hex');if(!ID.test(id)||sessions.has(id))return blocked('session_identity_unverified');
  const s={id,state:'OPENING',reason:null,hash,sequence:0,operations:new Map(),output:Buffer.alloc(0),base:0,end:0,absolute:now()+L.lifetimeMs,idle:now()+L.idleMs,lease:null,adapter:null,dispatched:false,revoked:false,closing:null,busy:false};
  // Reserve synchronously before any await. A real scheduler implementation is
  // mandatory at integration; this module does not independently allocate slots.
  let lease;try{lease=reserve({sessionId:id,specHash:hash})}catch{return blocked('admission_unverified')}
  if(!lease||typeof lease.release!=='function')return blocked('terminal_admission_denied');
  s.lease=lease;active=s;sessions.set(id,s);opens.set(x.requestKey,{hash,s});
  const grant=await bounded(Promise.resolve().then(()=>s.revoked||revoked||s.state!=='OPENING'?{approved:false}:approve({sessionId:id,spec,specHash:hash,lifetimeMs:L.lifetimeMs,idleMs:L.idleMs,authority:'INTERACTIVE_APPLICATION_INPUT_NOT_SANDBOX'})),L.approvalMs);
  if(s.revoked||revoked||expired(s)||s.state!=='OPENING'){await close(s,'authority_expired_before_launch');return view(s)}
  if(!grant.ok||grant.value?.approved!==true)return finish(s,'DENIED',grant.reason??'local_approval_denied',true);
  try{if(validate(spec)!==true)return finish(s,'DENIED','launch_identity_changed',true)}catch{return finish(s,'DENIED','launch_identity_changed',true)}
  s.dispatched=true;
  const launch=Promise.resolve().then(()=>s.revoked||revoked||expired(s)?{status:'NOT_STARTED',verified:true}:start(spec,{sessionId:id,launchPermit:lease.launchPermit,onOutput:b=>append(s,b),onExit:()=>{void close(s,'application_exited')}}));
  const accept=async r=>{
   if(r?.status==='NOT_STARTED'&&r.verified===true)return finish(s,'CLOSED','launch_not_started',true);
   if(r?.status!=='READY'||!r.adapter||['write','resize','close'].some(k=>typeof r.adapter[k]!=='function'))return finish(s,'UNKNOWN','launch_outcome_unverified',false);
   s.adapter=r.adapter;
   if(s.revoked||revoked||s.state!=='OPENING'||expired(s)){await close(s,'late_or_revoked_launch');return view(s)}
   if(typeof s.lease?.bindActiveJob==='function'){
    let bound=false;try{bound=s.lease.bindActiveJob(r.jobIdentity)===true}catch{}
    if(!bound||expired(s)){await close(s,'terminal_recovery_binding_unverified');return view(s)}
   }
   s.state='ACTIVE';s.idle=Math.min(s.absolute,now()+L.idleMs);return view(s);
  };
  const result=await bounded(launch,L.startMs);
  if(!result.ok){
   s.revoked=true;finish(s,'UNKNOWN',result.reason,false);
   // A late success may only be closed, never promoted to ACTIVE.
   if(result.reason==='deadline_exceeded')void launch.then(accept,()=>{}).catch(()=>{});
   return view(s);
  }
  return accept(result.value);
 }
 function read(s,x){
  if(!exact(x,['action','sessionId','offset','length'])||!positive(x.offset,0,Number.MAX_SAFE_INTEGER)||!positive(x.length,1,4096))return blocked('invalid_output_request');
  if(x.offset<s.base)return {status:'OUTPUT_GAP',sessionId:s.id,requestedOffset:x.offset,nextOffset:s.base,lostBytes:s.base-x.offset,outputEnd:s.end};
  if(x.offset>s.end)return blocked('offset_after_output');
  const b=s.output.subarray(x.offset-s.base,x.offset-s.base+x.length);
  return {status:'OK',sessionId:s.id,offset:x.offset,nextOffset:x.offset+b.length,byteLength:b.length,bytesBase64:b.toString('base64'),outputEnd:s.end,complete:terminal(s.state)&&x.offset+b.length===s.end,outputFinalVerified:s.state==='CLOSED'&&s.outputFinal===true&&s.base===0};
 }
 async function mutate(s,x){
  const resize=x.action==='resize',interrupt=x.action==='interrupt';
  const fields=['action','sessionId','requestKey','sequence',...(resize?['cols','rows']:interrupt?[]:['text'])];
  if(!exact(x,fields)||!KEY.test(x.requestKey??'')||!positive(x.sequence,0,L.maxOperations)||(resize?(!positive(x.cols,20,300)||!positive(x.rows,5,120)):!interrupt&&(!textValid(x.text,L.maxWriteBytes)||x.text.length===0)))return blocked('invalid_terminal_input');
  const data=resize?{cols:x.cols,rows:x.rows}:interrupt?{text:'\x03'}:{text:x.text};
  const hash=sha(JSON.stringify({action:x.action,sequence:x.sequence,...data})),prior=s.operations.get(x.requestKey);
  if(prior)return prior.hash===hash?{...prior.receipt}:blocked('request_key_conflict');
  if(s.state!=='ACTIVE'||s.revoked||revoked||expired(s)){if(expired(s)&&!terminal(s.state))void close(s,'session_expired');return blocked('terminal_not_active')}
  if(s.busy)return blocked('input_in_flight');
  if(x.sequence!==s.sequence)return blocked('input_sequence_mismatch');
  if(s.operations.size>=L.maxOperations)return blocked('input_history_capacity');
  const record={hash,receipt:{status:'PENDING',sessionId:s.id,sequence:x.sequence,dispatchAttempted:true}};
  s.operations.set(x.requestKey,record);s.busy=true;s.sequence++;
  // A fulfilled adapter write acknowledges dispatch, never app consumption.
  const r=await bounded(Promise.resolve().then(()=>s.state!=='ACTIVE'||s.revoked||revoked||expired(s)?{accepted:false}:resize?s.adapter.resize(data.cols,data.rows):s.adapter.write(data.text)),L.ioMs);
  s.busy=false;
  if(!r.ok||r.value?.accepted!==true||s.state!=='ACTIVE'||s.revoked){
   record.receipt={status:'UNKNOWN',sessionId:s.id,sequence:x.sequence,dispatchAttempted:true,reason:r.reason??'input_outcome_unverified'};
   void close(s,'input_outcome_unverified');return {...record.receipt};
  }
  s.idle=Math.min(s.absolute,now()+L.idleMs);
  record.receipt={status:'DISPATCHED_UNVERIFIED',sessionId:s.id,sequence:x.sequence,dispatchAttempted:true,nextSequence:s.sequence};return {...record.receipt};
 }
 async function handle(x){
  if(!plain(x))return blocked('invalid_request');
  if(x.action==='open')return open(x);
  if(!ID.test(x.sessionId??''))return blocked('invalid_session');
  const s=sessions.get(x.sessionId);if(!s)return blocked('unknown_session');
  if(x.action==='status'&&exact(x,['action','sessionId'])){tick();return view(s)}
  if(x.action==='read')return read(s,x);
  if(x.action==='close'&&exact(x,['action','sessionId']))return close(s);
  if(['write','resize','interrupt'].includes(x.action))return mutate(s,x);
  return blocked('invalid_action');
 }
 return Object.freeze({handle,revoke:invalidate,tick,shutdown:async()=>{stopped=true;clearInterval(clock);return invalidate()}});
}
module.exports={createTerminalSupervisor};
