'use strict';
// Narrow, session-local approval for an exact set of host file reads OR
// a non-recursive, content-pinned Rank 1 directory snapshot.
// No command execution grants, no standing privileges, no remote approval flags.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {valid:validRead,inspect,verifyNoSymlinkAncestors}=require('./host-file-read.cjs');
const {requestExactApproval}=require('../ranked-exact-approval.cjs');
const requestLocalApproval=prompt=>requestExactApproval(prompt,'read_plan');

const SCHEMA='maple.task-read-grants/0.1';
const MAX_READS=4,MAX_TTL_MS=300000,MAX_USES=8;
const DIR_FILES=24,DIR_ENTRIES=256,DIR_BYTES=4*1024*1024,DIR_TTL_MS=1800000,DIR_USES=120,MAX_GRANTS=16;
const DIGEST=x=>createHash('sha256').update(x).digest('hex');
const TOKEN=/^[a-f0-9]{64}$/;
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Strictly 16 text/code extensions; .json, .yaml, .yml are intentionally excluded.
const DIR_EXT=new Set([
  '.cjs','.mjs','.js','.jsx','.ts','.tsx','.md','.txt',
  '.py','.go','.rs','.java','.cs','.html','.css','.scss'
]);
const DENIED_PART=/(?:^\.|^windows$|^programdata$|^program files(?: \(x86\))?$|^appdata$|^node_modules$|^dist$|^build$|^coverage$|^temp$|^tmp$|secret|credential|password|private|token|backup|customer|patient|payroll|finance|account|session|profile|cookie|auth|key)/i;
const samePath=(a,b)=>a.toLowerCase()===b.toLowerCase();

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

// Option B narrow exception: ONLY the current user's exact
// %USERPROFILE%\.gemini\antigravity\brain\<uuid> directory.
function isAllowedAntigravityBrainDir(normalizedDir,userProfile){
  const homeRaw=userProfile||process.env.USERPROFILE||os.homedir();
  if(typeof homeRaw!=='string'||!/^[A-Za-z]:\\/.test(homeRaw))return false;
  let canonicalHome;
  try{canonicalHome=path.win32.normalize(fs.realpathSync.native(homeRaw));}
  catch{return false;}
  const brainRoot=path.win32.join(canonicalHome,'.gemini','antigravity','brain');
  const expectedPrefix=brainRoot.toLowerCase()+'\\';
  const candidateLower=normalizedDir.toLowerCase();
  if(!candidateLower.startsWith(expectedPrefix))return false;
  const remainder=normalizedDir.slice(expectedPrefix.length);
  // Must be exactly one UUID segment — no nested subdirs, no .system_generated, no scratch.
  if(remainder.includes('\\')||!UUID_RE.test(remainder))return false;
  return true;
}

function directoryIdentity(raw,{userProfile}={}){
  if(typeof raw!=='string'||raw.length<4||raw.length>430||
     /[\x00-\x1f\x7f*?"<>|]/.test(raw)||!/^[A-Za-z]:\\/.test(raw)||
     !samePath(path.win32.normalize(raw),raw))return null;
  const normalized=path.win32.normalize(raw);
  const root=path.win32.parse(normalized).root;
  const parts=normalized.slice(root.length).split('\\');
  if(parts.length<2||(parts[0].toLowerCase()==='users'&&parts.length<=2))return null;
  if(parts.some(p=>!p||p==='.'||p==='..'||p.endsWith('.')||p.endsWith(' ')||p.includes(':')))return null;

  const isAntigravityBrain=isAllowedAntigravityBrainDir(normalized,userProfile);
  if(!isAntigravityBrain){
    if(parts.some(p=>DENIED_PART.test(p)))return null;
  }

  try{
    if(!verifyNoSymlinkAncestors(normalized))return null;
    const canonical=path.win32.normalize(fs.realpathSync.native(normalized));
    const st=fs.lstatSync(normalized);
    if(!st.isDirectory()||st.isSymbolicLink()||!samePath(canonical,normalized)||!st.ino||!st.dev)return null;
    if(isAntigravityBrain&&!isAllowedAntigravityBrainDir(canonical,userProfile))return null;
    return {path:canonical,dev:String(st.dev),ino:String(st.ino)};
  }catch{return null;}
}

function canonicalPlanJson(plan){
  return JSON.stringify({
    dir:{path:plan.dir.path,dev:plan.dir.dev,ino:plan.dir.ino},
    files:plan.files.map(f=>({file:f.file,bytes:f.bytes,sha256:f.sha256,dev:f.dev,ino:f.ino})),
    total:plan.total
  });
}

function directoryPlan(raw,{userProfile}={}){
  const dir=directoryIdentity(raw,{userProfile});
  if(!dir)return null;
  try{
    const entries=fs.readdirSync(dir.path,{withFileTypes:true});
    if(entries.length>DIR_ENTRIES)return null;
    // Deterministic code-point sort (independent of host locale).
    entries.sort((a,b)=>(a.name<b.name?-1:a.name>b.name?1:0));
    const eligible=[];
    for(const e of entries){
      if(e.isDirectory())continue; // Non-recursive: ignore subdirectories cleanly.
      const ext=path.win32.extname(e.name).toLowerCase();
      if(!DIR_EXT.has(ext)||DENIED_PART.test(e.name))continue;
      // Fail closed if any candidate file entry is a symlink/reparse point.
      if(e.isSymbolicLink()||!e.isFile())return null;
      eligible.push(e);
    }
    if(!eligible.length||eligible.length>DIR_FILES)return null;
    const files=[];let total=0;
    for(const e of eligible){
      const file=path.win32.join(dir.path,e.name);
      if(!validRead({file,startLine:1,maxLines:120}))return null;
      const initial=inspect(file);
      if(!initial||initial.stat.nlink!==1||!initial.stat.ino||!initial.stat.dev)return null;
      const fd=fs.openSync(file,'r');
      let bytes;
      try{
        const before=fs.fstatSync(fd);
        const matches=x=>x.isFile()&&x.nlink===1&&x.dev===initial.stat.dev&&
          x.ino===initial.stat.ino&&x.size===initial.stat.size&&x.mtimeMs===initial.stat.mtimeMs;
        if(!matches(before))return null;
        bytes=fs.readFileSync(fd);
        const after=fs.fstatSync(fd);
        if(!matches(after)||bytes.length!==before.size)return null;
        if(!samePath(path.win32.normalize(fs.realpathSync.native(file)),file))return null;
      }finally{fs.closeSync(fd);}
      const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))return null;
      total+=bytes.length;
      if(total>DIR_BYTES)return null;
      files.push({file,bytes:bytes.length,sha256:DIGEST(bytes),dev:String(initial.stat.dev),ino:String(initial.stat.ino)});
    }
    const recheckedDir=directoryIdentity(raw,{userProfile});
    if(!recheckedDir||JSON.stringify(recheckedDir)!==JSON.stringify(dir))return null;
    return {dir,files,total};
  }catch{return null;}
}

