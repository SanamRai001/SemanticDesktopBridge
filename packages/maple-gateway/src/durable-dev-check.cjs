'use strict';
// Typed developer-job admission and local worker entry. Not a shell or sandbox.
// Only the gateway's trusted dispatcher can call startScopedCheck's continuation.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {readLocalLimits}=require('./durable-job-limits.cjs');
const SCHEMA='maple.dev-job-plan/1';
const ID=/^[a-z0-9][a-z0-9_-]{0,89}$/;
const KEY=/^[a-f0-9]{32,64}$/;
const HASH=/^[a-f0-9]{64}$/;
const HEAD=/^[a-f0-9]{40}$/;
const SCRIPTS=Object.freeze(['test','lint','typecheck','build','test:unit','test:ci']);
const CWDS=Object.freeze(['.','apps/web','apps/api']);
const PROTECTED=new Set(['main','master','production','release']);
const blockedSegments=new Set(['.git','.ssh','node_modules','dist','build','coverage','.aws','secrets','credentials']);
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const sha=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const blocked=reason=>({schema:'maple.dev-job/0.1',status:'BLOCKED',reason});
const safeRel=p=>typeof p==='string'&&p.length>0&&p.length<=240&&!/[:\\\0*?"<>|]/.test(p)&&
 !p.startsWith('/')&&p.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!x.endsWith('.')&&
 !blockedSegments.has(x.toLowerCase())&&!/(secret|credential|password|token|api[-_]?key|private[-_]?key)/i.test(x));
