'use strict';
// Read-only FMS pilot: a fixed repository registry, not a generic path/shell runner.
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {parseGitStatus}=require('../packages/maple-gateway/src/scripts/maple-git-status.cjs');
const {parseWorktrees,selectWorktree}=require('./maple-target-selector.cjs');
const {reviewedDigest}=require('./maple-reviewed-source-digest.cjs');
const ROOT='D:\\Projects\\FMS';
const CANDIDATES=Object.freeze([
 'src/components/BestCourtFinder.test.tsx',
 'src/api/owner-operations.contract.test.ts'
]);
// Only specifically reviewed source/test/config files; not a whole-tree claim.
const CONTENT_SCOPE=Object.freeze([
 'apps/web/package.json','apps/web/vite.config.ts',
 'apps/web/vitest.config.ts','apps/web/playwright.config.ts',
 'apps/web/src/components/BestCourtFinder.test.tsx',
 'apps/web/src/api/owner-operations.contract.test.ts',
 'apps/web/src/api/owner.ts','apps/web/src/api/owner.contract.test.ts',
 'apps/web/src/screens/OwnerOnboardingScreen.tsx',
 'apps/web/e2e/figma-owner-actions.spec.ts',
 'apps/web/e2e/owner-workspace.spec.ts'
]);
const failure=(status,reason)=>({status,reason,execution:'NONE',
 project:'FMS',testExecution:'NOT_RUN',generalActEnabled:false,trustedGrant:false});
