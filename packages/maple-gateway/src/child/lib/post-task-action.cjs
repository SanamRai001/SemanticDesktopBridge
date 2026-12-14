'use strict';
// Declarative post-task actions. This module never executes host commands.
// A real power action needs a separate local owner-approval and cancellation broker.
const ACTIONS=Object.freeze(['none','shutdown_pc']);

function evaluatePostAction(after,{taskVerified,cleanupVerified}={}){
  if(!ACTIONS.includes(after))return Object.freeze({
    name:null,status:'BLOCKED',reason:'unsupported_post_action',executed:false
  });
  if(taskVerified!==true||cleanupVerified!==true)return Object.freeze({
    name:after,status:'SKIPPED',reason:'task_or_cleanup_not_verified',executed:false
  });
  if(after==='none')return Object.freeze({
    name:'none',status:'NOT_REQUESTED',reason:null,executed:false
  });
  return Object.freeze({
    name:'shutdown_pc',status:'PENDING_LOCAL_APPROVAL',
    reason:'shutdown_not_enabled_in_demo',executed:false,
    requires:['verified_task','verified_cleanup','explicit_local_owner_approval','cancellation_window']
  });
}
module.exports={ACTIONS,evaluatePostAction};
