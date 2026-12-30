#!/usr/bin/env node
'use strict';
// Maple restricted DEVELOPMENT entrypoint: fixed read-only operations only.
// This script is not a trusted host boundary, grant issuer, service, or action adapter.
// No arbitrary commands, targets, file paths, user content, GUI operations or act().
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {supportedKinds}=require('./maple-session-core.cjs');
const {parseGitStatus}=require('../packages/maple-gateway/src/scripts/maple-git-status.cjs');
const {CHECKS,interpretCheckResult}=require('./maple-fixed-checks.cjs');
const {summarizeProjectHealth}=require('./maple-project-health.cjs');
const {inspectFmsTarget}=require('./maple-fms-target-reader.cjs');
const ROOT=path.resolve(__dirname,'..');
const SCHEMA='maple.safe-entry/0.1';
const TASKS=Object.freeze({
 repo_read:{status:'AUTO_SAFE',next:'repo_status',reason:'bounded_project_metadata'},
 policy_test:{status:'AUTO_SAFE',next:'verify_policy',reason:'pure_offline_policy_test'},
 code_test:{status:'TASK_AUTHORIZATION_REQUIRED',next:'run_checks',reason:'fixed_repository_tests_execute_local_code'},
 project_diagnosis:{status:'TASK_AUTHORIZATION_REQUIRED',next:'project_health',reason:'fixed_repository_diagnostic_executes_local_tests'},
 target_inspection:{status:'SCOPED_REQUEST_REQUIRED',next:'target_preflight',reason:'exact_worktree_identity_required'},
 media_read:{status:'AUTO_SAFE',next:'media_status',reason:'firefox_media_state_without_titles'},
 foreground_read:{status:'SCOPED_REQUEST_REQUIRED',next:null,reason:'ui_metadata_can_be_private'},
 other_app_read:{status:'SCOPED_REQUEST_REQUIRED',next:null,reason:'data_owner_and_scope_not_verified'},
 project_edit:{status:'TASK_AUTHORIZATION_REQUIRED',next:null,reason:'standing_auto_use_is_not_edit_permission'},
 commit:{status:'EXPLICIT_APPROVAL_REQUIRED',next:null,reason:'persistent_git_change'},
 push:{status:'EXPLICIT_APPROVAL_REQUIRED',next:null,reason:'remote_git_side_effect'},
 install:{status:'EXPLICIT_APPROVAL_REQUIRED',next:null,reason:'software_environment_change'},
 delete:{status:'EXPLICIT_APPROVAL_REQUIRED',next:null,reason:'potentially_destructive'},
 real_app_edit:{status:'BLOCKED_RELEASE_HOLD',next:null,reason:'p4_trusted_execution_not_released'},
 unrestricted_shell:{status:'BLOCKED',next:null,reason:'capability_not_exposed'},
 secret_access:{status:'BLOCKED',next:null,reason:'secret_access_not_exposed'}
});
const SUITES=Object.freeze({
 P1B:'test-maple-plan-policy.ps1',
 P1D:'test-maple-broker-model.ps1'
});
function response(status,extra={}){
 return {schema:SCHEMA,status,execution:'NONE',trustedGrant:false,generalActEnabled:false,...extra};
}
function sameKeys(obj,allowed){
 return obj && Object.getPrototypeOf(obj)===Object.prototype &&
  Object.keys(obj).length===allowed.length &&
  Object.keys(obj).every(k=>allowed.includes(k)) &&
  allowed.every(k=>Object.hasOwn(obj,k));
}
function fail(reason){return response('BLOCKED',{reason});}
function boundedCommand(command,args,{timeoutMs=5000,maxBytes=16000}={}){
 const r=spawnSync(command,args,{
  cwd:ROOT,shell:false,windowsHide:true,encoding:'utf8',timeout:timeoutMs,
  maxBuffer:maxBytes,env:process.env
 });
 if(r.error||r.status!==0||r.signal||typeof r.stdout!=='string'||
    Buffer.byteLength(r.stdout,'utf8')>=maxBytes){
  return null;
 }
 return r.stdout;
}
function readGitSnapshot(){
 const raw=boundedCommand('git',['-C',ROOT,'status','--porcelain=v2','--branch','-z'],
  {timeoutMs:5000,maxBytes:65536});
 if(raw===null)return {error:'read_only_git_unavailable'};
 const meta=parseGitStatus(raw);
 if(!meta)return {error:'unexpected_git_metadata'};
 // Private paths stay local; digest detects changes in the Git *status*, not file bytes.
 return {meta,fingerprint:createHash('sha256').update(raw,'utf8').digest('hex')};
}
function repoStatus(){
 const snap=readGitSnapshot();
 if(snap.error)return fail(snap.error);
 return response('READONLY_OK',{execution:'READONLY_REPO_METADATA',...snap.meta});
}
function verifyPolicy(suite){
 const file=SUITES[suite];
 if(!file)return fail('unsupported_test_suite');
 const stdout=boundedCommand('powershell.exe',[
  '-NoProfile','-NonInteractive','-File',path.join(ROOT,'scripts',file)
 ],{timeoutMs:14000,maxBytes:32000});
 if(stdout===null)return fail('policy_test_runner_failed');
 let parsed;
 try{parsed=JSON.parse(stdout.trim());}catch{return fail('policy_test_receipt_invalid');}
 const passed=Number.isInteger(parsed.checksPassed)?parsed.checksPassed:parsed.passed;
 const failed=Number.isInteger(parsed.checksFailed)?parsed.checksFailed:parsed.failed;
 if(!Number.isInteger(passed)||passed<=0||!Number.isInteger(failed)||failed!==0)return fail('policy_test_not_verified');
 return response('TEST_VERIFIED',{execution:'PURE_POLICY_TEST',suite,checksPassed:passed,checksFailed:0});
}
function runChecks(id){
 if(!Object.hasOwn(CHECKS,id))return fail('unsupported_check_suite');
 const file=CHECKS[id].file;
 const proc=spawnSync(process.execPath,[path.join(ROOT,'scripts',file)],{
  cwd:ROOT,shell:false,windowsHide:true,encoding:'utf8',timeout:7000,maxBuffer:8192,
  env:process.env
 });
 const checked=interpretCheckResult(id,proc);
 return response(checked.status,{execution:checked.status==='TEST_VERIFIED'||checked.status==='TEST_FAILED'? 'READONLY_CODE_TEST':'NONE',suite:id,...Object.fromEntries(Object.entries(checked).filter(([k])=>k!=='status'))});
}
function projectHealth(){
 const before=readGitSnapshot();
 if(before.error)return response('CHECKS_INCOMPLETE',{reason:before.error,
  execution:'NONE',evidence:'NO_TESTS_EXECUTED'});
 const checks=Object.keys(CHECKS).map(suite=>({suite,...runChecks(suite)}));
 const after=readGitSnapshot();
 if(after.error)return response('CHECKS_INCOMPLETE',{reason:'postcheck_'+after.error,
  execution:'READONLY_CODE_TEST',evidence:'FIXED_LOCAL_SYNTHETIC_AND_MOCK_TESTS'});
 const summary=summarizeProjectHealth({before,after,checks});
 return response(summary.status,Object.fromEntries(Object.entries(summary)
  .filter(([key])=>key!=='status')));
}
function mediaStatus(){
 const stdout=boundedCommand('powershell.exe',[
  '-NoProfile','-NonInteractive','-File',path.join(ROOT,'scripts','maple-media-status.ps1')
 ],{timeoutMs:8500,maxBytes:2048});
 if(stdout===null)return fail('media_status_probe_failed');
 let data;
 try{data=JSON.parse(stdout.trim());}catch{return fail('invalid_media_status_receipt');}
 const statuses=['NO_FIREFOX_SESSION','FIREFOX_SESSION_FOUND','AMBIGUOUS','UNKNOWN','UNSUPPORTED'];
 const states=['Playing','Paused','Stopped','Changing','Closed','Opened','UNKNOWN'];
 if(data?.schema!=='maple.media-status/0.1'||!statuses.includes(data.status)||
    !Number.isInteger(data.firefoxSessionCount)||data.firefoxSessionCount<0||
    !states.includes(data.playbackStatus)||data.metadataRead!==false||
    data.appActionExecuted!==false||data.autoplayVerified!==false)
  return fail('invalid_media_status_receipt');
 return response(data.status,{
  execution:'READONLY_MEDIA_STATUS',source:'windows-gsmtc',
  firefoxSessionCount:data.firefoxSessionCount,playbackStatus:data.playbackStatus,
  autoplayVerified:false
 });
}
function handle(req){
 if(!req||typeof req!=='object'||Array.isArray(req)||Object.getPrototypeOf(req)!==Object.prototype)return fail('invalid_envelope');
 if(!Object.hasOwn(req,'version')||req.version!==1||typeof req.operation!=='string')return fail('unsupported_version_or_operation');
 switch(req.operation){
 case 'capabilities':
  if(!sameKeys(req,['version','operation']))return fail('unexpected_fields');
  return response('AVAILABLE',{operations:['capabilities','route','repo_status','verify_policy','run_checks','project_health','target_preflight','media_status'],
   sessionContracts:supportedKinds(),allowedPolicySuites:Object.keys(SUITES),
   allowedCodeSuites:Object.keys(CHECKS),
   note:'Development helper only; tests are repository code, not a sandbox or independent proof.'});
 case 'route':{
  if(!sameKeys(req,['version','operation','task'])||typeof req.task!=='string')return fail('unexpected_fields');
  const choice=TASKS[req.task];
  if(!choice)return fail('unknown_task_type');
  return response(choice.status,{task:req.task,next:choice.next,reason:choice.reason});
 }
 case 'repo_status':
  if(!sameKeys(req,['version','operation']))return fail('unexpected_fields');
  return repoStatus();
 case 'run_checks':
  if(!sameKeys(req,['version','operation','suite'])||typeof req.suite!=='string')return fail('unexpected_fields');
  return runChecks(req.suite);
 case 'project_health':
  if(!sameKeys(req,['version','operation']))return fail('unexpected_fields');
  return projectHealth();
 case 'target_preflight':{
  const inventory=sameKeys(req,['version','operation','project']);
  const selected=sameKeys(req,['version','operation','project','checkout','expectedBranch','expectedHead']);
  const attested=sameKeys(req,['version','operation','project','checkout','expectedBranch','expectedHead','expectedFingerprint']);
  if(!inventory&&!selected&&!attested)return fail('unexpected_fields');
  if(req.project!=='FMS')return fail('unregistered_project');
  const report=inspectFmsTarget(selected||attested?{checkout:req.checkout,
   expectedBranch:req.expectedBranch,expectedHead:req.expectedHead,
   ...(attested?{expectedFingerprint:req.expectedFingerprint}:{})}:{});
  return response(report.status,Object.fromEntries(Object.entries(report).filter(([key])=>key!=='status')));
 }
 case 'media_status':
  if(!sameKeys(req,['version','operation']))return fail('unexpected_fields');
  return mediaStatus();
 case 'verify_policy':
  if(!sameKeys(req,['version','operation','suite'])||typeof req.suite!=='string')return fail('unexpected_fields');
  return verifyPolicy(req.suite);
 default:return fail('operation_not_allowlisted');
 }
}
async function readInput(){
 // A manually invoked CLI may inherit an open stdin pipe forever.
 // A strict deadline prevents an abandoned process from waiting indefinitely.
 return await new Promise((resolve,reject)=>{
  let bytes=0,chunks=[],finished=false;
  const finish=(err,value)=>{
   if(finished)return;
   finished=true;clearTimeout(timer);
   process.stdin.pause();
   process.stdin.removeListener('data',onData);
   process.stdin.removeListener('end',onEnd);
   process.stdin.removeListener('error',onError);
   if(err)reject(err);else resolve(value);
  };
  const onData=chunk=>{
   bytes+=chunk.length;
   if(bytes>8192){finish(Error('input_limit_exceeded'));return;}
   chunks.push(chunk);
  };
  const onEnd=()=>{
   if(bytes===0){finish(Error('input_missing'));return;}
   let data;
   try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
   catch{finish(Error('invalid_json'));return;}
   finish(null,data);
  };
  const onError=()=>finish(Error('input_stream_failed'));
  const timer=setTimeout(()=>finish(Error('input_timeout')),2500);
  process.stdin.on('data',onData);
  process.stdin.on('end',onEnd);
  process.stdin.on('error',onError);
  process.stdin.resume();
 });
}
(async()=>{
 let out;
 try{
  // No command-line arguments: requests arrive as one JSON document on STDIN.
  if(process.argv.length!==2){out=fail('cli_arguments_disabled');}
  else{out=handle(await readInput());}
 }catch(e){
  out=fail(['input_limit_exceeded','input_missing','input_timeout','invalid_json'].includes(e.message)?e.message:'request_failed');
 }
 console.log(JSON.stringify(out));
 if(['BLOCKED','BLOCKED_RELEASE_HOLD','TEST_FAILED','TEST_UNAVAILABLE','CHECKS_FAILED','CHECKS_INCOMPLETE','SCOPE_CHANGED',
  'TARGET_BLOCKED','TARGET_STALE','TARGET_UNAVAILABLE','PREFLIGHT_INCOMPLETE'].includes(out.status))process.exitCode=1;
})();
