'use strict';
// Native-messaging rendezvous for an explicitly paired existing-browser session.
// Pairing is transport authentication, NOT a rank grant. The gateway must
// supply a trusted requester resolver and per-operation rank authorization.
// No discovery file, debug port, cookie export, or remotely supplied approval.
const net=require('node:net');
const {randomBytes,createHmac,timingSafeEqual}=require('node:crypto');
const SCHEMA='maple.firefox-tabs/0.1',MAX=16384,TTL=30*60*1000;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>plain(x)&&Object.keys(x).sort().join(',')===[...keys].sort().join(',');
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const blocked=reason=>({status:'BLOCKED',reason});
const unknown=reason=>({status:'UNKNOWN',reason});
const hash=(secret,role,id,nonce)=>createHmac('sha256',secret).update([SCHEMA,role,id,nonce].join('\0')).digest('hex');
const equal=(a,b)=>hex(a,64)&&hex(b,64)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const pipe=id=>process.platform==='win32'?'\\\\.\\pipe\\maple-tabs-'+id:require('node:path').join(require('node:os').tmpdir(),'maple-tabs-'+id+'.sock');
const frame=v=>{const p=Buffer.from(JSON.stringify(v));if(p.length>MAX)throw Error('native_frame_limit');const b=Buffer.alloc(4+p.length);b.writeUInt32LE(p.length);p.copy(b,4);return b};
const write=(socket,v)=>{const b=Buffer.from(JSON.stringify(v)+'\n');if(b.length>MAX)throw Error('channel_frame_limit');socket.write(b)};
const SENSITIVE_SELECTOR=/(?:password|passwd|passcode|secret|token|api[-_]?key|credit[-_]?card|cvv|ssn|otp|pin|auth)/i;
const validSelector=s=>typeof s==='string'&&s.length>=1&&s.length<=200&&!/[\u0000-\u001f\u007f]/.test(s)&&!/javascript:/i.test(s);
const validDomText=s=>typeof s==='string'&&s.length<=512&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);

function sanitizeBrowserStepForReceipt(step){
 if(!plain(step))return null;
 const out={op:step.op||null};
 if(typeof step.tabRef==='string')out.tabRef=step.tabRef;
 if(typeof step.url==='string')out.url=step.url;
 if(typeof step.selector==='string')out.selector=step.selector;
 if(step.op==='dom_fill'){
  out.fieldKey=typeof step.selector==='string'?step.selector:null;
  out.valueRedacted=true;
  out.sensitiveSelector=Boolean(typeof step.selector==='string'&&SENSITIVE_SELECTOR.test(step.selector));
 }
 if(step.op==='dom_verify'&&typeof step.expectedText==='string'){
  out.hasExpectedText=true;
 }
 return out;
}

function lines(socket,receive,stop){
 let buf=Buffer.alloc(0);
 socket.on('data',part=>{
  try{
   buf=Buffer.concat([buf,part]);if(buf.length>MAX*2)throw Error('channel_buffer_limit');
   let i;while((i=buf.indexOf(10))>=0){if(i<2||i>=MAX)throw Error('channel_frame_limit');
    const v=JSON.parse(buf.subarray(0,i).toString('utf8'));buf=buf.subarray(i+1);receive(v)}
   if(buf.length>=MAX)throw Error('channel_frame_limit');
  }catch{stop()}
 });
 socket.on('error',stop);socket.on('close',stop);
}
function operation(a){
 if(!plain(a))return false;
 if(a.op==='tabs')return exact(a,['op']);
 if(a.op==='tab_select'||a.op==='tab_close')return exact(a,['op','tabRef'])&&typeof a.tabRef==='string'&&/^[a-f0-9-]{32,36}$/.test(a.tabRef);
 if(a.op==='tab_open'&&exact(a,['op','url'])&&typeof a.url==='string'&&a.url.length<=2048&&!/[\u0000-\u0020\u007f]/.test(a.url)){
  try{const u=new URL(a.url);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hostname.endsWith('.')}catch{}
 }
 if(a.op==='dom_observe'){
  const keys=Object.keys(a).sort().join(',');
  if(keys!=='op,tabRef'&&keys!=='op,selector,tabRef')return false;
  if(!ref(a.tabRef))return false;
  if(a.selector!==undefined&&!validSelector(a.selector))return false;
  return true;
 }
 if(a.op==='dom_verify'){
  const keys=Object.keys(a).sort().join(',');
  if(keys!=='op,selector,tabRef'&&keys!=='expectedText,op,selector,tabRef')return false;
  if(!ref(a.tabRef)||!validSelector(a.selector))return false;
  if(a.expectedText!==undefined&&!validDomText(a.expectedText))return false;
  return true;
 }
 if(a.op==='dom_fill'){
  const keys=Object.keys(a).sort().join(',');
  if(keys!=='op,selector,tabRef,value'&&keys!=='expectedText,op,selector,tabRef,value')return false;
  if(!ref(a.tabRef)||!validSelector(a.selector)||!validDomText(a.value))return false;
  if(a.expectedText!==undefined&&!validDomText(a.expectedText))return false;
  return true;
 }
 if(a.op==='dom_click'||a.op==='dom_submit'){
  return exact(a,['op','tabRef','selector'])&&ref(a.tabRef)&&validSelector(a.selector);
 }
 return false;
}
function origin(s){try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.origin===s}catch{return false}}
const ref=x=>typeof x==='string'&&/^[a-f0-9-]{32,36}$/.test(x);
function tab(v){return exact(v,['tabRef','owned','active','origin','loading'])&&ref(v.tabRef)&&
 typeof v.owned==='boolean'&&typeof v.active==='boolean'&&typeof v.loading==='boolean'&&(v.origin===null||origin(v.origin))}
