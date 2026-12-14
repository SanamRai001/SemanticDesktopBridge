'use strict';
// Synthetic subprocess receipts. No process is spawned by this suite.
const {CHECKS,interpretCheckResult}=require('./maple-fixed-checks.cjs');
let passed=0,failed=[];
const test=(name,v)=>v?passed++:failed.push(name);
const info=CHECKS.SESSION_CORE;
const receipt=(state='PASSED',numFailed=0)=>JSON.stringify({
 suite:info.suite,evidence:info.evidence,status:state,passed:39,
 failed:numFailed,failedNames:Array.from({length:numFailed},(_,i)=>'test_'+i)
});
const run=(id,out,status=0)=>interpretCheckResult(id,{stdout:out,status,signal:null,error:null});
test('fixed_allowlist',Object.keys(CHECKS).length===4&&Object.values(CHECKS).every(x=>x.file.startsWith('test-maple-')&&x.file.endsWith('.cjs')));
test('verified_when_exit_and_receipt_agree',run('SESSION_CORE',receipt()).status==='TEST_VERIFIED');
test('failed_tests_not_verification',run('SESSION_CORE',receipt('FAILED',1),1).status==='TEST_FAILED');
test('failed_names_bounded',run('SESSION_CORE',receipt('FAILED',12),1).failedNames.length===8);
test('failed_names_truncated',run('SESSION_CORE',receipt('FAILED',12),1).failureNamesTruncated===true);
test('exit_nonzero_cannot_claim_pass',run('SESSION_CORE',receipt(),1).status==='TEST_UNAVAILABLE');
test('exit_zero_cannot_claim_fail',run('SESSION_CORE',receipt('FAILED',1)).status==='TEST_UNAVAILABLE');
test('wrong_suite_denied',run('WINAPP_READER',receipt()).status==='TEST_UNAVAILABLE');
test('unknown_suite_denied',run('ARBITRARY',receipt()).status==='BLOCKED');
test('missing_result_denied',interpretCheckResult('SESSION_CORE',null).status==='TEST_UNAVAILABLE');
test('malformed_stdout_denied',run('SESSION_CORE','not_json').status==='TEST_UNAVAILABLE');
test('signal_killed_denied',interpretCheckResult('SESSION_CORE',{stdout:receipt(),status:null,signal:'SIGTERM'}).status==='TEST_UNAVAILABLE');
test('error_denied',interpretCheckResult('SESSION_CORE',{stdout:receipt(),status:1,error:Error('spawn_failed')}).status==='TEST_UNAVAILABLE');
test('missing_failed_names_denied',run('SESSION_CORE',JSON.stringify({suite:info.suite,evidence:info.evidence,status:'PASSED',passed:1,failed:0})).status==='TEST_UNAVAILABLE');
test('fake_provider_evidence_denied',run('SESSION_CORE',JSON.stringify({...JSON.parse(receipt()),evidence:'REAL_DESKTOP'})).status==='TEST_UNAVAILABLE');
test('malicious_failure_name_denied',run('SESSION_CORE',JSON.stringify({...JSON.parse(receipt('FAILED',1)),failedNames:['C:/Users/private/file']}),1).status==='TEST_UNAVAILABLE');
test('output_limit_denied',run('SESSION_CORE','x'.repeat(8192)).status==='TEST_UNAVAILABLE');
console.log(JSON.stringify({suite:'maple-fixed-checks',status:failed.length?'FAILED':'PASSED',passed,failed:failed.length,failedNames:failed,evidence:'SYNTHETIC_ONLY',osActions:0}));
if(failed.length)process.exitCode=1;
