'use strict';
// W1-A low-friction policy for tightly identified commands, not a Windows sandbox.
// No remote "approved" flags. Unknown programs and interpreters remain consent-gated.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const SCHEMA='maple.command-policy/0.1';
const TTL_MS=20*60*1000,MAX_REPEATS=8,MAX_FILES=400,MAX_BYTES=8*1024*1024;
const hash=x=>createHash('sha256').update(x).digest('hex');
const lower=x=>path.normalize(x).toLowerCase();
const equal=(a,b)=>lower(a)===lower(b);
function directory(pathname){
 try{const s=fs.lstatSync(pathname);return s.isDirectory()&&
  !s.isSymbolicLink()&&equal(fs.realpathSync.native(pathname),pathname)}
 catch{return false}
}
function codeSnapshot(root){
 // Fail closed if the project source changes, uses symlinks or exceeds budgets.
 if(!directory(root))return null;
 const selected=['scripts','tools/maple-mcp/lib','tools/maple-mcp/test'];
 const h=createHash('sha256');
 let fileCount=0,total=0;
 for(const rel of selected){
  const dir=path.join(root,...rel.split('/'));
  if(!directory(dir))return null;
  const todo=[dir];
  while(todo.length){
   const current=todo.pop();
   for(const entry of fs.readdirSync(current,{withFileTypes:true})){
    if(entry.isSymbolicLink())return null;
    const f=path.join(current,entry.name);
    if(entry.isDirectory()){
     if(entry.name==='node_modules'||!directory(f))return null;
     todo.push(f);
    }else if(entry.isFile()&&/\.(?:cjs|mjs|js|json)$/i.test(entry.name)){
     const stat=fs.lstatSync(f);
     if(stat.isSymbolicLink()||stat.size>524288||
       !equal(fs.realpathSync.native(f),f))return null;
     fileCount++;total+=stat.size;
     if(fileCount>MAX_FILES||total>MAX_BYTES)return null;
     const raw=fs.readFileSync(f);
     if(raw.length!==stat.size)return null;
     h.update(path.relative(root,f).replace(/\\/g,'/')).update('\0')
      .update(hash(raw)).update('\0');
    }
   }
  }
 }
 return fileCount>0?h.digest('hex'):null;
}
function permittedNodeTest(a){
 if(!Array.isArray(a.args)||a.args[0]!=='--test'||
    a.args.length<2||a.args.length>7)return false;
 return a.args.slice(1).every(x=>typeof x==='string'&&
  /^tools\/maple-mcp\/test\/[a-z0-9][a-z0-9-]*\.test\.cjs$/i.test(x)&&
  fs.existsSync(path.join(a.cwd,...x.split('/'))));
}
function createCommandPolicy({now=()=>performance.now(),
 roots=[process.env.MAPLE_DEFAULT_REPO,path.resolve(__dirname,'../../../..')].filter(Boolean),
 snapshot=codeSnapshot}={}){
 const trusted=new Map();
 const canonicalNode=process.execPath;
 const git=path.join(process.env.ProgramFiles||'C:\\Program Files','Git','cmd','git.exe');
 function decide(a){
  const file=a.program,argv=a.args,cwd=a.cwd;
  if(!file||!cwd||!Array.isArray(argv))return {mode:'ASK',reason:'invalid_identity'};
  const id=hash(JSON.stringify([lower(file),lower(cwd),argv,a.timeoutMs]));
  // Autopermission only for intrinsically fixed diagnostics with no script args.
  if(equal(file,canonicalNode)&&argv.length===1&&argv[0]==='--version')
    return {mode:'AUTO',id,reason:'fixed_node_version'};
  if(equal(file,git)&&argv.length===1&&argv[0]==='--version')
    return {mode:'AUTO',id,reason:'fixed_git_version'};
  // This command is limited to a known, previously reviewed W1 test runner:
  // a single owner click trusts the exact invocation + current code snapshot.
  if(equal(file,canonicalNode)&&roots.some(root=>equal(root,cwd))&&
     permittedNodeTest(a)){
   const sourceSignature=snapshot(cwd);
   if(!sourceSignature)return {mode:'ASK',id,reason:'unverified_project_source'};
   const signature=hash(id+'\0'+sourceSignature);
   const record=trusted.get(signature),time=now();
   if(record && record.expiresAt>time && record.remaining>0){
    return {mode:'REUSE',id,signature,reason:'exact_source_pinned_test',
      remainingUses:record.remaining};
   }
   return {mode:'ASK_REUSABLE',id,signature,
     reason:'exact_source_pinned_test',ttlMs:TTL_MS,maxUses:MAX_REPEATS};
  }
  return {mode:'ASK',id,reason:'unclassified_command'};
 }
 function approveCompleted(a,previous){
  const nowState=decide(a);
  if(previous?.mode!=='ASK_REUSABLE'||
     nowState.signature!==previous.signature||
     !['ASK_REUSABLE','REUSE'].includes(nowState.mode))return false;
  trusted.set(previous.signature,{expiresAt:now()+TTL_MS,remaining:MAX_REPEATS});
  return true;
 }
 function consumeReuse(a,previous){
  if(previous?.mode!=='REUSE')return false;
  const next=decide(a);
  if(next.mode!=='REUSE'||next.signature!==previous.signature)return false;
  const item=trusted.get(next.signature);
  if(!item||item.remaining<1)return false;
  item.remaining--;
  if(item.remaining===0)trusted.delete(next.signature);
  return true;
 }
 function status(){
  const t=now();let active=0;
  for(const [id,r]of trusted){
   if(r.expiresAt<=t||r.remaining<=0)trusted.delete(id);
   else active++;
  }
  return {schema:SCHEMA,status:'ACTIVE',activeGrants:active,
    autoActions:['node_version','git_version'],ttlMs:TTL_MS,
    maxUses:MAX_REPEATS,hostEnforcement:'NOT_ATTESTED'};
 }
 function revokeAll(){const revoked=trusted.size;trusted.clear();
  return {schema:SCHEMA,status:'REVOKED',revoked};}
 return Object.freeze({decide,approveCompleted,consumeReuse,status,revokeAll});
}
module.exports={createCommandPolicy,codeSnapshot,TTL_MS,MAX_REPEATS};