function scope(v){return exact(v,['status','rank','expiresInMs','tab','approvedOrigins'])&&v.status==='ACTIVE'&&v.rank===3&&
 Number.isSafeInteger(v.expiresInMs)&&v.expiresInMs>0&&v.expiresInMs<=TTL&&tab(v.tab)&&v.tab.owned===false&&
 Array.isArray(v.approvedOrigins)&&v.approvedOrigins.length>=1&&v.approvedOrigins.length<=9&&v.approvedOrigins.every(origin)&&v.approvedOrigins.includes(v.tab.origin)}
function receipt(v,op){
 if(!plain(v)||typeof v.status!=='string')return false;
 if(['BLOCKED','UNKNOWN'].includes(v.status))return exact(v,['status','reason'])&&typeof v.reason==='string'&&/^[a-z_]{1,100}$/.test(v.reason);
 if(op==='tabs')return exact(v,['status','tabs'])&&v.status==='OBSERVED'&&Array.isArray(v.tabs)&&v.tabs.length<=8&&v.tabs.every(tab);
 if(op==='tab_open')return (exact(v,['status','tab'])&&v.status==='VERIFIED_TAB_CREATED'&&tab(v.tab)&&v.tab.owned)||
  (exact(v,['status','tabRef','reason'])&&v.status==='DISPATCHED_UNVERIFIED'&&ref(v.tabRef)&&v.reason==='navigation_or_scope_unverified');
 if(op==='tab_select')return exact(v,['status','tab'])&&v.status==='VERIFIED_TAB_SELECTED'&&tab(v.tab)&&v.tab.active;
 if(op==='tab_close')return exact(v,['status','tabRef'])&&v.status==='VERIFIED_TAB_CLOSED'&&ref(v.tabRef);
 if(op==='dom_observe')return v.status==='OBSERVED_DOM'&&ref(v.tabRef)&&Array.isArray(v.elements)&&v.elements.length<=100;
 if(op==='dom_verify')return ['OBSERVED_EXPECTED','OBSERVED_DIFFERENT'].includes(v.status)&&ref(v.tabRef);
 if(['dom_fill','dom_click','dom_submit'].includes(op))return ['OBSERVED_EXPECTED','DISPATCHED_UNVERIFIED'].includes(v.status)&&ref(v.tabRef);
 return false;
}
function createGatewayChannel({resolveRequester,checkRank,showPairing,now=()=>Date.now(),pairingMs=120000,validateScope=()=>false,onEnd=()=>{}}={}){
 if(typeof resolveRequester!=='function'||typeof checkRank!=='function'||typeof showPairing!=='function'||typeof validateScope!=='function'||typeof onEnd!=='function'||!Number.isInteger(pairingMs)||pairingMs<1000||pairingMs>120000)throw Error('trusted_gateway_callbacks_required');
 let session=null,opening=false,epoch=0;
 async function requester(){try{const v=await resolveRequester();return typeof v==='string'&&v.length>=16&&v.length<=128?v:null}catch{return null}}
 async function allowed(who,target,action){try{return await checkRank({requester:who,rank:3,resource:target,operation:action})===true}catch{return false}}
 function revoke(){epoch++;const s=session;session=null;if(!s)return {status:'INACTIVE'};
  clearTimeout(s.timer);s.secret?.fill(0);s.secret=null;
  if(s.pending){clearTimeout(s.pending.timer);s.pending.resolve(unknown('channel_revoked'));s.pending=null}
  for(const peer of s.sockets)peer.destroy();try{s.server?.close()}catch{};try{onEnd()}catch{};return {status:'REVOKED'}}
 async function begin(){
  if(opening||session)return blocked('existing_channel_active');
  opening=true;const e=epoch;
  try{
   const who=await requester();if(!who||e!==epoch)return blocked('trusted_requester_required');
   const id=randomBytes(16).toString('hex'),resource=Object.freeze({kind:'browser_session',id});
   if(!await allowed(who,resource,{op:'pair'})||await requester()!==who||e!==epoch)return blocked('rank_3_required');
   const secret=randomBytes(32),s={id,resource,secret,who,sockets:new Set(),peer:null,scope:null,pending:null,sequence:0,expires:now()+pairingMs,sessionDeadline:now()+TTL,approved:false,timer:null,server:null};
   session=s;
   const server=net.createServer(socket=>{
    if(session!==s||s.peer||s.sockets.size>=2||now()>=s.expires){socket.destroy();return}
    s.sockets.add(socket);socket.on('close',()=>s.sockets.delete(socket));
    const nonce=randomBytes(32).toString('hex');let phase='proof';
    const close=()=>{socket.destroy();if(s.peer===socket&&session===s)revoke()};
    socket.setTimeout(10000,close);
    lines(socket,v=>{
     if(session!==s||now()>=s.expires){close();return}
     if(phase==='proof'){
      if(!s.approved||!s.secret||s.peer||!exact(v,['schema','kind','proof'])||v.schema!==SCHEMA||v.kind!=='proof'||
       !equal(v.proof,hash(s.secret,'client',s.id,nonce))){close();return}
      s.peer=socket;s.secret.fill(0);s.secret=null;phase='scope';write(socket,{schema:SCHEMA,kind:'paired'});return;
     }
     if(phase==='scope'){
      if(!exact(v,['schema','kind','scope'])||v.schema!==SCHEMA||v.kind!=='scope'||!scope(v.scope)||validateScope(v.scope)!==true){close();return}
      s.scope=v.scope;s.expires=Math.min(s.sessionDeadline,now()+v.scope.expiresInMs);clearTimeout(s.timer);
      s.timer=setTimeout(()=>{if(session===s)revoke()},Math.max(1,s.expires-now()));s.timer.unref?.();
      phase='ready';socket.setTimeout(0);return;
     }
     const p=s.pending;
     if(!p||!exact(v,['schema','kind','requestId','receipt'])||v.schema!==SCHEMA||v.kind!=='result'||v.requestId!==p.id||
        !receipt(v.receipt,p.op)){close();return}
     s.pending=null;clearTimeout(p.timer);p.resolve(v.receipt);
    },close);
    if(!s.secret){close();return}
    write(socket,{schema:SCHEMA,kind:'challenge',nonce,proof:hash(s.secret,'server',s.id,nonce)});
   });s.server=server;
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe(id),resolve)});
   if(session!==s||e!==epoch){server.close();return blocked('pairing_revoked')}
   server.on('error',()=>{if(session===s)revoke()});
   s.timer=setTimeout(()=>{if(session===s)revoke()},pairingMs);s.timer.unref?.();
   // Code is passed ONLY to an independently trusted local owner UI callback.
   // Never return it from MCP, persist it, or copy it into logs.
   const accepted=await showPairing({code:id+'.'+secret.toString('hex'),rank:3,expiresInMs:pairingMs});
   if(accepted!==true||await requester()!==who||session!==s||e!==epoch){if(session===s)revoke();return blocked('pairing_not_approved')}
   s.approved=true; s.expires=Math.min(s.sessionDeadline,now()+pairingMs);clearTimeout(s.timer);s.timer=setTimeout(()=>{if(session===s)revoke()},Math.max(1,s.expires-now()));s.timer.unref?.();
   return {status:'AWAITING_BROWSER_PAIRING',rank:3};
  }catch{revoke();return blocked('browser_pairing_unavailable')}finally{opening=false}
 }
 async function dispatch(a){
  const s=session;if(!s?.peer||!s.scope||now()>=s.expires||s.pending||!operation(a))return blocked('invalid_or_inactive_browser_session');
  // Snapshot the typed request before awaiting identity and policy checks.
  a=Object.freeze({...a});
  const who=await requester();
  if(session!==s||who!==s.who)return blocked('browser_rank_or_requester_changed');
  const permitted=await allowed(who,s.resource,a);
  const current=await requester();
  if(session!==s||current!==who||now()>=s.expires||s.pending)return blocked('browser_rank_or_requester_changed');
  if(!permitted){revoke();return blocked('browser_rank_or_requester_changed')}
  if(a.op==='tab_open'&&!s.scope.approvedOrigins.includes(new URL(a.url).origin))return blocked('origin_out_of_scope');
  const id=++s.sequence;
  return new Promise(resolve=>{
   const timer=setTimeout(()=>{if(session===s)revoke()},10000);
   s.pending={id,op:a.op,resolve,timer};
   try{write(s.peer,{schema:SCHEMA,kind:'step',step:{...a,requestId:id}})}catch{revoke()}
  });
 }
 async function status(){const s=session;if(!s||now()>=s.expires)return {status:'INACTIVE'};
  const who=await requester();if(who!==s.who||session!==s||now()>=s.expires)return blocked('trusted_requester_required');
  const permitted=await allowed(who,s.resource,{op:'tabs'});
  if(await requester()!==who||session!==s||now()>=s.expires)return blocked('trusted_requester_required');
  if(!permitted){revoke();return blocked('browser_rank_or_requester_changed')}
  return {status:s.scope?'ACTIVE':'AWAITING_BROWSER_PAIRING',rank:3,expiresInMs:Math.max(0,s.expires-now()),...(s.scope?{scope:s.scope}:{})}}

 return Object.freeze({begin,dispatch,status,revoke});
}
function connectNativeChannel({code,input,output,initialData=Buffer.alloc(0)}={}){
 if(typeof code!=='string'||!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(code))throw Error('invalid_local_pairing_code');
 const [id,key]=code.split('.'),secret=Buffer.from(key,'hex'),socket=net.createConnection(pipe(id));
 let stopped=false,phase='challenge',buffer=Buffer.alloc(0),pending=null;
 const send=v=>{if(!stopped)output.write(frame(v))};
 function stop(){if(stopped)return;stopped=true;secret.fill(0);socket.destroy();input.off('data',onData);input.off('end',stop);
  try{output.write(frame({schema:SCHEMA,kind:'closed'}))}catch{}}
 socket.setTimeout(10000,stop);
 lines(socket,v=>{
  if(phase==='challenge'){
   if(!exact(v,['schema','kind','nonce','proof'])||v.schema!==SCHEMA||v.kind!=='challenge'||!hex(v.nonce,64)||
      !equal(v.proof,hash(secret,'server',id,v.nonce)))return stop();
   write(socket,{schema:SCHEMA,kind:'proof',proof:hash(secret,'client',id,v.nonce)});secret.fill(0);phase='pair';return;
  }
  if(phase==='pair'){
   if(!exact(v,['schema','kind'])||v.schema!==SCHEMA||v.kind!=='paired')return stop();
   phase='scope';send(v);return;
  }
  if(phase!=='ready'||pending||!exact(v,['schema','kind','step'])||v.schema!==SCHEMA||v.kind!=='step'||
     !plain(v.step)||!Number.isSafeInteger(v.step.requestId)||v.step.requestId<1)return stop();
  const {requestId,...op}=v.step;if(!operation(op))return stop();
  pending={id:requestId,op:op.op};send(v);
 },stop);
 function onData(part){
  try{
   buffer=Buffer.concat([buffer,part]);if(buffer.length>MAX*2)throw Error('native_buffer_limit');
   while(buffer.length>=4){const n=buffer.readUInt32LE();if(n<2||n>MAX)throw Error('native_frame_limit');if(buffer.length<4+n)break;
    const v=JSON.parse(buffer.subarray(4,4+n).toString('utf8'));buffer=buffer.subarray(4+n);
    if(phase==='scope'&&exact(v,['schema','kind','scope'])&&v.schema===SCHEMA&&v.kind==='scope'&&scope(v.scope)){
     phase='ready';socket.setTimeout(0);write(socket,v);continue;
    }
    if(phase!=='ready'||!pending||!exact(v,['schema','kind','requestId','receipt'])||v.schema!==SCHEMA||v.kind!=='result'||
       v.requestId!==pending.id||!receipt(v.receipt,pending.op))throw Error('invalid_native_reply');
    pending=null;write(socket,v);
   }
  }catch{stop()}
 }
 input.on('data',onData);input.on('end',stop);
 if(initialData.length)onData(initialData);
 return {stop};
}
module.exports={SCHEMA,createGatewayChannel,connectNativeChannel,frame,sanitizeBrowserStepForReceipt,operation,receipt};
