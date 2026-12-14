'use strict';
// Pure aggregation of fixed-suite receipts and before/after Git metadata.
// No shell, filesystem, UI, app control, or owner-grant capability.
const {CHECKS}=require('./maple-fixed-checks.cjs');
const SUITES=Object.keys(CHECKS);
function summarizeProjectHealth({before,after,checks}={}){
 const base={execution:'READONLY_CODE_TEST',evidence:'FIXED_LOCAL_SYNTHETIC_AND_MOCK_TESTS',
  targetScope:'MAPLE_FIXED_REPOSITORY_ONLY',coverage:'FOCUSED_REGRESSIONS_ONLY',
  fullProjectVerified:false,generalActEnabled:false,trustedGrant:false};
 if(!before||!after||!Array.isArray(checks)||checks.length!==SUITES.length)
  return {...base,status:'CHECKS_INCOMPLETE',reason:'missing_or_incomplete_observation'};
 const validSnapshot=x=>x&&typeof x==='object'&&typeof x.fingerprint==='string'&&
   /^[a-f0-9]{64}$/.test(x.fingerprint)&&x.meta&&typeof x.meta==='object'&&
   typeof x.meta.branch==='string'&&typeof x.meta.clean==='boolean'&&
   Number.isSafeInteger(x.meta.changedEntries)&&x.meta.changedEntries>=0&&
   (x.meta.head===null||/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(x.meta.head));
 if(!validSnapshot(before)||!validSnapshot(after))
  return {...base,status:'CHECKS_INCOMPLETE',reason:'invalid_git_observation'};
 const details=checks.map((r,i)=>{
  const id=SUITES[i];
  if(!r||r.suite!==id||!['TEST_VERIFIED','TEST_FAILED','TEST_UNAVAILABLE'].includes(r.status))
   return {suite:id,status:'TEST_UNAVAILABLE',reason:'invalid_check_receipt'};
  if(r.status==='TEST_UNAVAILABLE')return {suite:id,status:'TEST_UNAVAILABLE',reason:r.reason||'runner_unavailable'};
  if(!Number.isSafeInteger(r.checksPassed)||r.checksPassed<0||
     !Number.isSafeInteger(r.checksFailed)||r.checksFailed<0||
     typeof r.evidence!=='string'||r.evidence!==CHECKS[id].evidence)
    return {suite:id,status:'TEST_UNAVAILABLE',reason:'invalid_check_receipt'};
  if(r.status==='TEST_VERIFIED'&&(r.checksPassed===0||r.checksFailed!==0))
   return {suite:id,status:'TEST_UNAVAILABLE',reason:'invalid_check_receipt'};
  if(r.status==='TEST_FAILED'&&r.checksFailed===0)
   return {suite:id,status:'TEST_UNAVAILABLE',reason:'invalid_check_receipt'};
  return {suite:id,status:r.status,checksPassed:r.checksPassed,checksFailed:r.checksFailed,
   evidence:r.evidence,...(r.status==='TEST_FAILED'?{failedNames:r.failedNames||[]}: {})};
 });
 const changed=before.fingerprint!==after.fingerprint||
   before.meta.head!==after.meta.head||before.meta.branch!==after.meta.branch;
 const unavailable=details.some(x=>x.status==='TEST_UNAVAILABLE');
 const failed=details.some(x=>x.status==='TEST_FAILED');
 const status=changed?'SCOPE_CHANGED':unavailable?'CHECKS_INCOMPLETE':failed?'CHECKS_FAILED':'CHECKS_VERIFIED';
 return {...base,status,repository:{branch:before.meta.branch,head:before.meta.head,
  clean:before.meta.clean,changedEntries:before.meta.changedEntries},
  gitStatusFingerprintUnchanged:!changed,gitStatusFingerprintOnly:true,
  checks:details,verifiedSuites:details.filter(x=>x.status==='TEST_VERIFIED').length,
  failedSuites:details.filter(x=>x.status==='TEST_FAILED').length,
  unavailableSuites:details.filter(x=>x.status==='TEST_UNAVAILABLE').length,
  ...(status==='SCOPE_CHANGED'?{reason:'git_status_changed_during_checks'}:{})};
}
module.exports={summarizeProjectHealth};
