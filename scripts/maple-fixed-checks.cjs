'use strict';
// Fixed, reviewed, synthetic-only code suites; no arbitrary shell/script path.
const CHECKS=Object.freeze({
 GIT_PARSER:Object.freeze({file:'test-maple-git-status.cjs',suite:'maple-git-status',evidence:'SYNTHETIC_ONLY'}),
 SESSION_CORE:Object.freeze({file:'test-maple-session-core.cjs',suite:'maple-session-core',evidence:'SYNTHETIC_ONLY'}),
 BROWSER_READER:Object.freeze({file:'test-maple-managed-browser-reader.cjs',suite:'maple-managed-browser-reader',evidence:'MOCK_ADAPTER_ONLY'}),
 WINAPP_READER:Object.freeze({file:'test-maple-winapp-window-reader.cjs',suite:'maple-winapp-window-reader',evidence:'SYNTHETIC_ONLY'})
});
function interpretCheckResult(id,proc){
 const spec=Object.hasOwn(CHECKS,id)?CHECKS[id]:null;
 if(!spec)return {status:'BLOCKED',reason:'unsupported_check_suite'};
 if(!proc||proc.error||proc.signal||!Number.isInteger(proc.status)||
    typeof proc.stdout!=='string'||Buffer.byteLength(proc.stdout,'utf8')>=8192)
  return {status:'TEST_UNAVAILABLE',reason:'check_runner_unavailable'};
 let obj;
 try{obj=JSON.parse(proc.stdout.trim());}
 catch{return {status:'TEST_UNAVAILABLE',reason:'check_receipt_invalid'};}
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||
    obj.suite!==spec.suite||obj.evidence!==spec.evidence||
    !Number.isInteger(obj.passed)||obj.passed<0||
    !Number.isInteger(obj.failed)||obj.failed<0||
    !Array.isArray(obj.failedNames)||
    obj.failedNames.length!==obj.failed||
    obj.failedNames.some(x=>typeof x!=='string'||!/^[A-Za-z0-9_.:-]{1,80}$/.test(x)))
  return {status:'TEST_UNAVAILABLE',reason:'check_receipt_invalid'};
 if(proc.status===0&&obj.status==='PASSED'&&obj.passed>0&&obj.failed===0)
  return {status:'TEST_VERIFIED',checksPassed:obj.passed,checksFailed:0,evidence:spec.evidence};
 if(proc.status!==0&&obj.status==='FAILED'&&obj.failed>0)
  return {status:'TEST_FAILED',checksPassed:obj.passed,checksFailed:obj.failed,
   failedNames:obj.failedNames.slice(0,8),
   failureNamesTruncated:obj.failed>8,evidence:spec.evidence};
 return {status:'TEST_UNAVAILABLE',reason:'check_result_exit_mismatch'};
}
module.exports={CHECKS,interpretCheckResult};
