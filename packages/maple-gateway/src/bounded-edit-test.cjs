'use strict';
// One connected request; one fresh local approval; exactly one edit followed by
// one bounded Node test. Nothing is authorized across MCP calls.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createRankPolicy}=require('./permission-ranks.cjs');
const {resolveTarget}=require('./dev-rank-dispatcher.cjs');
const {runAuthorized}=require('./rank-execution-context.cjs');
const {requestRankApproval}=require('./one-use-task-approval.cjs');
const SHA256=/^[a-f0-9]{64}$/;
const SHA40=/^[a-f0-9]{40}$/;
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
 Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const hash=b=>createHash('sha256').update(b).digest('hex');
const fail=(reason,extra={})=>({schema:'maple.bounded-edit-test/0.1',status:'BLOCKED',reason,...extra});
const result=(status,reason,extra={})=>({schema:'maple.bounded-edit-test/0.1',status,reason,...extra});
function snapshot(spec,repoConfig){
 if(!exact(spec,['repo','branch','head','path','fileSha256','oldText','newText','testPath','testSha256'])||
   typeof spec.repo!=='string'||typeof spec.branch!=='string'||!SHA40.test(spec.head)||
   !SHA256.test(spec.fileSha256)||!SHA256.test(spec.testSha256)||
   typeof spec.oldText!=='string'||!spec.oldText.length||spec.oldText.length>420||
   typeof spec.newText!=='string'||spec.newText.length>420||
   spec.oldText===spec.newText||spec.path===spec.testPath||
   typeof spec.testPath!=='string'||!/\.test\.(cjs|mjs|js)$/i.test(spec.testPath))return null;
 const file=resolveTarget('maple_dev_replace_text',{repo:spec.repo,path:spec.path},repoConfig);
 const test=resolveTarget('maple_dev_check',{repo:spec.repo,operation:'node_test',path:spec.testPath},repoConfig);
 if(!file||!test||file.id!==test.id||file.branch!==test.branch||file.head!==test.head||
   file.branch!==spec.branch||file.head!==spec.head||
   file.path!==spec.path||test.codePin!==spec.testSha256)return null;
 const root=repoConfig.repositories[spec.repo].path;
 const target=path.resolve(root,...spec.path.split('/'));
 const tested=path.resolve(root,...spec.testPath.split('/'));
 try{
  const src=fs.readFileSync(target);
  const ts=fs.readFileSync(tested);
  if(src.length>1024*1024||ts.length>512*1024||hash(src)!==spec.fileSha256||hash(ts)!==spec.testSha256)
   return null;
  const original=new TextDecoder('utf-8',{fatal:true}).decode(src);
  const first=original.indexOf(spec.oldText);
  if(first<0||original.indexOf(spec.oldText,first+spec.oldText.length)!==-1)return null;
  const next=original.slice(0,first)+spec.newText+original.slice(first+spec.oldText.length);
  const expectedAfter=hash(Buffer.from(next));
  if(expectedAfter===spec.fileSha256||Buffer.byteLength(next)>1024*1024)return null;
  return Object.freeze({repo:spec.repo,branch:spec.branch,head:spec.head,
    path:spec.path,fileSha256:spec.fileSha256,testPath:spec.testPath,testSha256:spec.testSha256,
    expectedAfter,root,target,tested,oldText:spec.oldText,newText:spec.newText});
 }catch{return null;}
}
function createBoundedEditTest({invoke,repoConfig,approve=requestRankApproval,lookup=snapshot}={}){
 if(typeof invoke!=='function'||typeof approve!=='function'||typeof lookup!=='function'||
   !repoConfig?.repositories)throw TypeError('trusted_dependencies_required');
 const policy=createRankPolicy();
 let busy=false,closed=false,epoch=0;
 const policyOK=p=>['source.edit','tests.run'].every(action=>{
  const check=policy.evaluate({action,resource:{kind:'repository',id:p.repo,branch:p.branch},
    path:action==='source.edit'?p.path:null},null);
  return check.status==='ASK_RANK'&&check.requiredRank===2;
 });
 function still(p,spec){
  const now=lookup(spec,repoConfig);
  return now&&now.repo===p.repo&&now.branch===p.branch&&now.head===p.head&&
    now.fileSha256===p.fileSha256&&now.testSha256===p.testSha256&&
    now.expectedAfter===p.expectedAfter&&now.path===p.path&&now.testPath===p.testPath;
 }
 function sameBranchHead(p){
  const r=resolveTarget('maple_dev_check',{repo:p.repo,operation:'node_test',path:p.testPath},repoConfig);
  return r&&r.branch===p.branch&&r.head===p.head&&r.codePin===p.testSha256;
 }
 async function execute(spec){
  if(closed)return fail('task_runner_shutdown');
  if(busy)return fail('task_runner_busy');
  const plan=lookup(spec,repoConfig);
  if(!plan||!policyOK(plan))return fail('invalid_or_changed_task_scope');
  busy=true;const beforeEpoch=epoch;
  try{
   const decision=await approve({rank:2,rankName:'Develop',durationMs:300000,
     canRemember:false,taskBatch:true,actions:['source.edit','tests.run'],
     workspaceLabel:`${plan.repo} / ${plan.branch} / ${plan.head.slice(0,12)}`,
     note:`File: ${plan.path} (${plan.fileSha256.slice(0,12)}) -> ${plan.expectedAfter.slice(0,12)}. Replace ${JSON.stringify(plan.oldText)} with ${JSON.stringify(plan.newText)}. Test: ${plan.testPath} (${plan.testSha256.slice(0,12)}). No commit or push.`});
   if(closed||epoch!==beforeEpoch)return fail('task_revoked_during_approval');
   if(decision?.status==='DENIED')return result('DENIED','owner_declined');
   if(decision?.status!=='ALLOW_ONCE')return fail('fresh_exact_task_approval_required');
   if(!still(plan,spec))return fail('task_changed_after_approval');
   // The legacy operations implementation itself validates exact file SHA,
   // duplicate oldText, path scope and safe atomic rename.
   let edit;
   try{
    edit=runAuthorized('write',()=>invoke('maple_dev_replace_text',{
     repo:plan.repo,path:plan.path,expectedSha256:plan.fileSha256,
     oldText:plan.oldText,newText:plan.newText
    }));
   }catch{return result('UNKNOWN','edit_effect_uncertain',{stage:'edit'});}
   const after=()=>{
    try{return hash(fs.readFileSync(plan.target));}catch{return null;}
   };
   if(edit?.status!=='OK'||edit.afterSha256!==plan.expectedAfter||after()!==plan.expectedAfter){
    return result('UNKNOWN','edit_effect_requires_reconciliation',{
      stage:'edit',sourceMatchesExpected:after()===plan.expectedAfter});
   }
   // No second approval; one-time ability to TEST is created only for the
   // second step inside this same connected request, after edit verification.
   let testSourceSha=null;
   try{testSourceSha=hash(fs.readFileSync(plan.tested));}catch{}
   if(closed||epoch!==beforeEpoch||!sameBranchHead(plan)||
      testSourceSha!==plan.testSha256)
    return result('PARTIAL','pretest_reconciliation_required',{sourceEdited:true,testRun:false});
   let check;
   try{check=runAuthorized('test',()=>invoke('maple_dev_check',{
    repo:plan.repo,operation:'node_test',path:plan.testPath
   }));}
   catch{return result('UNKNOWN','test_effect_uncertain',{sourceEdited:true,testRun:true});}
   if(closed||epoch!==beforeEpoch)return result('UNKNOWN','task_revoked_after_test_dispatch',
     {sourceEdited:true,testRun:true});
   let sourceAfter=null,testAfter=null;
   try{sourceAfter=hash(fs.readFileSync(plan.target));testAfter=hash(fs.readFileSync(plan.tested));}
   catch{return result('UNKNOWN','post_test_files_unreadable',{sourceEdited:true,testRun:true});}
   if(sourceAfter!==plan.expectedAfter||testAfter!==plan.testSha256||!sameBranchHead(plan))
    return result('UNKNOWN','post_test_identity_or_files_changed',{sourceEdited:true,testRun:true});
   if(check?.status!=='OK'||check.exitCode!==0||check.timedOut)
    return result('PARTIAL','test_failed_or_unverified',{sourceEdited:true,testRun:true,
      testExitCode:Number.isInteger(check?.exitCode)?check.exitCode:null});
   return result('VERIFIED',null,{repo:plan.repo,branch:plan.branch,
    sourceEdited:true,testRun:true,sourceSha256:plan.expectedAfter,
    testSourceSha256:plan.testSha256,testExitCode:0,
    scope:'EXACT_ONE_CALL_EDIT_AND_TEST',publicationAllowed:false});
  }finally{busy=false;}
 }
 function shutdown(){closed=true;epoch++;}
 return Object.freeze({execute,shutdown,status:()=>({busy,closed})});
}
module.exports={createBoundedEditTest,snapshot};
