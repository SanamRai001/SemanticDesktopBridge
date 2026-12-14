'use strict';
// Read-only Windows diagnostics. The request selects an ID, never executable text.
const {executeFixed,ROOT}=require('./windows-execution-core.cjs');
const {inspectDevPort}=require('./dev-port-status.cjs');
const path=require('node:path');
// Resolve from explicit Windows installation roots: do not search the checkout or PATH.
const SYSTEM=process.env.SystemRoot||'C:\\Windows';
const PROGRAMS=process.env.ProgramFiles||'C:\\Program Files';
const LOCAL=process.env.LOCALAPPDATA||'C:\\Users\\Default\\AppData\\Local';
const EXECUTABLES=Object.freeze({
  powershell:path.join(SYSTEM,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  git:path.join(PROGRAMS,'Git','cmd','git.exe'),
  docker:path.join(PROGRAMS,'Docker','Docker','resources','bin','docker.exe'),
  winget:path.join(LOCAL,'Microsoft','WindowsApps','winget.exe')
});
const SCHEMA='maple.windows-diagnostic/0.1';
const RECIPES=Object.freeze({
  node_version:Object.freeze({file:process.execPath,args:['--version'],
    pattern:/^v\d{1,3}\.\d{1,4}\.\d{1,4}(?:-[a-zA-Z0-9.-]+)?$/}),
  powershell_version:Object.freeze({file:EXECUTABLES.powershell,
    args:['-NoProfile','-NonInteractive','-Command','$PSVersionTable.PSVersion.ToString()'],
    pattern:/^\d{1,3}\.\d{1,3}(?:\.\d{1,5}){0,2}$/}),
  git_version:Object.freeze({file:EXECUTABLES.git,args:['--version'],
    pattern:/^git version \d{1,3}\.\d{1,3}\.\d{1,4}(?:\.windows\.\d{1,3})?$/}),
  docker_cli_version:Object.freeze({file:EXECUTABLES.docker,args:['--version'],
    pattern:/^Docker version \d{1,3}\.\d{1,3}\.\d{1,4}(?:[-.a-zA-Z0-9]+)?, build [a-zA-Z0-9.]{3,30}$/}),
  winget_cli_version:Object.freeze({file:EXECUTABLES.winget,args:['--version'],
    pattern:/^v\d{1,3}\.\d{1,3}\.\d{1,5}(?:[-.a-zA-Z0-9]+)?$/})
});
const CHECKS=Object.freeze([...Object.keys(RECIPES),'port_listener']);
function response(status,check,reason=null,other={}){
  return {schema:SCHEMA,status,reason,check,readOnly:true,
    modificationAuthorized:false,hostEnforcement:'NOT_ATTESTED',...other};
}
function valid(args){
  if(args===null||typeof args!=='object'||Array.isArray(args)||
     Object.getPrototypeOf(args)!==Object.prototype||
     typeof args.check!=='string'||!CHECKS.includes(args.check))return false;
  if(args.check==='port_listener')return Object.keys(args).length===2&&
    Number.isInteger(args.port)&&args.port>=1024&&args.port<=65535;
  return Object.keys(args).length===1;
}
async function diagnose(args,{execute=executeFixed,inspectPort=inspectDevPort}={}){
  if(!valid(args))return response('BLOCKED',null,'invalid_diagnostic_request');
  if(args.check==='port_listener'){
    const result=inspectPort({port:args.port});
    if(!['LISTENING','NOT_LISTENING'].includes(result?.status))
      return response('UNKNOWN',args.check,'port_observation_unavailable');
    return response('VERIFIED',args.check,null,{
      port:args.port,listenerState:result.status,
      listenerCount:result.listenerCount,listeners:result.listeners,
      verification:'fresh_readonly_tcp_snapshot_not_http_health'
    });
  }
  const spec=RECIPES[args.check];
  const result=await execute({file:spec.file,args:[...spec.args],
    cwd:ROOT,timeoutMs:6000});
  if(result?.status==='UNAVAILABLE')
    return response('UNAVAILABLE',args.check,'executable_not_found');
  if(result?.status==='TIMED_OUT')
    return response('TIMED_OUT',args.check,'command_deadline_exceeded',{
      cleanup:'PROCESS_TREE_NOT_ATTESTED',retryDisposition:'RECONCILE_FIRST'});
  if(result?.status!=='EXITED')return response('UNKNOWN',args.check,'diagnostic_execution_unverified');
  const output=result.stdout.trim();
  if(result.stderr.trim()||output.length>120||!spec.pattern.test(output))
    return response('UNKNOWN',args.check,'unexpected_version_output');
  return response('VERIFIED',args.check,null,{version:output,
    verification:'parsed_fixed_executable_output',
    dockerEngineChecked:false,softwareInstalled:false});
}
module.exports={diagnose,valid,CHECKS};
