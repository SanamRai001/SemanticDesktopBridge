'use strict';
// Pure contract tests: do not run project checks or read the filesystem.
const {CHECKS}=require('./maple-fixed-checks.cjs');
const {summarizeProjectHealth}=require('./maple-project-health.cjs');
const suites=Object.keys(CHECKS);
const snap=(o={})=>({meta:{branch:'feature/test',head:'a'.repeat(40),
 clean:false,changedEntries:3},fingerprint:'f'.repeat(64),...o});
const checks=()=>suites.map(suite=>({suite,status:'TEST_VERIFIED',
 checksPassed:10,checksFailed:0,evidence:CHECKS[suite].evidence}));
const run=(options={})=>summarizeProjectHealth({
 before:snap(),after:snap(),checks:checks(),...options
});
let passed=0,failed=[];
const test=(name,ok)=>ok?passed++:failed.push(name);
const good=run();
test('all_verified',good.status==='CHECKS_VERIFIED'&&good.verifiedSuites===4);
test('no_owner_grant',good.generalActEnabled===false&&good.trustedGrant===false);
test('scope_declared',good.targetScope==='MAPLE_FIXED_REPOSITORY_ONLY'&&good.coverage==='FOCUSED_REGRESSIONS_ONLY'&&good.fullProjectVerified===false);
test('no_path_leak',!JSON.stringify(good).includes('original.txt'));
test('status_hash_not_returned',!JSON.stringify(good).includes('f'.repeat(64)));
test('dirty_not_a_test_failure',good.repository.clean===false&&good.status==='CHECKS_VERIFIED');
test('branch_changed',run({after:snap({meta:{...snap().meta,branch:'other'}})}).status==='SCOPE_CHANGED');
test('head_changed',run({after:snap({meta:{...snap().meta,head:'b'.repeat(40)}})}).status==='SCOPE_CHANGED');
test('git_status_changed',run({after:snap({fingerprint:'e'.repeat(64)})}).status==='SCOPE_CHANGED');
test('missing_before',run({before:null}).status==='CHECKS_INCOMPLETE');
test('missing_after',run({after:null}).status==='CHECKS_INCOMPLETE');
test('invalid_hash',run({before:snap({fingerprint:'not-a-hash'})}).status==='CHECKS_INCOMPLETE');
test('missing_suite',run({checks:checks().slice(0,3)}).status==='CHECKS_INCOMPLETE');
test('unknown_suite',run({checks:checks().map((x,i)=>i===0?{...x,suite:'SHELL'}:x)}).status==='CHECKS_INCOMPLETE');
test('wrong_suite_order',run({checks:checks().reverse()}).status==='CHECKS_INCOMPLETE');
test('no_fake_pass',run({checks:checks().map((x,i)=>i===0?{...x,checksFailed:1}:x)}).status==='CHECKS_INCOMPLETE');
const withFailed=checks();withFailed[1]={...withFailed[1],status:'TEST_FAILED',checksFailed:1,failedNames:['synthetic_failure']};
test('true_test_failure',run({checks:withFailed}).status==='CHECKS_FAILED');
const unavailable=checks();unavailable[2]={suite:unavailable[2].suite,status:'TEST_UNAVAILABLE',reason:'runner_timeout'};
test('missing_runner_not_success',run({checks:unavailable}).status==='CHECKS_INCOMPLETE');
test('unavailable_precedes_failed',run({checks:withFailed.map((x,i)=>i===2?unavailable[i]:x)}).status==='CHECKS_INCOMPLETE');
test('scope_changed_precedes_failed',run({checks:withFailed,after:snap({fingerprint:'e'.repeat(64)})}).status==='SCOPE_CHANGED');
test('evidence_cannot_be_upgraded',run({checks:checks().map((x,i)=>i===2?{...x,evidence:'REAL_BROWSER'}:x)}).status==='CHECKS_INCOMPLETE');
test('negative_count_denied',run({before:snap({meta:{...snap().meta,changedEntries:-1}})}).status==='CHECKS_INCOMPLETE');
console.log(JSON.stringify({suite:'maple-project-health',status:failed.length?'FAILED':'PASSED',
 passed,failed:failed.length,failedNames:failed,evidence:'SYNTHETIC_ONLY',osActions:0}));
if(failed.length)process.exitCode=1;
