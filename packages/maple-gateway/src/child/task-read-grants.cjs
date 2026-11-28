'use strict';
// Narrow, session-local approval for an exact set of host file reads.
// No command execution grants, no standing privileges, no remote approval flags.
const fs=require('node:fs');
const {randomBytes,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {valid:validRead,inspect}=require('./host-file-read.cjs');
const {requestExactApproval}=require('../ranked-exact-approval.cjs');
const requestLocalApproval=prompt=>requestExactApproval(prompt,'read_plan');

const SCHEMA='maple.task-read-grants/0.1';
const MAX_READS=4,MAX_TTL_MS=300000,MAX_USES=8;
const DIGEST=x=>createHash('sha256').update(x).digest('hex');
const TOKEN=/^[a-f0-9]{64}$/;
function result(status,reason=null,extra={}){
  return {schema:SCHEMA,status,reason,
    scope:'EXACT_APPROVED_READ_WINDOWS_ONLY',
    hostEnforcement:'NOT_ATTESTED',...extra};
}
function isPlain(x){return x!==null&&typeof x==='object'&&
  !Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;}
function readSpec(x){
  return isPlain(x)&&Object.keys(x).sort().join(',')==='file,maxLines,startLine'&&
    validRead(x);
}
function snapshot(spec){
  const identity=inspect(spec.file);
  if(!identity)return null;
  try{
    const fileBytes=fs.readFileSync(identity.requested);
    if(fileBytes.length!==identity.stat.size)return null;
    return Object.freeze({file:identity.requested,
      startLine:spec.startLine,maxLines:spec.maxLines,
      bytes:identity.stat.size,sha256:DIGEST(fileBytes)});
  }catch{return null;}
}
function makePlan(reads){
  if(!Array.isArray(reads)||reads.length<1||reads.length>MAX_READS||
    !reads.every(readSpec))return null;
  const plan=reads.map(snapshot);
  if(plan.some(x=>!x))return null;
  const keys=plan.map(x=>JSON.stringify([x.file.toLowerCase(),x.startLine,x.maxLines]));
  if(new Set(keys).size!==keys.length)return null;
  return Object.freeze(plan);
}
function createTaskReadGrants({approve=requestLocalApproval,
  now=()=>performance.now(),random=randomBytes}={}){
  const active=new Map();
  let authorizing=false,epoch=0;
  function retireExpired(){
    const t=now();
    for(const [token,record] of active){
      if(t>=record.expiresAt || record.remaining===0)active.delete(token);
    }
  }
  function request(args){
    if(!isPlain(args))return result('BLOCKED','invalid_request');
    const keys=Object.keys(args).sort().join(',');
    if((args.action!=='preview'&&args.action!=='start')||
      keys!=='action,reads')return result('BLOCKED','invalid_request');
    const plan=makePlan(args.reads);
    if(!plan)return result('BLOCKED','invalid_or_unsafe_read_plan');
    return {plan};
  }
  async function act(args){
    if(!isPlain(args))return result('BLOCKED','invalid_request');
    if(args.action==='preview'||args.action==='start'){
      const made=request(args);
      if(!made.plan)return made;
      const {plan}=made;
      const digest=DIGEST(JSON.stringify(plan));
      if(args.action==='preview')return result('PREPARED',null,{
        planDigest:digest,readCount:plan.length,requiresLocalApproval:true,
        willExecute:false,ttlMs:MAX_TTL_MS,maxUses:MAX_USES});
      const description=[
        'Maple requests ONE short-lived grant to READ ONLY these exact files and line ranges.',
        'The permitted text will be sent to ChatGPT. Do not approve private data.',
        ...plan.map((x,i)=>String(i+1)+'. '+x.file+' lines '+x.startLine+'-'+
          (x.startLine+x.maxLines-1)+' SHA256 '+x.sha256),
        'No shell/command execution. Valid for at most 5 minutes / 8 exact reads.',
        'Scope SHA-256: '+digest,
        'Select No to reject. Revoke anytime. No saved permission.'
      ].join('\n');
      if(description.length>3400)return result('BLOCKED','grant_preview_too_large');
      if(authorizing)return result('BLOCKED','grant_approval_busy');
      authorizing=true;
      const generation=epoch;
      let decision;
      try{decision=await approve(description);}catch{decision={status:'BLOCKED'};}
      finally{authorizing=false;}
      if(decision?.status==='DENIED')return result('DENIED','owner_declined',{granted:false});
      if(decision?.status!=='APPROVED')return result('BLOCKED','local_approval_unavailable',{granted:false});
      if(generation!==epoch)return result('BLOCKED','grant_revoked_during_approval',{granted:false});
      // Pin the exact approved bytes: a changed file cannot inherit a grant.
      const rechecked=makePlan(args.reads);
      if(!rechecked||DIGEST(JSON.stringify(rechecked))!==digest)
        return result('BLOCKED','read_plan_changed_after_approval',{granted:false});
      retireExpired();
      const grantId=random(32).toString('hex');
      if(!TOKEN.test(grantId)||active.has(grantId))return result('UNKNOWN','grant_id_unavailable');
      active.set(grantId,{plan:rechecked,expiresAt:now()+MAX_TTL_MS,
        remaining:MAX_USES});
      return result('GRANTED',null,{grantId,planDigest:digest,
        readCount:plan.length,expiresInMs:MAX_TTL_MS,remainingUses:MAX_USES,
        // This is a bearer handle in the local MCP process, NOT a caller identity.
        requesterIdentity:'NOT_ATTESTED',commandsAllowed:false});
    }
    if(!['status','revoke'].includes(args.action)||
      Object.keys(args).sort().join(',')!=='action,grantId'||
      typeof args.grantId!=='string'||!TOKEN.test(args.grantId))
      return result('BLOCKED','invalid_request');
    retireExpired();
    const grant=active.get(args.grantId);
    if(!grant)return result('BLOCKED','unknown_or_expired_grant');
    if(args.action==='revoke'){
      active.delete(args.grantId);
      return result('REVOKED',null,{active:false});
    }
    return result('ACTIVE',null,{remainingUses:grant.remaining,
      expiresInMs:Math.max(0,grant.expiresAt-now()),
      readCount:grant.plan.length,commandsAllowed:false});
  }
  function consume(grantId,{file,startLine,maxLines,bytes}){
    if(typeof grantId!=='string'||!TOKEN.test(grantId)||
      typeof file!=='string'||!Buffer.isBuffer(bytes))return false;
    retireExpired();
    const grant=active.get(grantId);
    if(!grant)return false;
    const digest=DIGEST(bytes);
    const record=grant.plan.find(x=>x.file.toLowerCase()===file.toLowerCase()&&
      x.startLine===startLine&&x.maxLines===maxLines&&
      x.bytes===bytes.length&&x.sha256===digest);
    if(!record)return false;
    grant.remaining--;
    if(grant.remaining===0)active.delete(grantId);
    return true;
  }
  function revokeAll(){epoch++;active.clear();}
  function status(){retireExpired();return {activeGrants:active.size,pending:authorizing,scope:'EXACT_APPROVED_READ_WINDOWS_ONLY'}}
  return Object.freeze({act,consume,revokeAll,status});
}
module.exports={createTaskReadGrants,makePlan,MAX_READS,MAX_TTL_MS,MAX_USES};
