'use strict';
// Fixed FMS worktree metadata and workspace test-script preflight; never executes FMS tests.
const {inspectFmsTarget}=require('./maple-fms-target-reader.cjs');
let passed=0,failed=[];
const check=(name,v)=>v?passed++:failed.push(name);
const start=Date.now(),listing=inspectFmsTarget();
check('explicit_target_required',listing.status==='TARGET_SELECTION_REQUIRED');
check('multiple_registered_worktrees',listing.candidateCount>1&&listing.candidateCount<=40);
const figma=listing.candidates?.find(x=>x.checkout==='FMS-figma-fidelity-20261031');
check('figma_checkout_present',!!figma);
let selected=null;
if(figma){
 selected=inspectFmsTarget({checkout:figma.checkout,
  expectedBranch:figma.branch,expectedHead:figma.head});
 check('exact_target_preflight_available',selected.status==='PREFLIGHT_REVIEW_READY');
 check('same_explicit_identity',selected.target?.head===figma.head&&
  selected.target?.branch===figma.branch&&selected.target?.checkout===figma.checkout);
 const fingerprint=selected.target?.sourceFingerprint;
 check('content_fingerprint_is_scoped',/^[a-f0-9]{64}$/.test(fingerprint||'')&&
  selected.target?.sourceCoverage==='REVIEWED_FMS_FILES_AND_GIT_STATUS_ONLY'&&
  selected.target?.sourceFingerprintAtomic===false);
 const accepted=inspectFmsTarget({checkout:figma.checkout,expectedHead:figma.head,
  expectedBranch:figma.branch,expectedFingerprint:fingerprint});
 check('same_fingerprint_accepted',accepted.status==='PREFLIGHT_REVIEW_READY'&&
  accepted.target?.sourceFingerprint===fingerprint);
 const changed=inspectFmsTarget({checkout:figma.checkout,expectedHead:figma.head,
  expectedBranch:figma.branch,expectedFingerprint:'0'.repeat(64)});
 check('different_fingerprint_denied',changed.status==='TARGET_STALE'&&
  changed.reason==='source_fingerprint_changed'&&changed.testExecution==='NOT_RUN');
 const invalid=inspectFmsTarget({checkout:figma.checkout,expectedHead:figma.head,
  expectedBranch:figma.branch,expectedFingerprint:'not-a-digest'});
 check('invalid_expected_fingerprint_denied',invalid.status==='TARGET_BLOCKED'&&
  invalid.testExecution==='NOT_RUN');
 check('read_only_no_tests',selected.testExecution==='NOT_RUN'&&
  selected.generalActEnabled===false&&selected.trustedGrant===false);
 check('runner_found_in_workspace',selected.workspace?.runnerLocation==='workspace-local');
 check('runner_version_discovered_not_execution',/^\d+\.\d+\.\d+/.test(selected.workspace?.runnerVersion||'')&&
  selected.workspace?.cliFlagsVerified===false);
 check('script_review_matches',selected.workspace?.testScriptReviewed===true);
 check('focused_suite_present',selected.workspace?.focusedCandidates?.some(t=>t.test==='src/components/BestCourtFinder.test.tsx'&&t.exists));
 check('no_external_test_results',selected.fullProjectVerified===false&&
  !Object.hasOwn(selected,'checksPassed'));
 const stale=inspectFmsTarget({checkout:figma.checkout,
  expectedBranch:figma.branch,expectedHead:'0'.repeat(40)});
 check('wrong_head_is_stale',stale.status==='TARGET_STALE'&&stale.testExecution==='NOT_RUN');
}
const elapsed=Date.now()-start;
console.log(JSON.stringify({suite:'maple-fms-target-live',status:failed.length?'FAILED':'PASSED',
 passed,failed:failed.length,failedNames:failed,
 evidence:'REAL_FIXED_FMS_READONLY_PREFLIGHT',elapsedMs:elapsed,
 candidateCount:listing.candidateCount,preflightStatus:selected?.status||null,
 runnerLocation:selected?.workspace?.runnerLocation||null,
 testExecution:'NOT_RUN',fmsWrites:0,unrestrictedToolHost:false}));
if(failed.length)process.exitCode=1;
