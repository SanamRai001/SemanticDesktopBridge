'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const probeScript = String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MapleJobLookup {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
 static extern IntPtr OpenJobObjectW(uint access,bool inherit,string name);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
 public static int Probe(string name) {
  IntPtr job=OpenJobObjectW(4,false,name);
  if(job==IntPtr.Zero)return Marshal.GetLastWin32Error()==2?2:3;
  return CloseHandle(job)?0:3;
 }
}
'@
$code=[MapleJobLookup]::Probe(('Global\MapleTerminal-' + $env:MAPLE_JOB_LOOKUP))
[Console]::WriteLine(('MAPLE_JOB_RESULT_' + $code))
`;

function observeJob(identity) {
  if (!id(identity) || process.platform !== 'win32') return 'UNKNOWN';
  const shell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result = spawnSync(shell,['-NoProfile','-NonInteractive','-Command',probeScript],{
    windowsHide:true,timeout:5000,encoding:'utf8',maxBuffer:4096,env:{...process.env,MAPLE_JOB_LOOKUP:identity}
  });
  if(result.error || result.status!==0 || result.stderr)return 'UNKNOWN';
  const evidence=result.stdout.trim();
  return evidence==='MAPLE_JOB_RESULT_0'?'PRESENT':evidence==='MAPLE_JOB_RESULT_2'?'ABSENT':'UNKNOWN';
}

function readMarker(file) {
  const stat=fs.lstatSync(file);
  if(!stat.isFile() || stat.isSymbolicLink() || stat.size>1024)throw Error('invalid terminal marker');
  return fs.readFileSync(file,'utf8');
}

// The private permit doubles as the fully written source for create-only publication.
// A launcher can never receive this permit before publication succeeds.
function permitPath(file, token) {
  return file+'.'+token+'.permit';
}

function publishReservation(file, sessionId, specHash) {
  const token=require('node:crypto').randomBytes(32).toString('hex');
  const marker=JSON.stringify({schema:'maple.terminal-lease/3',sessionId,specHash,token,ownerPid:process.pid});
  const permit=permitPath(file,token);
  fs.writeFileSync(permit,marker,{flag:'wx',mode:0o600,flush:true});
  try { fs.linkSync(permit,file); }
  catch(error) { fs.unlinkSync(permit); throw error; }
  return {marker,launchPermit:Object.freeze({file:permit,identity:token})};
}

function fencePermit(file,token) {
  try { fs.unlinkSync(permitPath(file,token)); }
  catch(error) { if(error.code!=='ENOENT')throw error; }
}

function ownerState(pid) {
  try { process.kill(pid,0); return 'PRESENT'; }
  catch(error) { return error.code==='ESRCH'?'ABSENT':'UNKNOWN'; }
}

function isStartupLease(marker) {
  return marker.schema==='maple.terminal-lease/3' &&
    Object.keys(marker).sort().join(',')==='ownerPid,schema,sessionId,specHash,token' &&
    [marker.sessionId,marker.specHash,marker.token].every(id) &&
    Number.isSafeInteger(marker.ownerPid) && marker.ownerPid>0 && marker.ownerPid<=0x7fffffff;
}

// Internal scheduler calls only, under its existing single-gateway invariant.
function bindActiveJob(file, expected, identity) {
  const marker=JSON.parse(expected);
  if(!isStartupLease(marker) || identity!==marker.token || readMarker(file)!==expected)return null;
  return observeJob(identity)==='PRESENT'?expected:null;
}

function reconcile(file) {
  let raw;
  try {raw=readMarker(file)} catch(e){return e.code==='ENOENT'?'IDLE':'UNKNOWN'}
  try {
    const marker=JSON.parse(raw);
    let identity;
    if(isStartupLease(marker)){
      const owner=ownerState(marker.ownerPid);
      if(owner!=='ABSENT')return owner;
      // Native code creates and retains its named job BEFORE checking this permit.
      // After unlink, a delayed helper cannot launch. An admitted helper already
      // holds the exact job that we probe below, even before the first child exists.
      fencePermit(file,marker.token);
      identity=marker.token;
    } else {
      if(marker.schema!=='maple.terminal-lease/2' ||
         Object.keys(marker).sort().join(',')!=='jobIdentity,schema,sessionId,specHash,token' ||
         ![marker.sessionId,marker.specHash,marker.token,marker.jobIdentity].every(id))return 'UNKNOWN';
      identity=marker.jobIdentity;
    }
    const state=observeJob(identity);
    if(state!=='ABSENT')return state;
    if(readMarker(file)!==raw)return 'UNKNOWN';
    fs.unlinkSync(file);
    return 'RECOVERED';
  } catch {return 'UNKNOWN'}
}
module.exports={publishReservation,fencePermit,bindActiveJob,reconcile};
