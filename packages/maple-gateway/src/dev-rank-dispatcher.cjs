'use strict';
// Runtime permission adapter for the installed development gateway.
// Only selected Rank-2 edit/test tools are integrated in this slice.
// Git commit/push, staging, arbitrary shell and new sources stay denied.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createRankWideBroker}=require('./rank-wide-broker.cjs');
const {runAuthorized}=require('./rank-execution-context.cjs');
const {createRankPolicy}=require('./permission-ranks.cjs');
const REPO_ID=/^[a-z0-9][a-z0-9_-]{0,89}$/;
const BLOCKED_SEGMENTS=new Set(['.git','.ssh','node_modules','dist','build','coverage','.aws','secrets','credentials']);
const BANNED=/(?:secret|credential|password|token|api[-_]?key|private[-_]?key)/i;
const SHA=/^[a-f0-9]{40}$/;
const RANK_ACTIONS=Object.freeze(['source.edit','git.stage','tests.run']);
function actionFor(name,args){
 switch(name){
 case 'maple_dev_replace_text':
 case 'maple_dev_create_file':return {action:'source.edit',grant:'write',path:args?.path};
 case 'maple_dev_git_stage':return {action:'git.stage',grant:'write',path:null};
 case 'maple_dev_check':
  if(args?.operation==='node_test'||args?.operation==='npm_script')
   return {action:'tests.run',grant:'test',path:null};
  return null;
 default:return null;
 }
}
const isPlain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
 Object.getPrototypeOf(x)===Object.prototype;
