'use strict';
// One bounded, demo-only workflow proving task -> verify -> cleanup -> post-action gate.
const {createOwnedProcessManager,probe}=require('./owned-process-manager.cjs');
const {evaluatePostAction}=require('./post-task-action.cjs');
const SCHEMA='maple.demo-workflow/0.1';
const MAX_MS=15000;
const failed=(status,phase,reason,after,cleanupVerified=false)=>({
  schema:SCHEMA,status,phase,reason,workflow:'preview_health',
  taskVerified:false,cleanupVerified,elapsedMs:null,
  afterAction:evaluatePostAction(after,{taskVerified:false,cleanupVerified}),
  hostPowerActionExecuted:false,otherProcessesTouched:false
});
function validInput(args){
  return args&&typeof args==='object'&&!Array.isArray(args)&&
    Object.getPrototypeOf(args)===Object.prototype&&
    Object.keys(args).length===2&&
    args.workflow==='preview_health'&&
    (args.after==='none'||args.after==='shutdown_pc');
}
function createDemoWorkflow({manager=createOwnedProcessManager(),health=probe,clock=Date.now}={}){
  let busy=false;
  async function run(args){
    if(!validInput(args))return failed('BLOCKED','validation','invalid_demo_workflow_request','none',true);
    if(busy)return failed('BLOCKED','scheduling','demo_workflow_busy',args.after,true);
    busy=true;
    const began=clock(),deadline=began+MAX_MS;
    let sessionId=null,phase='start',taskVerified=false;
    let reason=null,cleanupVerified=false,taskStatus='UNKNOWN';
    try{
      const start=await manager.act({action:'start',recipe:'preview_fixture'});
      if(start?.status!=='READY'||start.healthVerified!==true||
         typeof start.sessionId!=='string'||!Number.isInteger(start.port)){
        reason='demo_start_unverified';
      }else{
        sessionId=start.sessionId;
        phase='verify';
        const status=await manager.act({action:'status',sessionId});
        if(status?.status!=='READY'||status.processId!==start.processId||
           status.port!==start.port||clock()>=deadline){
          reason='demo_process_identity_unverified';
        }else{
          const healthy=await health(start.port);
          if(healthy!==true||clock()>=deadline)reason='demo_health_unverified';
          else taskVerified=true;
        }
      }
    }catch{reason='demo_execution_unknown';}
    finally{
      phase='cleanup';
      try{
        if(sessionId){
          const stopped=await manager.act({action:'stop',sessionId});
          cleanupVerified=stopped?.status==='CLOSED'&&stopped.cleanupVerified===true;
        }else cleanupVerified=(await manager.shutdown())===true;
      }catch{cleanupVerified=false;}
      busy=false;
    }
    const elapsedMs=Math.max(0,clock()-began);
    if(taskVerified&&cleanupVerified&&elapsedMs<=MAX_MS){
      taskStatus='PASS';phase='complete';
    }else{
      taskStatus='UNKNOWN';
      reason=reason||(!cleanupVerified?'cleanup_unverified':'task_deadline_or_verification_unknown');
    }
    const afterAction=evaluatePostAction(args.after,{
      taskVerified:taskStatus==='PASS',cleanupVerified
    });
    return {schema:SCHEMA,status:taskStatus==='PASS'?
      (afterAction.status==='PENDING_LOCAL_APPROVAL'?'PENDING_LOCAL_APPROVAL':'PASS'):
      'UNKNOWN',
      workflow:'preview_health',phase,reason,
      taskStatus,taskVerified:taskStatus==='PASS',cleanupVerified,elapsedMs,
      afterAction,hostPowerActionExecuted:false,otherProcessesTouched:false,
      evidence:taskStatus==='PASS'?[
        'owned_preview_ready','session_identity_checked','http_health_verified',
        'owned_child_exit_and_port_cleanup_verified'
      ]:[]
    };
  }
  return Object.freeze({run});
}
module.exports={createDemoWorkflow,validInput};
