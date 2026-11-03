'use strict';
// Real disposable Git fixture: proves same porcelain status with different bytes.
// No user's project is mutated; no shell, network, app, or persistent Git action.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {reviewedDigest}=require('./maple-reviewed-source-digest.cjs');
const checks=[],errors=[];
const check=(name,ok)=>{checks.push(name);if(!ok)errors.push(name);};
let dir=null,cleaned=false;
function git(...args){
 const r=spawnSync('git',args,{cwd:dir,shell:false,windowsHide:true,
  encoding:'utf8',timeout:7000,maxBuffer:65536,
  env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0'}});
 if(r.status!==0||r.error||r.signal)throw Error('fixture_git_failed');
 return r.stdout;
}
const status=()=>git('status','--porcelain=v2','--branch','-z');
try{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'maple-reviewed-digest-'));
 fs.writeFileSync(path.join(dir,'.owned-marker'),'fixture-only');
 git('init','--quiet','-b','fixture-drift');
 fs.writeFileSync(path.join(dir,'sample.txt'),'committed base\n');
 git('add','--','sample.txt','.owned-marker');
 fs.mkdirSync(path.join(dir,'empty-hooks'));
 git('-c','user.name=MapleFixture','-c','user.email=fixture@invalid.example',
  '-c','commit.gpgsign=false','-c','core.hooksPath=empty-hooks',
  'commit','--quiet','-m','disposable baseline');
 const files=['sample.txt','later.txt'];
 const clean=status(),initial=reviewedDigest(dir,files,clean);
 const repeat=reviewedDigest(dir,files,status());
 check('clean_baseline_stable',!!initial&&initial.fingerprint===repeat?.fingerprint);
 check('no_ignored_files_claimed',initial?.coverage==='REVIEWED_FMS_FILES_AND_GIT_STATUS_ONLY');
 fs.writeFileSync(path.join(dir,'sample.txt'),'edited version A\n');
 const statusA=status(),a=reviewedDigest(dir,files,statusA);
 fs.writeFileSync(path.join(dir,'sample.txt'),'edited version B\n');
 const statusB=status(),b=reviewedDigest(dir,files,statusB);
 check('already_modified_git_status_unchanged',statusA===statusB);
 check('already_modified_content_fingerprint_changes',!!a&&!!b&&
  a.fingerprint!==b.fingerprint);
 check('same_dirty_state_is_stable',b?.fingerprint===reviewedDigest(dir,files,status())?.fingerprint);
 check('different_expected_fingerprint_means_stale',a?.fingerprint!==b?.fingerprint);
 const oldStatus=status();
 fs.writeFileSync(path.join(dir,'later.txt'),'new file\n');
 const created=reviewedDigest(dir,files,status());
 check('new_file_changed_status_and_fingerprint',oldStatus!==status()&&
  created?.fingerprint!==b?.fingerprint&&created?.filesHashed===2);
 check('directory_traversal_denied',reviewedDigest(dir,['../sample.txt'],status())===null);
 check('duplicate_path_denied',reviewedDigest(dir,['sample.txt','sample.txt'],status())===null);
 check('overlarge_file_denied',(()=>{
  fs.writeFileSync(path.join(dir,'large.txt'),'x'.repeat(1024*1024+1));
  return reviewedDigest(dir,['large.txt'],status())===null;
 })());
 check('schema_uses_64_hex',/^[a-f0-9]{64}$/.test(created?.fingerprint||''));
}catch{errors.push('unexpected_disposable_fixture_failure');}
finally{
 if(dir&&path.basename(dir).startsWith('maple-reviewed-digest-')&&
    path.dirname(dir)===os.tmpdir()&&fs.existsSync(path.join(dir,'.owned-marker'))){
  try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});}catch{}
  cleaned=!fs.existsSync(dir);
 }
}
check('owned_fixture_cleaned',cleaned);
console.log(JSON.stringify({suite:'maple-reviewed-source-digest',
 status:errors.length?'FAILED':'PASSED',passed:checks.length-errors.length,
 failed:errors.length,failedNames:errors,
 evidence:'DISPOSABLE_GIT_AND_SAME_STATUS_DRIFT',
 externalRepositoryWrites:0,fixtureCleaned:cleaned}));
if(errors.length)process.exitCode=1;
