'use strict';
// Bounded edit-and-test permission adapter. Reuses Maple's already working,
// local Windows Yes/No approval broker; never issues a reusable rank grant.
// This module is invoked only by the existing single-call edit-and-test runner.
const {requestLocalApproval}=require('./local-owner-approval.cjs');
const fail=reason=>({status:'BLOCKED',reason});
const visibleText=s=>typeof s==='string'&&s.length>0&&
  !/[\0\x01-\x08\x0b-\x1f\x7f]/.test(s);
const allowedKeys=['rank','rankName','durationMs','canRemember','taskBatch','actions','workspaceLabel','note'];
function valid(d){
 if(!d||typeof d!=='object'||Array.isArray(d)||
    Object.getPrototypeOf(d)!==Object.prototype||
    Object.keys(d).sort().join(',')!==allowedKeys.slice().sort().join(',')||
    d.rank!==2||d.rankName!=='Develop'||d.taskBatch!==true||
    d.canRemember!==false||d.durationMs!==300000||
    !Array.isArray(d.actions)||d.actions.length!==2||
    d.actions[0]!=='source.edit'||d.actions[1]!=='tests.run'||
    !visibleText(d.workspaceLabel)||d.workspaceLabel.length>300||
    !visibleText(d.note)||d.note.length>2400)return false;
 return true;
}
function formatPrompt(details){
 const message=[
  'Maple asks to perform ONE exact Rank 2 developer task.',
  '',
  'Repository / branch / HEAD: '+details.workspaceLabel,
  'Reviewed edit and test:',
  details.note,
  '',
  'YES = approve only this exact edit, followed by one pinned Node test.',
  'NO = decline. NO is the safe default.',
  '',
  'Only the caller-verified repository, branch, HEAD, file hashes and',
  'source replacement are authorized. All identities are checked again',
  'after the local response, before modifying anything.',
  'Approval is valid for this one request only. No saved grant.',
  'No staging, commit, push, deployment, unrelated files or generic shell.',
  'If this is not precisely the task you intend, click NO.'
 ].join('\n');
 return message.length<=3500?message:null;
}
async function requestRankApproval(details,{approve=requestLocalApproval}={}){
 if(!valid(details)||typeof approve!=='function')return fail('invalid_one_use_scope');
 const prompt=formatPrompt(details);
 if(!prompt)return fail('approval_preview_too_long');
 let decision;
 try{decision=await approve(prompt);}catch{return fail('local_approval_failed');}
 if(decision?.status==='APPROVED'&&Object.getPrototypeOf(decision)===Object.prototype&&
    Object.keys(decision).join(',')==='status')return {status:'ALLOW_ONCE'};
 if(decision?.status==='DENIED')return {status:'DENIED',reason:'owner_declined'};
 return fail(decision?.reason==='owner_approval_unavailable_or_expired'?
  'local_approval_unavailable_or_expired':'local_approval_failed');
}
module.exports={requestRankApproval,formatPrompt,valid};