function checkedDir(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))throw Error('invalid_directory');
 const st=fs.lstatSync(dir);
 if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(dir),path.resolve(dir)))throw Error('unsafe_directory');
 return path.resolve(dir);
}
function checkedFile(file,max){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size>max||
    !same(fs.realpathSync.native(file),path.resolve(file)))throw Error('unsafe_source_file');
 const buf=fs.readFileSync(file);
 if(buf.length!==st.size)throw Error('source_changed');
 return buf;
}
function decodeRequest(input,maxJobMs){
 if(!plain(input))throw Error('invalid_dev_job_request');
 const repo=input.repo??'maple';
 if(typeof repo!=='string'||!ID.test(repo)||!Number.isInteger(input.timeoutMs)||
    input.timeoutMs<1000||input.timeoutMs>maxJobMs||typeof input.requestKey!=='string'||!KEY.test(input.requestKey))
  throw Error('invalid_dev_job_request');
 let check,allowed;
 if(input.operation==='node_test'){
  allowed=['repo','operation','path','timeoutMs','requestKey'];
  if(!safeRel(input.path)||!/\.(cjs|mjs|js)$/i.test(input.path))throw Error('invalid_test_path');
  check={repo,operation:'node_test',path:input.path};
 }else if(input.operation==='npm_script'){
  allowed=['repo','operation','cwd','script','timeoutMs','requestKey'];
  if(!CWDS.includes(input.cwd)||!(typeof input.script==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(input.script)))throw Error('invalid_npm_check');
  check={repo,operation:'npm_script',cwd:input.cwd,script:input.script};
 }else throw Error('unsupported_dev_job_operation');
 if(Object.keys(input).some(k=>!allowed.includes(k)))throw Error('unexpected_dev_job_field');
 return Object.freeze({check:Object.freeze(check),timeoutMs:input.timeoutMs,requestKey:input.requestKey});
}
function sourceFor(root,check){
 if(check.operation==='node_test')return {file:path.resolve(root,...check.path.split('/')),max:512*1024,cwd:root};
 const cwd=check.cwd==='.'?root:checkedDir(path.resolve(root,...check.cwd.split('/')));
 return {file:path.join(cwd,'package.json'),max:256*1024,cwd};
}
function safeRemoteMatch(raw,expected){
 try{
  const u=new URL(raw.startsWith('git@github.com:')?'https://github.com/'+raw.slice('git@github.com:'.length):raw);
  return ['https:','ssh:'].includes(u.protocol)&&u.hostname.toLowerCase()==='github.com'&&
   (u.username===''||(u.protocol==='ssh:'&&u.username==='git'))&&!u.password&&
   ('github.com'+u.pathname.replace(/\.git$/,'').replace(/\/$/,'')).toLowerCase()===expected.toLowerCase();
 }catch{return false}
}
function localGitEnvironment(){
 const allowed=new Set(['path','pathext','systemroot','windir','systemdrive','comspec','home','userprofile','homedrive','homepath','appdata','localappdata','temp','tmp','programfiles','programfiles(x86)','programw6432']);
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>allowed.has(key.toLowerCase())));
 return {...env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_PAGER:'cat'};
}
function git(root,args){
 const r=spawnSync('git',['-C',root,...args],{encoding:'utf8',shell:false,windowsHide:true,timeout:4000,maxBuffer:8192,
  env:localGitEnvironment()});
 if(r.status!==0||r.error||r.signal||typeof r.stdout!=='string')throw Error('repo_identity_unverified');
 return r.stdout.trim();
}
function verifyIdentity(plan){
 const top=git(plan.root,['rev-parse','--show-toplevel']).replaceAll('/',path.sep);
 if(!same(path.resolve(top),plan.root)||git(plan.root,['branch','--show-current'])!==plan.branch||
    git(plan.root,['rev-parse','HEAD'])!==plan.head)throw Error('repo_identity_changed');
 if(plan.expectedRemote!==null&&!safeRemoteMatch(git(plan.root,['remote','get-url','origin']),plan.expectedRemote))
  throw Error('remote_identity_changed');
}
function npmCli(){
 // Resolve the Node installation's own npm entry, not a caller-selected .cmd,
 // shell string, global package, or executable supplied by a remote caller.
 const file=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 let bytes;
 try{bytes=checkedFile(file,1024*1024)}catch{throw Error('node_installation_npm_cli_unavailable')}
 return {file,sha256:sha(bytes)};
}
function makePlan(parsed,target,repoConfig){
 const check=parsed.check;
 if(!plain(target)||target.name!=='maple_dev_check'||target.id!==check.repo||
    target.action!=='tests.run'||target.kind!=='test'||typeof target.branch!=='string'||!target.branch||
    PROTECTED.has(target.branch.toLowerCase())||!HEAD.test(target.head??'')||!HASH.test(target.codePin??''))
  throw Error('rank_target_preflight_failed');
 if(!plain(repoConfig?.repositories)||!Object.hasOwn(repoConfig.repositories,check.repo))throw Error('repo_not_registered');
 const info=repoConfig.repositories[check.repo];
 const root=checkedDir(info.path);
 if(!fs.existsSync(path.join(root,'.git')))throw Error('repo_not_git_checkout');
 const expectedRemote=info.expectedRemote??null;
 if(expectedRemote!==null&&(typeof expectedRemote!=='string'||!/^github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/i.test(expectedRemote)))
  throw Error('invalid_expected_remote');
 const source=sourceFor(root,check);
 const bytes=checkedFile(source.file,source.max);
 if(sha(bytes)!==target.codePin)throw Error('source_changed_after_preflight');
 let npm=null;
 if(check.operation==='npm_script'){
  const manifest=JSON.parse(bytes.toString('utf8'));
  if(!plain(manifest.scripts)||!Object.hasOwn(manifest.scripts,check.script)||typeof manifest.scripts[check.script]!=='string'||!manifest.scripts[check.script].trim())
   throw Error('npm_script_missing');
  npm=npmCli();
 }
 const plan={schema:SCHEMA,check,root,branch:target.branch,head:target.head,codePin:target.codePin,
  expectedRemote,npm,runnerSha:sha(checkedFile(__filename,512*1024))};
 return Object.freeze(plan);
}
function verifyPlan(plan,{identity=true}={}){
 if(!plain(plan)||Object.keys(plan).sort().join(',')!==['schema','check','root','branch','head','codePin','expectedRemote','npm','runnerSha'].sort().join(',')||
    plan.schema!==SCHEMA||!HEAD.test(plan.head??'')||!HASH.test(plan.codePin??'')||
    !HASH.test(plan.runnerSha??'')||typeof plan.branch!=='string'||!plan.branch||
    PROTECTED.has(plan.branch.toLowerCase())||
    (plan.expectedRemote!==null&&(typeof plan.expectedRemote!=='string'||!/^github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/i.test(plan.expectedRemote))))
  throw Error('invalid_dev_job_plan');
 const parsed=decodeRequest({...plan.check,timeoutMs:1000,requestKey:'a'.repeat(32)},1000);
 if(!same(checkedDir(plan.root),plan.root))throw Error('repo_identity_changed');
 if(!fs.existsSync(path.join(plan.root,'.git')))throw Error('repo_not_git_checkout');
 if(sha(checkedFile(__filename,512*1024))!==plan.runnerSha)throw Error('runner_changed');
 const source=sourceFor(plan.root,parsed.check);
 const bytes=checkedFile(source.file,source.max);
 if(sha(bytes)!==plan.codePin)throw Error('approved_source_changed');
 let args;
 if(parsed.check.operation==='node_test'){
  if(plan.npm!==null)throw Error('invalid_dev_job_plan');
  args=['--test',source.file];
 }else{
  const installed=npmCli();
  if(!plain(plan.npm)||installed.file!==plan.npm.file||installed.sha256!==plan.npm.sha256)throw Error('npm_cli_changed');
  const manifest=JSON.parse(bytes.toString('utf8'));
  if(!plain(manifest.scripts)||!Object.hasOwn(manifest.scripts,parsed.check.script)||typeof manifest.scripts[parsed.check.script]!=='string'||!manifest.scripts[parsed.check.script].trim())
   throw Error('npm_script_missing');
  args=[installed.file,'run',parsed.check.script];
 }
 if(identity)verifyIdentity(plan);
 return {program:process.execPath,args,cwd:source.cwd};
}
function createDurableDevCheck({manager,dispatcher,repoConfig,lookup,limits=readLocalLimits(),parallelPolicy=null,cooperativePlanner=null,waitingQueue=null,approveCustom=null}={}){
 if(typeof manager?.startScopedCheck!=='function'||typeof dispatcher?.dispatchCheckJob!=='function'||typeof lookup!=='function')
  throw TypeError('trusted_dev_job_dependencies_required');
 async function start(input,scheduling){
  let parsed,before,plan;
  try{
   parsed=decodeRequest(input,limits.maxJobMs);
   const custom=parsed.check.operation==='npm_script'&&!SCRIPTS.includes(parsed.check.script);
   before=lookup('maple_dev_check',parsed.check,repoConfig,{allowCustomNpm:custom});
   plan=makePlan(parsed,before,repoConfig);
   verifyPlan(plan);
  }catch(e){return blocked(/^[a-z0-9_]{1,80}$/.test(e.message)?e.message:'dev_job_preflight_failed')}
  const job=Object.freeze({action:'start',program:process.execPath,args:Object.freeze([__filename,JSON.stringify(plan)]),
   cwd:plan.root,timeoutMs:parsed.timeoutMs,requestKey:parsed.requestKey});
  if(parsed.check.operation==='npm_script'&&!SCRIPTS.includes(parsed.check.script)){
   if(scheduling!==undefined)return blocked('custom_npm_cooperative_not_supported');
   if(typeof approveCustom!=='function')return blocked('custom_npm_review_unavailable');
   let prompt;
   try{
    const source=sourceFor(plan.root,parsed.check),bytes=checkedFile(source.file,source.max);
    if(sha(bytes)!==plan.codePin)return blocked('target_changed_after_preflight');
    const scripts=JSON.parse(bytes.toString('utf8')).scripts;
    const lifecycle=[parsed.check.script,'pre'+parsed.check.script,'post'+parsed.check.script].filter(n=>Object.hasOwn(scripts,n)).map(n=>[n,scripts[n]]);
    if(lifecycle.some(([,v])=>typeof v!=='string')||JSON.stringify(lifecycle).length>12000)return blocked('custom_npm_preview_too_large');
    prompt='Maple custom npm script: exact one-run approval, not a reusable rank grant.\nRepository: '+plan.root+'\nBranch: '+plan.branch+'\nHEAD: '+plan.head+'\nPackage SHA-256: '+plan.codePin+'\nWorking directory: '+source.cwd+'\nScript and defined npm lifecycle hooks: '+JSON.stringify(lifecycle)+'\nTimeout: '+parsed.timeoutMs+' ms\nScripts can execute arbitrary code and call other scripts or programs. Approve only the intended local execution.';
   }catch{return blocked('custom_npm_preview_unverified')}
   // Use existing scheduler and worker, exclusive resources and exact approval.
   return manager.startScopedCheck(job,async launch=>{
    let gate;try{gate=await approveCustom(prompt,'exact_launch')}catch{return blocked('custom_npm_review_unavailable')}
    if(gate?.status==='DENIED')return {status:'DENIED',reason:'owner_declined'};
    if(gate?.status!=='APPROVED')return blocked('fresh_local_approval_required');
    try{
     const after=lookup('maple_dev_check',parsed.check,repoConfig,{allowCustomNpm:true}),current=repoConfig.repositories[parsed.check.repo];
     if(JSON.stringify(before)!==JSON.stringify(after)||!current||!same(checkedDir(current.path),plan.root)||(current.expectedRemote??null)!==plan.expectedRemote)return blocked('target_changed_after_approval');
     verifyPlan(plan);
    }catch{return blocked('target_changed_after_approval')}
    return launch();
   },null,'generic');
  }
  const resolveResources=()=>{
   const legacy=parallelPolicy?.resolve(plan)??null;
   if(!cooperativePlanner){if(scheduling!==undefined)throw Error('cooperative_scheduling_not_enabled');return legacy}
   return cooperativePlanner.resolve(plan,scheduling,()=>git(plan.root,['rev-parse','--path-format=absolute','--git-common-dir']),legacy);
  };
  let resources;try{resources=resolveResources()}catch(e){return blocked(/^[a-z0-9_]{1,80}$/.test(e.message)?e.message:'cooperative_identity_unverified')}
  const start=(queuedGrant,stillValid)=>manager.startScopedCheck(job,launch=>dispatcher.dispatchCheckJob(parsed.check,after=>{
   if(JSON.stringify(before)!==JSON.stringify(after))return blocked('target_changed_after_approval');
   try{
    const current=repoConfig.repositories[parsed.check.repo];
    if(!current||!same(checkedDir(current.path),plan.root)||(current.expectedRemote??null)!==plan.expectedRemote)
     throw Error('repo_registration_changed');
    verifyPlan(plan);
   }catch{return blocked('target_changed_after_approval')}
   // All checks are complete. Launch synchronously inside the dispatcher-owned
   // authorized invocation. No grant flag is serialized into the job.
    try{if(JSON.stringify(resolveResources())!==JSON.stringify(resources))return blocked('parallel_resource_contract_changed')}catch{return blocked('parallel_resource_contract_changed')}
   if(queuedGrant&&(!stillValid()||dispatcher.queueGrant()!==queuedGrant))return blocked('queue_launch_authorization_expired');
   return launch();
  },queuedGrant),resources);
  return require('./queued-dev-integration.cjs').submitTyped({queue:waitingQueue,dispatcher,job,resources,start});
 }
 return Object.freeze({start});
}
function runLocalPlan(raw){
 let target;
 try{
  if(typeof raw!=='string'||raw.length>16384)throw Error('invalid_dev_job_plan');
  target=verifyPlan(JSON.parse(raw));
 }catch(e){
  process.stderr.write('MAPLE_DEV_JOB_BLOCKED '+(/^[a-z0-9_]{1,80}$/.test(e.message)?e.message:'preflight_failed')+'\n');
  process.exitCode=2;return;
 }
 // The durable parent owns cancellation/deadline. No shell and no recursive MCP.
 const env={...process.env};
 for(const key of Object.keys(env))if(/(SECRET|PASSWORD|TOKEN|API_KEY|_PRIVATE_KEY|^MAPLE_DEV_.*APPROVED$)/i.test(key))delete env[key];
 const child=spawn(target.program,target.args,{cwd:target.cwd,env,stdio:'inherit',shell:false,windowsHide:true});
 child.once('error',()=>{process.stderr.write('MAPLE_DEV_JOB_SPAWN_FAILED\n');process.exitCode=2});
 child.once('close',(code,signal)=>{if(process.exitCode===2)return;process.exitCode=signal?1:(Number.isInteger(code)?code:1)});
}
if(require.main===module){
 if(process.argv.length!==3){process.stderr.write('MAPLE_DEV_JOB_INVALID_INVOCATION\n');process.exitCode=2}
 else runLocalPlan(process.argv[2]);
}
// Wrap only the new typed start mode. The original host-job manager remains
// the sole generic start/status/output/cancel route and owns the same job store.
function attachDevCheckRoute(manager,adapter){
 if(typeof manager?.handle!=='function'||typeof manager?.shutdown!=='function'||typeof adapter?.start!=='function')
  throw TypeError('trusted_dev_job_dependencies_required');
 async function handle(input){
  if(input?.action!=='start_dev')return manager.handle(input);
  if(!plain(input)||!['action,check,requestKey,timeoutMs','action,check,requestKey,scheduling,timeoutMs'].includes(Object.keys(input).sort().join(','))||
     !plain(input.check)||Object.keys(input.check).some(k=>!['repo','operation','path','cwd','script'].includes(k)))
   return blocked('invalid_dev_job_request');
  return adapter.start({...input.check,timeoutMs:input.timeoutMs,requestKey:input.requestKey},input.scheduling);
 }
 return Object.freeze({handle,shutdown:()=>manager.shutdown()});
}
module.exports={decodeRequest,makePlan,verifyPlan,createDurableDevCheck,attachDevCheckRoute,SCRIPTS,CWDS};