function scopedFile(root,p,{mustExist=false}={}){
 if(typeof p!=='string'||p.length<1||p.length>240||p.includes('\\')||
    p.includes('\0')||p.startsWith('/')||p.includes(':')||p.includes('//'))return false;
 const parts=p.split('/');
 if(parts.some(x=>!x||x==='.'||x==='..'||x.endsWith('.')||
   BLOCKED_SEGMENTS.has(x.toLowerCase())||BANNED.test(x)))return false;
 const absolute=path.resolve(root,...parts);
 const relative=path.relative(root,absolute);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative))return false;
 try{
  const base=fs.realpathSync.native(root);
  const parent=fs.realpathSync.native(path.dirname(absolute));
  const pr=path.relative(base,parent);
  if(pr.startsWith('..')||path.isAbsolute(pr))return false;
  if(fs.existsSync(absolute)){
    const s=fs.lstatSync(absolute);
    if(!s.isFile()||s.isSymbolicLink())return false;
  }else if(mustExist)return false;
  return true;
 }catch{return false;}
}
// Resolve a workspace-relative package directory that itself declares package.json.
// Mirrors operations.cjs resolvePackageDir(); returns null for unsafe shapes so a
// caller can never escape the workspace root.
function scopedPackageDir(rel){
 if(rel==='.')return '.';
 if(typeof rel!=='string'||rel.length<1||rel.length>240)return null;
 if(rel.includes('\\')||rel.includes('\0')||rel.startsWith('/')||/^[A-Za-z]:/.test(rel)||rel.includes('//'))return null;
 const parts=rel.split('/');
 if(parts.some(p=>!p||p==='.'||p==='..'||p.endsWith('.')||BLOCKED_SEGMENTS.has(p.toLowerCase())||BANNED.test(p)))return null;
 return parts.join('/');
}
function gitValue(root,args){
 const p=spawnSync('git',['-C',root,...args],{
  encoding:'utf8',shell:false,windowsHide:true,
  timeout:4000,maxBuffer:1024});
 return p.status===0&&!p.error&&!p.signal&&typeof p.stdout==='string'?
   p.stdout.trim():null;
}
function resolveTarget(name,args,repoConfig,{allowCustomNpm=false}={}){
 if(!isPlain(args))return null;
 const spec=actionFor(name,args);
 if(!spec)return null;
 const id=args.repo??'maple';
 if(typeof id!=='string'||!REPO_ID.test(id)||
    !isPlain(repoConfig?.repositories)||!Object.hasOwn(repoConfig.repositories,id))return null;
 const root=repoConfig.repositories[id]?.path;
 if(typeof root!=='string'||!path.isAbsolute(root))return null;
 try{if(!fs.statSync(root).isDirectory()||!fs.existsSync(path.join(root,'.git')))return null;}
 catch{return null;}
 const branch=gitValue(root,['branch','--show-current']);
 const head=gitValue(root,['rev-parse','HEAD']);
 if(!branch||!SHA.test(head??''))return null;
 if(spec.action==='source.edit'){
  if(!scopedFile(root,args.path,{mustExist:name==='maple_dev_replace_text'}))return null;
 }else if(name==='maple_dev_git_stage'){
  if(branch!==args.expectedBranch||head!==args.expectedHead||!require('./git-stage-scope.cjs').stagePin(root,args))return null;
 }else if(name==='maple_dev_check'&&args.operation==='node_test'){
  if(!/\.(cjs|mjs|js)$/i.test(args.path??'')||
     !scopedFile(root,args.path,{mustExist:true}))return null;
 }else if(name==='maple_dev_check'&&args.operation==='npm_script'){
  // Any package directory inside the workspace that declares the allowlisted script.
  // Replaces the historical hardcoded 'apps/web' / 'apps/api' layout assumption.
  const relDir=scopedPackageDir(args.cwd);
  if(relDir===null||
    (!['test','lint','typecheck','build','test:unit','test:ci'].includes(args.script)&&!(allowCustomNpm&&typeof args.script==='string'&&/^[A-Za-z0-9][A-Za-z0-9:._-]{0,79}$/.test(args.script))))return null;
 }else return null;
 let codePin=null;
 try{
  if(name==='maple_dev_git_stage'){codePin=require('./git-stage-scope.cjs').stagePin(root,args);if(!codePin)return null}
  if(name==='maple_dev_check'&&args.operation==='node_test'){
   const abs=path.resolve(root,...args.path.split('/'));
   const stat=fs.statSync(abs);if(stat.size>512*1024)return null;
   codePin=createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  }else if(name==='maple_dev_check'&&args.operation==='npm_script'){
   const cwd=args.cwd==='.'?root:path.join(root,...args.cwd.split('/'));
   const manifest=path.join(cwd,'package.json');
   if(!scopedFile(root,path.relative(root,manifest).replaceAll('\\','/'),{mustExist:true}))return null;
   const stat=fs.statSync(manifest);if(stat.size>256*1024)return null;
   codePin=createHash('sha256').update(fs.readFileSync(manifest)).digest('hex');
  }
 }catch{return null;}
 return Object.freeze({name,id,branch,head,action:spec.action,
   kind:spec.grant,path:spec.path??null,codePin});
}
function createDevRankDispatcher({invoke,repoConfig,approve,approveTest,
 resolveRequester=null,lookup=resolveTarget,workspaceMode=false}={}){
 if(typeof invoke!=='function'||!isPlain(repoConfig?.repositories)||
   typeof lookup!=='function'||(resolveRequester!==null&&typeof resolveRequester!=='function')||
   (approveTest!==undefined&&typeof approveTest!=='function'))
   throw TypeError('trusted_dispatcher_dependencies_required');
 const rankPolicy=createRankPolicy();
 const targetAllowed=request=>{
  if(!isPlain(request)||request.resource?.kind!=='repository'||
    !REPO_ID.test(request.resource.id??'')||
    !Object.hasOwn(repoConfig.repositories,request.resource.id))return false;
  const resource=repoConfig.repositories[request.resource.id];
  const root=resource.path;
  const activeBranch=gitValue(root,['branch','--show-current']);
  if(!activeBranch||activeBranch!==request.resource.branch)return false;
  if(request.action==='source.edit')return scopedFile(root,request.path,{mustExist:false});
  if(request.action==='tests.run')return request.path===null;
  return request.action==='git.stage'&&request.path===null;
 };
 const workspace=workspaceMode?require('./project-routing.cjs').workspaceScope(repoConfig,require('./discovery.cjs')):null;
 const localApprove=approve||require('./local-rank-approval.cjs').requestRankApproval;
 const localApproveTest=approveTest||(prompt=>require('./ranked-exact-approval.cjs').requestExactApproval(prompt,'source_test'));
 const repoApprovalDetails=details=>{
  const match=typeof details?.workspaceLabel==='string'&&details.workspaceLabel.match(/^Repository ([^ ]+) \/ (.+)$/);
  if(!match)return details;
  const [,repoId,branch]=match;
  const root=repoConfig.repositories[repoId]?.path;
  if(!root)return details;
  return Object.freeze({...details,workspaceLabel:`Repository ${repoId} (${root}) @ ${branch}`});
 };
 const broker=createRankWideBroker({
   approve:details=>localApprove(workspace?workspace.approvalDetails(details):repoApprovalDetails(details)),resolveRequester,
   authorizeTarget:targetAllowed,
   eligibleActions:RANK_ACTIONS,
   scopeForRequest:workspace?workspace.scopeForRequest:req=>req?.resource?.kind==='repository'?JSON.stringify({kind:'repository',id:req.resource.id}):JSON.stringify(req.resource)
 });
 let closed=false,testAuthorizing=false,testEpoch=0;
 function buildTestApprovalPrompt(before,args){
  const root=repoConfig.repositories[before.id]?.path||'';
  const cwd=args.operation==='npm_script'&&args.cwd&&args.cwd!=='.'?path.join(root,...args.cwd.split('/')):root;
  const command=args.operation==='node_test'?`node --test ${args.path}`:`npm run ${args.script}`;
  const reqHash=createHash('sha256').update(JSON.stringify({
   repo:before.id,root,branch:before.branch,head:before.head,
   operation:args.operation,command,cwd,codePin:before.codePin
  })).digest('hex');
  return [
   'Maple requests ONE-RUN exact local approval to execute repository tests.',
   'Repository: '+before.id+' ('+root+')',
   'Branch: '+before.branch+'  HEAD: '+before.head,
   'Working directory: '+cwd,
   'Command: '+command,
   'Target SHA-256: '+(before.codePin||'none'),
   'Request SHA-256: '+reqHash,
   'WARNING: Executes local code with your Windows user privileges. NOT an OS sandbox.',
   'No reusable workspace grant is active for this repository; this run requires exact approval.'
  ].join('\n');
 }
 async function dispatchInternal(name,args,executeCheck=null,queuedGrant=null){
   if(closed)return {status:'BLOCKED',reason:'authorization_adapter_shutdown'};
   const spec=actionFor(name,args);
   if(!spec)return invoke(name,args); // Nonintegrated mutators remain guarded by operations.cjs.
   const before=lookup(name,args,repoConfig);
   if(!before)return {status:'BLOCKED',reason:'rank_target_preflight_failed'};
   const req={action:spec.action,
     resource:{kind:'repository',id:before.id,branch:before.branch},
     path:spec.path??null};
   // Deny protected branches and invalid requests before prompting.
   const policy=rankPolicy.evaluate(req,null);
   if(policy.status!=='ASK_RANK')return {status:'BLOCKED',reason:'rank_policy_'+policy.reason};
   let authorizationMode;
   if(spec.action==='tests.run'){
    // Tests, builds, lint and typechecks reuse the same workspace grant when one is
    // live for this repository. Without a live grant, execution falls back to the
    // legacy fresh exact approval (never silent allowance).
    if(queuedGrant&&broker.queueGrant()!==queuedGrant)return {status:'BLOCKED',reason:'queue_rank_changed'};
    const reuse=await broker.check(req);
    if(reuse.status==='ALLOW'){
     authorizationMode=reuse.approvalMode;
    }else{
     if(queuedGrant)return {status:'BLOCKED',reason:'queue_launch_authorization_expired'};
     if(testAuthorizing)return {status:'BLOCKED',reason:'test_approval_busy'};
     const prompt=buildTestApprovalPrompt(before,args);
     testAuthorizing=true;const generation=testEpoch;let decision;
     try{decision=await localApproveTest(prompt);}
     catch{decision={status:'BLOCKED',reason:'test_approval_unavailable'};}
     finally{testAuthorizing=false;}
     if(decision?.status==='DENIED')return {status:'DENIED',reason:'owner_declined'};
     if(decision?.status!=='APPROVED')return {status:'BLOCKED',reason:decision?.reason==='owner_approval_timed_out'?'owner_approval_timed_out':'test_approval_unavailable'};
     if(closed||generation!==testEpoch)return {status:'BLOCKED',reason:'test_revoked_during_approval'};
     authorizationMode='EXACT_ONE_RUN';
    }
   }else{
    if(queuedGrant&&broker.queueGrant()!==queuedGrant)return {status:'BLOCKED',reason:'queue_rank_changed'};
    const permission=await (queuedGrant?broker.check(req):broker.authorize(req));
    if(permission.status!=='ALLOW')return {status:'BLOCKED',reason:'rank_'+permission.reason,authorizationState:broker.status(),guidance:'Check rank_session preflight for this repository. Renew only when needed; never retry an uncertain dispatch.'};
    if(closed)return {status:'BLOCKED',reason:'authorization_adapter_shutdown'};
    authorizationMode=permission.approvalMode;
   }
   const after=lookup(name,args,repoConfig);
   if(!after||JSON.stringify(after)!==JSON.stringify(before))
      return {status:'BLOCKED',reason:'target_changed_after_approval'};
   // The scoped grant is available ONLY to this synchronous tool invocation.
   if(queuedGrant&&broker.queueGrant()!==queuedGrant)return {status:'BLOCKED',reason:'queue_rank_changed'};
   const value=runAuthorized(before.kind,()=>executeCheck?executeCheck(after):invoke(name,args));
   if(executeCheck)return value;
   const r=await value;
   return r&&typeof r==='object'?{...r,authorizationMode,developmentGrantActive:broker.status().active}:r;
 }
 async function workflow(args,renew=false){
   if(closed)return {status:'BLOCKED',reason:'authorization_adapter_shutdown'};
   const id=args?.repo??'maple';
   if(!REPO_ID.test(id??'')||!Object.hasOwn(repoConfig.repositories,id))return {status:'BLOCKED',reason:'rank_target_preflight_failed'};
   const root=repoConfig.repositories[id].path;
   function identity(){
    try{
     if(!path.isAbsolute(root)||!fs.statSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink()||fs.realpathSync.native(root).toLowerCase()!==path.resolve(root).toLowerCase())return null;
     const top=gitValue(root,['rev-parse','--show-toplevel']),branch=gitValue(root,['branch','--show-current']),head=gitValue(root,['rev-parse','HEAD']);
     return top&&path.resolve(top).toLowerCase()===path.resolve(root).toLowerCase()&&branch&&SHA.test(head??'')?{branch,head}:null;
    }catch{return null}
   }
   const before=identity();if(!before)return {status:'BLOCKED',reason:'rank_target_preflight_failed'};
   const req={action:'git.stage',resource:{kind:'repository',id,branch:before.branch},path:null};
   const policy=rankPolicy.evaluate(req,null);
   if(policy.status!=='ASK_RANK')return {status:'BLOCKED',reason:'rank_policy_'+policy.reason};
   const permission=await (renew?broker.authorize(req,{rankOnly:true}):broker.check(req));
   const state=broker.status();
   if(JSON.stringify(identity())!==JSON.stringify(before))return {status:'BLOCKED',reason:'target_changed_during_preflight',grantActive:state.active};
   const ready=permission.status==='ALLOW'&&permission.approvalMode==='RANK'&&state.active;
   return {status:ready?'READY':permission.status==='ASK_RANK'?'NEEDS_RENEWAL':permission.status,reason:permission.reason,
    repo:id,branch:before.branch,head:before.head,grantActive:state.active,expiresInMs:state.expiresInMs,lastGrantChange:state.lastGrantChange,
    authorizationMode:ready?'RANK':null,workflowReady:ready,observationOnly:true,mutationPerformed:false,
    eligibleOperations:['source.edit','git.stage','tests.run'],testExecutionRequiresFreshApproval:false,customNpmRequiresExactApproval:false,
    guidance:ready?'Scoped source edits, git staging, tests, builds, lint and typechecks reuse this workspace Rank 2 grant while valid. Test and package scripts run under your Windows user privileges without an OS sandbox.':permission.status==='ASK_RANK'?'Use rank_session renew with this repository before starting edits. Renewal requires a local rank approval.':'Inspect the reason; do not blindly repeat approval requests.'};
 }
 // Internal synchronous handoff only. Never accept this callback from MCP.
 function dispatch(name,args){return dispatchInternal(name,args);}
 function dispatchCheckJob(args,executeCheck,queuedGrant=null){
  if(typeof executeCheck!=='function'||actionFor('maple_dev_check',args)?.action!=='tests.run')
   return {status:'BLOCKED',reason:'invalid_scoped_check'};
  return dispatchInternal('maple_dev_check',args,executeCheck,queuedGrant);
 }
 const revokeAll=()=>{testEpoch++;return broker.revokeAll();};
 const shutdown=()=>{closed=true;testEpoch++;return broker.shutdown();};
 return Object.freeze({dispatch,dispatchCheckJob,workflow,queueGrant:broker.queueGrant,status:()=>({...broker.status(),testExecutionRequiresFreshApproval:false,authorizationScope:workspace?'VALIDATED_LOCAL_PROJECTS':'SINGLE_REPOSITORY'}),
    // Control API surface (owner-authorized session + CSRF enforced by control-api):
    // forward exactly the three broker operations consumed by /api/v1/security/
    // workspace-grants. The dispatcher remains the orchestration boundary; broker
    // internals (authorize/check, revokePrincipal/revokeScope, epoch state) are
    // intentionally NOT exposed.
    listGrants:broker.listGrants,
    mintWorkspaceGrant:broker.mintWorkspaceGrant,
    revokeRepository:broker.revokeRepository,
    revokeAll,shutdown
  });
}
module.exports={createDevRankDispatcher,resolveTarget,scopedFile,actionFor};
