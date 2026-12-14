'use strict';
// Authenticated-transport integration seam for Maple's rank-wide broker.
// IMPORTANT: Only a trusted upstream auth gateway may mint these assertions.
// The existing tunnel/stdio bridge DOES NOT provide this assertion source.
// Never accept an MCP tool argument or clientInfo as an authenticated identity.
const {AsyncLocalStorage}=require('node:async_hooks');
const {createPublicKey,verify,createHash}=require('node:crypto');
const SCHEMA='maple.verified-requester-ingress/0.1';
const SHA=/^[a-f0-9]{64}$/;
const STRING=/^[A-Za-z0-9_-]{16,128}$/;
const JTI=/^[a-f0-9]{32}$/;
const TOKEN=/^maple-v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const MAX_TTL_S=60,MAX_SKEW_S=5,MAX_USED=2048;
const hash=x=>createHash('sha256').update(x).digest('hex');
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 Object.getPrototypeOf(x)===Object.prototype&&
 Object.keys(x).sort().join(',')===[...keys].sort().join(',');
function requestDigest(request){
 if(!exact(request,['method','name','arguments','id'])||
   request.method!=='tools/call'||typeof request.name!=='string'||
   !/^[a-z][a-z0-9_]{2,110}$/.test(request.name)||
   !exact(request.arguments,Object.keys(request.arguments??{}))||
   !(typeof request.id==='string'||Number.isSafeInteger(request.id)))return null;
 const json=JSON.stringify(request);
 return json.length<=131072?hash(json):null;
}
function decode(value){
 if(typeof value!=='string'||value.length<2||value.length>3200||
    !/^[A-Za-z0-9_-]+$/.test(value))return null;
 const bytes=Buffer.from(value,'base64url');
 if(bytes.toString('base64url')!==value)return null;
 return bytes;
}
function createVerifiedRequesterIngress({issuer,audience,publicKey,
 now=()=>Date.now()}={}){
 if(!STRING.test(issuer??'')||!STRING.test(audience??'')||
   typeof now!=='function')throw TypeError('trusted_transport_configuration_required');
 const key=publicKey?.type==='public'?publicKey:createPublicKey(publicKey);
 if(key.asymmetricKeyType!=='ed25519')throw TypeError('ed25519_verification_key_required');
 const als=new AsyncLocalStorage();
 const seen=new Map();
 let closed=false;
 const refuse=reason=>Object.freeze({schema:SCHEMA,status:'BLOCKED',reason});
 function consume(assertion,request){
  if(closed)return refuse('ingress_shutdown');
  const digest=requestDigest(request);
  if(!digest)return refuse('invalid_tool_request');
  const m=typeof assertion==='string'&&assertion.length<=4600?TOKEN.exec(assertion):null;
  if(!m)return refuse('trusted_assertion_missing');
  const payload=decode(m[1]),signature=decode(m[2]);
  if(!payload||!signature||signature.length!==64)return refuse('invalid_assertion_encoding');
  // Ed25519 has a fixed algorithm: never honor an untrusted alg/kid header.
  if(!verify(null,Buffer.from('maple-v1.'+m[1]),key,signature))
   return refuse('assertion_signature_invalid');
  let claims;
  try{
   const source=payload.toString('utf8');
   claims=JSON.parse(source);
   // Reject duplicate keys, noncanonical JSON and invalid UTF-8.
   if(JSON.stringify(claims)!==source)return refuse('assertion_not_canonical');
  }catch{return refuse('invalid_assertion_payload');}
  if(!exact(claims,['iss','aud','sub','sid','req','iat','exp','jti'])||
    claims.iss!==issuer||claims.aud!==audience||
    !STRING.test(claims.sub)||!STRING.test(claims.sid)||
    !SHA.test(claims.req)||claims.req!==digest||!JTI.test(claims.jti)||
    !Number.isSafeInteger(claims.iat)||!Number.isSafeInteger(claims.exp))
   return refuse('assertion_scope_invalid');
  const t=Math.floor(now()/1000);
  if(claims.iat>t+MAX_SKEW_S||claims.exp<=t||
    claims.exp-claims.iat>MAX_TTL_S||claims.exp<=claims.iat)
   return refuse('assertion_expired_or_future');
  for(const [j,expires] of seen)if(expires<=t)seen.delete(j);
  if(seen.has(claims.jti))return refuse('assertion_replay');
  if(seen.size>=MAX_USED)return refuse('replay_budget_exhausted');
  seen.set(claims.jti,claims.exp);
  return Object.freeze({schema:SCHEMA,status:'VERIFIED',
   // Only exposed inside this trusted invocation's async context.
   identity:hash(claims.iss+'\0'+claims.sub+'\0'+claims.sid),
   expiresAt:claims.exp});
 }
 async function dispatch(assertion,request,handler){
  if(typeof handler!=='function')throw TypeError('trusted_handler_required');
  const result=consume(assertion,request);
  if(result.status!=='VERIFIED')return result;
  // Do not return any principal identifiers or the signed assertion to callers.
  return als.run(result,handler);
 }
 function resolveRequester(){
  const active=als.getStore();
  if(closed||active?.status!=='VERIFIED'||
      Math.floor(now()/1000)>=active.expiresAt)return null;
  return active.identity;
 }
 function shutdown(){closed=true;seen.clear();als.disable();}
 return Object.freeze({dispatch,resolveRequester,shutdown});
}
module.exports={createVerifiedRequesterIngress,requestDigest,SCHEMA};
