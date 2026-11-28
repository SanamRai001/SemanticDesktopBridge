'use strict';
// Optional advisory concurrency for exact owner-approved generic CLI launches.
// Arbitrary executables are NOT sandboxed. CWD and shared claims are a
// scheduling contract, not a permission boundary. No Rank 2 shell authority.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {createCooperativePlanner,parseScheduling}=require('./cooperative-dev-scheduling.cjs');
const {executablePin}=require('./exact-launch-approvals.cjs');
const sha=s=>createHash('sha256').update(s).digest('hex');
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const blocked=reason=>({schema:'maple.host-job/0.1',status:'BLOCKED',reason});
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function canonical(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.startsWith('\\\\')||/[\0-\x1f]/.test(dir))throw Error('cooperative_directory_unverified');
 const s=fs.lstatSync(dir),real=fs.realpathSync.native(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||!same(real,path.resolve(dir)))throw Error('cooperative_directory_unverified');
 return real;
}
function gitIdentity(cwd){
 const allow=new Set(['path','pathext','systemroot','windir','systemdrive','comspec','home','userprofile','homedrive','homepath','appdata','localappdata','temp','tmp','programfiles','programfiles(x86)','programw6432']);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allow.has(k.toLowerCase())));
 const r=spawnSync('git',['-C',cwd,'rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir'],{encoding:'utf8',windowsHide:true,shell:false,timeout:4000,maxBuffer:8192,env:{...env,LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1'}});
 if(r.error||r.signal)throw Error('cooperative_git_identity_unverified');
 if(r.status===128&&/^fatal: not a git repository(?: |\r?\n|$)/.test(r.stderr??''))return {root:cwd,common:cwd};
 if(r.status!==0)throw Error('cooperative_git_identity_unverified');
 const lines=r.stdout.trim().split(/\r?\n/);if(lines.length!==2)throw Error('cooperative_git_identity_unverified');
 const root=canonical(path.normalize(lines[0])),common=canonical(path.normalize(lines[1]));
 const rel=path.relative(root,cwd);
 if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep))throw Error('cooperative_git_root_mismatch');
 return {root,common};
}
function createGenericCliCooperation({scheduler,approve,enabled=false,identify=gitIdentity,pin=executablePin}={}){
 if(typeof scheduler?.startScopedCheck!=='function'||typeof scheduler?.handle!=='function'||typeof approve!=='function'||typeof enabled!=='boolean'||typeof identify!=='function'||typeof pin!=='function')throw Error('trusted_generic_cooperation_dependencies_required');
 const planner=createCooperativePlanner({enabled});
 function plan(core,scheduling){
  const cwd=canonical(core.cwd),identity=identify(cwd);
  const root=canonical(identity.root),common=canonical(identity.common);
  return {cwd,root,common,resources:planner.resolve({root},scheduling,()=>common)};
 }
 async function handle(input){
  if(input?.action!=='start'||!Object.hasOwn(input,'scheduling'))return scheduler.handle(input);
  if(!enabled)return blocked('generic_cooperative_not_enabled');
  if(!plain(input)||Object.keys(input).some(k=>!['action','program','args','cwd','timeoutMs','requestKey','approvalMode','scheduling'].includes(k))||
     (input.approvalMode!==undefined&&input.approvalMode!=='once')||!(/^[a-f0-9]{32,64}$/).test(input.requestKey??''))return blocked('invalid_generic_cooperative_request');
  const {scheduling,approvalMode,...job}=input;
  if(typeof job.program!=='string'||!path.isAbsolute(job.program)||!Array.isArray(job.args)||!job.args.every(x=>typeof x==='string')||!Number.isSafeInteger(job.timeoutMs)||job.timeoutMs<1000)return blocked('invalid_generic_cooperative_request');
  // Freeze a copy of caller data before any awaits.
  const schedule=structuredClone(scheduling),core=Object.freeze({...job,args:Object.freeze([...job.args])});
  const explain=(stage,reason)=>({...blocked('generic_cooperative_scope_unverified'),scopeFailure:{stage,reason},dispatchAttempted:false,requiresScopeCorrection:true,guidance:stage==='SCHEDULING'?'Use mode cooperative and valid resource labels (e.g. tcp-port:5173, group:render); no raw Windows paths or arbitrary claim types.':stage==='WORKING_DIRECTORY'?'Use an existing absolute canonical local directory, not a symlink, network path or missing path.':stage==='GIT_IDENTITY'?'Verify the checkout and Git common directory. For unknown dependencies or unverifiable scope use the existing exclusive route only when authorized.':'Reduce declared resources or choose an appropriate verified checkout; do not omit real shared dependencies.'});
  const known=new Set(['invalid_cooperative_resource','invalid_cooperative_port','invalid_cooperative_scheduling','duplicate_cooperative_resource','cooperative_directory_unverified','cooperative_git_identity_unverified','cooperative_git_root_mismatch','cooperative_identity_unverified','cooperative_resource_limit']);
  const reason=e=>known.has(e?.message)?e.message:'scope_identity_unverified';
  try{parseScheduling(schedule)}catch(e){return explain('SCHEDULING',reason(e))}
  try{canonical(core.cwd)}catch(e){return explain('WORKING_DIRECTORY',reason(e))}
  let scope;try{scope=plan(core,schedule)}catch(e){const r=reason(e);return explain(r.startsWith('cooperative_git_')?'GIT_IDENTITY':r==='cooperative_resource_limit'?'RESOURCE_LIMIT':'SCOPE_IDENTITY',r)}
  const specHash=sha(JSON.stringify(core)),scopeHash=sha(JSON.stringify(scope));
  return scheduler.startScopedCheck(core,async launch=>{
   let before;try{before=await pin(core.program,core.cwd)}catch{return blocked('cooperative_executable_unverified')}
   if(typeof before!=='string'||!before)return blocked('cooperative_executable_unverified');
   const prompt='Maple exact cooperative CLI launch (Rank 4, one use).\n'
    +'This command may run alongside other jobs. The working directory and declared shared resources are ADVISORY, NOT a sandbox. '
    +'Only approve if the command and its descendants will respect the declared scope. Unknown dependencies, global changes, desktop input, and destructive or production operations must use exclusive scheduling.\n'
    +'Program: '+core.program+'\nArguments: '+JSON.stringify(core.args)+'\nWorking directory: '+scope.cwd+'\nProject scope: '+scope.root
    +'\nShared resources: '+JSON.stringify(schedule.sharedResources)+'\nMaximum duration: '+core.timeoutMs+'ms\nRequest SHA-256: '+specHash+'\nScope SHA-256: '+scopeHash;
   let gate;try{gate=await approve(prompt,'exact_launch')}catch{return blocked('fresh_local_approval_required')}
   if(gate?.status!=='APPROVED')return gate?.status==='DENIED'?{status:'DENIED',reason:'owner_declined'}:blocked('fresh_local_approval_required');
   try{
    const after=await pin(core.program,core.cwd);
    if(after!==before||sha(JSON.stringify(plan(core,schedule)))!==scopeHash||sha(JSON.stringify(core))!==specHash)return blocked('cooperative_scope_changed_after_approval');
   }catch{return blocked('cooperative_scope_changed_after_approval')}
   return launch();
  },scope.resources,'generic');
 }
 return Object.freeze({handle});
}
// Installed gateway already accepts scheduling on host_job; keep schema and
// exact approval mode. Only generic start requests with explicit scheduling
// take this new path. No change to queued typed jobs or worker records.
function patchGateway(s){
 const a="const longJob=devJob?require('./queued-dev-integration.cjs').wrapRoute(require('./durable-dev-check.cjs').attachDevCheckRoute(baseLongJob,devJob),waitingQueue):baseLongJob;";
 if(typeof s!=='string'||s.split(a).length!==2)throw Error('generic_cooperative_anchor_drift');
 const capacity="...require('./parallel-job-scheduler.cjs').readLocalJobCapacity()}";
 if(s.split(capacity).length!==2)throw Error('generic_fairness_capacity_anchor_drift');
 s=s.replace(capacity,()=>"...require('./parallel-job-scheduler.cjs').readLocalJobCapacity(),genericAdmission:()=>waitingQueue?.genericAdmission()??null}");
 return s.replace(a,()=>a+"\nconst genericCooperation=baseLongJob&&durableEnabled?require('./generic-cli-cooperation.cjs').createGenericCliCooperation({scheduler:baseLongJob,approve:requestLocalApproval,enabled:cooperativePlanner.enabled}):null;\nconst jobRoute=input=>genericCooperation&&input?.action==='start'&&Object.hasOwn(input,'scheduling')?genericCooperation.handle(input):longJob.handle(input);")
 .replace("r.status==='OK'?longJob.handle(r.args):r","r.status==='OK'?jobRoute(r.args):r")
 .replace("no automatic prompts or raw CLI queue;","no automatic prompts or raw CLI queue; generic start with cooperative scheduling is advisory, exact one-use local approval only; omit scheduling for exclusive CLI;");
}
module.exports={createGenericCliCooperation,gitIdentity,patchGateway};
