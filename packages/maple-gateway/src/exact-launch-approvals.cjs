'use strict';
// Explicit owner opt-in for repeating one exact launch recipe. Not a sandbox,
// a read-only classifier, or a grant to run arbitrary commands in a directory.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sha=x=>createHash('sha256').update(x).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const valid=(n)=>Number.isSafeInteger(n)&&n>0;
async function executablePin(program,cwd){
 if(typeof program!=='string'||typeof cwd!=='string'||!path.isAbsolute(program)||!path.isAbsolute(cwd))throw Error('invalid_launch_paths');
 const real=await fs.promises.realpath(program),dir=await fs.promises.realpath(cwd);
 if(!same(real,path.resolve(program))||!same(dir,path.resolve(cwd)))throw Error('launch_path_alias');
 const st=await fs.promises.lstat(program,{bigint:true}),ds=await fs.promises.lstat(cwd,{bigint:true});
 if(!st.isFile()||st.isSymbolicLink()||!ds.isDirectory()||ds.isSymbolicLink())throw Error('invalid_launch_paths');
 const handle=await fs.promises.open(program,'r');
 const identical=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
 try{
  if(!identical(st,await handle.stat({bigint:true})))throw Error('executable_changed');
  const hash=createHash('sha256');
  for await(const chunk of handle.createReadStream({autoClose:false}))hash.update(chunk);
  if(!identical(st,await handle.stat({bigint:true}))||!identical(st,await fs.promises.lstat(program,{bigint:true})))throw Error('executable_changed');
  const latest=await fs.promises.lstat(cwd,{bigint:true});
  if(!latest.isDirectory()||latest.isSymbolicLink()||latest.dev!==ds.dev||latest.ino!==ds.ino||latest.birthtimeNs!==ds.birthtimeNs||
    !same(await fs.promises.realpath(cwd),dir)||!same(await fs.promises.realpath(program),real))throw Error('directory_changed');
  return JSON.stringify([real,dir,String(ds.dev),String(ds.ino),String(ds.birthtimeNs),hash.digest('hex')]);
 }finally{await handle.close()}
}
function createExactLaunchApprovals({approve,pin=executablePin,now=()=>performance.now(),ttlMs=1200000,maxUses=8}={}){
 if(typeof approve!=='function'||typeof pin!=='function'||typeof now!=='function'||!valid(ttlMs)||!valid(maxUses))throw TypeError('trusted_repeat_approval_dependencies_required');
 const grants=new Map();
 let generation=0,closed=false,pending=false;
 function purge(){const t=now();for(const [k,g]of grants)if(g.expires<=t||g.remaining<=0)grants.delete(k)}
 function signature(scope,core){
  if(!plain(scope)||!plain(core)||!['finite','service'].includes(scope.kind)||core.action!=='start'||
    typeof core.program!=='string'||typeof core.cwd!=='string'||!Array.isArray(core.args)||!core.args.every(a=>typeof a==='string')||
    !Number.isSafeInteger(core.timeoutMs)||core.timeoutMs<1000)throw Error('invalid_repeat_recipe');
  // Scope is constructed only by trusted adapters, not accepted from MCP.
  return sha(JSON.stringify([scope,core.program,core.args,core.cwd,core.timeoutMs]));
 }
 async function authorize(prompt,core,scope){
  if(closed)return {status:'BLOCKED',reason:'repeat_approval_closed'};
  const epoch=generation;
  let identity,recipe;
  try{recipe=signature(scope,core);identity=await pin(core.program,core.cwd)}catch{return {status:'BLOCKED',reason:'repeat_launch_identity_unverified'}}
  if(closed||epoch!==generation)return {status:'BLOCKED',reason:'repeat_approval_revoked'};
  if(typeof identity!=='string'||!identity)return {status:'BLOCKED',reason:'repeat_launch_identity_unverified'};
  const key=sha(recipe+'\0'+identity);
  purge();
  const cached=grants.get(key);
  if(cached){
   cached.remaining--;
   if(cached.remaining<=0)grants.delete(key);
   return {status:'APPROVED',mode:'REUSE_EXACT_LAUNCH'};
  }
  if(pending)return {status:'BLOCKED',reason:'repeat_approval_pending'};
  pending=true;
  try{
   const gate=await approve('Maple REUSABLE launch approval (not one-time).\nAuthorize this exact executable, argument list, directory, lifecycle and deadline, plus up to '+maxUses+
    ' additional identical launches within '+Math.ceil(ttlMs/60000)+' minutes?\nExecutable bytes and directory identity are rechecked. Project scripts, dependencies and other files can change. This is not a sandbox or a read-only guarantee. Use separate one-time approval for destructive, publication and production actions.\n\n'+prompt,'repeat_recipe');
   if(gate?.status!=='APPROVED')return gate;
   if(closed||generation!==epoch)return {status:'BLOCKED',reason:'repeat_approval_revoked'};
   let current;
   try{current=await pin(core.program,core.cwd)}catch{return {status:'BLOCKED',reason:'repeat_launch_identity_unverified'}}
   if(closed||generation!==epoch||current!==identity||signature(scope,core)!==recipe)return {status:'BLOCKED',reason:'repeat_launch_changed_after_approval'};
   grants.set(key,{expires:now()+ttlMs,remaining:maxUses});
   return {status:'APPROVED',mode:'APPROVED_EXACT_LAUNCH_REUSE'};
  }finally{pending=false}
 }
 function status(){purge();return {status:'ACTIVE',activeGrants:grants.size,persistence:'PROCESS_ONLY',ttlMs,maxAdditionalUses:maxUses,scope:'EXACT_OWNER_APPROVED_LAUNCH_RECIPE',sourceTreePinned:false}}
 function revokeAll(){const revoked=grants.size;generation++;grants.clear();return {status:'REVOKED',revoked}}
 function shutdown(){closed=true;return revokeAll()}
 return Object.freeze({authorize,status,revokeAll,shutdown});
}
module.exports={createExactLaunchApprovals,executablePin};