function createTaskReadGrants({approve=requestLocalApproval,
  approveDirectory=prompt=>requestExactApproval(prompt,'read_directory'),
  now=()=>performance.now(),random=randomBytes,userProfile}={}){
  const active=new Map();
  let authorizing=false,pendingCount=0,epoch=0;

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
    if(['preview_directory','start_directory'].includes(args.action)){
      if(Object.keys(args).sort().join(',')!=='action,directory')
        return result('BLOCKED','invalid_request');
      const raw=args.directory,plan=directoryPlan(raw,{userProfile});
      if(!plan)return result('BLOCKED','invalid_or_unsafe_directory_plan');
      const digest=DIGEST(canonicalPlanJson(plan));
      const fields={
        scope:'CONTENT_PINNED_DIRECTORY_FILES',
        planDigest:digest,
        readCount:plan.files.length,
        totalSourceBytes:plan.total,
        ttlMs:DIR_TTL_MS,
        maxUses:DIR_USES
      };
      if(args.action==='preview_directory'){
        return result('PREPARED',null,{...fields,requiresLocalApproval:true,willExecute:false});
      }
      if(authorizing)return result('BLOCKED','grant_approval_busy');
      retireExpired();
      if(active.size+pendingCount>=MAX_GRANTS)return result('BLOCKED','read_grant_capacity');
      const prompt=[
        'Maple requests Rank 1 disclosure of the current text in these exact immediate files.',
        'Directory: '+plan.dir.path,
        'No subdirectories, JSON/YAML, new/changed files, binary data or command execution. File contents may contain private information despite filename screening; approve only if all listed content can be shared.',
        ...plan.files.map((f,i)=>String(i+1)+'. '+path.win32.basename(f.file)+' ('+f.bytes+' bytes) SHA256 '+f.sha256),
        'Up to 120 bounded reads of any line range in these files for 30 minutes. This is a gateway-scoped bearer grant (requester identity NOT_ATTESTED), not per-chat isolation. Revoke anytime.',
        'Scope SHA-256: '+digest
      ].join('\n');
      if(prompt.length>12000)return result('BLOCKED','grant_preview_too_large');
      authorizing=true;pendingCount++;const generation=epoch;let decision;
      try{decision=await approveDirectory(prompt);}
      catch{decision={status:'BLOCKED'};}
      finally{authorizing=false;pendingCount--;}
      if(decision?.status==='DENIED')return result('DENIED','owner_declined',{granted:false});
      if(decision?.status!=='APPROVED')return result('BLOCKED',decision?.reason==='owner_approval_timed_out'?'owner_approval_timed_out':'local_approval_unavailable',{granted:false});
      if(generation!==epoch)return result('BLOCKED','grant_revoked_during_approval',{granted:false});
      const rechecked=directoryPlan(raw,{userProfile});
      if(!rechecked||DIGEST(canonicalPlanJson(rechecked))!==digest){
        return result('BLOCKED','read_plan_changed_after_approval',{granted:false});
      }
      retireExpired();
      if(active.size+pendingCount>=MAX_GRANTS)return result('BLOCKED','read_grant_capacity',{granted:false});
      const grantId=random(32).toString('hex');
      if(!TOKEN.test(grantId)||active.has(grantId))return result('UNKNOWN','grant_id_unavailable');
      active.set(grantId,{directory:rechecked,expiresAt:now()+DIR_TTL_MS,remaining:DIR_USES});
      return result('GRANTED',null,{
        ...fields,
        grantId,
        files:rechecked.files.map(f=>({file:f.file,sha256:f.sha256,bytes:f.bytes})),
        expiresInMs:DIR_TTL_MS,
        remainingUses:DIR_USES,
        requesterIdentity:'NOT_ATTESTED',
        commandsAllowed:false
      });
    }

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
      retireExpired();
      if(active.size+pendingCount>=MAX_GRANTS)return result('BLOCKED','read_grant_capacity');
      authorizing=true;pendingCount++;
      const generation=epoch;
      let decision;
      try{decision=await approve(description);}catch{decision={status:'BLOCKED'};}
      finally{authorizing=false;pendingCount--;}
      if(decision?.status==='DENIED')return result('DENIED','owner_declined',{granted:false});
      if(decision?.status!=='APPROVED')return result('BLOCKED',decision?.reason==='owner_approval_timed_out'?'owner_approval_timed_out':'local_approval_unavailable',{granted:false});
      if(generation!==epoch)return result('BLOCKED','grant_revoked_during_approval',{granted:false});
      const rechecked=makePlan(args.reads);
      if(!rechecked||DIGEST(JSON.stringify(rechecked))!==digest)
        return result('BLOCKED','read_plan_changed_after_approval',{granted:false});
      retireExpired();
      if(active.size+pendingCount>=MAX_GRANTS)return result('BLOCKED','read_grant_capacity',{granted:false});
      const grantId=random(32).toString('hex');
      if(!TOKEN.test(grantId)||active.has(grantId))return result('UNKNOWN','grant_id_unavailable');
      active.set(grantId,{plan:rechecked,expiresAt:now()+MAX_TTL_MS,
        remaining:MAX_USES});
      return result('GRANTED',null,{grantId,planDigest:digest,
        readCount:plan.length,expiresInMs:MAX_TTL_MS,remainingUses:MAX_USES,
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
    return result('ACTIVE',null,{
      remainingUses:grant.remaining,
      expiresInMs:Math.max(0,grant.expiresAt-now()),
      readCount:grant.directory?grant.directory.files.length:grant.plan.length,
      scope:grant.directory?'CONTENT_PINNED_DIRECTORY_FILES':'EXACT_APPROVED_READ_WINDOWS_ONLY',
      commandsAllowed:false
    });
  }

  function consume(grantId,{file,startLine,maxLines,bytes,stat}){
    if(typeof grantId!=='string'||!TOKEN.test(grantId)||
      typeof file!=='string'||!Buffer.isBuffer(bytes))return false;
    retireExpired();
    const grant=active.get(grantId);
    if(!grant)return false;
    const digest=DIGEST(bytes);
    if(grant.directory){
      // Verify against the fd-derived stat passed from host-file-read.cjs (no path reopen).
      if(!stat||stat.nlink!==1||!stat.dev||!stat.ino)return false;
      const d=grant.directory;
      if(!samePath(path.win32.dirname(file),d.dir.path))return false;
      const currentDir=directoryIdentity(d.dir.path,{userProfile});
      if(!currentDir||currentDir.path!==d.dir.path||currentDir.dev!==d.dir.dev||currentDir.ino!==d.dir.ino)return false;
      const record=d.files.find(x=>samePath(x.file,file));
      if(!record||record.bytes!==bytes.length||record.sha256!==digest||
         record.dev!==String(stat.dev)||record.ino!==String(stat.ino))return false;
      grant.remaining--;
      if(grant.remaining===0)active.delete(grantId);
      return true;
    }
    const record=grant.plan.find(x=>x.file.toLowerCase()===file.toLowerCase()&&
      x.startLine===startLine&&x.maxLines===maxLines&&
      x.bytes===bytes.length&&x.sha256===digest);
    if(!record)return false;
    grant.remaining--;
    if(grant.remaining===0)active.delete(grantId);
    return true;
  }

  function revokeAll(){epoch++;active.clear();}
  function status(){
    retireExpired();
    return {
      activeGrants:active.size,
      pendingGrants:pendingCount,
      pending:authorizing,
      directoryGrants:[...active.values()].filter(g=>g.directory).length,
      scope:'EXACT_APPROVED_READ_WINDOWS_AND_CONTENT_PINNED_DIRECTORY_FILES'
    };
  }
  return Object.freeze({act,consume,revokeAll,status});
}

module.exports={
  createTaskReadGrants,makePlan,directoryIdentity,directoryPlan,
  isAllowedAntigravityBrainDir,canonicalPlanJson,
  MAX_READS,MAX_TTL_MS,MAX_USES,DIR_FILES,DIR_ENTRIES,DIR_BYTES,DIR_TTL_MS,DIR_USES,MAX_GRANTS
};
