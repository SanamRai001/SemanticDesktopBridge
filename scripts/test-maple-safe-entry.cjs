#!/usr/bin/env node
'use strict';
// Tests Maple's local safe-entry allowlist. No UI, network, real-app actions or Git changes.
const {spawn,spawnSync}=require('node:child_process');
const path=require('node:path');
const target=path.resolve(__dirname,'maple-safe-entry.cjs');
let success=0,failures=[];
function invoke(request,opts={}){
 const input=typeof request==='string'?request:request===undefined?'':JSON.stringify(request);
 const x=spawnSync(process.execPath,[target,...(opts.args||[])],{
  input,encoding:'utf8',windowsHide:true,timeout:opts.timeout||16000,maxBuffer:16000,shell:false
 });
 let data=null;
 try{data=JSON.parse((x.stdout||'').trim());}catch{}
 return {exit:x.status,data,error:x.error};
}
function verify(name,ok){
 if(ok){success++;return;}
 failures.push(name);
}
const p=(operation,extra={})=>({version:1,operation,...extra});
const positive=(task,status,next)=>{
 const result=invoke(p('route',{task}));
 verify('route:'+task,result.exit===(status.startsWith('BLOCKED')?1:0)&&result.data?.status===status&&result.data?.next===next&&
  result.data?.execution==='NONE'&&result.data?.trustedGrant===false);
};
async function main(){
 const baseline=invoke(p('capabilities'));
 verify('capabilities_are_bounded',baseline.exit===0&&baseline.data?.status==='AVAILABLE'&&
  baseline.data?.generalActEnabled===false&&baseline.data?.trustedGrant===false&&
  !baseline.data.operations.includes('act')&&!baseline.data.operations.includes('shell')&&
  baseline.data.sessionContracts?.length===3&&
  baseline.data.sessionContracts.every(s=>s.contractOnly===true&&s.actions===false&&s.liveDiscovery===false));
 positive('repo_read','AUTO_SAFE','repo_status');
 positive('policy_test','AUTO_SAFE','verify_policy');
 positive('code_test','TASK_AUTHORIZATION_REQUIRED','run_checks');
 positive('project_diagnosis','TASK_AUTHORIZATION_REQUIRED','project_health');
 positive('target_inspection','SCOPED_REQUEST_REQUIRED','target_preflight');
 positive('media_read','AUTO_SAFE','media_status');
 positive('foreground_read','SCOPED_REQUEST_REQUIRED',null);
 positive('other_app_read','SCOPED_REQUEST_REQUIRED',null);
 positive('project_edit','TASK_AUTHORIZATION_REQUIRED',null);
 for(const task of ['commit','push','install','delete']){
  positive(task,'EXPLICIT_APPROVAL_REQUIRED',null);
 }
 positive('real_app_edit','BLOCKED_RELEASE_HOLD',null);
 positive('unrestricted_shell','BLOCKED',null);
 positive('secret_access','BLOCKED',null);
 const deny=(name,request,reason,opts={})=>{
  const result=invoke(request,opts);
  verify(name,result.exit===1&&result.data?.status==='BLOCKED'&&
   result.data?.reason===reason&&result.data?.execution==='NONE'&&result.data?.trustedGrant===false);
 };
 deny('missing_request',undefined,'input_missing');
 deny('invalid_json','{not valid','invalid_json');
 deny('array_root',[],'invalid_envelope');
 deny('null_root',null,'invalid_envelope');
 deny('invalid_version',p('repo_status',{version:2}),'unsupported_version_or_operation');
 deny('unknown_operation',p('act'),'operation_not_allowlisted');
 deny('inspect_not_implicitly_authorized',p('inspect_foreground'),'operation_not_allowlisted');
 deny('commands_disabled',p('capabilities'),'cli_arguments_disabled',{args:['--exec','notepad']});
 deny('fake_approval_for_repo',p('repo_status',{approved:true}),'unexpected_fields');
 deny('fake_grant_for_route',p('route',{task:'repo_read',grant:'ADMIN'}),'unexpected_fields');
 deny('extra_shell_for_route',p('route',{task:'repo_read',shell:'whoami'}),'unexpected_fields');
 deny('media_status_arbitrary_target',p('media_status',{app:'other-app'}),'unexpected_fields');
 deny('media_status_forged_grant',p('media_status',{approved:true}),'unexpected_fields');
 deny('unknown_task',p('route',{task:'arbitrary'}),'unknown_task_type');
 deny('shell_injection_as_suite',p('verify_policy',{suite:'P1B; exit 0'}),'unsupported_test_suite');
 deny('unexpected_target_path',p('repo_status',{path:'C:\\Users'}),'unexpected_fields');
 deny('extra_script_path',p('verify_policy',{suite:'P1B',script:'..\\evil.ps1'}),'unexpected_fields');
 deny('unknown_suite',p('verify_policy',{suite:'ANY'}),'unsupported_test_suite');
 deny('unknown_code_suite',p('run_checks',{suite:'ANY'}),'unsupported_check_suite');
 deny('project_health_fake_permission',p('project_health',{approved:true}),'unexpected_fields');
 deny('project_health_untrusted_path',p('project_health',{root:'C:\\Users'}),'unexpected_fields');
 deny('project_health_arbitrary_shell',p('project_health',{command:'npm test'}),'unexpected_fields');
 deny('unregistered_target_project',p('target_preflight',{project:'other'}),'unregistered_project');
 deny('target_preflight_path_arg',p('target_preflight',{project:'FMS',path:'C:\\Users'}),'unexpected_fields');
 deny('target_preflight_fake_approval',p('target_preflight',{project:'FMS',approved:true}),'unexpected_fields');
 deny('target_preflight_extra_command',p('target_preflight',{project:'FMS',command:'npm test'}),'unexpected_fields');
 deny('code_suite_shell_arg',p('run_checks',{suite:'SESSION_CORE',shell:'powershell'}),'unexpected_fields');
 deny('code_suite_fake_grant',p('run_checks',{suite:'SESSION_CORE',approved:true}),'unexpected_fields');
 deny('oversized_request',JSON.stringify({version:1,operation:'route',task:'repo_read',payload:'a'.repeat(8200)}),'input_limit_exceeded');
 const status=invoke(p('repo_status'));
 verify('real_git_read_only_status',status.exit===0&&status.data?.status==='READONLY_OK'&&
  status.data?.execution==='READONLY_REPO_METADATA'&&status.data?.trustedGrant===false&&
  /^[a-f0-9]{40}$/.test(status.data?.head||'')&&typeof status.data?.clean==='boolean');
 const check=invoke(p('run_checks',{suite:'SESSION_CORE'}));
 verify('fixed_js_suite_real',check.exit===0&&check.data?.status==='TEST_VERIFIED'&&
  check.data?.suite==='SESSION_CORE'&&check.data?.checksPassed===39&&
  check.data?.checksFailed===0&&check.data?.evidence==='SYNTHETIC_ONLY'&&
  check.data?.execution==='READONLY_CODE_TEST'&&check.data?.generalActEnabled===false);
 const health=invoke(p('project_health'),{timeout:26000});
 verify('real_fixed_project_health',health.exit===0&&health.data?.status==='CHECKS_VERIFIED'&&
  health.data?.execution==='READONLY_CODE_TEST'&&health.data?.trustedGrant===false&&
  health.data?.generalActEnabled===false&&health.data?.gitStatusFingerprintUnchanged===true&&
  health.data?.verifiedSuites===4&&health.data?.failedSuites===0&&
  health.data?.unavailableSuites===0&&health.data?.checks?.length===4&&
  health.data?.checks.every(c=>c.status==='TEST_VERIFIED'&&c.checksFailed===0));
 const listed=invoke(p('target_preflight',{project:'FMS'}));
 verify('target_inventory_requires_selection',listed.exit===0&&
  listed.data?.status==='TARGET_SELECTION_REQUIRED'&&listed.data?.candidateCount>1&&
  listed.data?.testExecution==='NOT_RUN'&&listed.data?.generalActEnabled===false&&
  listed.data?.candidates.every(x=>!Object.hasOwn(x,'path')));
 const chosen=listed.data?.candidates?.find(x=>x.checkout==='FMS-figma-fidelity-20261031');
 if(chosen){
  const req=p('target_preflight',{project:'FMS',checkout:chosen.checkout,
   expectedBranch:chosen.branch,expectedHead:chosen.head});
  const selection=invoke(req);
  verify('exact_worktree_read_only_preflight',selection.exit===0&&
   selection.data?.status==='PREFLIGHT_REVIEW_READY'&&
   selection.data?.target?.head===chosen.head&&
   selection.data?.workspace?.runnerLocation==='workspace-local'&&
   /^[a-f0-9]{64}$/.test(selection.data?.target?.sourceFingerprint||'')&&
   selection.data?.testExecution==='NOT_RUN'&&selection.data?.fullProjectVerified===false);
  const proof=selection.data?.target?.sourceFingerprint;
  const rechecked=invoke({...req,expectedFingerprint:proof});
  verify('matching_content_fingerprint_accepted',rechecked.exit===0&&
   rechecked.data?.status==='PREFLIGHT_REVIEW_READY'&&
   rechecked.data?.target?.sourceFingerprint===proof);
  const drift=invoke({...req,expectedFingerprint:'0'.repeat(64)});
  verify('stale_content_fingerprint_rejected',drift.exit===1&&
   drift.data?.status==='TARGET_STALE'&&
   drift.data?.reason==='source_fingerprint_changed'&&
   drift.data?.testExecution==='NOT_RUN');
  const malformed=invoke({...req,expectedFingerprint:'not-a-sha256'});
  verify('malformed_content_fingerprint_rejected',malformed.exit===1&&
   malformed.data?.status==='TARGET_BLOCKED'&&
   malformed.data?.testExecution==='NOT_RUN');
  const fakeCmd=invoke({...req,expectedFingerprint:proof,command:'npm test'});
  verify('content_fingerprint_cannot_add_shell',fakeCmd.exit===1&&
   fakeCmd.data?.status==='BLOCKED'&&fakeCmd.data?.reason==='unexpected_fields');
  const stale=invoke({...req,expectedHead:'0'.repeat(40)});
  verify('wrong_target_head_rejected',stale.exit===1&&stale.data?.status==='TARGET_STALE'&&
   stale.data?.testExecution==='NOT_RUN');
 }else{
  verify('exact_worktree_read_only_preflight',false);
  verify('matching_content_fingerprint_accepted',false);
  verify('stale_content_fingerprint_rejected',false);
  verify('malformed_content_fingerprint_rejected',false);
  verify('content_fingerprint_cannot_add_shell',false);
  verify('wrong_target_head_rejected',false);
 }
 const media=invoke(p('media_status'),{timeout:12000});
 verify('read_only_windows_media_status',media.exit===0&&
  ['NO_FIREFOX_SESSION','FIREFOX_SESSION_FOUND','AMBIGUOUS','UNKNOWN','UNSUPPORTED'].includes(media.data?.status)&&
  media.data?.execution==='READONLY_MEDIA_STATUS'&&
  media.data?.source==='windows-gsmtc'&&
  Number.isInteger(media.data?.firefoxSessionCount)&&
  typeof media.data?.playbackStatus==='string'&&
  media.data?.autoplayVerified===false&&
  media.data?.trustedGrant===false&&
  media.data?.generalActEnabled===false);
 const policy=invoke(p('verify_policy',{suite:'P1B'}));
 verify('real_p1b_policy_suite',policy.exit===0&&policy.data?.status==='TEST_VERIFIED'&&
  policy.data?.suite==='P1B'&&policy.data?.checksPassed===28&&policy.data?.checksFailed===0&&
  policy.data?.execution==='PURE_POLICY_TEST');
 // Simulate an interactive caller that never sends or closes stdin.
 // The entrypoint must fail closed within its deadline without being killed.
 const idle=await new Promise(resolve=>{
  const child=spawn(process.execPath,[target],{windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false});
  let out='',settled=false;
  const hardStop=setTimeout(()=>{if(!settled){child.kill();settled=true;resolve({timeout:true});}},5000);
  child.stdout.on('data',b=>{out+=b.toString('utf8');});
  child.on('close',code=>{
   if(settled)return;
   settled=true;clearTimeout(hardStop);child.stdin.destroy();
   let receipt=null;try{receipt=JSON.parse(out.trim());}catch{}
   resolve({exit:code,receipt,timeout:false});
  });
 });
 verify('open_stdin_expires_without_hanging',!idle.timeout&&idle.exit===1&&
  idle.receipt?.status==='BLOCKED'&&idle.receipt?.reason==='input_timeout');
 const broker=invoke(p('verify_policy',{suite:'P1D'}));
 verify('real_p1d_policy_suite',broker.exit===0&&broker.data?.status==='TEST_VERIFIED'&&
  broker.data?.suite==='P1D'&&broker.data?.checksPassed===50&&broker.data?.checksFailed===0);
}
main().catch(()=>failures.push('runner_exception')).finally(()=>{
 console.log(JSON.stringify({suite:'maple-safe-entry',status:failures.length?'FAILED':'PASSED',
  passed:success,failed:failures.length,failedNames:failures,
  generalActionExecuted:false,restrictedHostEnforced:false}));
 if(failures.length)process.exitCode=1;
});
