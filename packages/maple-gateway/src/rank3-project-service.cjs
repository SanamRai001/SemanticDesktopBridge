'use strict';
// One dynamically reviewed project service recipe at a time. Reuse the
// existing reviewed-service boundary and durable manager, not a second launcher.
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const sha=x=>createHash('sha256').update(x).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const blocked=reason=>({status:'BLOCKED',reason});
const NAME=/^[a-z0-9][a-z0-9_-]{0,79}$/;
const fields=['action','name','repo','projectCwd','script','requestKey','timeoutMs','readiness'];
function directory(p){
 if(typeof p!=='string'||!path.isAbsolute(p)||p.startsWith('\\\\')||!same(path.resolve(p),p))throw Error('unsafe_project_directory');
 const s=fs.lstatSync(p);
 if(!s.isDirectory()||s.isSymbolicLink()||!same(fs.realpathSync.native(p),p))throw Error('unsafe_project_directory');
 return p;
}
function filePin(p,max=1048576){
 const st=fs.lstatSync(p);
 if(!st.isFile()||st.isSymbolicLink()||st.size>max||!same(fs.realpathSync.native(p),p))throw Error('unsafe_recipe_file');
 const b=fs.readFileSync(p),after=fs.lstatSync(p);
 if(b.length!==st.size||['dev','ino','size','mtimeMs','ctimeMs'].some(k=>st[k]!==after[k])||after.isSymbolicLink()||!same(fs.realpathSync.native(p),p))throw Error('recipe_file_changed');
 return {bytes:b,sha256:sha(b)};
}
function projectIdentity(root){
 const allow=/^(path|pathext|systemroot|windir|systemdrive|comspec|home|userprofile|homedrive|homepath|appdata|localappdata|temp|tmp|programfiles(?:\(x86\))?|programw6432)$/i;
 const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>allow.test(k))),GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1'};
 const r=spawnSync('git',['-C',root,'rev-parse','--show-toplevel','--abbrev-ref','HEAD'],{encoding:'utf8',windowsHide:true,shell:false,timeout:4000,maxBuffer:8192,env});
 if(r.status!==0||r.error||r.signal)throw Error('project_identity_unverified');
 const [top,branch,...rest]=r.stdout.trim().split(/\r?\n/);
 if(rest.length||!top||!same(path.resolve(top),root)||!branch||branch==='HEAD'||['main','master','production','release'].includes(branch.toLowerCase()))throw Error('project_branch_not_reviewable');
 return branch;
}
function createProjectServiceRoute({manager,projectRouter,repoConfig,resolveTransport,approve,pin,identify=projectIdentity,limits}={}){
 const {createReviewedServiceBoundary}=require('./reviewed-service-boundary.cjs');
 const {executablePin}=require('./exact-launch-approvals.cjs');
 const {validStart}=require('./long-task-command.cjs');
 const {readLocalLimits}=require('./durable-job-limits.cjs');
 const {readiness}=require('./managed-processes.cjs');
 pin??=executablePin;limits??=readLocalLimits();
 if(typeof projectRouter?.route!=='function'||!repoConfig?.repositories||typeof manager?.startReviewed!=='function')throw Error('trusted_project_service_dependencies_required');
 let current=null,busy=false,closed=false,epoch=0;
 function revokeAll(){epoch++;current?.boundary.revokeAll();current=null}
 async function route(a){
  if(closed||typeof resolveTransport!=='function')return blocked('owner_transport_scope_required');
  if(!a||Object.getPrototypeOf(a)!==Object.prototype||Object.keys(a).sort().join(',')!==fields.slice().sort().join(',')||a.action!=='start_project'||!NAME.test(a.name??'')||typeof a.repo!=='string'||!['.','apps/web','apps/api'].includes(a.projectCwd)||!['dev','start'].includes(a.script)||!/^[a-f0-9]{32,64}$/.test(a.requestKey??'')||!Number.isSafeInteger(a.timeoutMs)||a.timeoutMs<1000||a.timeoutMs>limits.maxJobMs)return blocked('invalid_project_service_request');
  if(busy)return blocked('project_service_approval_busy');
  busy=true;const generation=epoch;
  try{
   const rr=await projectRouter.route('maple_dev_read_file',{repo:a.repo,path:'package.json'});
   if(rr?.status!=='OK')return rr??blocked('project_identity_unverified');
   const info=repoConfig.repositories[rr.args.repo];
   if(!info)return blocked('project_identity_unverified');
   const root=directory(info.path),branch=identify(root),cwd=directory(path.resolve(root,a.projectCwd));
   const check=readiness(a.readiness);
   if(!['tcp','http'].includes(check.kind)||!['127.0.0.1','::1'].includes(check.host))return blocked('project_service_loopback_readiness_required');
   const manifest=filePin(path.join(cwd,'package.json'),262144),pkg=JSON.parse(manifest.bytes.toString('utf8'));
   if(!pkg.scripts||!Object.hasOwn(pkg.scripts,a.script)||typeof pkg.scripts[a.script]!=='string'||!pkg.scripts[a.script].trim())return blocked('project_service_script_missing');
   const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),npmHash=filePin(npm).sha256;
   const recipe={name:a.name,program:process.execPath,args:[npm,'run',a.script],cwd,timeoutMs:a.timeoutMs,readiness:check,pins:[{path:'package.json',sha256:manifest.sha256}]};
   const key=sha(JSON.stringify([root,branch,npmHash,recipe]));
   if(closed||generation!==epoch)return blocked('project_service_scope_revoked');
   if(current?.key!==key){
    current?.boundary.shutdown();current=null;
    const boundary=createReviewedServiceBoundary({recipes:[recipe],manager,resolveRequester:resolveTransport,
     approve:details=>approve?approve({...details,rankScopeNote:details.rankScopeNote+'\nProject: '+root+'\nBranch: '+branch+'\nScript: '+JSON.stringify(pkg.scripts[a.script])+'\nOnly this exact service recipe. Dependencies and application code may change; readiness is loopback only, not a network sandbox.'}):require('./local-rank-approval.cjs').requestRankApproval({...details,rankScopeNote:details.rankScopeNote+'\nProject: '+root+'\nBranch: '+branch+'\nScript: '+JSON.stringify(pkg.scripts[a.script])+'\nOnly this exact service recipe. Dependencies and application code may change; readiness is loopback only, not a network sandbox.'}),
     pinExecutable:async(program,dir)=>{
      if(identify(root)!==branch||filePin(npm).sha256!==npmHash)throw Error('project_service_identity_changed');
      const identity=await pin(program,dir);
      if(identify(root)!==branch||filePin(npm).sha256!==npmHash)throw Error('project_service_identity_changed');
      return sha(JSON.stringify([identity,root,branch,npmHash]));
     },validateStart:core=>validStart(core,limits.maxJobMs),normalizeReadiness:readiness});
    current={key,boundary};
   }
   const r=await current.boundary.dispatch({action:'start',name:a.name,requestKey:a.requestKey});
   return closed||generation!==epoch?{status:'UNKNOWN',reason:'project_service_scope_ended_during_dispatch'}:r;
  }catch{return blocked('project_service_preflight_failed')}
  finally{busy=false}
 }
 return Object.freeze({route,revokeAll,shutdown:()=>{closed=true;revokeAll()},status:()=>({configured:typeof resolveTransport==='function',scope:'ONE_REVIEWED_PROJECT_SERVICE_RECIPE',requesterIdentityAttested:false,...(current?.boundary.status()??{active:false,pending:busy})})});
}
function patchGateway(s){
 const replace=(a,b)=>{if(s.split(a).length!==2)throw Error('rank3_service_anchor:'+a.slice(0,80));s=s.replace(a,()=>b)};
 const a="const reviewedService=require('./reviewed-service-config.cjs').createConfiguredServiceBoundary({manager:managedProcesses,resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null});";
 replace(a,a+"\nconst projectService=managedProcesses?require('./rank3-project-service.cjs').createProjectServiceRoute({manager:managedProcesses,projectRouter,repoConfig,resolveTransport:gatewayRankMode?()=>gatewayRankIdentity:null}):null;");
 replace('reviewedService.shutdown();','reviewedService.shutdown();projectService?.shutdown();');
 replace('reviewedService.revokeAll();','reviewedService.revokeAll();projectService?.revokeAll();');
 replace('reviewedServiceRank:reviewedService.status(),','reviewedServiceRank:reviewedService.status(),projectServiceRank:projectService?.status()??null,');
 replace("void reviewedService.route(msg.params.arguments??{}).then","void (msg.params.arguments?.action==='start_project'?projectService.route(msg.params.arguments):reviewedService.route(msg.params.arguments??{})).then");
 replace("enum:['start','list','status','output','stop','recover','list_reviewed','start_reviewed']","enum:['start','list','status','output','stop','recover','list_reviewed','start_reviewed','start_project']");
 replace("Locally configured recipes only: list_reviewed and start_reviewed by name/requestKey, with explicit scoped Rank 3 approval.","Use start_project for a reviewed local npm dev/start service: repo, projectCwd, script, name, requestKey, timeoutMs and loopback TCP/HTTP readiness. One reusable Rank 3 recipe at a time; changed recipe requires review. Existing configured recipes: list_reviewed/start_reviewed. Other launches remain exact.");
 replace("action:{type:'string',enum:['start','list','status','output','stop','recover','list_reviewed','start_reviewed','start_project']},","action:{type:'string',enum:['start','list','status','output','stop','recover','list_reviewed','start_reviewed','start_project']},repo:{type:'string',minLength:1,maxLength:500},projectCwd:{type:'string',enum:['.','apps/web','apps/api']},script:{type:'string',enum:['dev','start']},");
 return s;
}
module.exports={createProjectServiceRoute,patchGateway};