function git(dir,args,maxBuffer=65536){
 const r=spawnSync('git',['-C',dir,...args],{
  shell:false,windowsHide:true,encoding:'utf8',timeout:5000,maxBuffer,
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}
 });
 if(r.status!==0||r.error||r.signal||typeof r.stdout!=='string'||
    Buffer.byteLength(r.stdout,'utf8')>=maxBuffer)return null;
 return r.stdout.trimEnd(); // Not used for NUL-delimited Git status.
}
function scopedFile(dir,relative){
 const base=fs.realpathSync.native(dir);
 const target=fs.realpathSync.native(path.win32.join(dir,relative));
 if(!target.toLowerCase().startsWith(base.toLowerCase()+path.win32.sep))return null;
 return target;
}
function inspectFmsTarget(selection={}){
 try{
  const expectedFingerprint=selection?.expectedFingerprint;
  if(expectedFingerprint!==undefined&&
     (typeof expectedFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(expectedFingerprint)))
   return failure('TARGET_BLOCKED','invalid_expected_fingerprint');
  if(!fs.existsSync(ROOT))return failure('TARGET_UNAVAILABLE','registered_repository_missing');
  const inventory=git(ROOT,['worktree','list','--porcelain'],32768);
  const list=parseWorktrees(inventory);
  if(!list)return failure('TARGET_UNAVAILABLE','invalid_worktree_inventory');
  const choice=selectWorktree(list,selection);
  if(choice.status!=='TARGET_MATCHED')return {
   ...failure(choice.status,choice.reason||'explicit_checkout_and_identity_required'),
   ...(choice.status==='TARGET_SELECTION_REQUIRED'?{
    candidateCount:choice.candidateCount,candidates:choice.candidates
   }:{})
  };
  const target=choice.target;
  const base=fs.realpathSync.native(target.path);
  const rootBase=fs.realpathSync.native(ROOT);
  if(path.win32.dirname(base).toLowerCase()!=='d:\\projects'||
     path.win32.basename(base)!==target.checkout)
   return failure('TARGET_BLOCKED','target_path_mismatch');
  const common=(dir)=>{
   const result=git(dir,['rev-parse','--git-common-dir']);
   return result?fs.realpathSync.native(path.win32.resolve(dir,result)):null;
  };
  const rootCommon=common(ROOT),selectedCommon=common(target.path);
  if(!rootCommon||!selectedCommon||rootCommon.toLowerCase()!==selectedCommon.toLowerCase())
   return failure('TARGET_BLOCKED','repository_identity_mismatch');
  const toplevel=git(target.path,['rev-parse','--show-toplevel']);
  if(!toplevel||path.win32.normalize(toplevel).toLowerCase()!==path.win32.normalize(base).toLowerCase())
   return failure('TARGET_BLOCKED','target_root_mismatch');
  const statusRaw=git(target.path,['status','--porcelain=v2','--branch','-z']);
  const meta=parseGitStatus(statusRaw);
  if(!meta)return failure('TARGET_UNAVAILABLE','git_status_unavailable');
  if(meta.head!==target.head||meta.branch!==target.branch)
   return failure('TARGET_STALE','branch_or_head_changed');
  const sourceBefore=reviewedDigest(target.path,CONTENT_SCOPE,statusRaw);
  if(!sourceBefore)return failure('PREFLIGHT_INCOMPLETE','source_attestation_unavailable');
  const webPackage=scopedFile(target.path,'apps\\web\\package.json');
  if(!webPackage)return failure('TARGET_BLOCKED','workspace_not_scoped');
  const packageSize=fs.statSync(webPackage).size;
  if(packageSize<=0||packageSize>32768)
   return failure('TARGET_UNAVAILABLE','workspace_manifest_over_budget');
  const pkg=JSON.parse(fs.readFileSync(webPackage,'utf8'));
  const reviewedScript=pkg.name==='@fms/web'&&pkg.scripts?.test==='vitest run';
  const runnerPaths=[
   ['workspace-local','apps\\web\\node_modules\\vitest\\vitest.mjs'],
   ['root','node_modules\\vitest\\vitest.mjs']
  ];
  const runner=runnerPaths.find(([,relative])=>{
   try{return !!scopedFile(target.path,relative);}catch{return false;}
  });
  // A runner present on disk does not imply every CLI flag is supported.
  let runnerVersion=null;
  if(runner){
   try{
    const manifestPath=scopedFile(target.path,
     (runner[0]==='workspace-local'?'apps\\web\\':'')+'node_modules\\vitest\\package.json');
    const bytes=fs.statSync(manifestPath).size;
    if(bytes>0&&bytes<=32768){
     const version=JSON.parse(fs.readFileSync(manifestPath,'utf8')).version;
     if(typeof version==='string'&&/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
      runnerVersion=version;
    }
   }catch{}
  }
  const candidates=CANDIDATES.map(name=>{
   let exists=false;
   try{exists=!!scopedFile(target.path,'apps\\web\\'+name.replace(/\//g,'\\'));}catch{}
   return {test:name,exists,execution:'NOT_RUN'};
  });
  // Guard against concurrent checkout switching while package/tests were inspected.
  const headAfter=git(target.path,['rev-parse','HEAD']);
  const branchAfter=git(target.path,['symbolic-ref','--quiet','--short','HEAD']);
  if(headAfter!==target.head||branchAfter!==(target.branch||null))
   return failure('TARGET_STALE','identity_changed_during_preflight');
  const statusAfter=git(target.path,['status','--porcelain=v2','--branch','-z']);
  if(!statusAfter)return failure('PREFLIGHT_INCOMPLETE','post_capture_git_status_unavailable');
  const sourceAfter=reviewedDigest(target.path,CONTENT_SCOPE,statusAfter);
  if(!sourceAfter)return failure('PREFLIGHT_INCOMPLETE','post_capture_source_unavailable');
  if(sourceBefore.fingerprint!==sourceAfter.fingerprint)
   return failure('TARGET_STALE','source_changed_during_preflight');
  if(expectedFingerprint!==undefined&&expectedFingerprint!==sourceAfter.fingerprint)
   return failure('TARGET_STALE','source_fingerprint_changed');
  const ready=reviewedScript&&runner&&runnerVersion&&candidates.some(x=>x.exists);
  return {status:ready?'PREFLIGHT_REVIEW_READY':'PREFLIGHT_INCOMPLETE',
   project:'FMS',execution:'READONLY_TARGET_PREFLIGHT',testExecution:'NOT_RUN',
   generalActEnabled:false,trustedGrant:false,
   target:{checkout:target.checkout,head:target.head,branch:target.branch,
    clean:meta.clean,changedEntries:meta.changedEntries,
    sourceFingerprint:sourceAfter.fingerprint,
    sourceCoverage:sourceAfter.coverage,sourceFilesReviewed:sourceAfter.filesReviewed,
    sourceFilesHashed:sourceAfter.filesHashed,
    sourceFingerprintAtomic:false},
   workspace:{name:'@fms/web',testScriptReviewed:reviewedScript,
    runnerLocation:runner?.[0]||'MISSING',
    runnerVersion,cliFlagsVerified:false,
    focusedCandidates:candidates},
   fullProjectVerified:false,
   ...(ready?{}:{reason:'test_script_runner_or_selected_test_not_ready'})};
 }catch{return failure('TARGET_UNAVAILABLE','read_only_preflight_failed');}
}
module.exports={inspectFmsTarget};
