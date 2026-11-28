'use strict';
const old=require("./lib/local-owner-approval.cjs");
const extended=require('../full-preview-approval.cjs');
const {requestExactApproval}=require("../ranked-exact-approval.cjs");
async function requestLocalApproval(prompt,mode){
  if(mode!==undefined)return requestExactApproval(prompt,mode);
  if(typeof prompt!=='string')return {status:'BLOCKED',reason:'invalid_approval_preview'};
  return prompt.length<=3500?old.requestLocalApproval(prompt):extended.requestLocalApproval(prompt);
}
module.exports={requestLocalApproval};
