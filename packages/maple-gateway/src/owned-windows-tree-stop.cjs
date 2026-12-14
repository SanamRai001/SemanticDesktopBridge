'use strict';
// Internal-only Windows stop adapter. Caller MUST pass a Node-owned ChildProcess
// handle; a PID string/number supplied by RPC never grants termination authority.
const fs = require('node:fs');
const path = require('node:path');
const {ChildProcess,execFile} = require('node:child_process');
const MAX_WAIT_MS=4000;
function stopOwnedWindowsTree(child,{runner=execFile,timeoutMs=MAX_WAIT_MS,platform=process.platform}={}) {
  if (!(child instanceof ChildProcess) || !Number.isSafeInteger(child.pid) || child.pid<=0 ||
      child.exitCode !== null || child.signalCode !== null || typeof runner!=='function' ||
      !Number.isInteger(timeoutMs) || timeoutMs<100 || timeoutMs>MAX_WAIT_MS || platform!=='win32')
    return Promise.resolve(Object.freeze({status:'BLOCKED',reason:'unowned_or_exited_windows_child'}));
  const sysroot=process.env.SystemRoot;
  if(typeof sysroot!=='string'||!path.win32.isAbsolute(sysroot))
    return Promise.resolve(Object.freeze({status:'UNKNOWN',reason:'systemroot_unavailable'}));
  const exe=path.win32.join(sysroot,'System32','taskkill.exe');
  try {
    const s=fs.lstatSync(exe);
    if (!s.isFile() || s.isSymbolicLink()) throw Error('invalid taskkill binary');
  } catch {return Promise.resolve(Object.freeze({status:'UNKNOWN',reason:'taskkill_unavailable'}));}
  // Only PID from the live owned ChildProcess handle. No shell, generic path,
  // command, username, host, service name or kill-by-image is accepted.
  return new Promise(resolve=>{
    try {
      runner(exe,['/PID',String(child.pid),'/T','/F'],{
        windowsHide:true,shell:false,timeout:timeoutMs,maxBuffer:1024,
        encoding:'utf8',stdio:['ignore','pipe','pipe']
      },err=>{
        if(err)return resolve(Object.freeze({status:'UNKNOWN',reason:'tree_stop_not_confirmed'}));
        // Independently verify root PID absence within a short bounded grace window.
        const pid=child.pid,deadline=Date.now()+1500;
        const verify=()=>{
          if(child.exitCode!==null||child.signalCode!==null)
            return resolve(Object.freeze({status:'STOP_VERIFIED',reason:'taskkill_tree_and_exit_verified'}));
          try{process.kill(pid,0)}catch(e){
            if(e&&e.code==='ESRCH')return resolve(Object.freeze({status:'STOP_VERIFIED',reason:'taskkill_tree_and_pid_absent'}));
          }
          if(Date.now()>=deadline)
            return resolve(Object.freeze({status:'STOP_REQUESTED',reason:'taskkill_tree_command_exited_zero'}));
          setTimeout(verify,40);
        };
        verify();
      });
    } catch {resolve(Object.freeze({status:'UNKNOWN',reason:'tree_stop_launch_failed'}));}
  });
}
module.exports={stopOwnedWindowsTree};
