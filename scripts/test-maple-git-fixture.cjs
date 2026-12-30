'use strict';
// Disposable Git integration, including a real indexed rename and unborn branch.
// All mutations are confined to a freshly created OS temp directory. No user repo edits.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {parseGitStatus}=require('../packages/maple-gateway/src/scripts/maple-git-status.cjs');
let dir=null,checks=[],errors=[],cleaned=false;
const check=(name,ok)=>{checks.push(name);if(!ok)errors.push(name);};
function git(args){
 const r=spawnSync('git',args,{
  cwd:dir,encoding:'utf8',windowsHide:true,shell:false,timeout:7000,maxBuffer:65536,
  env:{...process.env,GIT_CONFIG_NOSYSTEM:'1'}
 });
 if(r.status!==0||r.error||r.signal)throw Error('fixture_git_command_failed');
 return r.stdout;
}
function status(){return parseGitStatus(git(['status','--porcelain=v2','--branch','-z']));}
try{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'maple-git-fixture-'));
 const marker=path.join(dir,'.maple-owned-test');
 fs.writeFileSync(marker,'test-only');
 git(['init','--quiet','-b','feature/v1.2']);
 const first=status();
 check('unborn_branch',first?.unborn===true&&first?.branch==='feature/v1.2');
 // Marker is intentionally untracked, to verify v2 emits untracked entries.
 check('unborn_untracked_count',first?.changedEntries===1);
 fs.writeFileSync(path.join(dir,'original.txt'),'owned fixture\n');
 git(['add','--','.maple-owned-test','original.txt']);
 fs.mkdirSync(path.join(dir,'empty-hooks'),{recursive:true});
 git(['-c','user.name=MapleFixture','-c','user.email=maple@invalid.example',
  '-c','commit.gpgsign=false','-c','core.hooksPath=empty-hooks',
  'commit','--quiet','-m','owned baseline']);
 git(['mv','--','original.txt','renamed.txt']);
 fs.writeFileSync(path.join(dir,'फाइल.txt'),'untracked\n');
 const s=status();
 check('real_rename_plus_untracked',s?.changedEntries===2); // one rename, one untracked Unicode file
 check('real_head_is_commit',s?.head===git(['rev-parse','HEAD']).trim());
 check('real_dot_branch_supported',s?.branch==='feature/v1.2'&&s.detached===false);
 check('no_filenames_emitted',!JSON.stringify(s).includes('renamed.txt')&&!Object.hasOwn(s,'paths'));
}catch(e){errors.push('fixture_run_failed');}
finally{
 if(dir){
  try{
   if(path.basename(dir).startsWith('maple-git-fixture-')&&
      fs.existsSync(path.join(dir,'.maple-owned-test'))){
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});
    cleaned=!fs.existsSync(dir);
   }
  }catch{cleaned=false;}
 }
}
check('owned_fixture_cleaned',cleaned);
console.log(JSON.stringify({suite:'maple-git-fixture',status:errors.length?'FAILED':'PASSED',
 passed:checks.length-errors.length,failed:errors.length,failedNames:errors,
 evidence:'DISPOSABLE_LOCAL_GIT',userRepoWrites:0,fixtureCleaned:cleaned}));
if(errors.length)process.exitCode=1;
